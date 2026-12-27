//! Group settings are replicated independently from the installation switch.
//! Only the computer owning the chat ever holds its pending provider request.
#[path = "allocation.rs"]
mod allocation;
#[cfg(test)]
#[path = "tests.rs"]
mod tests;

use crate::storage::Store;
use allocation::Grants;
pub(crate) use allocation::Wait;
use anyhow::{Result, anyhow};
use inf_codes_sync::{ActionError, Host, Network, Outcome, Snapshot, View};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    sync::{Arc, OnceLock, Weak},
    thread::available_parallelism,
};
use tokio::sync::watch;

const ID: &str = "concurrency-limit";
const MAX_LIMIT: usize = 10_000;
const MAX_REVISION: u64 = 9_007_199_254_740_991;

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Override {
    host_id: String,
    limit: usize,
}

#[derive(Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Configuration {
    global_limit: Option<usize>,
    host_overrides: Vec<Override>,
    revision: u64,
    writer: String,
}

impl Configuration {
    fn version(&self) -> (u64, &str) {
        (self.revision, &self.writer)
    }

    fn host_limit(&self, id: &str) -> Option<usize> {
        self.host_overrides
            .iter()
            .find(|row| row.host_id == id)
            .map(|row| row.limit)
    }

    fn valid(&self, view: &View) -> bool {
        self.global_limit.is_none_or(|n| n <= MAX_LIMIT)
            && self.host_overrides.len() <= 256
            && self
                .host_overrides
                .windows(2)
                .all(|pair| pair[0].host_id < pair[1].host_id)
            && self
                .host_overrides
                .iter()
                .all(|row| row.limit <= MAX_LIMIT && view.nodes.contains_key(&row.host_id))
    }

    fn edit(&mut self, update: Update, view: &View) -> Result<(), ActionError> {
        let mut next = self.clone();
        match update {
            Update::Global { global_limit } => next.global_limit = global_limit,
            Update::Host { host_id, limit } => {
                if !view.nodes.contains_key(&host_id) {
                    return Err(ActionError::InvalidPayload);
                }
                next.host_overrides.retain(|row| row.host_id != host_id);
                if let Some(limit) = limit {
                    next.host_overrides.push(Override { host_id, limit });
                }
            }
            Update::Replace {
                global_limit,
                host_overrides,
            } => {
                next.global_limit = global_limit;
                next.host_overrides = host_overrides;
            }
        }
        next.host_overrides
            .sort_by(|a, b| a.host_id.cmp(&b.host_id));
        if !next.valid(view) {
            return Err(ActionError::InvalidPayload);
        }
        if next != *self {
            if self.revision >= MAX_REVISION {
                return Err(ActionError::Failed);
            }
            next.revision += 1;
            next.writer = view.local.clone().ok_or(ActionError::Unavailable)?;
            *self = next;
        }
        Ok(())
    }
}

// Require the keys even for null. A missing limit must never clear a pause.
#[derive(Deserialize)]
#[serde(untagged, rename_all_fields = "camelCase", deny_unknown_fields)]
enum Update {
    Global {
        #[serde(deserialize_with = "Option::deserialize")]
        global_limit: Option<usize>,
    },
    Host {
        host_id: String,
        #[serde(deserialize_with = "Option::deserialize")]
        limit: Option<usize>,
    },
    Replace {
        #[serde(deserialize_with = "Option::deserialize")]
        global_limit: Option<usize>,
        host_overrides: Vec<Override>,
    },
}

#[derive(Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct State {
    #[serde(flatten)]
    config: Configuration,
    available_parallelism: usize,
    #[serde(default)]
    max_running: usize,
    #[serde(default, skip_serializing_if = "Grants::is_empty")]
    grants: Grants,
}

pub(crate) fn enabled(snapshot: &Snapshot) -> bool {
    snapshot.plugins.get("plugins").is_some_and(|catalog| {
        catalog[ID]["status"] == "enabled" && catalog[ID]["digest"].is_null()
    })
}

fn read(snapshot: &Snapshot) -> Option<State> {
    serde_json::from_value(snapshot.plugins.get(ID)?.clone()).ok()
}

pub(crate) struct Limits {
    store: Arc<Store>,
    // Holding the Host itself here would keep every plugin and the DB lease alive.
    connection: OnceLock<(Weak<Host>, watch::Receiver<View>)>,
}

impl Limits {
    pub(crate) fn connect(&self, host: &Arc<Host>, network: &Network) {
        self.connection
            .get_or_init(|| (Arc::downgrade(host), network.subscribe()));
    }

