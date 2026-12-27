use super::{Configuration, ID, Limits, State, enabled, read};
use crate::providers::MAX_RUNNING;
use inf_codes_sync::{Host, Snapshot, View};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

// The first *configured* server owns the group semaphore. Electing from the
// online subset would give two disconnected machines the same free slot.
pub(super) fn coordinator(view: &View) -> Option<&str> {
    view.nodes.keys().next().map(String::as_str)
}

pub(super) fn capacity(snapshot: &Snapshot) -> Option<usize> {
    let value = snapshot.plugins.get(ID)?["availableParallelism"].as_u64()?;
    usize::try_from(value).ok().filter(|n| *n > 0)
}

fn turns(snapshot: &Snapshot) -> impl Iterator<Item = &Value> {
    snapshot
        .plugins
        .get("providers")
        .and_then(|providers| providers["turns"].as_object())
        .into_iter()
        .flat_map(|turns| turns.values())
}

fn active(turn: &Value) -> bool {
    matches!(
        turn["status"].as_str(),
        Some("running" | "waiting" | "cancelling")
    )
}

pub(super) fn counts(snapshot: Option<&Snapshot>) -> (usize, usize) {
    let mut running = 0;
    let mut queued = 0;
    for turn in snapshot.into_iter().flat_map(turns) {
        if active(turn) && turn["forkOf"].is_null() {
            running += 1;
        } else if turn["status"] == "queued" {
            queued += 1;
        }
    }
    (running, queued)
}

#[derive(Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
pub(super) struct Grant {
    revision: u64,
    writer: String,
    turns: BTreeSet<String>,
}

impl Grant {
    fn current(&self, config: &Configuration) -> bool {
        (self.revision, self.writer.as_str()) == config.version()
    }
}

pub(super) type Grants = BTreeMap<String, Grant>;

// The reservation is published (and committed to SQLite) before the owner can
// start. Keep it through a disconnect and through the queued -> running round
// trip. A snapshot from that owner is the only acknowledgement of completion.
pub(super) fn allocate(view: &View, state: &mut State) -> bool {
    if view.nodes.len() < 2 || coordinator(view) != view.local.as_deref() {
        return false;
    }
    let config = &state.config;
    let Some(limit) = config.global_limit else {
        return !std::mem::take(&mut state.grants).is_empty();
    };
    let mut next = Grants::new();
    let mut candidates = Vec::new();
    for (id, node) in &view.nodes {
        let previous = state.grants.get(id);
        let Some(snapshot) = node.snapshot.as_deref().filter(|_| node.online) else {
            if let Some(grant) = previous {
                next.insert(id.clone(), grant.clone());
            }
            continue;
        };
        let synced = enabled(snapshot) && read(snapshot).is_some_and(|s| s.config == *config);
        let mut occupied = BTreeSet::new();
        let mut waiting = Vec::new();
        let mut forks = 0;
        for turn in turns(snapshot) {
            let Some(turn_id) = turn["id"].as_str() else {
                continue;
            };
            if active(turn) {
                if turn["forkOf"].is_null() {
                    occupied.insert(turn_id.to_owned());
                } else {
                    forks += 1;
                }
            } else if turn["status"] == "queued" {
                if previous.is_some_and(|old| {
                    (!synced || old.current(config)) && old.turns.contains(turn_id)
                }) {
                    occupied.insert(turn_id.to_owned());
                } else if synced {
                    let queue = &turn["queue"];
                    if let (Some(position), Some(since)) =
                        (queue["position"].as_u64(), queue["since"].as_u64())
                    {
                        waiting.push((position, since, turn_id));
                    }
                }
            }
        }
        let local_limit = config
            .host_limit(id)
            .unwrap_or_else(|| capacity(snapshot).unwrap_or(1))
            .min(MAX_RUNNING.saturating_sub(forks));
        waiting.sort_unstable();
        // A clock adjustment must never grant the second local request a
        // slot that can only be used by the head of the FIFO.
        let mut oldest = 0;
        for (position, since, turn) in waiting
            .into_iter()
            .take(local_limit.saturating_sub(occupied.len()))
        {
            oldest = oldest.max(since);
            candidates.push((oldest, id, position, turn));
        }
        if !occupied.is_empty() {
            let mut grant = Grant {
                turns: occupied,
                ..Grant::default()
            };
            if synced {
                grant.revision = config.revision;
                grant.writer.clone_from(&config.writer);
            }
            next.insert(id.clone(), grant);
        }
    }
    let used = next.values().map(|grant| grant.turns.len()).sum();
    candidates.sort_unstable();
    for (_, id, _, turn) in candidates.into_iter().take(limit.saturating_sub(used)) {
        let grant = next.entry(id.clone()).or_insert_with(|| Grant {
            revision: config.revision,
            writer: config.writer.clone(),
            ..Grant::default()
        });
        grant.turns.insert(turn.to_owned());
    }
    if next == state.grants {
        return false;
    }
    state.grants = next;
    true
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "scope", rename_all = "camelCase")]
pub(crate) enum Wait {
    Host { limit: usize },
    Global { limit: usize },
    Coordinator { node: String },
}

impl Limits {
    pub(crate) fn wait(
        &self,
        host: &Host,
        running: usize,
        forks: usize,
        turn: &str,
    ) -> Option<Wait> {
        let ceiling = MAX_RUNNING.saturating_sub(forks);
        if running >= ceiling {
            return Some(Wait::Host { limit: ceiling });
        }
        let local = host.subscribe();
        let snapshot = local.borrow();
        if !enabled(&snapshot) {
            return None;
        }
        let state = read(&snapshot)?;
        let view = self.connection().1.borrow();
        let id = view.local.as_deref()?;
        let config = &state.config;
        if config.global_limit == Some(0) {
            return Some(Wait::Global { limit: 0 });
        }
        let limit = config
            .host_limit(id)
            .unwrap_or(state.available_parallelism)
            .min(ceiling);
        if running >= limit {
            return Some(Wait::Host { limit });
        }
        let limit = config.global_limit?;
        if view.nodes.len() == 1 {
            return (running >= limit).then_some(Wait::Global { limit });
        }
        let leader = coordinator(&view)?;
        let owner = if leader == id {
            state
        } else {
            let node = &view.nodes[leader];
            let Some(owner) = node
                .snapshot
                .as_deref()
                .filter(|s| node.online && enabled(s))
                .and_then(read)
            else {
                return Some(Wait::Coordinator {
                    node: leader.to_owned(),
                });
            };
            if owner.config != *config {
                return Some(Wait::Global { limit });
            }
            owner
        };
        (!owner
            .grants
            .get(id)
            .is_some_and(|grant| grant.current(&owner.config) && grant.turns.contains(turn)))
        .then_some(Wait::Global { limit })
    }
}
