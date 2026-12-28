use crate::{engine, storage::Store};
use anyhow::{Result, anyhow, ensure};
use inf_codes_sync::{Action, ActionError, Host, Network, Outcome};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, sync::Arc};
#[path = "community.rs"]
mod community;
#[path = "local.rs"]
mod local;
#[path = "marketplace.rs"]
mod marketplace;
pub use community::CommunityCatalog;
pub use local::LocalPlugin;
use marketplace::{Listing, OFFICIAL};

const API: u32 = 1;
const MAX_BUNDLE: usize = 512 * 1024;
const MAX_REVISION: u64 = 9_007_199_254_740_991;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SettingsPage {
    id: String,
    title: BTreeMap<String, String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Manifest {
    pub api: u32,
    pub id: String,
    pub title: String,
    pub version: String,
    pub slot: Option<String>,
    #[serde(default)]
    pub methods: Vec<String>,
    #[serde(default)]
    pub calls: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub settings: Vec<SettingsPage>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Bundle {
    pub manifest: Manifest,
    pub app: Option<String>,
    pub server: Option<String>,
}

impl Manifest {
    fn validate(&self, app: bool, server: bool) -> Result<()> {
        ensure!(
            self.api == API && valid_id(&self.id),
            "Invalid plugin ID or API"
        );
        ensure!(!OFFICIAL.contains_key(&self.id), "Reserved plugin ID");
        ensure!(
            !self.title.trim().is_empty()
                && self.title.len() <= 120
                && !self.version.is_empty()
                && self.version.len() <= 48,
            "Invalid metadata"
        );
        ensure!(app || server, "Empty plugin");
        ensure!(
            app == (self.slot.is_some() || !self.settings.is_empty())
                && self.slot.as_deref().is_none_or(valid_slot),
            "Invalid UI slot"
        );
        let mut pages = std::collections::BTreeSet::new();
        ensure!(
            self.settings.len() <= 12
                && self.settings.iter().all(|page| valid_id(&page.id)
                    && pages.insert(&page.id)
                    && page.title.len() == 2
                    && ["ru", "en"]
                        .iter()
                        .all(
                            |name| page.title.get(*name).is_some_and(|s| !s.trim().is_empty()
                                && s.len() <= 120
                                && !s.chars().any(char::is_control))
                        )),
            "Invalid settings pages"
        );
        ensure!(server != self.methods.is_empty(), "Invalid server entry");
        ensure!(
            self.methods.iter().all(|method| valid_id(method)),
            "Invalid method"
        );
        for call in &self.calls {
            let (id, method) = call
                .split_once('.')
                .ok_or_else(|| anyhow!("Expected plugin.action"))?;
            ensure!(allowed_call(id, method), "Invalid call permission");
        }
        Ok(())
    }
}

impl Bundle {
    fn validate(&self) -> Result<(String, String)> {
        self.manifest
            .validate(self.app.is_some(), self.server.is_some())?;
        let text = serde_json::to_string(self)?;
        ensure!(text.len() <= MAX_BUNDLE, "Plugin too large");
        Ok((hex::encode(Sha256::digest(text.as_bytes())), text))
    }
}

// A marketplace plugin cannot administer another plugin, run a model on
// the user's account or authorize an agent's tools on the user's behalf.
pub(crate) fn allowed_call(id: &str, method: &str) -> bool {
    valid_id(id)
        && valid_id(method)
        && match id {
            "browser" | "inline-vis" => false,
            "computer-use" | "concurrency-limit" | "settings" => false,
            "plugins" | "voice" | "projects" | "terminal" | "memory" => false,
            "secrets" | "devices" | "storage" => false,
            "providers" => method == "list",
            "push-notifications" => method == "send",
            "ask-user-question"
            | "automations"
            | "inf-control"
            | "worktrees"
            | "chat-title-generation"
            | "composer-predictions" => false,
            "chats" => matches!(method, "list" | "create" | "rename" | "messages" | "send"),
            "node" => method != "view",
            _ => true,
        }
}

// Native handlers remain registered while an optional built-in is disabled.
// Check the local catalog on every invocation, including calls from other plugins.
pub(crate) fn enabled(host: &Host, id: &str) -> Result<(u64, String), ActionError> {
    let state = host.subscribe();
    let snapshot = state.borrow();
    let entry = snapshot
        .plugins
        .get("plugins")
        .and_then(|catalog| catalog.get(id))
        .ok_or(ActionError::Unavailable)?;
    if entry["status"] != "enabled" || !entry["digest"].is_null() {
        return Err(ActionError::Unavailable);
    }
    Ok((
        entry["revision"].as_u64().ok_or(ActionError::Unavailable)?,
        entry["writer"]
            .as_str()
            .ok_or(ActionError::Unavailable)?
            .to_owned(),
    ))
}

fn valid_slot(slot: &str) -> bool {
    match slot.split_once('.') {
        Some((owner, name)) => valid_id(owner) && valid_id(name),
        None => valid_id(slot),
    }
}

fn valid_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id.as_bytes()[0].is_ascii_lowercase()
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Available,
    Enabled,
    Disabled,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    manifest: Manifest,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    listing: Option<Listing>,
    digest: Option<String>,
    status: Status,
    required: bool,
    revision: u64,
    writer: String,
}

impl Entry {
    fn advance(&mut self, writer: &str) -> Result<(), ActionError> {
        if self.revision >= MAX_REVISION {
            return Err(ActionError::Failed);
        }
        self.revision += 1;
        self.writer = writer.to_owned();
        Ok(())
    }

    fn newer_than(&self, other: Option<&Self>) -> bool {
        other.is_none_or(|old| (self.revision, &self.writer) > (old.revision, &old.writer))
    }
}

#[derive(Serialize, Deserialize)]
#[serde(transparent)]
struct Catalog(BTreeMap<String, Entry>);

enum Activation<'a> {
    Keep,
    Install { expected: Option<&'a Entry> },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Import {
    bundle: Bundle,
    listing: Listing,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Selection {
    id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Fetch {
    id: String,
    digest: String,
}

#[derive(Clone)]
pub struct Plugins {
    store: Arc<Store>,
    writer: String,
}

impl Plugins {
    #[cfg(all(test, unix))]
    pub(crate) fn storage_lease(&self) -> std::sync::Weak<Store> {
        Arc::downgrade(&self.store)
    }

    pub fn new(store: Arc<Store>, writer: &str) -> Self {
        Self {
            store,
            writer: writer.into(),
        }
    }

    pub fn register(&self, host: &mut Host) -> Result<()> {
        let mut catalog: Catalog = self.store.get("plugins")?;
        // Built-in identities and required status always come from this binary.
        catalog
            .0
            .retain(|id, entry| entry.digest.is_some() || OFFICIAL.contains_key(id));
        for (id, mut entry) in Catalog::default().0 {
            if !entry.required
                && let Some(previous) = catalog.0.get(&id)
                && previous.digest.is_none()
                && !previous.required
            {
                entry.status = match previous.status {
                    Status::Available if previous.revision == 0 => entry.status,
                    Status::Available => Status::Disabled,
                    other => other,
                };
                entry.revision = previous.revision;
                entry.writer.clone_from(&previous.writer);
            }
            catalog.0.insert(id, entry);
        }
        self.store
            .update(host, "plugins", |value: &mut Catalog| {
                *value = catalog;
                Ok(Value::Null)
            })
            .map_err(|_| anyhow!("Invalid plugin state"))?;

        host.register("plugins", "list", |host, payload| {
            if !payload.is_null() {
                return Err(ActionError::InvalidPayload);
            }
            host.snapshot()
                .plugins
                .remove("plugins")
                .ok_or(ActionError::Failed)
        })?;
        for method in ["install", "enable", "disable", "uninstall"] {
            let plugins = self.clone();
            host.register("plugins", method, move |host, payload| {
                let input: Selection =
                    serde_json::from_value(payload).map_err(|_| ActionError::InvalidPayload)?;
                plugins.change(host, &input.id, method)
            })?;
        }
        let store = self.store.clone();
        host.register("plugins", "bundle", move |_, payload| {
            let fetch: Fetch =
                serde_json::from_value(payload).map_err(|_| ActionError::InvalidPayload)?;
            let catalog: Catalog = store.get("plugins").map_err(|_| ActionError::Failed)?;
            let entry = catalog.0.get(&fetch.id).ok_or(ActionError::Unavailable)?;
            if entry.digest.as_ref() != Some(&fetch.digest) {
                return Err(ActionError::Unavailable);
            }
            let content = store
                .bundle(&fetch.digest)
                .map_err(|_| ActionError::Failed)?
                .ok_or(ActionError::Unavailable)?;
            Ok(Value::String(content))
        })?;
        let plugins = self.clone();
        host.extensions(move |host, action| plugins.invoke(host, action))
    }

    fn change(&self, host: &Host, id: &str, method: &str) -> Outcome {
        self.store.update(host, "plugins", |catalog: &mut Catalog| {
            let entry = catalog.0.get_mut(id).ok_or(ActionError::Unavailable)?;
            if entry.required {
                return Err(ActionError::Protected);
            }
            if entry.digest.is_none() && method == "uninstall" {
                return Err(ActionError::Protected);
            }
            let next = match method {
                "install" => Status::Enabled,
                "uninstall" => Status::Available,
                "enable" if entry.status != Status::Available => Status::Enabled,
                "disable" if entry.status != Status::Available => Status::Disabled,
                _ => return Err(ActionError::Unavailable),
            };
            if entry.status != next {
                entry.advance(&self.writer)?;
                entry.status = next;
            }
            Ok(json!(entry))
        })
    }

    /// Only the authenticated local RPC and the desktop installer can add code.
    /// Paired devices may install or disable entries from that approved catalog.
    pub fn add(&self, host: &Host, bundle: Bundle) -> Outcome {
        self.publish(host, bundle, None, Activation::Keep)
    }

    pub(crate) fn import(&self, host: &Host, import: Import) -> Outcome {
        if !import.listing.valid_external() {
            return Err(ActionError::InvalidPayload);
        }
        self.publish(host, import.bundle, Some(import.listing), Activation::Keep)
    }

    fn publish(
        &self,
        host: &Host,
        bundle: Bundle,
        listing: Option<Listing>,
        activation: Activation<'_>,
    ) -> Outcome {
        let (digest, content) = bundle.validate().map_err(|_| ActionError::InvalidPayload)?;
        self.store
            .update_with_tx(host, "plugins", |catalog: &mut Catalog, tx| {
                let id = bundle.manifest.id.clone();
                // A concurrent install or disable must not be overwritten while
                // the user reviews a folder or while its code is being built.
                if let Activation::Install { expected } = activation
                    && catalog.0.get(&id) != expected
                {
                    return Err(ActionError::Unavailable);
                }
                let entry = catalog.0.entry(id).or_insert_with(|| Entry {
                    manifest: bundle.manifest.clone(),
                    listing: listing.clone(),
                    digest: None,
                    status: Status::Available,
                    required: false,
                    writer: String::new(),
                    revision: 0,
                });
                if entry.listing.as_ref().map(Listing::origin)
                    != listing.as_ref().map(Listing::origin)
                {
                    return Err(ActionError::Forbidden);
                }
                let changed = entry.digest.as_ref() != Some(&digest) || entry.listing != listing;
                let install = matches!(activation, Activation::Install { .. });
                if changed || (install && entry.status != Status::Enabled) {
                    entry.advance(&self.writer)?;
                }
                if changed {
                    Store::stage_bundle(tx, &digest, &content)?;
                    entry.digest = Some(digest);
                    entry.manifest = bundle.manifest;
                    entry.listing = listing;
                }
                if install {
                    entry.status = Status::Enabled;
                }
                Ok(json!(entry))
            })
    }

    fn invoke(&self, host: &Host, action: Action) -> Outcome {
        let catalog: Catalog = self.store.get("plugins").map_err(|_| ActionError::Failed)?;
        let entry = catalog
            .0
            .get(&action.plugin)
            .ok_or(ActionError::Unavailable)?;
        if entry.status != Status::Enabled || !entry.manifest.methods.contains(&action.action) {
            return Err(ActionError::Unavailable);
        }
        let digest = entry.digest.as_deref().ok_or(ActionError::Unavailable)?;
        let text = self
            .store
            .bundle(digest)
            .map_err(|_| ActionError::Failed)?
            .ok_or(ActionError::Unavailable)?;
        let bundle: Bundle = serde_json::from_str(&text).map_err(|_| ActionError::Failed)?;
        engine::invoke(host, &bundle, action)
    }

    // Only the install record is replicated. Ordinary chat state remains node-local.
    pub async fn replicate(&self, network: &Network, host: &Host) {
        let mut changes = network.subscribe();
        loop {
            let view = changes.borrow_and_update().clone();
            for (id, node) in &view.nodes {
                if !node.online || id == &self.writer {
                    continue;
                }
                let Some(raw) = node
                    .snapshot
                    .as_ref()
                    .and_then(|s| s.plugins.get("plugins"))
                else {
                    continue;
                };
                let Ok(incoming) = serde_json::from_value::<Catalog>(raw.clone()) else {
                    continue;
                };
                let Ok(local) = self.store.get::<Catalog>("plugins") else {
                    continue;
                };
                for (name, entry) in incoming.0 {
                    if entry.newer_than(local.0.get(&name)) {
                        let _ = self.accept(network, host, id, name, entry).await;
                    }
                }
            }
            if changes.changed().await.is_err() {
                break;
            }
        }
    }

    async fn accept(
        &self,
        network: &Network,
        host: &Host,
        source: &str,
        id: String,
        mut entry: Entry,
    ) -> Result<()> {
        ensure!(
            entry.manifest.id == id
                && !entry.required
                && entry.revision > 0
                && entry.revision <= MAX_REVISION
                && valid_id(&entry.writer),
            "Invalid plugin change"
        );
        let mut package = None;
        if let Some(builtin) = OFFICIAL.get(&id) {
            ensure!(
                !builtin.required && entry.digest.is_none(),
                "Protected plugin"
            );
            entry.manifest.clone_from(&builtin.manifest);
            entry.listing.clone_from(&builtin.listing);
            if entry.status == Status::Available {
                entry.status = Status::Disabled;
            }
        } else {
            ensure!(
                entry.listing.as_ref().is_none_or(Listing::valid_external),
                "Invalid marketplace listing"
            );
            let digest = entry
                .digest
                .as_deref()
                .ok_or_else(|| anyhow!("Missing package digest"))?;
            let bundle: Bundle = if let Some(text) = self.store.bundle(digest)? {
                serde_json::from_str(&text)?
            } else {
                let value = network
                    .dispatch(
                        source,
                        Action {
                            plugin: "plugins".into(),
                            action: "bundle".into(),
                            payload: json!({"id": id, "digest":digest}),
                        },
                    )
                    .await
                    .map_err(|_| anyhow!("Bundle unavailable"))?;
                serde_json::from_str(
                    value
                        .as_str()
                        .ok_or_else(|| anyhow!("Invalid bundle response"))?,
                )?
            };
            let (actual, content) = bundle.validate()?;
            ensure!(
                digest == actual && bundle.manifest == entry.manifest,
                "Inconsistent plugin package"
            );
            package = Some((digest.to_owned(), content));
        }
        self.store
            .update_with_tx(host, "plugins", |catalog: &mut Catalog, tx| {
                if entry.newer_than(catalog.0.get(&id)) {
                    if let Some(previous) = catalog.0.get(&id)
                        && previous.listing.as_ref().map(Listing::origin)
                            != entry.listing.as_ref().map(Listing::origin)
                    {
                        return Err(ActionError::Forbidden);
                    }
                    if let Some((digest, content)) = package {
                        Store::stage_bundle(tx, &digest, &content)?;
                    }
                    catalog.0.insert(id, entry);
                }
                Ok(Value::Null)
            })
            .map_err(|_| anyhow!("Cannot persist plugin state"))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_builtins_use_their_own_defaults_on_upgrade_and_keep_independent_choices() {
        let store = Arc::new(Store::memory().unwrap());
        let mut host = Host::default();
        store
            .update(&host, "plugins", |catalog: &mut Catalog| {
                catalog.0.remove("slot-catalog");
                catalog.0.remove("slot-overlay");
                catalog.0.remove("latex");
                Ok(Value::Null)
            })
            .unwrap();
        let plugins = Plugins::new(store.clone(), "desktop");
        plugins.register(&mut host).unwrap();
        for id in ["slot-catalog", "slot-overlay"] {
            assert_eq!(enabled(&host, id), Err(ActionError::Unavailable));
        }
        assert!(enabled(&host, "latex").is_ok());
        plugins.change(&host, "slot-catalog", "enable").unwrap();
        plugins.change(&host, "latex", "disable").unwrap();
        let mut reopened = Host::default();
        plugins.register(&mut reopened).unwrap();
        assert!(enabled(&reopened, "slot-catalog").is_ok());
        assert_eq!(enabled(&reopened, "latex"), Err(ActionError::Unavailable));
        assert_eq!(
            enabled(&reopened, "slot-overlay"),
            Err(ActionError::Unavailable)
        );
    }

    #[test]
    fn upgrading_reconciles_retired_builtins_without_losing_external_plugins_or_preferences() {
        let store = Arc::new(Store::memory().unwrap());
        let mut host = Host::default();
        store
            .update(&host, "plugins", |catalog: &mut Catalog| {
                let mut retired = catalog.0["chats"].clone();
                retired.manifest.id = "retired".into();
                catalog.0.insert("retired".into(), retired);
                let mut external = catalog.0["chat-list"].clone();
                external.manifest.id = "external".into();
                external.digest = Some("a".repeat(64));
                catalog.0.insert("external".into(), external);
                catalog.0.get_mut("chat-list").unwrap().status = Status::Disabled;
                Ok(Value::Null)
            })
            .unwrap();
        Plugins::new(store.clone(), "desktop")
            .register(&mut host)
            .unwrap();
        let catalog: Catalog = store.get("plugins").unwrap();
        assert!(!catalog.0.contains_key("retired"));
        assert!(catalog.0.contains_key("external"));
        assert_eq!(catalog.0["chat-list"].status, Status::Disabled);
        assert!(host.snapshot().plugins["plugins"].get("retired").is_none());
    }
}