    pub(crate) fn connection(&self) -> &(Weak<Host>, watch::Receiver<View>) {
        self.connection.get().expect("connected before dispatch")
    }

    fn configuration(&self, host: &Host, update: Option<Update>) -> Outcome {
        let view = self.connection().1.borrow().clone();
        let current = host.subscribe();
        if let Some(update) = update {
            self.store.update(host, ID, |state: &mut State| {
                // Catalog updates use the same transaction lock.
                crate::plugins::enabled(host, ID)?;
                state.config.edit(update, &view)?;
                Ok(Value::Null)
            })?;
        }
        let snapshot = current.borrow();
        if !enabled(&snapshot) {
            return Err(ActionError::Unavailable);
        }
        let config = read(&snapshot).ok_or(ActionError::Unavailable)?.config;
        let hosts: Vec<_> = view
            .nodes
            .iter()
            .map(|(id, node)| {
                let source = if view.local.as_ref() == Some(id) {
                    Some(&*snapshot)
                } else {
                    node.snapshot.as_deref()
                };
                let capacity = source.and_then(allocation::capacity);
                let automatic = capacity.unwrap_or(1);
                let fixed = config.host_limit(id);
                let effective = fixed
                    .unwrap_or(automatic)
                    .min(crate::providers::MAX_RUNNING);
                let (running, queued) = allocation::counts(source);
                json!({
                    "id": id, "name": id,
                    "status": if node.online { "connected" } else { "disconnected" },
                    "availableParallelism": capacity, "automaticLimit": automatic,
                    "effectiveLimit": effective, "override": fixed,
                    "running": running, "queued": queued
                })
            })
            .collect();
        let mut result = json!(config);
        result["hosts"] = json!(hosts);
        result["coordinator"] = json!(allocation::coordinator(&view));
        result["maxRunning"] = json!(crate::providers::MAX_RUNNING);
        Ok(result)
    }

    pub(crate) async fn replicate(&self, host: &Host) {
        let mut changes = self.connection().1.clone();
        if changes.borrow().nodes.len() == 1 {
            return;
        }
        loop {
            let view = changes.borrow_and_update().clone();
            self.reconcile(host, &view);
            if changes.changed().await.is_err() {
                break;
            }
        }
    }

    fn reconcile(&self, host: &Host, view: &View) {
        let local = host.subscribe();
        let Some(mut next) = ({
            let snapshot = local.borrow();
            if !enabled(&snapshot) {
                return;
            }
            read(&snapshot)
        }) else {
            return;
        };
        let previous = next.config.clone();
        for (id, node) in &view.nodes {
            if node.online
                && view.local.as_ref() != Some(id)
                && let Some(remote) = node
                    .snapshot
                    .as_deref()
                    .filter(|s| enabled(s))
                    .and_then(read)
                && remote.config.version() > next.config.version()
                && (1..=MAX_REVISION).contains(&remote.config.revision)
                && view.nodes.contains_key(&remote.config.writer)
                && remote.config.valid(view)
            {
                next.config = remote.config;
            }
        }
        let changed = allocation::allocate(view, &mut next);
        if changed || next.config != previous {
            let _ = self.store.update(host, ID, |state: &mut State| {
                // A local edit may have won while we examined the other machines.
                if state.config == previous && enabled(&local.borrow()) {
                    *state = next;
                }
                Ok(Value::Null)
            });
        }
    }
}

pub(crate) fn install(host: &mut Host, store: Arc<Store>) -> Result<Arc<Limits>> {
    store
        .update(host, ID, |state: &mut State| {
            state.available_parallelism = available_parallelism().map_or(1, usize::from);
            state.max_running = crate::providers::MAX_RUNNING;
            Ok(Value::Null)
        })
        .map_err(|_| anyhow!("Invalid concurrency settings"))?;
    let limits = Arc::new(Limits {
        store,
        connection: OnceLock::new(),
    });
    let reader = limits.clone();
    host.register(ID, "configuration", move |host, payload| {
        crate::plugins::enabled(host, ID)?;
        if !payload.is_null() {
            return Err(ActionError::InvalidPayload);
        }
        reader.configuration(host, None)
    })?;
    let writer = limits.clone();
    host.register(ID, "update", move |host, payload| {
        crate::plugins::enabled(host, ID)?;
        let change = serde_json::from_value(payload).map_err(|_| ActionError::InvalidPayload)?;
        writer.configuration(host, Some(change))
    })?;
    Ok(limits)
}
