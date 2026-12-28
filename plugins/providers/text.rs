//! A local catalog for trusted, single-request text features. Model discovery
//! is explicit and scoped to the requesting plugin and provider connection.
use super::{Runtime, State, parse};
use crate::plugins;
use anyhow::Result;
use inf_codes_providers::{Kind, Provider};
use inf_codes_sync::{ActionError, Host};
use serde::Deserialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};
use tokio::{runtime::Builder, sync::Semaphore};

const PROVIDERS: [&str; 2] = ["codex", "claude-code"];

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Query {
    provider: String,
}

#[derive(Default)]
struct Connection {
    revision: u64,
    models: Option<BTreeSet<String>>,
}

#[derive(Default)]
pub(super) struct Catalog(BTreeMap<String, Connection>);

impl Catalog {
    pub(super) fn invalidate(&mut self, id: &str) {
        if PROVIDERS.contains(&id) {
            let item = self.0.entry(id.to_owned()).or_default();
            item.revision += 1;
            item.models = None;
        }
    }

    /// None means this node has not queried this connection since startup.
    /// Require Some(true) for a new selection and reject Some(false) on use.
    pub(super) fn offered(&self, id: &str, model: &str) -> Option<bool> {
        Some(self.0.get(id)?.models.as_ref()?.contains(model))
    }
}

impl State {
    pub(super) fn text_connection(&self, id: &str) -> Result<u64, ActionError> {
        let p = self.available(id)?;
        if !p.bridge
            || !matches!(
                (id, p.kind),
                ("codex", Kind::Codex) | ("claude-code", Kind::Claude)
            )
        {
            return Err(ActionError::Unavailable);
        }
        Ok(self.text_catalog.0.get(id).map_or(0, |item| item.revision))
    }

    pub(super) fn refresh_text_connections(&mut self, next: &[Provider]) {
        for id in PROVIDERS {
            if self.catalog.iter().find(|p| p.id == id) != next.iter().find(|p| p.id == id) {
                self.text_catalog.invalidate(id);
            }
        }
    }
}

impl Runtime {
    pub(super) fn register_text_models(
        self: &Arc<Self>,
        host: &mut Host,
        plugin: &'static str,
    ) -> Result<()> {
        let runtime = self.clone();
        // A slow catalog must not block switching to another provider.
        let queries = BTreeMap::from(PROVIDERS.map(|id| (id, Semaphore::new(1))));
        host.register_query(plugin, "models", move |host, payload| {
            let installation = plugins::enabled(host, plugin)?;
            let Query { provider } = parse(payload)?;
            let _slot = queries
                .get(provider.as_str())
                .ok_or(ActionError::Unavailable)?
                .try_acquire()
                .map_err(|_| ActionError::Busy)?;
            let version = runtime
                .state
                .lock()
                .expect("provider state")
                .text_connection(&provider)?;
            let worker = runtime
                .engine
                .text_worker(&provider)
                .ok_or(ActionError::Unavailable)?;
            // Host queries are synchronous. Do not hold the catalog, store or
            // provider lock across local discovery or an API request.
            let result = std::thread::Builder::new()
                .name("text-models".into())
                .spawn(move || {
                    Builder::new_current_thread()
                        .enable_all()
                        .build()
                        .ok()?
                        .block_on(worker.models())
                })
                .map_err(|_| ActionError::Busy)?
                .join()
                .ok()
                .flatten()
                .ok_or(ActionError::Unavailable)?;
            let mut state = runtime.state.lock().expect("provider state");
            if state.text_connection(&provider)? != version
                || plugins::enabled(host, plugin)? != installation
            {
                return Err(ActionError::Unavailable);
            }
            let ids = result
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|row| row["id"].as_str().map(str::to_owned))
                .collect();
            let entry = state.text_catalog.0.entry(provider).or_default();
            if entry
                .models
                .as_ref()
                .is_some_and(|old| !old.is_subset(&ids))
            {
                entry.revision += 1;
            }
            entry.models = Some(ids);
            Ok(result)
        })
    }
}
