//! The replicated state is only a wake-up signal. Neither the form nor a
//! submitted value is a chat message, a provider answer or a SQLite row.
#[path = "agent.rs"]
pub(crate) mod agent;
#[path = "dotenv.rs"]
mod dotenv;
#[path = "file.rs"]
mod file;
#[cfg(test)]
#[path = "tests.rs"]
mod tests;

use crate::{chats, plugins, projects, storage::Store};
use anyhow::Result;
use dotenv::{Error, Values};
use file::Destination;
use inf_codes_sync::{ActionError, Host, Outcome, Snapshot};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    path::Path,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::runtime::Handle;

const MAX_PENDING: usize = 32;
const MAX_FIELDS: usize = 16;
const LIFETIME: Duration = Duration::from_secs(10 * 60);

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Request {
    chat_id: String,
    turn_id: Option<String>,
    names: Vec<String>,
    purpose: Option<String>,
    #[serde(default)]
    describe: BTreeMap<String, String>,
    write_env: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Ticket {
    chat_id: String,
    request_id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Submit {
    chat_id: String,
    request_id: String,
    values: Values,
}

fn parse<T: DeserializeOwned>(input: Value) -> Result<T, ActionError> {
    if !input.is_object() {
        return Err(ActionError::InvalidPayload);
    }
    serde_json::from_value(input).map_err(|_| ActionError::InvalidPayload)
}

fn valid_text(text: &str, max: usize) -> bool {
    !text.trim().is_empty() && text.len() <= max && !text.chars().any(char::is_control)
}

impl Request {
    fn validate(&self) -> Result<(), ActionError> {
        if !(1..=MAX_FIELDS).contains(&self.names.len())
            || self.names.iter().collect::<BTreeSet<_>>().len() != self.names.len()
            || !self.names.iter().all(|name| dotenv::valid_name(name))
            || self
                .purpose
                .as_deref()
                .is_some_and(|p| !valid_text(p, 1024))
            || self
                .describe
                .iter()
                .any(|(name, text)| !self.names.contains(name) || !valid_text(text, 512))
            || !valid_text(&self.chat_id, 128)
            || self
                .turn_id
                .as_deref()
                .is_some_and(|id| !valid_text(id, 128))
        {
            return Err(ActionError::InvalidPayload);
        }
        Ok(())
    }
}

#[derive(Clone)]
struct Scope {
    chat: String,
    turn: Option<String>,
    id: String,
    generation: (u64, String),
    expires: Instant,
}

impl Scope {
    fn active(&self, snapshot: &Snapshot) -> bool {
        let Some(entry) = snapshot
            .plugins
            .get("plugins")
            .and_then(|v| v.get("secrets"))
        else {
            return false;
        };
        let open = snapshot
            .plugins
            .get("chats")
            .and_then(Value::as_array)
            .is_some_and(|rows| {
                rows.iter()
                    .any(|chat| chat["id"] == self.chat && chat["archived"] != true)
            });
        open && self.expires > Instant::now()
            && entry["status"] == "enabled"
            && entry["revision"] == self.generation.0
            && entry["writer"] == self.generation.1
            && self.turn.as_ref().is_none_or(|id| {
                let Some(turn) = snapshot
                    .plugins
                    .get("providers")
                    .and_then(|v| v["turns"].get(&self.chat))
                else {
                    return false;
                };
                turn["id"] == *id && matches!(turn["status"].as_str(), Some("running" | "waiting"))
            })
    }

    fn live(&self, host: &Host) -> bool {
        self.active(&host.subscribe().borrow())
    }
}

struct Pending {
    scope: Scope,
    request: Request,
    destination: Destination,
}

impl Pending {
    fn details(&self) -> Value {
        let fields: Vec<_> = self
            .request
            .names
            .iter()
            .map(|name| json!({"name":name, "description":self.request.describe.get(name)}))
            .collect();
        json!({
            "chatId":self.scope.chat, "requestId":self.scope.id,
            "path":self.destination.path(), "purpose":self.request.purpose, "fields":fields
        })
    }
}

struct Receipt {
    scope: Scope,
    outcome: Value,
}

#[derive(Default)]
struct Requests {
    pending: BTreeMap<String, Pending>,
    completed: VecDeque<Receipt>,
}

impl Requests {
    fn publish(&self, host: &Host) -> Result<(), ActionError> {
        let ids: BTreeMap<_, _> = self
            .pending
            .iter()
            .map(|(chat, form)| (chat, &form.scope.id))
            .collect();
        host.publish("secrets", json!(ids))
    }

    fn find(&self, host: &Host, chat: &str, id: &str) -> Result<&Pending, ActionError> {
        self.pending
            .get(chat)
            .filter(|form| form.scope.id == id && form.scope.live(host))
            .ok_or(ActionError::Unavailable)
    }

    fn finish(&mut self, host: &Host, chat: &str, id: &str, outcome: Value) -> Outcome {
        let Some(form) = self.pending.get(chat).filter(|p| p.scope.id == id) else {
            return Err(ActionError::Unavailable);
        };
        self.completed.push_back(Receipt {
            scope: form.scope.clone(),
            outcome,
        });
        if self.completed.len() > 64 {
            self.completed.pop_front();
        }
        self.pending.remove(chat);
        self.publish(host)?;
        Ok(json!(true))
    }

    fn status(&self, host: &Host, ticket: Ticket, generation: (u64, String)) -> Outcome {
        if let Some(done) = self.completed.iter().find(|r| {
            r.scope.id == ticket.request_id
                && r.scope.chat == ticket.chat_id
                && r.scope.generation == generation
        }) {
            return Ok(done.outcome.clone());
        }
        self.find(host, &ticket.chat_id, &ticket.request_id)?;
        Ok(json!({"status":"pending"}))
    }

    fn submit(&mut self, host: &Host, input: Submit) -> Outcome {
        let form = self.find(host, &input.chat_id, &input.request_id)?;
        let names = &form.request.names;
        let view = host.subscribe();
        let result = match form.destination.write(names, &input.values, || {
            let snapshot = view.borrow();
            form.scope.active(&snapshot).then_some(snapshot)
        }) {
            Ok(edit) => json!({
                "status":"written",
                "result":{"path":form.destination.path(), "names":names,
                    "added":edit.added, "updated":edit.updated, "unchanged":edit.unchanged}
            }),
            Err(Error::InvalidValue) => return Err(ActionError::InvalidPayload),
            Err(Error::Conflict | Error::Ambiguous) => json!({"status":"conflict"}),
            Err(Error::File) => json!({"status":"failed"}),
        };
        self.finish(host, &input.chat_id, &input.request_id, result.clone())?;
        Ok(result)
    }
}

fn open(
    requests: &Arc<Mutex<Requests>>,
    store: &Store,
    workspace: &Path,
    host: &Host,
    input: Value,
) -> Outcome {
    let generation = plugins::enabled(host, "secrets")?;
    let request: Request = parse(input)?;
    request.validate()?;
    let mut random = [0; 16];
    getrandom::fill(&mut random).map_err(|_| ActionError::Failed)?;
    let scope = Scope {
        id: hex::encode(random),
        chat: request.chat_id.clone(),
        turn: request.turn_id.clone(),
        generation,
        expires: Instant::now() + LIFETIME,
    };
    if !scope.live(host) {
        return Err(ActionError::Unavailable);
    }
    let root = match chats::project_id(store, &scope.chat)? {
        Some(id) => projects::resolve_folder(store, &id, true)?,
        None if workspace.is_absolute() => workspace
            .canonicalize()
            .map_err(|_| ActionError::Unavailable)?,
        None => return Err(ActionError::Unavailable),
    };
    let destination = match Destination::prepare(root, &request.write_env, &request.names) {
        Ok(file) => file,
        Err(Error::Ambiguous) => return Ok(json!({"status":"ambiguous"})),
        Err(_) => return Err(ActionError::InvalidPayload),
    };
    let runtime = Handle::try_current().map_err(|_| ActionError::Unavailable)?;
    let mut changes = host.subscribe();
    let mut inner = requests.lock().expect("secret requests");
    if !scope.live(host) {
        return Err(ActionError::Unavailable);
    }
    if inner.pending.len() >= MAX_PENDING
        || inner
            .pending
            .get(&scope.chat)
            .is_some_and(|p| p.scope.live(host))
    {
        return Err(ActionError::Busy);
    }
    inner.pending.insert(
        scope.chat.clone(),
        Pending {
            scope: scope.clone(),
            request,
            destination,
        },
    );
    if let Err(error) = inner.publish(host) {
        inner.pending.remove(&scope.chat);
        return Err(error);
    }

    let receipt = json!({"requestId":scope.id});
    let requests = requests.clone();
    let host = host.clone();
    runtime.spawn(async move {
        // Expire abandoned forms and revoke them on chat or turn closure
        // and on a change of the plugin's installation generation.
        let changed = changes.wait_for(|snapshot| {
            snapshot
                .plugins
                .get("secrets")
                .and_then(|v| v.get(&scope.chat))
                .is_none_or(|id| *id != scope.id)
                || !scope.active(snapshot)
        });
        let _ = tokio::time::timeout(LIFETIME, changed).await;
        let _ = requests.lock().expect("secret requests").finish(
            &host,
            &scope.chat,
            &scope.id,
            json!({"status":"cancelled"}),
        );
    });
    Ok(receipt)
}

pub(crate) fn install(host: &mut Host, store: Arc<Store>, workspace: &Path) -> Result<()> {
    let requests = Arc::new(Mutex::new(Requests::default()));
    let active = requests.clone();
    let workspace = workspace.to_owned();
    host.register("secrets", "request", move |host, payload| {
        open(&active, &store, &workspace, host, payload)
    })?;
    let active = requests.clone();
    host.register_query("secrets", "details", move |host, payload| {
        plugins::enabled(host, "secrets")?;
        let ticket: Ticket = parse(payload)?;
        Ok(active
            .lock()
            .expect("secret requests")
            .find(host, &ticket.chat_id, &ticket.request_id)?
            .details())
    })?;
    let active = requests.clone();
    host.register_query("secrets", "status", move |host, payload| {
        let generation = plugins::enabled(host, "secrets")?;
        active
            .lock()
            .expect("secret requests")
            .status(host, parse(payload)?, generation)
    })?;
    let active = requests.clone();
    host.register("secrets", "cancel", move |host, payload| {
        plugins::enabled(host, "secrets")?;
        let ticket: Ticket = parse(payload)?;
        active.lock().expect("secret requests").finish(
            host,
            &ticket.chat_id,
            &ticket.request_id,
            json!({"status":"cancelled"}),
        )
    })?;
    host.register("secrets", "submit", move |host, payload| {
        plugins::enabled(host, "secrets")?;
        requests
            .lock()
            .expect("secret requests")
            .submit(host, parse(payload)?)
    })
}
