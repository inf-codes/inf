#[path = "journal.rs"]
mod journal;
#[path = "stream.rs"]
mod stream;

pub(crate) use journal::busy;

use crate::{chats, storage::Store};
use anyhow::{Result, anyhow};
use inf_codes_providers::{Control, Engine, Kind, Provider};
use inf_codes_sync::{ActionError, Host, Outcome};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};
use tokio::runtime::{Builder, Handle};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Select {
    id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    id: String,
    text: String,
    request_id: String,
    provider: String,
    model: Option<String>,
    effort: Option<String>,
    service_tier: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Cancel {
    id: String,
    turn_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Respond {
    id: String,
    turn_id: String,
    permission_id: String,
    allow: bool,
}

#[derive(Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum TurnStatus {
    Running,
    Waiting,
    Cancelling,
    Cancelled,
    Completed,
    Failed,
    Interrupted,
}

#[derive(Serialize, Deserialize)]
struct Permission {
    id: String,
    tool: String,
    description: String,
}

#[derive(Serialize, Deserialize)]
struct Tool {
    id: String,
    name: String,
    status: String,
}

#[derive(Serialize, Deserialize)]
struct Usage {
    input: u64,
    output: u64,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Turn {
    id: String,
    provider: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    effort: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    service_tier: Option<String>,
    status: TurnStatus,
    text: String,
    thinking: String,
    tools: Vec<Tool>,
    permissions: Vec<Permission>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    usage: Option<Usage>,
}

impl Request {
    fn new_turn(&self) -> Result<Turn, ActionError> {
        fn valid(s: &str, limit: usize) -> bool {
            !s.is_empty()
                && s.len() <= limit
                && s.trim() == s
                && !s.starts_with('-')
                && !s.chars().any(char::is_control)
        }
        if self.text.trim().is_empty()
            || self.text.chars().count() > chats::TEXT_LIMIT
            || !valid(&self.request_id, 128)
            || !valid(&self.id, 128)
            || !valid(&self.provider, 64)
            || self.model.as_ref().is_some_and(|s| !valid(s, 256))
            || self.effort.as_ref().is_some_and(|s| !valid(s, 64))
            || self
                .service_tier
                .as_deref()
                .is_some_and(|s| !matches!(s, "default" | "fast" | "ultrafast"))
        {
            return Err(ActionError::InvalidPayload);
        }
        let mut bytes = [0; 16];
        getrandom::fill(&mut bytes).map_err(|_| ActionError::Failed)?;
        Ok(Turn {
            id: hex::encode(bytes),
            provider: self.provider.clone(),
            model: self.model.clone(),
            effort: self.effort.clone(),
            service_tier: self.service_tier.clone(),
            status: TurnStatus::Running,
            text: String::new(),
            thinking: String::new(),
            tools: Vec::new(),
            permissions: Vec::new(),
            usage: None,
            error: None,
        })
    }
}

struct State {
    catalog: Vec<Provider>,
    disabled: BTreeSet<String>,
    turns: BTreeMap<String, Turn>,
    running: BTreeMap<String, Control>,
    loading: BTreeMap<String, Arc<OnceLock<Outcome>>>,
}

impl State {
    fn item(&self, provider: &Provider) -> Value {
        let mut item = json!(provider);
        item["enabled"] = json!(!self.disabled.contains(&provider.id));
        item
    }

    fn items(&self) -> Vec<Value> {
        self.catalog
            .iter()
            .map(|provider| self.item(provider))
            .collect()
    }

    fn publish(&self, host: &Host) -> Result<(), ActionError> {
        host.publish(
            "providers",
            json!({"items":self.items(),"turns":self.turns}),
        )
    }

    fn available(&self, id: &str) -> Result<&Provider, ActionError> {
        if self.disabled.contains(id) {
            return Err(ActionError::Forbidden);
        }
        self.catalog
            .iter()
            .find(|p| p.id == id && p.available)
            .ok_or(ActionError::Unavailable)
    }

    fn control(&self, id: &str, turn_id: &str) -> Result<&Control, ActionError> {
        if !self
            .turns
            .get(id)
            .is_some_and(|t| t.id == turn_id && t.status != TurnStatus::Cancelling)
        {
            return Err(ActionError::Unavailable);
        }
        self.running.get(id).ok_or(ActionError::Unavailable)
    }
}

struct Runtime {
    engine: Engine,
    store: Arc<Store>,
    state: Mutex<State>,
}

fn parse<T: DeserializeOwned>(payload: Value) -> Result<T, ActionError> {
    serde_json::from_value(payload).map_err(|_| ActionError::InvalidPayload)
}

impl Runtime {
    fn list(&self, host: &Host, payload: Value) -> Outcome {
        if !payload.is_null() {
            return Err(ActionError::InvalidPayload);
        }
        let catalog = self.engine.list();
        let mut state = self.state.lock().expect("provider state");
        if catalog != state.catalog {
            state.catalog = catalog;
            state.publish(host)?;
        }
        Ok(json!(state.items()))
    }

    fn enable(&self, host: &Host, id: &str, enabled: bool) -> Outcome {
        let mut state = self.state.lock().expect("provider state");
        let index = state
            .catalog
            .iter()
            .position(|p| p.id == id)
            .ok_or(ActionError::Unavailable)?;
        if !enabled
            && state
                .running
                .keys()
                .any(|chat| state.turns[chat].provider == id)
        {
            return Err(ActionError::Busy);
        }
        journal::toggle(&self.store, id, enabled)?;
        if enabled {
            state.disabled.remove(id);
        } else {
            state.disabled.insert(id.to_owned());
        }
        state.publish(host)?;
        Ok(state.item(&state.catalog[index]))
    }

    fn models(&self, id: String) -> Outcome {
        // Simultaneous menus and React StrictMode mounts must observe the
        // same result. A completed request (including failure) is never cached.
        let query = {
            let mut state = self.state.lock().expect("provider state");
            state.available(&id)?;
            if state.loading.len() >= 4 && !state.loading.contains_key(&id) {
                return Err(ActionError::Busy);
            }
            let query = state.loading.entry(id.clone()).or_default();
            // The map owns one reference, each blocked dispatch owns one more.
            if Arc::strong_count(query) > 16 {
                return Err(ActionError::Busy);
            }
            query.clone()
        };
        let outcome = query.get_or_init(|| self.read_models(&id));
        let mut state = self.state.lock().expect("provider state");
        if state
            .loading
            .get(&id)
            .is_some_and(|active| Arc::ptr_eq(active, &query))
        {
            state.loading.remove(&id);
        }
        state.available(&id)?;
        drop(state);
        outcome.clone()
    }

    fn read_models(&self, id: &str) -> Outcome {
        // Host handlers are synchronous even when a CLI query needs an async
        // process. Use a bounded query worker; no registry lock is held here.
        std::thread::scope(|scope| {
            std::thread::Builder::new()
                .name("provider-models".into())
                .spawn_scoped(scope, || {
                    let rt = Builder::new_current_thread()
                        .enable_all()
                        .build()
                        .map_err(|_| ActionError::Failed)?;
                    let models = rt
                        .block_on(async {
                            tokio::time::timeout(Duration::from_secs(20), self.engine.models(id))
                                .await
                        })
                        .map_err(|_| ActionError::Unavailable)?
                        .map_err(|_| ActionError::Failed)?;
                    let data = json!(models);
                    if serde_json::to_vec(&data)
                        .map_err(|_| ActionError::Failed)?
                        .len()
                        > 512 * 1024
                    {
                        return Err(ActionError::Failed);
                    }
                    Ok(data)
                })
                .map_err(|_| ActionError::Busy)?
                .join()
                .map_err(|_| ActionError::Failed)?
        })
    }

    fn start(self: &Arc<Self>, host: &Host, request: Request) -> Outcome {
        let turn = request.new_turn()?;
        let mut state = self.state.lock().expect("provider state");
        if let Some(receipt) = journal::replay(&self.store, &request)? {
            return Ok(receipt);
        }
        let provider = state.available(&request.provider)?;
        if request.service_tier.as_deref() == Some("ultrafast") && provider.kind != Kind::Codex {
            return Err(ActionError::InvalidPayload);
        }
        if state.running.contains_key(&request.id) || state.running.len() >= 16 {
            return Err(ActionError::Busy);
        }

        let runtime = Handle::try_current().map_err(|_| ActionError::Unavailable)?;
        let session_id = journal::session(&self.store, &request.id, &request.provider)?;
        // Commit before spawning any process. A failure after this point must
        // return the receipt and expose the failure through the turn status.
        let receipt = journal::begin(&self.store, host, &request, &turn)?;
        let chat = request.id;
        state.turns.insert(chat.clone(), turn);
        if state.publish(host).is_err() {
            self.finish(
                &mut state,
                host,
                &chat,
                TurnStatus::Failed,
                Some("storage_failed".into()),
                String::new(),
            );
            return Ok(receipt);
        }

        let run = self.engine.start(inf_codes_providers::Turn {
            provider: request.provider,
            prompt: request.text,
            model: request.model,
            effort: request.effort,
            service_tier: request.service_tier,
            session_id,
        });
        match run {
            Ok(run) => {
                state.running.insert(chat.clone(), run.control);
                let manager = self.clone();
                let host = host.clone();
                runtime.spawn(async move { manager.stream(host, chat, run.events).await });
            }
            Err(_) => self.finish(
                &mut state,
                host,
                &chat,
                TurnStatus::Failed,
                Some("provider_unavailable".into()),
                String::new(),
            ),
        }
        Ok(receipt)
    }

    fn cancel(&self, host: &Host, req: Cancel) -> Outcome {
        let mut state = self.state.lock().expect("provider state");
        state.control(&req.id, &req.turn_id)?.cancel();
        let turn = state.turns.get_mut(&req.id).expect("live turn");
        turn.permissions.clear();
        turn.status = TurnStatus::Cancelling;
        state.publish(host)?;
        Ok(json!(true))
    }

    fn respond(&self, host: &Host, req: Respond) -> Outcome {
        let mut state = self.state.lock().expect("provider state");
        let control = state.control(&req.id, &req.turn_id)?;
        if !state.turns[&req.id]
            .permissions
            .iter()
            .any(|p| p.id == req.permission_id)
            || !control.respond(&req.permission_id, req.allow)
        {
            return Err(ActionError::Unavailable);
        }
        let turn = state.turns.get_mut(&req.id).expect("live turn");
        turn.permissions.clear();
        turn.status = TurnStatus::Running;
        state.publish(host)?;
        Ok(json!(true))
    }
}

pub(crate) fn install(host: &mut Host, store: Arc<Store>, engine: Engine) -> Result<()> {
    let (turns, disabled) = journal::restore(&store)?;
    let state = State {
        catalog: engine.list(),
        disabled,
        turns,
        running: BTreeMap::new(),
        loading: BTreeMap::new(),
    };
    state
        .publish(host)
        .map_err(|_| anyhow!("Invalid provider metadata"))?;
    let runtime = Arc::new(Runtime {
        engine,
        store,
        state: Mutex::new(state),
    });
    let r = runtime.clone();
    host.register("providers", "list", move |host, payload| {
        r.list(host, payload)
    })?;
    let r = runtime.clone();
    host.register_query("providers", "models", move |_, payload| {
        r.models(parse::<Select>(payload)?.id)
    })?;
    for (name, enabled) in [("enable", true), ("disable", false)] {
        let r = runtime.clone();
        host.register("providers", name, move |host, payload| {
            r.enable(host, &parse::<Select>(payload)?.id, enabled)
        })?;
    }
    let r = runtime.clone();
    host.register("providers", "send", move |host, payload| {
        r.start(host, parse(payload)?)
    })?;
    let r = runtime.clone();
    host.register("providers", "cancel", move |host, payload| {
        r.cancel(host, parse(payload)?)
    })?;
    host.register("providers", "respond", move |host, payload| {
        runtime.respond(host, parse(payload)?)
    })?;
    Ok(())
}
