use crate::{
    Action, ActionError, Endpoint, Host, LocalPhones, Outcome, Remote, Snapshot, link::Link,
};
use anyhow::{Context, Result, ensure};
use base64::prelude::{BASE64_URL_SAFE_NO_PAD, Engine as _};
use futures_util::future::join_all;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    path::{Path, PathBuf},
    sync::Arc,
    time::SystemTime,
};
use tokio::sync::watch;
use url::Url;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Server,
    Phone,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    #[serde(skip)]
    directory: Option<PathBuf>,
    pub id: String,
    pub group: String,
    kind: Kind,
    relay: String,
    peers: Vec<PeerConfig>,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct PeerConfig {
    id: String,
    kind: Kind,
    token: String,
    key: String,
}

impl Config {
    pub fn local() -> Self {
        Self {
            directory: None,
            id: "desktop".into(),
            group: "local".into(),
            kind: Kind::Server,
            relay: crate::PRODUCTION_RELAY.into(),
            peers: Vec::new(),
        }
    }

    pub fn load(path: &Path) -> Result<Self> {
        let content = std::fs::read(path).context("Could not read node configuration")?;
        let mut config: Self = serde_json::from_slice(&content)
            .map_err(|_| anyhow::anyhow!("Invalid node configuration"))?;
        config.validate()?;
        config.directory = path.canonicalize()?.parent().map(Path::to_owned);
        Ok(config)
    }

    pub fn can_pair_phone(&self) -> bool {
        self.kind == Kind::Server && self.relay == crate::PRODUCTION_RELAY
    }

    /// Return only IDs so a profile handler never needs a copy of the peer keys.
    pub fn configured_phones(&self) -> HashSet<String> {
        self.peers
            .iter()
            .filter(|peer| peer.kind == Kind::Phone)
            .map(|peer| peer.id.clone())
            .collect()
    }

    pub fn validate(&self) -> Result<()> {
        ensure!(valid_id(&self.id), "Invalid node ID");
        ensure!(
            (self.group == "local" && self.peers.is_empty())
                || (self.group.len() == 32 && self.group.bytes().all(|b| b.is_ascii_hexdigit())),
            "Invalid group ID"
        );
        Ok(())
    }

    /// Only the owner holding the matching phone file can display an invitation.
    /// Check the group, endpoint and the key shared with this specific server.
    pub fn phone_invite(&self, id: &str) -> Option<String> {
        if self.kind != Kind::Server || !valid_id(id) {
            return None;
        }
        let peer = self
            .peers
            .iter()
            .find(|peer| peer.id == id && peer.kind == Kind::Phone)?;
        let path = self.directory.as_ref()?.join(format!("{id}.txt"));
        let metadata = path.symlink_metadata().ok()?;
        if !metadata.is_file() || metadata.len() > 16_386 {
            return None;
        }
        let text = std::fs::read_to_string(path).ok()?;
        let link = Url::parse(text.trim()).ok()?;
        let phone = Self::from_link(&link).ok()?;
        if phone.id != id
            || phone.group != self.group
            || phone.relay != self.relay
            || !phone.peers.iter().any(|other| {
                other.id == self.id
                    && other.key == peer.key
                    && crate::credentials::reciprocal(&peer.token, &other.token)
            })
        {
            return None;
        }
        Network::mobile(&link).ok()?;
        Some(link.to_string())
    }

