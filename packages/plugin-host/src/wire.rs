use crate::{PluginResult, StreamBudget};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    io::{self, BufRead, BufReader, Read, Write},
    path::Path,
    process::{Child, Command, Stdio},
    sync::mpsc,
    thread,
    time::Duration,
};

const MAX_FRAME: usize = 4 * 1024 * 1024;
const MAX_CALLS: usize = 256;
pub const TIMEOUT: Duration = Duration::from_secs(5);
pub const TOOL_WATCHDOG: Duration = Duration::from_secs(305);

#[derive(Serialize, Deserialize)]
pub struct Request {
    pub source: String,
    pub method: String,
    pub params: Value,
    pub streaming: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind")]
pub enum Event {
    Call { method: String, params: Value },
    End { result: PluginResult },
}

pub fn send(mut writer: impl Write, payload: impl Serialize) -> io::Result<()> {
    let frame = serde_json::to_vec(&payload)?;
    if frame.len() > MAX_FRAME {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "plugin frame too large",
        ));
    }
    writer.write_all(&frame)?;
    writer.write_all(b"\n")?;
    writer.flush()
}

pub fn receive<T: DeserializeOwned>(reader: &mut impl BufRead) -> io::Result<T> {
    let mut frame = Vec::new();
    reader
        .take((MAX_FRAME + 1) as u64)
        .read_until(b'\n', &mut frame)?;
    if frame.pop() != Some(b'\n') {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "missing or oversized plugin frame",
        ));
    }
    Ok(serde_json::from_slice(&frame)?)
}

fn host_error(err: io::Error) -> Value {
    json!({ "code": "plugin_host", "message": err.to_string() })
}

pub fn timeout_error() -> Value {
    json!({"code": "plugin_timeout", "message": "Plugin exceeded its deadline"})
}

// Also reap the process if the OS cannot create another watchdog thread.
struct Worker(Child);

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

pub fn invoke(
    program: &Path,
    source: &str,
    method: &str,
    params: Value,
    timeout: Duration,
    callback: impl FnMut(&str, Value) -> PluginResult,
) -> PluginResult {
    let timeout = worker_timeout(method, timeout);
    let request = Request {
        source: source.into(),
        method: method.into(),
        params,
        streaming: timeout > TOOL_WATCHDOG,
    };
    let mut child = Command::new(program)
        .arg("--plugin-worker")
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(host_error)?;
    let writer = child.stdin.take().expect("piped stdin");
    let reader = BufReader::new(child.stdout.take().expect("piped stdout"));

    // Keep callbacks local (e.g. they may borrow a SQLite connection). A separate
    // watchdog also covers blocked pipe I/O, native loops and engine failures.
    let worker = Worker(child);
    let (done, stop) = mpsc::channel::<()>();
    let watchdog = thread::Builder::new()
        .name("plugin-watchdog".into())
        .spawn(move || {
            let expired = matches!(
                stop.recv_timeout(timeout),
                Err(mpsc::RecvTimeoutError::Timeout)
            );
            drop(worker);
            expired
        })
        .map_err(host_error)?;
    let max_calls = if timeout > TIMEOUT { 16384 } else { MAX_CALLS };
    let result = exchange(writer, reader, request, max_calls, callback);
    drop(done);
    if watchdog.join().unwrap_or(true) {
        Err(timeout_error())
    } else {
        result
    }
}

fn worker_timeout(method: &str, requested: Duration) -> Duration {
    requested.min(match method {
        "provider.run" | "provider.respond" => crate::PROVIDER_WATCHDOG,
        _ => TOOL_WATCHDOG,
    })
}

fn exchange(
    mut writer: impl Write,
    mut reader: impl BufRead,
    request: Request,
    max_calls: usize,
    mut callback: impl FnMut(&str, Value) -> PluginResult,
) -> PluginResult {
    let mut calls = StreamBudget::new(max_calls, request.streaming);
    send(&mut writer, request).map_err(host_error)?;
    loop {
        match receive(&mut reader).map_err(host_error)? {
            Event::End { result } => return result,
            Event::Call { method, params } => {
                if !calls.consume(1)
                    || method.is_empty()
                    || method.len() > 128
                    || !params.is_object()
                {
                    return Err(
                        json!({"code": "plugin_limit", "message": "Invalid or excessive host calls"}),
                    );
                }
                let reply = match callback(&method, params) {
                    Ok(value) => json!({ "ok": true, "value": value }),
                    Err(error) => json!({ "ok": false, "error": error }),
                };
                send(&mut writer, reply).map_err(host_error)?;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_provider_methods_get_the_long_watchdog() {
        let session = Duration::from_secs(48 * 60 * 60);
        assert_eq!(crate::PROVIDER_TIMEOUT, session);
        for method in ["provider.run", "provider.respond"] {
            assert_eq!(worker_timeout(method, Duration::MAX), session + TIMEOUT);
            assert_eq!(worker_timeout(method, TIMEOUT), TIMEOUT);
        }
        for method in ["provider.check", "tool.run", "worker.assist", "catalog"] {
            assert_eq!(
                worker_timeout(method, Duration::MAX),
                Duration::from_secs(305)
            );
        }
    }

    #[test]
    fn stream_quotas_renew_without_banking_unused_capacity() {
        let mut budget = StreamBudget::new(8, true);
        let end = budget.renew_at.unwrap();
        assert!(budget.consume_at(8, end - Duration::from_secs(1)));
        assert!(!budget.consume_at(1, end - Duration::from_nanos(1)));
        assert!(budget.consume_at(8, end));
        let later = end + Duration::from_secs(2 * 60 * 60);
        assert!(!budget.consume_at(9, later));
        assert!(budget.consume_at(8, later));
        assert!(!budget.consume_at(1, later));
        let mut fixed = StreamBudget::new(8, false);
        assert!(fixed.consume(8));
        assert!(!fixed.consume_at(1, later));
    }

    #[test]
    fn rejects_truncated_malformed_and_oversized_frames() {
        for payload in [
            b"{}".to_vec(),
            b"broken\n".to_vec(),
            vec![b'x'; MAX_FRAME + 2],
        ] {
            assert!(receive::<Value>(&mut payload.as_slice()).is_err());
        }
    }

    #[test]
    fn malformed_callbacks_never_reach_core() {
        let reply = br#"{"kind":"Call","method":"db.run","params":[]}
"#;
        let request = Request {
            source: String::new(),
            method: "test".into(),
            params: json!({}),
            streaming: false,
        };
        let result = exchange(io::sink(), &reply[..], request, MAX_CALLS, |_, _| {
            panic!("Unexpected callback")
        });
        assert_eq!(result.unwrap_err()["code"], "plugin_limit");
    }

    #[test]
    fn worker_exit_without_a_reply_is_an_error() {
        // This libtest executable exits on an unknown flag instead of speaking the protocol.
        let result = invoke(
            &std::env::current_exe().unwrap(),
            "",
            "test",
            json!({}),
            TIMEOUT,
            |_, _| unreachable!(),
        );
        assert_eq!(result.unwrap_err()["code"], "plugin_host");
    }
}
