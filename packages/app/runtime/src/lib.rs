mod chats;
mod engine;
mod plugins;
mod rpc;
mod storage;

use anyhow::{Result, anyhow};
use inf_codes_sync::ActionError;
use inf_codes_sync::{Config, Host, Network};
pub use plugins::{Bundle, Plugins};
use serde_json::json;
use std::{
    env::consts::{ARCH, OS},
    sync::Arc,
};
use storage::Store;

pub struct Server {
    pub network: Arc<Network>,
    pub host: Arc<Host>,
    pub plugins: Plugins,
}

impl Server {
    pub fn open(config: Config, install: impl FnOnce(&mut Host) -> Result<()>) -> Result<Self> {
        let store = Store::open(&storage::home()?, &config)?;
        Self::new(config, store, install)
    }

    pub fn in_memory(config: Config) -> Result<Self> {
        Self::new(config, Store::memory()?, |_| Ok(()))
    }

    fn new(
        config: Config,
        store: Store,
        install: impl FnOnce(&mut Host) -> Result<()>,
    ) -> Result<Self> {
        let store = Arc::new(store);
        let mut host = identity(&config.id)?;
        chats::install(&mut host, store.clone())?;
        let plugins = Plugins::new(store, &config.id);
        plugins.register(&mut host)?;
        install(&mut host)?;
        let host = Arc::new(host);
        let network = Arc::new(Network::server(host.clone(), config)?);
        Ok(Self {
            host,
            network,
            plugins,
        })
    }

    pub async fn replicate(&self) {
        self.plugins.replicate(&self.network, &self.host).await;
    }
}

fn identity(id: &str) -> Result<Host> {
    let mut host = Host::default();
    let info = json!({ "id": id, "platform": OS, "arch": ARCH });
    host.publish("node", info.clone())
        .map_err(|_| anyhow!("Invalid node metadata"))?;
    host.register("node", "ping", move |_, payload| {
        if !payload.is_null() {
            return Err(ActionError::InvalidPayload);
        }
        Ok(info.clone())
    })?;
    Ok(host)
}

#[cfg(test)]
mod tests {
    use super::*;
    use inf_codes_sync::Action;

    #[test]
    fn ping_returns_the_same_identity_as_the_snapshot() {
        let host = identity("mac").unwrap();
        let ping = |payload| Action {
            plugin: "node".into(),
            action: "ping".into(),
            payload,
        };
        assert_eq!(
            host.dispatch(ping(json!(null))).unwrap(),
            host.snapshot().plugins["node"]
        );
        assert_eq!(
            host.dispatch(ping(json!({"command": "other"}))),
            Err(ActionError::InvalidPayload)
        );
    }
}