    fn from_link(link: &Url) -> Result<Self> {
        ensure!(
            link.as_str().len() <= 16_384
                && link.scheme() == "inf.codes"
                && link.host_str() == Some("pair")
                && link.path().is_empty()
                && link.username().is_empty()
                && link.password().is_none()
                && link.port().is_none()
                && link.query().is_none(),
            "Invalid pairing link"
        );
        let bytes = BASE64_URL_SAFE_NO_PAD.decode(link.fragment().context("Missing keys")?)?;
        let config: Self =
            serde_json::from_slice(&bytes).map_err(|_| anyhow::anyhow!("Invalid pairing data"))?;
        ensure!(
            config.kind == Kind::Phone
                && !config.peers.is_empty()
                && config.peers.iter().all(|peer| peer.kind == Kind::Server),
            "Expected a phone configuration"
        );
        Ok(config)
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct NodeState {
    pub online: bool,
    // Keep the last snapshot in memory on a disconnect. Never queue actions against it.
    pub snapshot: Option<Arc<Snapshot>>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub kind: Kind,
    pub connected_at: Option<u64>,
    /// Only direct, locally issued grants can be revoked here.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub managed: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct View {
    /// A mobile client knows its own ID, never the list of other phones.
    #[serde(rename = "phoneId", skip_serializing_if = "Option::is_none")]
    pub phone_id: Option<String>,
    #[serde(rename = "canPairPhone", skip_serializing_if = "std::ops::Not::not")]
    pub can_pair_phone: bool,
    /// Local metadata only. Never replicated in a host's snapshot.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub devices: BTreeMap<String, Device>,
    pub local: Option<String>,
    pub nodes: BTreeMap<String, NodeState>,
}

impl View {
    pub fn connected_devices(&self) -> impl Iterator<Item = (&str, &Device)> {
        self.devices
            .iter()
            .filter(|(_, device)| device.connected_at.is_some())
            .map(|(id, device)| (id.as_str(), device))
    }
}

pub(crate) struct Presence<'a>(&'a watch::Sender<View>, &'a str);

impl<'a> Presence<'a> {
    pub(crate) fn connected(state: &'a watch::Sender<View>, id: &'a str) -> Self {
        let started = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap_or_default();
        state.send_modify(|view| {
            if let Some(device) = view.devices.get_mut(id) {
                device.connected_at = Some(started.as_millis() as u64);
            }
        });
        Self(state, id)
    }
}

impl Drop for Presence<'_> {
    fn drop(&mut self) {
        self.0.send_modify(|view| {
            if let Some(device) = view.devices.get_mut(self.1) {
                device.connected_at = None;
            }
        });
    }
}

type LocalHandler = Box<dyn Fn(&View, serde_json::Value) -> Outcome + Send + Sync>;

pub struct Network {
    local_handlers: BTreeMap<(&'static str, &'static str), LocalHandler>,
    host: Option<(String, Arc<Host>)>,
    remotes: BTreeMap<String, Arc<Remote>>,
    links: Vec<(String, Link)>,
    phones: Option<LocalPhones>,
    state: watch::Sender<View>,
}

impl Network {
    pub fn server(host: Arc<Host>, config: Config) -> Result<Self> {
        ensure!(
            config.kind == Kind::Server,
            "Expected a server configuration"
        );
        Self::new(Some(host), config)
    }

    pub fn mobile(link: &Url) -> Result<Self> {
        Self::new(None, Config::from_link(link)?)
    }

    fn new(host: Option<Arc<Host>>, config: Config) -> Result<Self> {
        let mut view = View::default();
        let mut remotes = BTreeMap::new();
        let mut links = Vec::new();
        let mut keys = HashSet::new();
        let mut ids = HashSet::new();
        config.validate()?;
        ids.insert(config.id.clone());
        if let Some(host) = &host {
            view.local = Some(config.id.clone());
            view.nodes.insert(
                config.id.clone(),
                NodeState {
                    online: true,
                    snapshot: Some(Arc::new(host.snapshot())),
                },
            );
        } else {
            view.phone_id = Some(config.id.clone());
        }
        for peer in config.peers {
            ensure!(
                valid_id(&peer.id) && ids.insert(peer.id.clone()),
                "Invalid or repeated peer ID"
            );
            ensure!(
                keys.insert(peer.key.to_ascii_lowercase())
                    && peer
                        .token
                        .split('.')
                        .all(|part| keys.insert(part.to_ascii_lowercase())),
                "Each connection requires independent credentials"
            );
            let endpoint = Endpoint::new(&config.relay, &peer.token, &peer.key)?;
            let remote = (peer.kind == Kind::Server).then(|| {
                let remote = Arc::new(Remote::default());
                remotes.insert(peer.id.clone(), remote.clone());
                view.nodes.insert(peer.id.clone(), NodeState::default());
                remote
            });
            if host.is_some() {
                view.devices.insert(
                    peer.id.clone(),
                    Device {
                        kind: peer.kind,
                        connected_at: None,
                        managed: false,
                    },
                );
            }
            links.push((
                peer.id.clone(),
                Link {
                    endpoint,
                    // Both peers agree on the initiator without a shared coordinator.
                    initiator: config.id < peer.id,
                    host: host.as_ref().map(|host| match peer.kind {
                        Kind::Phone => host.for_phone(&peer.id),
                        Kind::Server => host.clone(),
                    }),
                    remote,
                },
            ));
        }
        Ok(Self {
            local_handlers: BTreeMap::new(),
            host: host.map(|host| (config.id, host)),
            remotes,
            links,
            phones: None,
            state: watch::Sender::new(view),
        })
    }

