use inf_codes_sync::{Action, ActionError, Network, Outcome, View};
use std::sync::{Arc, Mutex};
use tauri::{
    Builder, State, Wry,
    async_runtime::{JoinHandle, spawn},
    ipc::Channel,
};
use tokio::sync::watch;

#[path = "../../../../plugins/computer-use/desktop.rs"]
mod computer_use;
mod links;
#[path = "../../../../plugins/plugins/desktop.rs"]
mod local_plugins;
#[path = "../../../../plugins/storage/desktop.rs"]
mod storage;
#[path = "../../../../plugins/settings/desktop.rs"]
mod updates;
pub use local_plugins::LocalInstaller;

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
        crate::dispatch(&network, target, action).await
    }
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
        .manage(updates::Pending::default())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            subscribe,
            dispatch,
            links::open_web_link,
            links::save_chat_image,
            computer_use::open_computer_use_extension,
            storage::open_storage_folder,
            local_plugins::pick_local_plugin,
            local_plugins::community_catalog,
            local_plugins::community_screenshot,
            local_plugins::review_community_plugin,
            local_plugins::finish_local_plugin,
            updates::desktop_update_info,
            updates::check_desktop_update,
            updates::install_desktop_update
        ])
}

#[cfg(test)]
mod tests {
    use super::*;
    use inf_codes_sync::{Config, Host};
    use serde_json::{Value, json};
    use std::time::Duration;
    use tokio::{sync::mpsc, time::timeout};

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
