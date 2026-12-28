//! Only the named palettes travel with group snapshots. A client's selection
//! and its in-progress edits never enter the database or the relay.
#[path = "agent.rs"]
pub(crate) mod agent;
#[cfg(test)]
#[path = "tests.rs"]
mod tests;
use crate::storage::Store;
use anyhow::{Result, anyhow};
use inf_codes_sync::{ActionError, Config, Host, Network, View};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    sync::{Arc, LazyLock},
};

const ID: &str = "settings";
const MAX_REVISION: u64 = 9_007_199_254_740_991;
const ROLES: [&str; 11] = [
    "frame",
    "background",
    "canvas",
    "sidebar",
    "card",
    "popover",
    "foreground",
    "secondary",
    "primary",
    "selection",
    "border",
];
const OPTIONAL_ROLES: [&str; 3] = ["control", "separator", "focus"];

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Theme {
    name: String,
    colors: BTreeMap<String, String>,
}

impl Theme {
    fn valid(&self) -> bool {
        static NAME: LazyLock<regex::Regex> =
            LazyLock::new(|| regex::Regex::new(r"^[\p{L}\p{M}\p{N} ._()-]{1,48}$").unwrap());
        self.name.trim() == self.name
            && NAME.is_match(&self.name)
            && ROLES.iter().all(|role| self.colors.contains_key(*role))
            && self.colors.iter().all(|(role, color)| {
                (ROLES.contains(&role.as_str()) || OPTIONAL_ROLES.contains(&role.as_str()))
                    && color.len() == 7
                    && color.starts_with('#')
                    && color.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
            })
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    revision: u64,
    writer: String,
    // A missing field in an older snapshot must never be treated as a deletion.
    #[serde(deserialize_with = "Option::deserialize")]
    theme: Option<Theme>,
}

impl Entry {
    // IDs are never reused. Deletion wins even against a longer offline edit
    // history. Concurrent edits tie-break on the authenticated server ID.
    fn version(&self) -> (bool, u64, &str) {
        (self.theme.is_none(), self.revision, &self.writer)
    }

    fn valid(&self, id: &str) -> bool {
        id.len() == 32
            && id
                .bytes()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
            && (1..=MAX_REVISION).contains(&self.revision)
            && self.theme.as_ref().is_none_or(Theme::valid)
    }
}

#[derive(Default, Deserialize, Serialize)]
struct Library {
    scope: String,
    themes: BTreeMap<String, Entry>,
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "lowercase", deny_unknown_fields)]
enum Change {
    Create {
        scope: String,
        theme: Theme,
    },
    Edit {
        scope: String,
        id: String,
        revision: u64,
        writer: String,
        theme: Theme,
    },
    Delete {
        scope: String,
        id: String,
        revision: u64,
        writer: String,
    },
}

impl Library {
    fn change(&mut self, change: Change, node: &str) -> Result<Value, ActionError> {
        let (scope, id, revision, writer, theme) = match change {
            Change::Create { scope, theme } => {
                let mut bytes = [0; 16];
                getrandom::fill(&mut bytes).map_err(|_| ActionError::Failed)?;
                (scope, hex::encode(bytes), 0, String::new(), Some(theme))
            }
            Change::Edit {
                scope,
                id,
                revision,
                writer,
                theme,
            } => {
                if revision == 0 {
                    return Err(ActionError::InvalidPayload);
                }
                (scope, id, revision, writer, Some(theme))
            }
            Change::Delete {
                scope,
                id,
                revision,
                writer,
            } => {
                if revision == 0 {
                    return Err(ActionError::InvalidPayload);
                }
                (scope, id, revision, writer, None)
            }
        };
        if scope != self.scope || revision >= MAX_REVISION {
            return Err(ActionError::InvalidPayload);
        }
        let current = self.themes.get(&id).map(Entry::version).unwrap_or_default();
        if current != (false, revision, &writer) {
            return Err(ActionError::Unavailable);
        }
        let entry = Entry {
            theme,
            revision: revision + 1,
            writer: node.to_owned(),
        };
        if !entry.valid(&id) {
            return Err(ActionError::InvalidPayload);
        }
        if let Some(theme) = &entry.theme
            && self.themes.iter().any(|(other, value)| {
                other != &id
                    && value
                        .theme
                        .as_ref()
                        .is_some_and(|v| v.name.to_lowercase() == theme.name.to_lowercase())
            })
        {
            return Err(ActionError::Busy);
        }
        let result = json!({"id": id, "entry": entry});
        self.themes.insert(id, entry);
        Ok(result)
    }

