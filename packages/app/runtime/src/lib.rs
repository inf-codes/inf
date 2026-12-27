#[path = "../../../../plugins/chats/server.rs"]
mod chats;
mod engine;
#[path = "../../../../plugins/node/server.rs"]
mod node;
#[path = "../../../../plugins/plugins/server.rs"]
mod plugins;
#[path = "../../../../plugins/prompts/server.rs"]
mod prompts;
mod rpc;
mod storage;

use anyhow::Result;
use inf_codes_sync::{Config, Host, Network};
pub use plugins::{Bundle, Plugins};
use std::sync::Arc;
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
        let mut host = node::identity(&config.id)?;
        chats::install(&mut host, store.clone())?;
        prompts::restore(&host, &store)?;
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
