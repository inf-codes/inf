//! Computer Use is an opt-in, node-local capability. Only the built-in UI can
//! install the driver, choose a target or authorize a pending provider call.
#[path = "browser.rs"]
mod browser;
#[path = "driver.rs"]
mod driver;
#[path = "installer.rs"]
mod installer;
#[path = "routes.rs"]
mod routes;
#[path = "session.rs"]
mod session;
#[path = "tools.rs"]
mod tools;

use crate::{plugins, storage::Store, storage_usage::verified_node};
use driver::{Driver, Health, Window};
use inf_codes_sync::{ActionError, Host, Outcome};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use session::Session;
use std::{
    env::consts::{ARCH, OS},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::runtime::{Builder, Handle};

const PLUGIN: &str = "computer-use";
type Installation = (u64, String);

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Problem {
    Download,
    Checksum,
    Archive,
    Storage,
    Changed,
    Driver,
    Protocol,
    Permission,
    SecureInput,
    Window,
    Expired,
    Tab,
    Lost,
    Cancelled,
    Timeout,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Phase {
    Missing,
    Installed,
    Downloading,
    Verifying,
    Checking,
    Permissions,
    Ready,
    Failed,
    Unsupported,
}

// A portable monotonic clock can stop during suspend. Check both clocks so
// neither sleep nor moving the wall clock back extends a grant.
#[derive(Clone, Copy)]
struct Deadline {
    instant: Instant,
    wall: SystemTime,
}

impl Deadline {
    fn new(duration: Duration) -> Self {
        Self {
            instant: Instant::now() + duration,
            wall: SystemTime::now() + duration,
        }
    }

    fn live(self) -> bool {
        Instant::now() < self.instant && SystemTime::now() < self.wall
    }

    fn timestamp(self) -> u64 {
        self.wall
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64
    }
}

struct Selection {
    id: String,
    window: Window,
    expires: Deadline,
    installation: Installation,
}

struct Prepared {
    id: String,
    installation: Installation,
    folder: browser::Folder,
}

struct State {
    phase: Phase,
    installed: bool,
    progress: u8,
    error: Option<Problem>,
    health: Health,
    listing: bool,
    windows: Vec<Selection>,
    prepared: Option<Prepared>,
    session: Option<Session>,
    stopped: bool,
}

impl State {
    fn busy(&self) -> bool {
        self.listing
            || self.session.is_some()
            || matches!(
                self.phase,
                Phase::Downloading | Phase::Verifying | Phase::Checking
            )
    }

    fn fail(&mut self, problem: Problem) {
        self.error = Some(problem);
        self.phase = Phase::Failed;
        self.health = Health::default();
        self.windows.clear();
        if problem == Problem::Changed {
            self.installed = false;
        }
    }
}

pub(crate) struct ComputerUse {
    store: Arc<Store>,
    shutdown: tokio::sync::watch::Sender<bool>,
    owner: String,
    scope: String,
    state: Mutex<State>,
}

// Background tasks can hold a Host clone. Dropping the server must end their
// authorization even before the last such clone disappears.
pub(crate) struct Shutdown(pub(crate) Arc<ComputerUse>);

impl Drop for Shutdown {
    fn drop(&mut self) {
        let mut state = self.0.state();
        self.0.shutdown.send_replace(true);
        state.stopped = true;
        state.prepared = None;
        state.session.take();
        state.windows.clear();
    }
}

/// Native capability held by the desktop application on the owning node.
#[derive(Clone)]
pub struct ComputerUseFolder {
    host: Arc<Host>,
    plugin: Arc<ComputerUse>,
}

impl crate::Server {
    pub fn computer_use_folder(&self) -> ComputerUseFolder {
        ComputerUseFolder {
            host: self.host.clone(),
            plugin: self.computer_use.0.clone(),
        }
    }
}

impl ComputerUseFolder {
    pub fn open(
        &self,
        owner: &str,
        scope: &str,
        prepared: &str,
        open: impl FnOnce(&Path) -> std::io::Result<()>,
    ) -> Result<(), ActionError> {
        let plugin = &self.plugin;
        if owner != plugin.owner || scope != plugin.scope {
            return Err(ActionError::Forbidden);
        }
        let state = plugin.state();
        let receipt = state.prepared.as_ref().ok_or(ActionError::Unavailable)?;
        if state.stopped
            || receipt.id != prepared
            || receipt.installation != plugin.installation(&self.host)?
        {
            return Err(ActionError::Forbidden);
        }
        let node = verified_node(&plugin.store)?;
        let path = receipt
            .folder
            .verify(&node.join(PLUGIN))
            .map_err(|_| ActionError::Unavailable)?;
        verified_node(&plugin.store)?;
        if receipt.installation != plugin.installation(&self.host)? {
            return Err(ActionError::Forbidden);
        }
        open(&path).map_err(|_| ActionError::Failed)
    }
}

fn random_id() -> Result<String, ActionError> {
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes).map_err(|_| ActionError::Failed)?;
    Ok(hex::encode(bytes))
}

fn parse<T: DeserializeOwned>(payload: Value) -> Result<T, ActionError> {
    serde_json::from_value(payload).map_err(|_| ActionError::InvalidPayload)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Empty {}

impl ComputerUse {
    fn root(&self) -> Result<PathBuf, ActionError> {
        Ok(verified_node(&self.store)?.join(PLUGIN))
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().expect("computer use")
    }

    fn installation(&self, host: &Host) -> Result<Installation, ActionError> {
        if self.owner.is_empty()
            || host
                .subscribe()
                .borrow()
                .plugins
                .get("node")
                .is_none_or(|node| node["id"] != self.owner)
        {
            return Err(ActionError::Forbidden);
        }
        plugins::enabled(host, PLUGIN)
    }

    fn active(&self, host: &Host, generation: &Installation) -> bool {
        !self.state().stopped && self.installation(host).as_ref() == Ok(generation)
    }

    fn snapshot(&self, state: &State) -> Value {
        json!({
            "owner":self.owner, "scope":self.scope, "platform":OS, "arch":ARCH,
            "version":installer::version(), "phase":state.phase, "installed":state.installed,
            "progress":state.progress, "error":state.error,
            "permissions":state.health.permissions, "tools":state.health.tools,
            "session":state.session.as_ref().map(Session::snapshot)
        })
    }

    fn publish(&self, host: &Host, state: &State) -> Result<(), ActionError> {
        host.publish(PLUGIN, self.snapshot(state))
    }

    fn handle(self: &Arc<Self>, host: &Host, method: &str, mut payload: Value) -> Outcome {
        let generation = self.installation(host)?;
        if self.state().stopped || payload["owner"] != self.owner || payload["scope"] != self.scope
        {
            return Err(ActionError::Forbidden);
        }
        let fields = payload.as_object_mut().ok_or(ActionError::InvalidPayload)?;
        fields.remove("owner");
        fields.remove("scope");
        match method {
            "route" => return self.route(host, payload),
            "connect" => return self.connect(host, generation, parse(payload)?),
            "review" | "decide" | "pause" | "resume" | "disconnect" => {
                return self.session_action(host, method, payload);
            }
            _ => {
                parse::<Empty>(payload)?;
            }
        }
        match method {
            "status" => Ok(self.snapshot(&self.state())),
            "new-chat" => host.dispatch(inf_codes_sync::Action {
                plugin: "chats".into(),
                action: "create".into(),
                payload: json!({"title":"Computer Use"}),
            }),
            "install" | "check" => self.setup(host, generation, method == "install"),
            "windows" => self.windows(host, &generation),
            "extension" => {
                let root = self.root()?;
                let folder = browser::export(&root, || {
                    self.active(host, &generation) && verified_node(&self.store).is_ok()
                })
                .map_err(|_| ActionError::Failed)?;
                let mut state = self.state();
                verified_node(&self.store)?;
                if state.stopped || self.installation(host)? != generation {
                    return Err(ActionError::Forbidden);
                }
                let id = random_id()?;
                let response = json!({"folder":browser::Folder::relative(),"prepared":id});
                state.prepared = Some(Prepared {
                    id,
                    installation: generation,
                    folder,
                });
                Ok(response)
            }
            _ => Err(ActionError::Unavailable),
        }
    }

    fn setup(self: &Arc<Self>, host: &Host, generation: Installation, install: bool) -> Outcome {
        let runtime = Handle::try_current().map_err(|_| ActionError::Unavailable)?;
        let root = self.root()?;
        let release = installer::current().ok_or(ActionError::Unavailable)?;
        let mut state = self.state();
        if state.busy() {
            return Err(ActionError::Busy);
        }
        if state.installed == install {
            return Err(ActionError::Unavailable);
        }
        state.error = None;
        state.windows.clear();
        state.health = Health::default();
        state.progress = 0;
        state.phase = if install {
            Phase::Downloading
        } else {
            Phase::Checking
        };
        if let Err(error) = self.publish(host, &state) {
            state.fail(Problem::Storage);
            return Err(error);
        }
        let target = self.clone();
        let host = host.clone();
        runtime.spawn(async move {
            let live = || target.active(&host, &generation);
            let work = async {
                if install {
                    let bytes = release
                        .download(|progress| {
                            if !live() {
                                return;
                            }
                            let mut state = target.state();
                            state.progress = progress;
                            let _ = target.publish(&host, &state);
                        })
                        .await?;
                    tools::ensure_live(&live)?;
                    {
                        let mut state = target.state();
                        state.phase = Phase::Verifying;
                        target
                            .publish(&host, &state)
                            .map_err(|_| Problem::Storage)?;
                    }
                    let (node, owner, path, original) = (
                        target.clone(),
                        host.clone(),
                        root.clone(),
                        generation.clone(),
                    );
                    tokio::task::spawn_blocking(move || {
                        release.install(&path, &bytes, || {
                            node.active(&owner, &original) && verified_node(&node.store).is_ok()
                        })
                    })
                    .await
                    .map_err(|_| Problem::Storage)??;
                    let mut state = target.state();
                    state.installed = true;
                    state.phase = Phase::Checking;
                    target
                        .publish(&host, &state)
                        .map_err(|_| Problem::Storage)?;
                }
                driver::bounded(async {
                    let mut driver =
                        Driver::start(&root, &|| live() && verified_node(&target.store).is_ok())
                            .await?;
                    driver.handshake(&live).await
                })
                .await
            };
            let result = tokio::select! {
                biased;
                _ = target.revoked(&host, &generation) => Err(Problem::Cancelled),
                result = work => result,
            };
            let mut state = target.state();
            match result {
                Ok(health) => {
                    state.phase = if health.ready() {
                        Phase::Ready
                    } else {
                        Phase::Permissions
                    };
                    state.health = health;
                }
                Err(problem) => state.fail(problem),
            }
            let _ = target.publish(&host, &state);
        });
        Ok(json!(true))
    }

    async fn revoked(&self, host: &Host, generation: &Installation) {
        let mut updates = host.subscribe();
        let mut shutdown = self.shutdown.subscribe();
        while self.active(host, generation) {
            tokio::select! {
                _ = shutdown.changed() => break,
                _ = updates.changed() => {}
            }
        }
    }

    // Only the explicit picker query returns window labels. They never enter
    // the replicated snapshot, a provider prompt, or permanent storage.
    fn windows(&self, host: &Host, generation: &Installation) -> Outcome {
        let root = self.root()?;
        {
            let mut state = self.state();
            if state.busy() {
                return Err(ActionError::Busy);
            }
            if state.phase != Phase::Ready {
                return Err(ActionError::Unavailable);
            }
            state.listing = true;
            state.windows.clear();
        }
        let live = || self.active(host, generation) && verified_node(&self.store).is_ok();
        let result = std::thread::scope(|scope| {
            std::thread::Builder::new()
                .name("computer-use-windows".into())
                .spawn_scoped(scope, || {
                    let runtime = Builder::new_current_thread()
                        .enable_all()
                        .build()
                        .map_err(|_| Problem::Driver)?;
                    runtime.block_on(driver::bounded(async {
                        let mut driver = Driver::start(&root, &live).await?;
                        if !driver.handshake(&live).await?.ready() {
                            return Err(Problem::Permission);
                        }
                        driver.windows(&live).await
                    }))
                })
                .map_err(|_| Problem::Driver)?
                .join()
                .map_err(|_| Problem::Driver)?
        });
        let mut state = self.state();
        state.listing = false;
        if state.stopped || self.installation(host).as_ref() != Ok(generation) {
            return Err(ActionError::Unavailable);
        }
        let windows = result.map_err(|problem| {
            state.fail(problem);
            let _ = self.publish(host, &state);
            ActionError::Unavailable
        })?;
        let expires = Deadline::new(Duration::from_secs(120));
        let mut rows = Vec::new();
        for window in windows {
            let id = random_id()?;
            rows.push(json!({"id":id,"label":window.label()}));
            state.windows.push(Selection {
                id,
                window,
                expires,
                installation: generation.clone(),
            });
        }
        state.error = None;
        self.publish(host, &state)?;
        Ok(Value::Array(rows))
    }
}

pub(crate) fn register(host: &mut Host, store: &Arc<Store>) -> anyhow::Result<Arc<ComputerUse>> {
    routes::prepare(store)?;
    let root = verified_node(store).ok().map(|path| path.join(PLUGIN));
    let owner = host
        .subscribe()
        .borrow()
        .plugins
        .get("node")
        .and_then(|node| node["id"].as_str())
        .unwrap_or_default()
        .to_owned();
    let release = installer::current();
    let installed = root
        .as_ref()
        .zip(release)
        .is_some_and(|(path, release)| release.installed(path).is_some());
    let phase = if root.is_none() || release.is_none() {
        Phase::Unsupported
    } else if installed {
        Phase::Installed
    } else {
        Phase::Missing
    };
    let plugin = Arc::new(ComputerUse {
        store: store.clone(),
        shutdown: tokio::sync::watch::channel(false).0,
        owner,
        scope: random_id().map_err(|_| anyhow::anyhow!("Computer Use identity unavailable"))?,
        state: Mutex::new(State {
            phase,
            installed,
            progress: 0,
            error: None,
            health: Health::default(),
            listing: false,
            windows: Vec::new(),
            prepared: None,
            session: None,
            stopped: false,
        }),
    });
    // A standalone provider host has no device identity or computer to share.
    // Keep its snapshots stable and do not register privileged actions on it.
    if plugin.owner.is_empty() {
        return Ok(plugin);
    }
    plugin
        .publish(host, &plugin.state())
        .map_err(|_| anyhow::anyhow!("Invalid Computer Use metadata"))?;
    for method in [
        "status",
        "route",
        "new-chat",
        "install",
        "check",
        "windows",
        "extension",
        "connect",
        "review",
        "decide",
        "pause",
        "resume",
        "disconnect",
    ] {
        let plugin = plugin.clone();
        let handler = move |host: &Host, payload| plugin.handle(host, method, payload);
        if matches!(method, "windows" | "review" | "status" | "route") {
            host.register_query(PLUGIN, method, handler)?;
        } else {
            host.register(PLUGIN, method, handler)?;
        }
    }
    Ok(plugin)
}

pub(crate) fn is_tool(name: &str) -> bool {
    tools::WINDOW
        .iter()
        .chain(&tools::TAB)
        .any(|tool| tool.name() == name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_provider_host_without_a_node_never_advertises_computer_access() {
        let mut host = Host::default();
        let before = host.snapshot();
        register(&mut host, &Arc::new(Store::memory().unwrap())).unwrap();
        assert_eq!(host.snapshot(), before);
        assert!(
            host.dispatch(inf_codes_sync::Action {
                plugin: PLUGIN.into(),
                action: "status".into(),
                payload: json!({}),
            })
            .is_err()
        );
    }

    #[tokio::test]
    async fn owner_startup_stays_idle_and_rechecks_incomplete_copies_before_launch() {
        use crate::Server;
        use inf_codes_providers::Engine;
        use inf_codes_sync::{Action, Config};

        if installer::current().is_none() {
            return;
        }
        for damaged in [false, true] {
            let home = std::env::temp_dir().join(format!("inf-driver-{}", random_id().unwrap()));
            let config = Config::local();
            let store = Store::open(&home, &config).unwrap();
            let root = store.node().unwrap().0.join(PLUGIN);
            let folder = root.join(format!("{}-{OS}-{ARCH}-0", installer::version()));
            if damaged {
                installer::ensure_root(&root).unwrap();
                installer::create_directory(&folder).unwrap();
                installer::write_new(&folder.join("complete"), b"changed", false).unwrap();
            }
            let node = Server::new(config, store, Engine::empty(), None, |_| Ok(())).unwrap();
            let view = &node.host.snapshot().plugins[PLUGIN];
            assert_eq!(view["installed"], damaged);
            assert!(view["session"].is_null());
            assert_eq!(view["permissions"], json!({}));
            assert_eq!(view["tools"], json!([]));
            let dispatch = |method: &str, mut payload: Value| {
                payload["owner"] = view["owner"].clone();
                payload["scope"] = view["scope"].clone();
                node.host.dispatch(Action {
                    plugin: PLUGIN.into(),
                    action: method.into(),
                    payload,
                })
            };
            assert_eq!(
                dispatch("install", json!({"url":"https://synthetic.invalid/driver"})),
                Err(ActionError::InvalidPayload)
            );
            if !damaged {
                assert_eq!(view["phase"], "missing");
                assert_eq!(dispatch("check", json!({})), Err(ActionError::Unavailable));
                assert!(!root.exists());
                continue;
            }

            assert_eq!(view["phase"], "installed");
            dispatch("check", json!({})).unwrap();
            tokio::time::timeout(
                Duration::from_secs(5),
                node.host
                    .subscribe()
                    .wait_for(|v| v.plugins[PLUGIN]["phase"] == "failed"),
            )
            .await
            .unwrap()
            .unwrap();
            let current = dispatch("status", json!({})).unwrap();
            assert_eq!(current["error"], "changed");
            assert_eq!(current["installed"], false);
            assert_eq!(std::fs::read(folder.join("complete")).unwrap(), b"changed");
        }
    }

    #[test]
    fn suspend_and_clock_corrections_never_extend_access() {
        let until = Deadline::new(Duration::from_secs(60));
        assert!(until.live());
        assert!(
            !Deadline {
                wall: UNIX_EPOCH,
                ..until
            }
            .live()
        );
        assert!(
            !Deadline {
                instant: Instant::now(),
                ..until
            }
            .live()
        );
    }
}