    fn merge(&mut self, view: &View) {
        for (node_id, node) in &view.nodes {
            if !node.online || view.local.as_ref() == Some(node_id) {
                continue;
            }
            let Some(remote) = node.snapshot.as_ref().and_then(|s| s.plugins.get(ID)) else {
                continue;
            };
            if remote["scope"] != self.scope {
                continue;
            }
            let Some(themes) = remote["themes"].as_object() else {
                continue;
            };
            for (id, value) in themes {
                let Ok(entry) = serde_json::from_value::<Entry>(value.clone()) else {
                    continue;
                };
                if entry.valid(id)
                    && view.nodes.contains_key(&entry.writer)
                    && self
                        .themes
                        .get(id)
                        .is_none_or(|old| entry.version() > old.version())
                {
                    self.themes.insert(id.clone(), entry);
                }
            }
        }
    }
}

pub(crate) struct Themes(Arc<Store>);

impl Themes {
    pub(crate) async fn replicate(&self, network: &Network, host: &Host) {
        let mut changes = network.subscribe();
        let mut previous = BTreeMap::new();
        loop {
            let view = changes.borrow_and_update().clone();
            // Chat updates and our own publications do not need a DB transaction.
            let sources: BTreeMap<_, _> = view
                .nodes
                .iter()
                .filter(|(id, node)| node.online && view.local.as_ref() != Some(id))
                .filter_map(|(id, node)| {
                    Some((id.clone(), node.snapshot.as_ref()?.plugins.get(ID)?.clone()))
                })
                .collect();
            if sources != previous {
                // Merge against the latest committed version under the store lock.
                // Host skips publication and commit when the value is unchanged.
                if sources.is_empty()
                    || self
                        .0
                        .update(host, ID, |state: &mut Library| {
                            crate::plugins::enabled(host, ID)?;
                            state.merge(&view);
                            Ok(Value::Null)
                        })
                        .is_ok()
                {
                    previous = sources;
                }
            }
            if changes.changed().await.is_err() {
                break;
            }
        }
    }
}

pub(crate) fn install(host: &mut Host, store: Arc<Store>, config: &Config) -> Result<Themes> {
    let scope = hex::encode(Sha256::digest(format!("themes:{}", config.group)));
    store
        .update(host, ID, |data: &mut Value| {
            let mut state = Library::default();
            if data["scope"] == scope
                && let Some(entries) = data["themes"].as_object()
            {
                for (id, value) in entries {
                    if let Ok(entry) = serde_json::from_value::<Entry>(value.clone())
                        && entry.valid(id)
                    {
                        state.themes.insert(id.clone(), entry);
                    }
                }
            }
            state.scope = scope;
            *data = json!(state);
            Ok(Value::Null)
        })
        .map_err(|_| anyhow!("Invalid theme storage"))?;

    let node = config.id.clone();
    let writer = store.clone();
    host.register(ID, "theme", move |host, payload| {
        let change = serde_json::from_value(payload).map_err(|_| ActionError::InvalidPayload)?;
        writer.update(host, ID, |state: &mut Library| {
            crate::plugins::enabled(host, ID)?;
            state.change(change, &node)
        })
    })?;
    Ok(Themes(store))
}
