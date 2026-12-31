//! Embedded, local-first server shared by the desktop and headless hosts.
mod database;
mod error;
mod plugin_storage;
pub use error::{Error, Result};
mod entities;
mod plugins;
mod socket;
mod transport;
mod turns;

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
    worker: PathBuf,
    plugins: Registry,
}

/// One active owner per profile. All transports share the same state and authority.
#[derive(Clone)]
pub struct Core(Arc<Inner>);

impl Core {
    /// The embedding host supplies a trusted local catalog and a worker executable
    /// that handles --plugin-worker before starting its UI or opening a profile.
    pub fn open(profile: &Path, worker: PathBuf, catalog: &Path) -> Result<Self> {
        let db = Database::open(profile)?;
        let plugins = plugins::load(profile, catalog)?;
        Ok(Self(Arc::new(Inner {
            db,
            worker,
            plugins,
        })))
    }

    /// Trusted local client interface. Plugin callbacks use the narrower SDK dispatcher.
    pub fn call(&self, method: &str, params: Value) -> Result<Value> {
        if !params.is_object() {
            return Err(Error::invalid("Expected params object"));
        }
        match method {
            "state.snapshot" => self.snapshot(),
            "events.list" => Ok(Value::Array(
                self.0.db.events(
                    params["after"]
                        .as_i64()
                        .ok_or_else(|| Error::invalid("Missing cursor"))?,
                )?,
            )),
            "plugins.list" => Ok(json!(self.plugin_info())),
            "plugin.call" => self.invoke(serde_json::from_value(params)?, &[], None),
            "turns.cancel" => self.cancel(&params),
            "turns.respond" => self.respond(&params),
            _ => Err(Error::new("method_not_found", "Unknown Core method")),
        }
    }
}
