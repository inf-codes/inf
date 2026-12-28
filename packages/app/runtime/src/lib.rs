#[path = "../../../../plugins/automations/server.rs"]
mod automations;
#[path = "../../../../plugins/browser/server.rs"]
mod browser;
#[path = "../../../../plugins/chats/server.rs"]
mod chats;
#[path = "../../../../plugins/computer-use/server.rs"]
mod computer_use;
#[path = "../../../../plugins/concurrency-limit/server.rs"]
mod concurrency_limit;
#[path = "../../../../plugins/devices/server.rs"]
pub mod devices;
mod engine;
#[path = "../../../../plugins/inline-vis/server.rs"]
mod inline_vis;
#[path = "../../../../plugins/memory/server.rs"]
mod memory;
#[path = "../../../../plugins/node/server.rs"]
mod node;
#[path = "../../../../plugins/plugins/server.rs"]
mod plugins;
#[path = "../../../../plugins/projects/server.rs"]
mod projects;
#[path = "../../../../plugins/providers/server.rs"]
mod providers;
#[path = "../../../../plugins/push-notifications/server.rs"]
mod push_notifications;
mod rpc;
#[path = "../../../../plugins/secrets/server.rs"]
mod secrets;
#[path = "../../../../plugins/settings/server.rs"]
mod settings;
mod storage;
#[path = "../../../../plugins/storage/server.rs"]
mod storage_usage;
#[path = "../../../../plugins/terminal/server.rs"]
mod terminal;
#[path = "../../../../plugins/voice/server.rs"]
mod voice;

use anyhow::Result;
use inf_codes_providers::Engine;
use inf_codes_sync::{Config, Host, Network};
pub use plugins::{Bundle, LocalPlugin, Plugins};
use std::sync::Arc;
use storage::Store;
pub use storage_usage::StorageFolder;

pub struct Server {
    pub network: Arc<Network>,
    pub host: Arc<Host>,
    pub plugins: Plugins,
    pub storage: StorageFolder,
    _computer_use: computer_use::Shutdown,
    automations: automations::Scheduler,
    limits: Arc<concurrency_limit::Limits>,
    themes: settings::Themes,
    notifications: Arc<push_notifications::Hub>,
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
        let browser_dir = voice_home.as_ref().map(|home| {
            home.join("groups")
                .join(&config.group)
                .join(&config.id)
                .join("browser")
        });
        browser::install(&mut host, browser_dir)?;
        devices::register(&mut host, store.clone(), &config)?;
        terminal::install(&mut host, store.clone())?;
        projects::install(&mut host, store.clone())?;
        chats::install(&mut host, store.clone())?;
        inline_vis::install(&mut host, store.clone(), providers.workspace())?;
        secrets::install(&mut host, store.clone(), providers.workspace())?;
        memory::install(&mut host, store.clone())?;
        storage_usage::install(&mut host, store.clone())?;
        let limits = concurrency_limit::install(&mut host, store.clone())?;
        let themes = settings::install(&mut host, store.clone(), &config)?;
        let runtime = providers::install(&mut host, store.clone(), providers, limits.clone())?;
        automations::install(&mut host, store.clone())?;
        let computer_use = computer_use::Shutdown(runtime.computer_use.clone());
        let automations = automations::Scheduler::new(store.clone(), runtime);
        voice::install(&mut host, voice_home)?;
        let plugins = Plugins::new(store.clone(), &config.id);
        plugins.register(&mut host)?;
        let notifications = push_notifications::install(&mut host, store.clone(), &config)?;
        install(&mut host)?;
        let host = Arc::new(host);
        let storage = StorageFolder::new(host.clone(), store.clone());
        let mut network = Network::server(host.clone(), config.clone())?;
        devices::install(&mut network, host.clone(), config, store)?;
        notifications.local(&mut network, &host)?;
        let network = Arc::new(network);
        limits.connect(&host, &network);
        Ok(Self {
            _computer_use: computer_use,
            automations,
            themes,
            notifications,
            limits,
            host,
            network,
            plugins,
            storage,
        })
    }

    pub async fn replicate(&self) {
        tokio::join!(
            self.automations.run(&self.host),
            self.themes.replicate(&self.network, &self.host),
            self.plugins.replicate(&self.network, &self.host),
            self.limits.replicate(&self.host),
            self.notifications.run(&self.host)
        );
    }
}
