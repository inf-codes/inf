use anyhow::{Context, Result};
use inf_codes_sync::{Action, Config, Network};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{env, io, path::Path};
use tokio::sync::mpsc;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
enum Command {
    State,
    Devices,
    Dispatch { target: String, action: Action },
}

async fn handle(network: &Network, input: &str) -> Value {
    match serde_json::from_str(input) {
        Ok(Command::Devices) => {
            inf_codes_runtime::devices::connected(&network.subscribe().borrow())
        }
        Ok(Command::State) => json!(network.subscribe().borrow().clone()),
        Ok(Command::Dispatch { target, action }) => json!(network.dispatch(&target, action).await),
        Err(_) => json!({ "error": "invalid_command" }),
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    let path = env::args_os()
        .nth(1)
        .or_else(|| env::var_os("INF_CODES_NODE_CONFIG"))
        .context("Pass the node configuration file or set INF_CODES_NODE_CONFIG")?;
    let config = Config::load(Path::new(&path))?;
    let server = inf_codes_runtime::Server::open(config, |_| Ok(()))?;
    let network = server.network.clone();
    let mut services = tokio::spawn(server.services()?);
    let mut changes = network.subscribe();
    let mut online = Vec::new();
    let (sender, mut input) = mpsc::channel(16);
    std::thread::spawn(move || {
        for line in io::stdin().lines().map_while(Result::ok) {
            if sender.blocking_send(line).is_err() {
                break;
            }
        }
    });
    let mut run = tokio::spawn(network.clone().run());

    loop {
        tokio::select! {
            result = &mut run => { result?; break; },
            result = &mut services => { result??; break; },
            _ = tokio::signal::ctrl_c() => break,
            status = changes.changed() => {
                status?;
                let current: Vec<_> = changes.borrow_and_update().connected_devices()
                    .map(|(id, device)| format!("{id} ({:?})", device.kind)).collect();
                if online != current {
                    eprintln!("Connected: {}", if current.is_empty() { "none".into() } else { current.join(", ") });
                    online = current;
                }
            }
            Some(line) = input.recv() => println!("{}", handle(&network, &line).await),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn local_console_accepts_targeted_calls_and_rejects_unknown_commands() {
        let network = inf_codes_runtime::Server::in_memory(Config::local())
            .unwrap()
            .network;
        let state = handle(&network, r#"{"type":"state"}"#).await;
        assert_eq!(state["nodes"]["desktop"]["online"], true);
        assert_eq!(handle(&network, r#"{"type":"devices"}"#).await, json!([]));
        let ping =
            r#"{"type":"dispatch","target":"desktop","action":{"plugin":"node","action":"ping"}}"#;
        assert_eq!(handle(&network, ping).await["Ok"]["id"], "desktop");
        assert_eq!(
            handle(&network, r#"{"type":"shell"}"#).await["error"],
            "invalid_command"
        );
    }
}
