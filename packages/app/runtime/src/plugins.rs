use crate::{engine, storage::Store};
use anyhow::{Result, anyhow, ensure};
use inf_codes_sync::{Action, ActionError, Host, Network, Outcome};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, sync::Arc};

const API: u32 = 1;
const MAX_BUNDLE: usize = 512 * 1024;
const MAX_REVISION: u64 = 9_007_199_254_740_991;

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
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Bundle {
    pub manifest: Manifest,
    pub app: Option<String>,
    pub server: Option<String>,
}

impl Bundle {
    fn validate(&self) -> Result<(String, String)> {
        let manifest = &self.manifest;
        ensure!(
            manifest.api == API && valid_id(&manifest.id),
            "Invalid plugin ID or API"
        );
        ensure!(
            !Catalog::default().0.contains_key(&manifest.id),
            "Reserved plugin ID"
        );
        ensure!(
            !manifest.title.trim().is_empty()
                && manifest.title.len() <= 120
                && !manifest.version.is_empty()
                && manifest.version.len() <= 48,
            "Invalid metadata"
        );
        ensure!(self.app.is_some() || self.server.is_some(), "Empty plugin");
        ensure!(
            self.app.is_some() == manifest.slot.is_some()
                && manifest.slot.as_ref().is_none_or(|slot| valid_id(slot)),
            "Invalid UI slot"
        );
        ensure!(
            self.server.is_some() != manifest.methods.is_empty(),
            "Invalid server entry"
        );
        ensure!(
            manifest.methods.iter().all(|method| valid_id(method)),
            "Invalid method"
        );
        for call in &manifest.calls {
            let (id, method) = call
                .split_once('.')
                .ok_or_else(|| anyhow!("Expected plugin.action"))?;
            ensure!(
                valid_id(id) && valid_id(method) && id != "plugins",
                "Invalid call permission"
            );
        }
        let text = serde_json::to_string(self)?;
        ensure!(text.len() <= MAX_BUNDLE, "Plugin too large");
        Ok((hex::encode(Sha256::digest(text.as_bytes())), text))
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

impl Default for Catalog {
    fn default() -> Self {
        let mut entries = BTreeMap::new();
        let mut builtin =
            |id: &str, title: &str, required, status, methods: &[&str], slot: Option<&str>| {
                entries.insert(
                    id.to_owned(),
                    Entry {
                        manifest: Manifest {
                            api: API,
                            id: id.into(),
                            title: title.into(),
                            version: "1.0.0".into(),
                            methods: methods.iter().map(|name| (*name).into()).collect(),
                            slot: slot.map(str::to_owned),
                            calls: vec![],
                        },
                        status,
                        required,
                        digest: None,
                        revision: 0,
                        writer: String::new(),
                    },
                );
            };
        builtin(
            "plugins",
            "Управление плагинами",
            true,
            Status::Enabled,
            &[
                "list",
                "install",
                "uninstall",
                "enable",
                "disable",
                "bundle",
            ],
            Some("root"),
        );
        builtin("node", "Узел", true, Status::Enabled, &["ping"], None);
        builtin(
            "chats",
            "Состояние чатов",
            true,
            Status::Enabled,
            &["list", "create", "rename"],
            None,
        );
        builtin("window", "Окно ПК", true, Status::Enabled, &["focus"], None);
        builtin(
            "chat-list",
            "Список чатов",
            false,
            Status::Available,
            &[],
            Some("root"),
        );
        builtin(
            "devices",
            "Устройства",
            false,
            Status::Available,
            &[],
            Some("root"),
        );
        Self(entries)
    }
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
    pub fn new(store: Arc<Store>, writer: &str) -> Self {
        Self {
            store,
            writer: writer.into(),
        }
    }

    pub fn register(&self, host: &mut Host) -> Result<()> {
        let mut catalog: Catalog = self.store.get("plugins")?;
        // Built-in identities and required status always come from this binary.
        for (id, entry) in Catalog::default().0 {
            if entry.required || !catalog.0.contains_key(&id) {
                catalog.0.insert(id, entry);
            }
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

    /// Publishing code is only available to the authenticated local CLI.
    /// Paired devices may install or disable entries from that approved catalog.
    pub fn add(&self, host: &Host, bundle: Bundle) -> Outcome {
        let (digest, content) = bundle.validate().map_err(|_| ActionError::InvalidPayload)?;
        self.store
            .put_bundle(&digest, &content)
            .map_err(|_| ActionError::Failed)?;
        self.store.update(host, "plugins", |catalog: &mut Catalog| {
            let id = bundle.manifest.id.clone();
            let entry = catalog.0.entry(id).or_insert_with(|| Entry {
                manifest: bundle.manifest.clone(),
                digest: None,
                status: Status::Available,
                required: false,
                writer: String::new(),
                revision: 0,
            });
            if entry.digest.as_ref() != Some(&digest) {
                entry.advance(&self.writer)?;
                entry.digest = Some(digest);
                entry.manifest = bundle.manifest;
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
        entry: Entry,
    ) -> Result<()> {
        ensure!(
            entry.manifest.id == id
                && !entry.required
                && entry.revision > 0
                && entry.revision <= MAX_REVISION
                && valid_id(&entry.writer),
            "Invalid plugin change"
        );
        if let Some(builtin) = Catalog::default().0.get(&id) {
            ensure!(
                !builtin.required && entry.digest.is_none() && builtin.manifest == entry.manifest,
                "Protected plugin"
            );
        } else {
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
            self.store.put_bundle(digest, &content)?;
        }
        self.store
            .update(host, "plugins", |catalog: &mut Catalog| {
                if entry.newer_than(catalog.0.get(&id)) {
                    catalog.0.insert(id, entry);
                }
                Ok(Value::Null)
            })
            .map_err(|_| anyhow!("Cannot persist plugin state"))?;
        Ok(())
    }
}
