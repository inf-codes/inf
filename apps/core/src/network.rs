use crate::{Core, Error, Result, entities::field};
use inf_transport::{Config, Node, PRODUCTION_RELAY, Peer, Role};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

pub(crate) struct Mesh {
    profile: PathBuf,
    active: Mutex<Option<Arc<Node>>>,
    pairing: Mutex<PairingState>,
}

#[derive(Default)]
struct PairingState {
    busy: bool,
    error: Option<String>,
}

impl Mesh {
    pub fn new(profile: &Path) -> Self {
        Self {
            profile: profile.into(),
            active: Mutex::new(None),
            pairing: Mutex::default(),
        }
    }
    fn node(&self) -> Option<Arc<Node>> {
        self.active.lock().unwrap().clone()
    }
}

impl From<inf_transport::Error> for Error {
    fn from(e: inf_transport::Error) -> Self {
        Error::new(e.code(), e.to_string())
    }
}

fn denied() -> Error {
    Error::new("permission_denied", "Device or method not authorized")
}

// Enrolled devices may manage releases from this node's trusted catalogs.
// Key management, native bindings, secrets and nested forwarding stay local.
fn public(method: &str) -> bool {
    matches!(
        method,
        "network.ping"
            | "voice.models"
            | "voice.download"
            | "voice.transcribeLocal"
            | "voice.transcribe"
            | "state.snapshot"
            | "events.list"
            | "plugins.list"
            | "plugins.enable"
            | "market.list"
            | "market.install"
            | "market.enable"
            | "market.rollback"
            | "views.list"
            | "views.get"
            | "views.install"
            | "views.enable"
            | "views.rollback"
            | "plugin.call"
            | "turns.cancel"
            | "turns.respond"
            | "jobs.list"
            | "jobs.next"
            | "jobs.enqueue"
            | "jobs.pause"
            | "jobs.cancel"
            | "jobs.run"
            | "jobs.transfer"
    )
}

fn device(node: &Node, id: &str) -> Result<Peer> {
    node.peers()
        .into_iter()
        .find(|p| p.device_id == id)
        .ok_or_else(denied)
}

impl Core {
    pub(crate) fn execution_peer(&self, id: &str) -> Result<Peer> {
        let node = self.0.mesh.node().ok_or_else(denied)?;
        device(&node, id).and_then(|peer| {
            if peer.role == Role::Node {
                Ok(peer)
            } else {
                Err(denied())
            }
        })
    }
    pub(crate) fn connect(&self) -> Result<()> {
        let mesh = &self.0.mesh;
        if !mesh.profile.join("mesh.json").try_exists()? {
            return Ok(());
        }
        let config = Config::load(&mesh.profile)?;
        if config.role != Role::Node {
            return Err(denied());
        }
        let mut active = mesh.active.lock().unwrap();
        if active.is_some() {
            return Err(Error::new("already_connected", "Already configured"));
        }
        self.0.db.write(|db|{
            if db.execute("UPDATE identity SET network_id=?1,device_id=?2 WHERE singleton=1 AND (network_id<>?1 OR device_id<>?2)",params![config.network_id,config.device_id])?==1{
                crate::database::emit(db,"identity.updated",json!({"deviceId":config.device_id}))?;
            }
            Ok(())
        })?;
        let weak = Arc::downgrade(&self.0);
        let node = Node::start(
            config,
            Arc::new(move |sender, body| {
                let result = weak
                    .upgrade()
                    .ok_or_else(denied)
                    .and_then(|inner| Core(inner).receive(sender, body));
                match result {
                    Ok(data) => json!({"result":data}),
                    Err(err) => json!({"error":err}),
                }
            }),
        )?;
        *active = Some(Arc::new(node));
        Ok(())
    }

    fn receive(&self, sender: &str, body: Value) -> Result<Value> {
        let node = self.0.mesh.node().ok_or_else(denied)?;
        let peer = device(&node, sender)?;
        let method = field(&body, "method")?;
        let params = body["params"].clone();
        if !params.is_object() {
            return Err(Error::invalid("Expected params object"));
        }
        match method {
            "internal.jobs.ready" | "internal.jobs.stage" | "internal.jobs.activate"
                if peer.role == Role::Node =>
            {
                self.receive_transfer(&peer, method, params)
            }
            "internal.secrets.install" if peer.role == Role::Node => {
                let db = self.0.db.read()?;
                let allowed=db.query_row("SELECT EXISTS(SELECT 1 FROM shared_secret_sources WHERE network=(SELECT network_id FROM identity) AND peer=? AND fingerprint=? AND stack=? AND key=?)",params![sender,peer.fingerprint,field(&params,"set")?,field(&params,"key")?],|r|r.get::<_,bool>(0))?;
                if !allowed {
                    return Err(denied());
                }
                self.0.resources.install(params)
            }
            "plugin.call" => self.invoke(
                serde_json::from_value(params)?,
                &[format!("device:{sender}")],
            ),
            _ if public(method) => self.dispatch(method, params, false).map_err(|err| {
                if (method.starts_with("market.") || method.starts_with("views."))
                    && matches!(err.code.as_str(), "io_error" | "db_error")
                {
                    Error::new(&err.code, "Cannot access the node's plugin storage")
                } else {
                    err
                }
            }),
            _ => Err(denied()),
        }
    }

