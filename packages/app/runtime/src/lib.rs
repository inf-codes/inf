#[path = "../../../../plugins/chats/server.rs"]
mod chats;
mod engine;
#[path = "../../../../plugins/node/server.rs"]
mod node;
#[path = "../../../../plugins/plugins/server.rs"]
mod plugins;
#[path = "../../../../plugins/projects/server.rs"]
mod projects;
#[path = "../../../../plugins/providers/server.rs"]
mod providers;
mod rpc;
mod storage;
#[path = "../../../../plugins/voice/server.rs"]
mod voice;

use anyhow::Result;
use inf_codes_providers::Engine;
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
        let home = storage::home()?;
        let store = Store::open(&home, &config)?;
        Self::new(config, store, Engine::load(&home)?, Some(home), install)
    }

    pub fn in_memory(config: Config) -> Result<Self> {
        Self::in_memory_with_providers(config, Engine::empty())
    }

    pub fn in_memory_with_providers(config: Config, providers: Engine) -> Result<Self> {
        Self::new(config, Store::memory()?, providers, None, |_| Ok(()))
    }

    fn new(
        config: Config,
        store: Store,
        providers: Engine,
        voice_home: Option<std::path::PathBuf>,
        install: impl FnOnce(&mut Host) -> Result<()>,
    ) -> Result<Self> {
        let store = Arc::new(store);
        let mut host = node::identity(&config.id)?;
        projects::install(&mut host, store.clone())?;
        chats::install(&mut host, store.clone())?;
        providers::install(&mut host, store.clone(), providers)?;
        voice::install(&mut host, voice_home)?;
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