    pub fn subscribe(&self) -> watch::Receiver<View> {
        self.state.subscribe()
    }

    /// Only the mobile shell can request an owner's advertised stream.
    /// This is deliberately separate from dispatch and all plugin RPCs.
    pub async fn open_tunnel(
        &self,
        target: &str,
        plugin: &str,
        grant: &str,
    ) -> Result<tokio::io::DuplexStream, ActionError> {
        if self.host.is_some() {
            return Err(ActionError::Forbidden);
        }
        self.remotes
            .get(target)
            .ok_or(ActionError::Unavailable)?
            .open_tunnel(plugin, grant)
            .await
    }

    pub fn register_phones(&mut self, saved: BTreeMap<String, Endpoint>) -> Result<LocalPhones> {
        let (local, _) = self.host.as_ref().context("Expected a local server")?;
        ensure!(
            self.phones.is_none()
                && saved.keys().all(|id| valid_id(id)
                    && id != local
                    && !self.state.borrow().devices.contains_key(id)),
            "Invalid or repeated phone registration"
        );
        let phones = LocalPhones::new(self.state.clone(), saved);
        self.phones = Some(phones.clone());
        Ok(phones)
    }

    /// Local-only commands are intentionally absent from Host. A paired
    /// device or sandboxed plugin may only reach Host handlers.
    pub fn register_local(
        &mut self,
        plugin: &'static str,
        action: &'static str,
        handler: impl Fn(&View, serde_json::Value) -> Outcome + Send + Sync + 'static,
    ) -> Result<()> {
        ensure!(
            self.host.is_some(),
            "Only a server can register local commands"
        );
        ensure!(
            !self.local_handlers.contains_key(&(plugin, action)),
            "Duplicate local command"
        );
        self.local_handlers
            .insert((plugin, action), Box::new(handler));
        Ok(())
    }

    /// Targets are resolved locally. Incoming calls never get forwarded to another node.
    pub async fn dispatch(&self, target: &str, action: Action) -> Outcome {
        if let Some((id, host)) = &self.host
            && target == id
        {
            if let Some(handler) = self
                .local_handlers
                .get(&(action.plugin.as_str(), action.action.as_str()))
            {
                let view = self.state.borrow().clone();
                return handler(&view, action.payload);
            }
            return host.clone().execute(action).await;
        }
        let remote = self.remotes.get(target).ok_or(ActionError::Unavailable)?;
        remote.dispatch(action).await
    }

    pub async fn run(self: Arc<Self>) {
        let local = async {
            if let Some((id, host)) = &self.host {
                let mut rx = host.subscribe();
                loop {
                    self.update(id, Some(rx.borrow_and_update().clone()));
                    if rx.changed().await.is_err() {
                        break;
                    }
                }
            }
        };
        let network = &self;
        let remotes = self.remotes.iter().map(|(id, remote)| async move {
            let mut rx = remote.subscribe();
            loop {
                network.update(id, rx.borrow_and_update().clone());
                if rx.changed().await.is_err() {
                    break;
                }
            }
        });
        tokio::join!(
            local,
            join_all(remotes),
            async {
                if let (Some(phones), Some((local, host))) = (&self.phones, &self.host) {
                    phones.run(local, host).await;
                }
            },
            join_all(self.links.iter().map(|(id, link)| link.run_with(|| {
                self.host
                    .as_ref()
                    .map(|_| Presence::connected(&self.state, id))
            })))
        );
    }

    fn update(&self, id: &str, snapshot: Option<Snapshot>) {
        self.state.send_modify(|view| {
            let node = view.nodes.get_mut(id).expect("known peer");
            node.online = snapshot.is_some();
            if let Some(snapshot) = snapshot {
                node.snapshot = Some(Arc::new(snapshot));
            }
        });
    }
}

pub(crate) fn valid_id(id: &str) -> bool {
    (1..=32).contains(&id.len())
        && id.as_bytes()[0].is_ascii_lowercase()
        && id
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}
