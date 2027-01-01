//! Embedded, local-first server shared by the desktop and headless hosts.
mod chat;
mod database;
mod error;
mod plugin_storage;
pub use error::{Error, Result};
mod entities;
mod files;
mod interactions;
mod jobs;
mod lan;
mod marketplace;
mod network;
mod plugins;
mod resources;
mod schema;
mod socket;
mod transfer;
mod transport;
mod turns;
mod views;
mod voice;
mod voice_cloud;

use database::Database;
pub use inf_plugin_host::worker_main;
use plugins::Registry;
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};
pub use transport::{is_worker, serve};

struct Inner {
    db: Database,
    admission: std::sync::Mutex<()>,
    worker: PathBuf,
    plugins: Registry,
    market: marketplace::Marketplace,
    views: std::sync::RwLock<views::Views>,
    official: Arc<views::official::Feed>,
    resources: resources::Resources,
    mesh: network::Mesh,
    lan: std::sync::Mutex<Option<inf_relay::Relay>>,
    voice: voice::Voice,
    cloud_recording: std::sync::Mutex<()>,
}

/// One active owner per profile. All transports share the same state and authority.
#[derive(Clone)]
pub struct Core(Arc<Inner>);

impl Core {
    /// The embedding host supplies a trusted local catalog and a worker executable
    /// that handles --plugin-worker before starting its UI or opening a profile.
    pub fn open(profile: &Path, worker: PathBuf, catalog: &Path) -> Result<Self> {
        #[allow(deprecated, reason = "Ring is the workspace TLS backend")]
        let _ = rustls::crypto::ring::default_provider().install_default();
        let db = Database::open(profile)?;
        let (official, views, plugins) = views::official::Feed::open(profile, catalog)?;
        let core = Self(Arc::new(Inner {
            db,
            admission: std::sync::Mutex::new(()),
            worker,
            plugins,
            market: marketplace::Marketplace::new(profile),
            views: std::sync::RwLock::new(views),
            official,
            resources: resources::Resources::open(profile)?,
            mesh: network::Mesh::new(profile),
            lan: std::sync::Mutex::default(),
            voice: voice::Voice::new(profile),
            cloud_recording: std::sync::Mutex::new(()),
        }));
        core.restore_marketplace()?;
        core.restore_unified()?;
        core.0
            .views
            .read()
            .unwrap()
            .refresh_distribution(&core.0.db)?;
        core.discover_binaries(None)?;
        core.connect()?;
        core.restore_lan()?;
        core.start_jobs()?;
        core.0.official.schedule(&core);
        Ok(core)
    }

    /// Trusted local client interface. Plugin callbacks use the narrower SDK dispatcher.
    pub fn call(&self, method: &str, params: Value) -> Result<Value> {
        self.dispatch(method, params, true)
    }

    fn dispatch(&self, method: &str, params: Value, local: bool) -> Result<Value> {
        let object = params
            .as_object()
            .ok_or_else(|| Error::invalid("Expected params object"))?;
        // Catalog locations, verification keys, binary paths and code are
        // exclusively host inputs. Never accept them in release requests.
        let fields: Option<&[&str]> = match method {
            "network.rename" => Some(&["deviceId", "name"]),
            "network.names" => Some(&[]),
            "views.list" => Some(&["clientVersion"]),
            "market.list" | "market.refresh" | "binaries.discover" => Some(&[]),
            "market.enable" | "plugins.enable" | "views.enable" => Some(&["id", "enabled"]),
            "market.rollback" => Some(&["id", "version"]),
            "views.rollback" => Some(&["id", "version", "unified"]),
            "views.get" => Some(&["id", "version", "unified", "isolated", "clientVersion"]),
            "views.call" => Some(&["id", "digest", "method", "params"]),
            "views.install" => Some(&["id", "version", "digest", "unified"]),
            "market.install" => Some(&["id", "version", "revision"]),
            _ => None,
        };
        if let Some(fields) = fields
            && object.keys().any(|key| !fields.contains(&key.as_str()))
        {
            return Err(Error::invalid("Unexpected plugin parameter"));
        }
        match method {
            "network.rename" if local => self.network(method, params),
            "network.ping" | "network.list" | "network.names" | "network.call" | "network.sync"
            | "secrets.grant" | "secrets.share" | "network.create" | "network.join"
            | "network.pending" | "network.approve" | "network.cancel" | "network.revoke"
            | "network.invite" => self.network(method, params),
            "state.snapshot" => self.snapshot(),
            "voice.transcribe" => self.dictate(params),
            "voice.transcribeLocal" | "voice.models" | "voice.download" => {
                self.0.voice.call(method, params)
            }
            "binaries.discover" if local => {
                self.discover_binaries(None)?;
                self.bindings("binaries.list", params)
            }
            "binaries.list" | "binaries.bind" | "binaries.unbind" if local => {
                self.bindings(method, params)
            }
            "binaries.install" if local => self.install_binary(params),
            "market.refresh" => self.0.official.refresh(self),
            "market.list" => {
                let mut list = self.marketplace(method, params)?;
                if let Some(status) = self.0.official.status() {
                    list["official"] = status;
                }
                Ok(list)
            }
            "market.install" | "market.enable" | "market.rollback" => {
                self.marketplace(method, params)
            }
            "views.list" | "views.get" | "views.install" | "views.enable" | "views.rollback"
            | "views.call" => self.views(method, params),
            "jobs.transfer" => self.transfer(params),
            "jobs.list" | "jobs.next" | "jobs.pause" | "jobs.run" | "jobs.enqueue"
            | "jobs.cancel" => self.jobs(method, params, None),
            "events.list" => {
                let after = params["after"]
                    .as_i64()
                    .ok_or_else(|| Error::invalid("Missing cursor"))?;
                self.0.official.schedule(self);
                self.0
                    .views
                    .read()
                    .unwrap()
                    .refresh_distribution(&self.0.db)?;
                Ok(Value::Array(self.0.db.events(after)?))
            }
            "plugins.enable" => {
                let result = self.enable_plugin(&params)?;
                if local && params["enabled"] == true {
                    self.discover_binaries(params["id"].as_str())?;
                }
                Ok(result)
            }
            "plugins.list" => Ok(json!(self.plugin_info(&*self.0.db.read()?)?)),
            "secrets.list" | "secrets.set" | "secrets.status" | "secrets.remove" if local => {
                self.0.resources.manage(method, params)
            }
            "plugin.call" => self.invoke(serde_json::from_value(params)?, &[]),
            "turns.cancel" => self.cancel(&params),
            "turns.respond" => self.respond(&params),
            _ => Err(Error::new("method_not_found", "Unknown Core method")),
        }
    }
}
