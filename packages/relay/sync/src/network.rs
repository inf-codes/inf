use crate::{Action, ActionError, Endpoint, Host, Outcome, Remote, Snapshot, link::Link};
use anyhow::{Context, Result, ensure};
use base64::prelude::{BASE64_URL_SAFE_NO_PAD, Engine as _};
use futures_util::future::join_all;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    path::Path,
    sync::Arc,
};
use tokio::sync::watch;
use url::Url;

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Server,
    Phone,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub id: String,
    pub group: String,
    kind: Kind,
    relay: String,
    peers: Vec<PeerConfig>,
}

#[derive(Deserialize)]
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
            id: "desktop".into(),
            group: "local".into(),
            kind: Kind::Server,
            relay: String::new(),
            peers: Vec::new(),
        }
    }

    pub fn load(path: &Path) -> Result<Self> {
        let content = std::fs::read(path).context("Could not read node configuration")?;
        let config: Self = serde_json::from_slice(&content)
            .map_err(|_| anyhow::anyhow!("Invalid node configuration"))?;
        config.validate()?;
        Ok(config)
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

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct View {
    pub local: Option<String>,
    pub nodes: BTreeMap<String, NodeState>,
}

pub struct Network {
    host: Option<(String, Arc<Host>)>,
    remotes: BTreeMap<String, Arc<Remote>>,
    links: Vec<Link>,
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
        }
        for peer in config.peers {
            ensure!(
                valid_id(&peer.id) && ids.insert(peer.id.clone()),
                "Invalid or repeated peer ID"
            );
            ensure!(
                keys.insert(peer.key.to_ascii_lowercase())
                    && keys.insert(peer.token.to_ascii_lowercase()),
                "Each connection requires independent credentials"
            );
            let endpoint = Endpoint::new(&config.relay, &peer.token, &peer.key)?;
            let remote = (peer.kind == Kind::Server).then(|| {
                let remote = Arc::new(Remote::default());
                remotes.insert(peer.id.clone(), remote.clone());
                view.nodes.insert(peer.id.clone(), NodeState::default());
                remote
            });
            links.push(Link {
                endpoint,
                // Both peers agree on the initiator without a shared coordinator.
                initiator: config.id < peer.id,
                host: host.clone(),
                remote,
            });
        }
        Ok(Self {
            host: host.map(|host| (config.id, host)),
            remotes,
            links,
            state: watch::Sender::new(view),
        })
    }

    pub fn subscribe(&self) -> watch::Receiver<View> {
        self.state.subscribe()
    }

    /// Targets are resolved locally. Incoming calls never get forwarded to another node.
    pub async fn dispatch(&self, target: &str, action: Action) -> Outcome {
        if let Some((id, host)) = &self.host
            && target == id
        {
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
            join_all(self.links.iter().map(Link::run))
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

fn valid_id(id: &str) -> bool {
    (1..=32).contains(&id.len())
        && id.as_bytes()[0].is_ascii_lowercase()
        && id
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}
