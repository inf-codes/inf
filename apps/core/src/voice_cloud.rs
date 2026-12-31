//! Private transport for the built-in Codex voice action. The sidecar reads
//! credentials locally. Only the audio request and its result cross stdio.

use crate::{Core, voice::validate_recording};
use serde_json::{Value, json};
use std::{env, path::Path, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    time::timeout,
};

impl Core {
    pub(crate) fn dictate(&self, params: Value) -> crate::Result<Value> {
        let (audio, mime_type) = validate_recording(params)?;
        let provider = "inf.provider-codex";
        if !self.0.plugins.contains_key(provider) || !Self::enabled(&*self.0.db.read()?, provider)?
        {
            return Ok(json!({"error":"unavailable"}));
        }
        let Ok(_busy) = self.0.cloud_recording.try_lock() else {
            return Ok(json!({"error":"busy"}));
        };
        // This call can originate from a relay thread or Tauri's blocking pool.
        let result = std::thread::Builder::new()
            .name("voice-codex".into())
            .spawn(move || {
                let runtime = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .map_err(|_| "failed")?;
                runtime.block_on(transcribe(&audio, &mime_type))
            })?
            .join()
            .unwrap_or(Err("failed"));
        Ok(match result {
            Ok(text) => json!({"text":text}),
            Err(error) => json!({"error":error}),
        })
    }
}

async fn transcribe(audio: &str, mime_type: &str) -> Result<String, &'static str> {
    let exe = env::current_exe().map_err(|_| "unavailable")?;
    let home = exe.parent().ok_or("unavailable")?;
    let binary = home.join(format!("inf-voice{}", env::consts::EXE_SUFFIX));
    if !Path::new(&binary).is_file() || binary.is_symlink() {
        return Err("unavailable");
    }
    let mut command = tokio::process::Command::new(binary);
    command.arg("voice").env_clear();
    for key in [
        "HOME",
        "USERPROFILE",
        "LOCALAPPDATA",
        "APPDATA",
        "SYSTEMROOT",
        "TEMP",
        "TMP",
        "TMPDIR",
        "CODEX_HOME",
        "HTTPS_PROXY",
        "NO_PROXY",
        "SSL_CERT_FILE",
    ] {
        if let Some(value) = env::var_os(key) {
            command.env(key, value);
        }
    }
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let mut child = command
        .current_dir(home)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| "unavailable")?;
    timeout(Duration::from_secs(25), async {
        let body = serde_json::to_vec(&json!({"audio":audio,"mimeType":mime_type}))
            .map_err(|_| "failed")?;
        let mut stdin = child.stdin.take().ok_or("failed")?;
        stdin.write_all(&body).await.map_err(|_| "failed")?;
        stdin.shutdown().await.map_err(|_| "failed")?;
        drop(stdin);
        let mut output = Vec::new();
        let limit = 256 * 1024;
        child
            .stdout
            .take()
            .ok_or("failed")?
            .take(limit + 1)
            .read_to_end(&mut output)
            .await
            .map_err(|_| "failed")?;
        if output.len() as u64 > limit || !child.wait().await.is_ok_and(|s| s.success()) {
            return Err("failed");
        }
        decode(&output)
    })
    .await
    .map_err(|_| "timeout")?
}

fn decode(output: &[u8]) -> Result<String, &'static str> {
    let value: Value = serde_json::from_slice(output).map_err(|_| "failed")?;
    if let Some(text) = value
        .get("text")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.chars().count() <= 32768)
    {
        return Ok(text.to_owned());
    }
    Err(match value["error"].as_str() {
        Some("auth_required") => "auth_required",
        Some("rate_limited") => "rate_limited",
        Some("unavailable") => "unavailable",
        Some("invalid_audio") => "invalid_audio",
        Some("timeout") => "timeout",
        _ => "failed",
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_transcript_or_an_explicit_failure_code_can_leave_the_host() {
        assert_eq!(decode(br#"{"text":" test "}"#).unwrap(), "test");
        assert_eq!(
            decode(br#"{"error":"auth_required","message":"private path"}"#),
            Err("auth_required")
        );
        assert_eq!(decode(br#"{"error":"internal detail"}"#), Err("failed"));
        assert_eq!(decode(br#"{"text":""}"#), Err("failed"));
        assert_eq!(decode(b"invalid"), Err("failed"));
    }
}
