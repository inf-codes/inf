use inf_codes_sync::{Action, ActionError, Network, Outcome, View};
use sha2::{Digest, Sha256};
use std::sync::{Arc, Mutex};
use tauri::{
    Builder, State, Wry,
    async_runtime::{JoinHandle, spawn},
    ipc::Channel,
};
use tokio::sync::watch;

type Task = Mutex<Option<JoinHandle<()>>>;

pub struct Bridge {
    network: watch::Sender<Option<Arc<Network>>>,
    driver: Task,
    subscription: Task,
}

impl Default for Bridge {
    fn default() -> Self {
        Self {
            network: watch::Sender::new(None),
            driver: Mutex::default(),
            subscription: Mutex::default(),
        }
    }
}

impl Bridge {
    /// A second URL cannot replace the active set of trusted hosts.
    pub fn attach(&self, network: impl Into<Arc<Network>>) -> bool {
        let mut driver = self.driver.lock().expect("network driver");
        if driver.is_some() {
            return false;
        }
        let network = network.into();
        self.network.send_replace(Some(network.clone()));
        *driver = Some(spawn(network.run()));
        true
    }

    fn listen(&self, channel: Channel<View>) {
        // There is one root webview. A reload replaces its old subscription.
        let mut task = self.subscription.lock().expect("view subscription");
        if let Some(old) = task.take() {
            old.abort();
        }
        *task = Some(spawn(stream(self.network.subscribe(), channel)));
    }

    async fn call(&self, target: &str, action: Action) -> Outcome {
        let network = self.network.borrow().clone().ok_or(ActionError::Offline)?;
        if action.plugin == "plugins" && action.action == "bundle" {
            let digest = action.payload["digest"]
                .as_str()
                .ok_or(ActionError::InvalidPayload)?
                .to_owned();
            let bundle = network.dispatch(target, action).await?;
            return verified_app(&digest, bundle.as_str().ok_or(ActionError::Failed)?);
        }
        network.dispatch(target, action).await
    }
}

// Keep server code out of the webview. Verify the exact bytes stored by the
// publishing host before exposing the compiled frontend entry.
fn verified_app(digest: &str, content: &str) -> Outcome {
    if hex::encode(Sha256::digest(content.as_bytes())) != digest {
        return Err(ActionError::Failed);
    }
    let mut bundle: serde_json::Value =
        serde_json::from_str(content).map_err(|_| ActionError::Failed)?;
    if !bundle["app"].is_string() {
        return Err(ActionError::Unavailable);
    }
    Ok(bundle["app"].take())
}

impl Drop for Bridge {
    fn drop(&mut self) {
        for task in [&mut self.driver, &mut self.subscription] {
            if let Some(handle) = task.get_mut().expect("bridge task").take() {
                handle.abort();
            }
        }
    }
}

async fn stream(mut networks: watch::Receiver<Option<Arc<Network>>>, channel: Channel<View>) {
    let network = loop {
        if let Some(network) = networks.borrow_and_update().clone() {
            break network;
        }
        if channel.send(View::default()).is_err() || networks.changed().await.is_err() {
            return;
        }
    };
    let mut views = network.subscribe();
    loop {
        let current = views.borrow_and_update().clone();
        if channel.send(current).is_err() || views.changed().await.is_err() {
            return;
        }
    }
}

#[tauri::command]
fn subscribe(bridge: State<'_, Bridge>, on_update: Channel<View>) {
    bridge.listen(on_update);
}

#[tauri::command]
async fn dispatch(bridge: State<'_, Bridge>, target: String, action: Action) -> Outcome {
    bridge.call(&target, action).await
}

pub fn builder() -> Builder<Wry> {
    Builder::default()
        .manage(Bridge::default())
        .invoke_handler(tauri::generate_handler![subscribe, dispatch])
}

#[cfg(test)]
mod tests {
    use super::*;
    use inf_codes_sync::{Config, Host};
    use serde_json::{Value, json};
    use std::time::Duration;
    use tokio::{sync::mpsc, time::timeout};

    #[test]
    fn the_webview_receives_only_the_verified_frontend_entry() {
        let bundle = r#"{"app":"frontend", "server":"backend"}"#;
        let digest = hex::encode(Sha256::digest(bundle.as_bytes()));
        assert_eq!(verified_app(&digest, bundle), Ok(json!("frontend")));
        assert_eq!(verified_app(&digest, "{}"), Err(ActionError::Failed));
    }

    #[tokio::test]
    async fn a_single_subscription_crosses_pairing_and_carries_only_public_state() {
        let bridge = Bridge::default();
        let (sender, mut received) = mpsc::unbounded_channel::<Value>();
        bridge.listen(Channel::new(move |message| {
            sender.send(message.deserialize().unwrap()).unwrap();
            Ok(())
        }));
        let next = async |rx: &mut mpsc::UnboundedReceiver<Value>| {
            timeout(Duration::from_secs(3), rx.recv())
                .await
                .unwrap()
                .unwrap()
        };
        let empty = next(&mut received).await;
        assert_eq!(empty, json!({"local": null, "nodes": {}}));
        let action = || Action {
            plugin: "counter".into(),
            action: "set".into(),
            payload: json!(3),
        };
        assert_eq!(
            bridge.call("desktop", action()).await,
            Err(ActionError::Offline)
        );
        let mut host = Host::default();
        host.register("counter", "set", |host, payload| {
            host.publish("counter", payload)?;
            Ok(Value::Null)
        })
        .unwrap();
        let host = Arc::new(host);
        assert!(bridge.attach(Network::server(host.clone(), Config::local()).unwrap()));
        assert!(!bridge.attach(Network::server(host, Config::local()).unwrap()));
        let initial = next(&mut received).await;
        assert_eq!(initial["local"], "desktop");
        assert_eq!(initial["nodes"]["desktop"]["online"], true);
        bridge.call("desktop", action()).await.unwrap();
        loop {
            let update = next(&mut received).await;
            let snapshot = &update["nodes"]["desktop"]["snapshot"];
            if snapshot["revision"] == 1 {
                assert_eq!(snapshot["plugins"]["counter"], 3);
                break;
            }
        }
    }
}