    pub(crate) fn remote(&self, id: &str, method: &str, params: Value) -> Result<Value> {
        let node = self.0.mesh.node().ok_or_else(denied)?;
        let peer = device(&node, id)?;
        if peer.role != Role::Node {
            return Err(denied());
        }
        let reply = node.request(id, json!({"method":method,"params":params}))?;
        let Some(value) = reply.get("result") else {
            let error = &reply["error"];
            return Err(Error::new(
                error["code"].as_str().unwrap_or("remote_error"),
                error["message"].as_str().unwrap_or("Invalid response"),
            ));
        };
        if method == "state.snapshot" {
            let db = self.0.db.read()?;
            let network: String =
                db.query_row("SELECT network_id FROM identity", [], |row| row.get(0))?;
            if value["identity"]["deviceId"] != id
                || value["identity"]["networkId"] != network
                || value["cursor"].as_u64().is_none()
            {
                return Err(Error::new("invalid_snapshot", "Snapshot identity mismatch"));
            }
            db.execute("INSERT INTO network_cache VALUES(?,?,?,?,unixepoch()) ON CONFLICT(network,peer,fingerprint) DO UPDATE SET snapshot=excluded.snapshot,updated=excluded.updated WHERE json_extract(excluded.snapshot,'$.identity.nodeId')<>json_extract(snapshot,'$.identity.nodeId') OR json_extract(excluded.snapshot,'$.cursor')>=json_extract(snapshot,'$.cursor')",params![network,id,peer.fingerprint,serde_json::to_string(value)?])?;
        }
        Ok(value.clone())
    }

