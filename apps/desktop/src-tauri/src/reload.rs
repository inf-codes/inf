//! Private, one-way delivery from the checkout's Bun compiler. No HTTP
//! listener, renderer-supplied paths or plugin code in desktop commands.
use inf_core::Core;
use serde_json::{Map, Value, json};
use std::{
    collections::BTreeMap,
    io::{self, BufRead, BufReader},
    path::Path,
    process::{Command, Stdio},
    sync::mpsc::{self, Receiver, RecvTimeoutError, Sender},
    thread,
    time::{Duration, Instant},
};
use tauri::{State, WebviewWindow, ipc::Channel};

type Edit = Map<String, Value>;

pub(super) enum Message {
    Subscribe(Channel<Value>),
    Build(Edit),
}

#[tauri::command]
pub(super) async fn watch_plugins(
    window: WebviewWindow,
    sender: State<'_, Sender<Message>>,
    on_update: Channel<Value>,
) -> Result<(), &'static str> {
    super::updates::local(&window)?;
    sender
        .send(Message::Subscribe(on_update))
        .map_err(|_| "Plugin watcher stopped")
}

pub(super) fn start(core: Core, catalog: &Path) -> io::Result<Sender<Message>> {
    let mut child = Command::new("bun")
        .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.."))
        .args([
            "--no-env-file",
            "--no-install",
            "--no-macros",
            "packages/ui-runtime/watch-plugins.ts",
        ])
        .arg(catalog)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let output = child.stdout.take().unwrap();
    let (sender, receiver) = mpsc::channel();
    let input = sender.clone();
    thread::spawn(move || {
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            match serde_json::from_str::<Edit>(&line) {
                Ok(edit) => {
                    if input.send(Message::Build(edit)).is_err() {
                        break;
                    }
                }
                Err(error) => eprintln!("[plugins] Invalid compiler output: {error}"),
            }
        }
        eprintln!("[plugins] Compiler exited: {:?}", child.wait());
    });
    thread::spawn(move || {
        run(receiver, |id, edit| {
            if let Some(server) = edit.get("server") {
                core.reload_bundled_server(id, server)
            } else if let Some(version) = edit.get("viewVersion").and_then(Value::as_str) {
                core.reload_bundled_view(id, version)
            } else {
                Ok(())
            }
        });
    });
    Ok(sender)
}

fn run(receiver: Receiver<Message>, mut activate: impl FnMut(&str, &Edit) -> inf_core::Result<()>) {
    let mut channel = None;
    let mut views = BTreeMap::<String, Value>::new();
    let mut pending = BTreeMap::<String, Edit>::new();
    let mut waiting = Vec::new();
    let mut retry = Instant::now();
    loop {
        let message = if waiting.is_empty() {
            receiver.recv().map_err(|_| RecvTimeoutError::Disconnected)
        } else if Instant::now() >= retry {
            Err(RecvTimeoutError::Timeout)
        } else {
            receiver.recv_timeout(retry.saturating_duration_since(Instant::now()))
        };
        let ids = match message {
            Ok(Message::Subscribe(next)) => {
                // Include changes compiled before DOMContentLoaded or a webview reload.
                for view in views.values() {
                    let _ = next.send(view.clone());
                }
                channel = Some(next);
                continue;
            }
            Ok(Message::Build(edit)) => {
                let Some(id) = edit.get("id").and_then(Value::as_str).map(str::to_owned) else {
                    continue;
                };
                pending.entry(id.clone()).or_default().extend(edit);
                waiting.retain(|other| other != &id);
                vec![id]
            }
            Err(RecvTimeoutError::Timeout) => std::mem::take(&mut waiting),
            Err(RecvTimeoutError::Disconnected) => return,
        };
        for id in ids {
            let edit = &pending[&id];
            if let Err(error) = activate(&id, edit) {
                // Keep all parts of an edit together. New saves replace the
                // pending bytes without blocking other plugins.
                if error.code == "plugin_busy" {
                    if waiting.is_empty() {
                        retry = Instant::now() + Duration::from_millis(300);
                    }
                    waiting.push(id);
                } else {
                    eprintln!("[plugins] {id}: {error}");
                }
                continue;
            }
            let mut update = json!({"id": id});
            for key in ["js", "css"] {
                if let Some(value) = edit.get(key) {
                    update[key] = value.clone();
                    views.entry(id.clone()).or_insert_with(|| json!({"id": id}))[key] =
                        value.clone();
                }
            }
            if let Some(target) = &channel {
                let _ = target.send(update);
            }
            pending.remove(&id);
            eprintln!("[plugins] Updated {id}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn subscribe(input: &Sender<Message>) -> Receiver<Value> {
        let (output, updates) = mpsc::channel();
        let channel = Channel::new(move |message| {
            output.send(message.deserialize()?).unwrap();
            Ok(())
        });
        input.send(Message::Subscribe(channel)).unwrap();
        updates
    }

    #[test]
    fn busy_server_keeps_its_view_until_idle_and_replays_only_ui_to_new_windows() {
        let (input, receiver) = mpsc::channel();
        let worker = thread::spawn(move || {
            let mut attempts = 0;
            run(receiver, |id, edit| {
                if id == "other" {
                    assert_eq!(edit["viewVersion"], "1.1.0");
                    return Ok(());
                }
                assert_eq!(id, "combined");
                attempts += 1;
                if attempts < 3 {
                    return Err(inf_core::Error::new("plugin_busy", "busy"));
                }
                assert_eq!(edit["server"], "latest");
                Ok(())
            });
        });
        let updates = subscribe(&input);
        for edit in [
            json!({"id":"combined","server":"first","css":"styles","js":"old"}),
            json!({"id":"combined","server":"latest","js":"edited"}),
            json!({"id":"other","css":"independent","viewVersion":"1.1.0"}),
        ] {
            input
                .send(Message::Build(edit.as_object().unwrap().clone()))
                .unwrap();
        }
        let timeout = Duration::from_secs(3);
        let combined = json!({"id":"combined","css":"styles","js":"edited"});
        let other = json!({"id":"other","css":"independent"});
        assert_eq!(updates.recv_timeout(timeout).unwrap(), other);
        assert_eq!(updates.recv_timeout(timeout).unwrap(), combined);
        let restarted = subscribe(&input);
        assert_eq!(restarted.recv_timeout(timeout).unwrap(), combined);
        assert_eq!(restarted.recv_timeout(timeout).unwrap(), other);
        drop(input);
        worker.join().unwrap();
    }
}
