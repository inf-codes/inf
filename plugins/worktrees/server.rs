//! Worktree selection is a separate, optional user capability. Inf Control
//! may prepare the very same plans but cannot call the interactive UI actions.
use super::{Store, git, parse, resolve};
use crate::{chats, plugins};
use inf_codes_sync::{ActionError, Host, Outcome};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    ops::Deref,
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};

#[cfg(all(test, unix))]
#[path = "fixture.rs"]
pub(crate) mod fixture;
#[path = "status.rs"]
mod status;
#[cfg(all(test, unix))]
#[path = "tests.rs"]
mod tests;

const ID: &str = "worktrees";
const INVALID: ActionError = ActionError::Unavailable;
type Result<T> = std::result::Result<T, ActionError>;

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Access {
    node_id: String,
    scope: String,
    revision: u64,
    writer: String,
}

impl Access {
    pub fn read(host: &Host) -> Result<Self> {
        let (revision, writer) = plugins::enabled(host, ID)?;
        plugins::enabled(host, "projects")?;
        plugins::enabled(host, "chats")?;
        let changes = host.subscribe();
        let data = &changes.borrow().plugins;
        let node = data.get("node").ok_or(INVALID)?["id"]
            .as_str()
            .ok_or(INVALID)?;
        let scope = data.get("settings").ok_or(INVALID)?["scope"]
            .as_str()
            .filter(|s| s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit()))
            .ok_or(INVALID)?;
        Ok(Self {
            node_id: node.into(),
            scope: scope.into(),
            revision,
            writer,
        })
    }

    pub fn check(&self, host: &Host) -> Result<()> {
        if Self::read(host)? != *self {
            return Err(ActionError::Forbidden);
        }
        Ok(())
    }

    pub fn list(&self, store: &Store, host: &Host, project: &str) -> Result<Vec<Value>> {
        self.check(host)?;
        let rows = git::list(store, project)?;
        self.check(host)?;
        Ok(rows)
    }

    pub fn plan(&self, store: &Store, host: &Host, project: &str, choice: &str) -> Result<Plan> {
        self.check(host)?;
        let tree = git::plan(store, project, choice)?;
        self.check(host)?;
        Ok(Plan {
            access: self.clone(),
            tree,
        })
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub(crate) struct Plan {
    pub access: Access,
    tree: git::Plan,
}

impl Deref for Plan {
    type Target = git::Plan;
    fn deref(&self) -> &Self::Target {
        &self.tree
    }
}

impl Plan {
    pub fn check_checkout(&self, host: &Host) -> Result<()> {
        self.access.check(host)?;
        self.tree.check_checkout()
    }

    pub fn details(&self) -> Value {
        json!({
            "create":self.create, "source":self.source, "path":self.path,
            "branch":self.branch, "base":self.base
        })
    }

    pub fn materialize(
        &self,
        store: &Store,
        host: &Host,
        project: &str,
        reserve: impl FnOnce() -> Result<()>,
        allowed: impl Fn() -> Result<()>,
    ) -> Result<String> {
        self.access.check(host)?;
        git::materialize(
            store,
            host,
            project,
            self,
            || {
                self.access.check(host)?;
                reserve()
            },
            || {
                self.access.check(host)?;
                allowed()
            },
        )
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct List {
    address: Access,
    project_id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Preview {
    address: Access,
    project_id: String,
    choice: String,
    title: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Decision {
    address: Access,
    project_id: String,
    proof: String,
}

// Keep a read-only receipt across a reconnect, never the decision itself.
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Lookup {
    address: Access,
    project_id: String,
    receipt: String,
}

impl Lookup {
    fn from_decision(decision: Decision) -> Result<Self> {
        if decision.proof.len() != 48 || !decision.proof.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Err(ActionError::InvalidPayload);
        }
        Ok(Self {
            receipt: hex::encode(Sha256::digest(decision.proof)),
            address: decision.address,
            project_id: decision.project_id,
        })
    }

    fn key(&self, host: &Host) -> String {
        hex::encode(Sha256::digest(
            json!([self.address, host.phone_id(), self.project_id, self.receipt]).to_string(),
        ))
    }
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn failed(_: rusqlite::Error) -> ActionError {
    ActionError::Failed
}

fn name(db: &Connection, project: &str) -> Result<String> {
    db.query_row(
        "SELECT name FROM projects WHERE id=?1 AND listed",
        [project],
        |row| row.get(0),
    )
    .map_err(|_| INVALID)
}

fn list(store: &Store, host: &Host, req: List) -> Outcome {
    req.address.check(host)?;
    let project = store
        .with_connection(|db| Ok(name(db, &req.project_id)))
        .map_err(failed)??;
    let path = resolve(store, &req.project_id)?;
    let rows = git::registered(&path, &req.project_id)?
        .into_iter()
        .map(|p| json!({"id":p.key,"branch":p.branch,"base":p.base,"path":p.path,"current":p.path==p.source}))
        .collect::<Vec<_>>();
    req.address.check(host)?;
    let result = json!({
        "address":req.address, "projectId":req.project_id, "project":project, "trees":rows
    });
    if result.to_string().len() > 512 * 1024 {
        return Err(ActionError::Unavailable);
    }
    Ok(result)
}

// Plans live only on this computer and expire on restart. A durable receipt
// keeps a repeated decision from creating another branch or another chat.
#[derive(Clone)]
struct Review {
    plan: Plan,
    project: String,
    name: String,
    chat: chats::Chat,
    expires_at: u64,
}

impl Review {
    fn check(&self, host: &Host, db: &Connection) -> Result<()> {
        self.plan.access.check(host)?;
        if now() >= self.expires_at || name(db, &self.project)? != self.name {
            return Err(INVALID);
        }
        Ok(())
    }
}

type Reviews = Mutex<BTreeMap<String, Review>>;

fn preview(store: &Store, reviews: &Reviews, host: &Host, req: Preview) -> Outcome {
    req.address.check(host)?;
    if req.title.chars().any(char::is_control) || req.choice.len() > 80 {
        return Err(ActionError::InvalidPayload);
    }
    let chat = chats::named_chat(&req.title, None)?;
    let project = store
        .with_connection(|db| Ok(name(db, &req.project_id)))
        .map_err(failed)??;
    let plan = req
        .address
        .plan(store, host, &req.project_id, &req.choice)?;
    let mut random = [0; 24];
    getrandom::fill(&mut random).map_err(|_| ActionError::Failed)?;
    let proof = hex::encode(random);
    let lookup = Lookup::from_decision(Decision {
        address: req.address.clone(),
        project_id: req.project_id.clone(),
        proof: proof.clone(),
    })?;
    let expires_at = now() + 15 * 60 * 1000;
    let result = json!({
        "address":req.address, "projectId":req.project_id, "project":project,
        "chatId":chat.id, "title":chat.title, "choice":req.choice,
        "tree":plan.details(), "proof":proof, "receipt":lookup.receipt, "expiresAt":expires_at
    });
    let mut pending = reviews.lock().map_err(|_| ActionError::Failed)?;
    pending.retain(|_, row| row.expires_at > now() && row.plan.access == req.address);
    if pending.len() >= 128 {
        return Err(ActionError::Busy);
    }
    pending.insert(
        lookup.key(host),
        Review {
            plan,
            project: req.project_id,
            name: project,
            chat,
            expires_at,
        },
    );
    Ok(result)
}

fn receipt(store: &Store, host: &Host, req: &Lookup) -> Result<Option<Value>> {
    req.address.check(host)?;
    if req.receipt.len() != 64 || !req.receipt.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(ActionError::InvalidPayload);
    }
    let id = req.key(host);
    let row = store
        .with_connection(|db| {
            db.query_row(
                "SELECT chat,complete FROM worktree_requests WHERE id=?1",
                [id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?)),
            )
            .optional()
        })
        .map_err(failed)?;
    req.address.check(host)?;
    match row {
        None => Ok(None),
        Some((_, false)) => Err(ActionError::OutcomeUnknown),
        Some((chat, true)) => Ok(Some(
            json!({"address":req.address,"projectId":req.project_id,"chatId":chat}),
        )),
    }
}

fn confirm(store: &Store, reviews: &Reviews, host: &Host, req: Decision) -> Outcome {
    let req = Lookup::from_decision(req)?;
    if let Some(done) = receipt(store, host, &req)? {
        return Ok(done);
    }
    let id = req.key(host);
    let review = reviews
        .lock()
        .map_err(|_| ActionError::Failed)?
        .get(&id)
        .cloned()
        .ok_or(INVALID)?;
    let check = || {
        store
            .with_connection(|db| Ok(review.check(host, db)))
            .map_err(failed)?
    };
    check()?;
    let reserve = || {
        store
            .with_connection(|db| {
                Ok(review.check(host, db).and_then(|_| {
                    let inserted = db
                        .execute(
                            "INSERT OR IGNORE INTO worktree_requests(id,chat) VALUES (?1,?2)",
                            params![id, review.chat.id],
                        )
                        .map_err(failed)?;
                    if inserted == 1 {
                        Ok(())
                    } else {
                        Err(ActionError::Busy)
                    }
                }))
            })
            .map_err(failed)?
    };
    let project = review
        .plan
        .materialize(store, host, &review.project, reserve, check)?;
    review.plan.check_checkout(host)?;
    let mut chat = review.chat.clone();
    chat.project_id = Some(project);
    chats::create(store, host, chat, |tx| {
        review.check(host, tx)?;
        if tx
            .execute(
                "UPDATE worktree_requests SET complete=1 WHERE id=?1 AND complete=0 AND chat=?2",
                params![id, review.chat.id],
            )
            .map_err(failed)?
            != 1
        {
            return Err(ActionError::Busy);
        }
        Ok(())
    })?;
    Ok(json!({"address":req.address,"projectId":req.project_id,"chatId":review.chat.id}))
}

pub(super) fn install(host: &mut Host, store: Arc<Store>) -> anyhow::Result<()> {
    store.with_connection(|db| {
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS worktree_requests (
            id TEXT PRIMARY KEY, chat TEXT NOT NULL, complete INTEGER NOT NULL DEFAULT 0
         ) WITHOUT ROWID;",
        )
    })?;
    host.publish(ID, json!({"version":1}))
        .map_err(|_| anyhow::anyhow!("Invalid worktree state"))?;
    status::register(host, store.clone())?;
    let owner = store.clone();
    host.register_query(ID, "list", move |host, payload| {
        list(&owner, host, parse(payload)?)
    })?;
    let reviews = Arc::new(Reviews::default());
    let owner = store.clone();
    let pending = reviews.clone();
    host.register_query(ID, "preview", move |host, payload| {
        preview(&owner, &pending, host, parse(payload)?)
    })?;
    let owner = store.clone();
    host.register_query(ID, "result", move |host, payload| {
        receipt(&owner, host, &parse(payload)?)?.ok_or(INVALID)
    })?;
    host.register(ID, "confirm", move |host, payload| {
        confirm(&store, &reviews, host, parse(payload)?)
    })?;
    Ok(())
}