    fn sync_peer(&self, peer: Peer) -> Result<Value> {
        let failure = if peer.online {
            self.remote(&peer.device_id, "state.snapshot", json!({}))
                .err()
                .map(|e| e.code)
        } else {
            Some("peer_offline".to_string())
        };
        let cache=self.0.db.read()?.query_row("SELECT snapshot,updated FROM network_cache WHERE network=(SELECT network_id FROM identity) AND peer=? AND fingerprint=?",params![peer.device_id,peer.fingerprint],|r|Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?))).optional()?;
        let (snapshot, updated) = match cache {
            Some((text, ts)) => (serde_json::from_str::<Value>(&text)?, Some(ts)),
            None => (Value::Null, None),
        };
        Ok(json!({"peer":peer,"snapshot":snapshot,"lastSync":updated,"error":failure}))
    }

    fn network_list(&self) -> Result<Value> {
        let active = self.0.mesh.node();
        let peers = active.as_ref().map(|n| n.peers()).unwrap_or_default();
        let error = self.0.mesh.pairing.lock().unwrap().error.clone();
        let db = self.0.db.read()?;
        let (network, id, node): (String, String, String) = db.query_row(
            "SELECT network_id,device_id,node_id FROM identity",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        Ok(json!({
            "networkId":network, "deviceId":id, "nodeId":node, "configured":active.is_some(),
            "relayUrl":active.as_ref().map_or_else(|| PRODUCTION_RELAY.to_owned(), |node| node.relay_url()),
            "relayConnected":active.as_ref().is_some_and(|node| node.relay_connected()),
            "owner":active.is_some_and(|node|node.is_owner()), "peers":peers, "pairingError":error
        }))
    }

    fn enroll(&self, method: &str, params: &Value) -> Result<Value> {
        let mesh = &self.0.mesh;
        {
            let mut state = mesh.pairing.lock().unwrap();
            if state.busy || mesh.node().is_some() {
                return Err(Error::new(
                    "already_connected",
                    "Already configured or pairing",
                ));
            }
            *state = PairingState {
                busy: true,
                error: None,
            };
        }
        let result = (|| -> Result<Value> {
            if method == "network.create" {
                let relay = match params.get("relayUrl") {
                    None => PRODUCTION_RELAY,
                    Some(_) => field(params, "relayUrl")?,
                };
                Config::owner(relay, field(params, "deviceId")?)?.save(&mesh.profile)?;
                self.connect()?;
                return self.network_list();
            }
            let pairing = inf_transport::Pairing::begin_for(field(params, "token")?, Role::Node)?;
            let fp = pairing.fingerprint().to_string();
            let weak = Arc::downgrade(&self.0);
            std::thread::Builder::new()
                .name("inf-pair".into())
                .spawn(move || {
                    let result = pairing.finish();
                    if let Some(inner) = weak.upgrade() {
                        let core = Core(inner);
                        let mesh = &core.0.mesh;
                        let joined = result
                            .and_then(|config| config.save(&mesh.profile))
                            .map_err(Error::from)
                            .and_then(|_| core.connect());
                        *mesh.pairing.lock().unwrap() = PairingState {
                            busy: false,
                            error: joined.err().map(|e| e.message),
                        };
                    }
                })?;
            Ok(json!({"fingerprint":fp}))
        })();
        if result.is_err() || method == "network.create" {
            mesh.pairing.lock().unwrap().busy = false;
        }
        result
    }

    pub(crate) fn network(&self, method: &str, mut params: Value) -> Result<Value> {
        if method == "network.ping" {
            let device: String =
                self.0
                    .db
                    .read()?
                    .query_row("SELECT device_id FROM identity", [], |row| row.get(0))?;
            return Ok(json!({"deviceId":device}));
        }
        if method == "network.list" {
            return self.network_list();
        }
        if matches!(method, "network.create" | "network.join") {
            return self.enroll(method, &params);
        }
        let node = self
            .0
            .mesh
            .node()
            .ok_or_else(|| Error::new("not_paired", "No network configured"))?;
        match method {
            "network.invite" => {
                return Ok(json!(node.invite(
                    field(&params, "deviceId")?,
                    serde_json::from_value(params["role"].clone())?
                )?));
            }
            "network.pending" => return Ok(json!(node.pending())),
            "network.approve" => {
                node.approve(field(&params, "id")?, field(&params, "fingerprint")?)?;
                return Ok(Value::Null);
            }
            "network.cancel" => {
                node.cancel_invite(field(&params, "id")?)?;
                return Ok(Value::Null);
            }
            "network.revoke" => {
                let id = field(&params, "deviceId")?;
                node.revoke(id)?;
                self.0.db.write(|db| {
                    db.execute("DELETE FROM network_cache WHERE peer=?", [id])?;
                    db.execute("DELETE FROM shared_secret_sources WHERE peer=?", [id])?;
                    Ok(())
                })?;
                return Ok(Value::Null);
            }
            _ => {}
        }
        if method == "network.sync" {
            let peers = node.peers().into_iter().filter(|p| {
                p.role == Role::Node && params.get("peer").is_none_or(|id| id == &p.device_id)
            });
            return Ok(Value::Array(
                peers.map(|p| self.sync_peer(p)).collect::<Result<_>>()?,
            ));
        }
        let peer = device(&node, field(&params, "peer")?)?;
        if peer.role != Role::Node {
            return Err(denied());
        }
        let id = peer.device_id;
        match method {
            "network.call" => {
                let method = field(&params, "method")?;
                if !public(method) {
                    return Err(denied());
                }
                self.remote(&id, method, params["params"].clone())
            }
            "secrets.grant" => {
                if params.as_object().is_none_or(|obj| obj.len() != 4) {
                    return Err(Error::invalid("Expected peer, set, key and enabled"));
                }
                let set = field(&params, "set")?;
                let key = field(&params, "key")?;
                if !crate::resources::name(set) || !crate::resources::name(key) {
                    return Err(Error::invalid("Invalid secret set or key"));
                }
                let enabled = params["enabled"]
                    .as_bool()
                    .ok_or_else(|| Error::invalid("Expected enabled"))?;
                let sql = if enabled {
                    "INSERT INTO shared_secret_sources SELECT network_id,?,?,?,? FROM identity WHERE singleton=1 ON CONFLICT(network,stack,key) DO UPDATE SET peer=excluded.peer,fingerprint=excluded.fingerprint"
                } else {
                    "DELETE FROM shared_secret_sources WHERE network=(SELECT network_id FROM identity) AND peer=? AND fingerprint=? AND stack=? AND key=?"
                };
                self.0
                    .db
                    .read()?
                    .execute(sql, params![id, peer.fingerprint, set, key])?;
                Ok(json!({"enabled":enabled}))
            }
            "secrets.share" => {
                params.as_object_mut().unwrap().remove("peer");
                let payload = self.0.resources.export(params)?;
                let revision = payload["revision"].clone();
                self.remote(&id, "internal.secrets.install", payload)
                    .map_err(|e| match e.code.as_str() {
                        "peer_offline" | "outcome_unknown" => {
                            Error::new(&e.code, "Secret delivery not confirmed")
                        }
                        "revision_conflict" => {
                            Error::new("revision_conflict", "Secret revisions diverged")
                        }
                        _ => denied(),
                    })?;
                Ok(json!({"peer":id,"revision":revision}))
            }
            _ => Err(denied()),
        }
    }
}
