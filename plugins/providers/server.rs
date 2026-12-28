#[path = "actions.rs"]
mod actions;
#[path = "activity.rs"]
mod activity;
#[path = "../ask-user-question/server.rs"]
mod ask_user_question;
#[path = "../automations/turns.rs"]
mod automation_turns;
#[path = "commands.rs"]
mod commands;
#[path = "../composer-predictions/server.rs"]
mod composer_predictions;
#[path = "environment.rs"]
mod environment;
#[path = "history.rs"]
mod history;
#[path = "images.rs"]
mod images;
#[path = "../inf-control/server.rs"]
mod inf_control;
#[path = "interactions.rs"]
mod interactions;
#[path = "journal.rs"]
mod journal;
#[path = "queue.rs"]
mod queue;
#[path = "stream.rs"]
mod stream;
#[path = "subagents.rs"]
mod subagents;
#[path = "text.rs"]
mod text;
#[path = "../chat-title-generation/server.rs"]
mod titles;

pub(crate) use journal::{busy, fork_parents};

use crate::{chats, concurrency_limit, storage::Store};
use anyhow::{Result, anyhow};
use inf_codes_providers::{
    Attachment, Control, Engine, Kind, PermissionMode, Provider, SkillMention, valid_skills,
};
use inf_codes_sync::{ActionError, Host, Outcome};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};
use tokio::runtime::{Builder, Handle};

pub(crate) const MAX_RUNNING: usize = 16;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Select {
    id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CatalogQuery {
    id: String,
    chat_id: Option<String>,
    project_id: Option<String>,
}

#[derive(Clone, Eq, PartialEq, Ord, PartialOrd)]
struct QueryKey {
    method: &'static str,
    provider: String,
    project: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    id: String,
    #[serde(default)]
    text: String,
    #[serde(default)]
    attachments: Vec<String>,
    #[serde(default)]
    skills: Vec<SkillMention>,
    request_id: String,
    provider: String,
    model: Option<String>,
    effort: Option<String>,
    service_tier: Option<String>,
    prompt_mode: Option<String>,
    permission_mode: Option<PermissionMode>,
    session_options: Option<Value>,
    #[serde(skip)]
    retry_of: Option<String>,
    #[serde(skip)]
    from_question: bool,
    #[serde(skip)]
    automation: Option<crate::automations::Ticket>,
    #[serde(skip)]
    control: Option<inf_control::Ticket>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Target {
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

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum TurnStatus {
    Queued,
    Running,
    Waiting,
    Cancelling,
    Cancelled,
    Completed,
    Failed,
    Interrupted,
}

#[derive(Clone, Serialize, Deserialize)]
struct Permission {
    id: String,
    tool: String,
    description: String,
}

#[derive(Clone, Serialize, Deserialize)]
struct Tool {
    id: String,
    name: String,
    status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    position: Option<history::Position>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Usage {
    input: u64,
    output: u64,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Turn {
    id: String,
    #[serde(skip)]
    automated: bool,
    #[serde(skip)]
    offer: crate::automations::agent::Offer,
    #[serde(skip)]
    control: Option<Box<inf_control::Offer>>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    delegated: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    automation_proposal: Option<(u64, String)>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    skills: Vec<SkillMention>,
    provider: String,
    // A configured provider ID can be reused for a different backend later.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    provider_kind: Option<Kind>,
    // The requested provider may still be queued. Null means no known launch.
    #[serde(default)]
    last_run_provider: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    effort: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    service_tier: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    prompt_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    permission_mode: Option<PermissionMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    session_options: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    retry_of: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    fork_of: Option<String>,
    status: TurnStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    queue: Option<queue::Position>,
    text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    text_start: Option<usize>,
    thinking: String,
    tools: Vec<Tool>,
    #[serde(skip)]
    running_commands: commands::RunningCommands,
    #[serde(default)]
    activities: Vec<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    context: Option<activity::ContextUsage>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    subagents: Vec<subagents::Subagent>,
    #[serde(default)]
    activity_revision: u64,
    permissions: Vec<Permission>,
    #[serde(skip_serializing_if = "Option::is_none")]
    question: Option<interactions::Question>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    usage: Option<Usage>,
    #[serde(skip)]
    history: history::History,
}

fn valid(s: &str, limit: usize) -> bool {
    !s.is_empty()
        && s.len() <= limit
        && s.trim() == s
        && !s.starts_with('-')
        && !s.chars().any(char::is_control)
}

fn random_id() -> Result<String, ActionError> {
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes).map_err(|_| ActionError::Failed)?;
    Ok(hex::encode(bytes))
}

impl Request {
    fn new_turn(&self) -> Result<Turn, ActionError> {
        if (self.text.trim().is_empty() && self.attachments.is_empty())
            || !chats::attachments::valid_ids(&self.attachments)
            || !chats::prompt_fits(&self.text, self.from_question)
            || !valid(&self.request_id, 128)
            || self.request_id.starts_with("automation:") != self.automation.is_some()
            || self.request_id.starts_with("inf-control:") != self.control.is_some()
            || !valid(&self.id, 128)
            || !valid(&self.provider, 64)
            || self.model.as_ref().is_some_and(|s| !valid(s, 256))
            || self.effort.as_ref().is_some_and(|s| !valid(s, 64))
            || self.prompt_mode.as_deref().is_some_and(|s| s != "plan")
            || self
                .session_options
                .as_ref()
                .is_some_and(|options| !interactions::options_allowed(options))
            || self
                .service_tier
                .as_deref()
                .is_some_and(|s| !matches!(s, "default" | "fast" | "ultrafast"))
        {
            return Err(ActionError::InvalidPayload);
        }
        Ok(Turn {
            id: random_id()?,
            automated: self.automation.is_some(),
            offer: Default::default(),
            control: None,
            delegated: self.control.is_some(),
            automation_proposal: None,
            skills: self.skills.clone(),
            provider: self.provider.clone(),
            provider_kind: None,
            last_run_provider: None,
            model: self.model.clone(),
            effort: self.effort.clone(),
            service_tier: self.service_tier.clone(),
            prompt_mode: self.prompt_mode.clone(),
            permission_mode: self.permission_mode,
            session_options: self.session_options.clone(),
            retry_of: self.retry_of.clone(),
            fork_of: None,
            status: TurnStatus::Running,
            queue: None,
            text: String::new(),
            text_start: None,
            thinking: String::new(),
            tools: Vec::new(),
            running_commands: Default::default(),
            activities: Vec::new(),
            context: None,
            subagents: Vec::new(),
            activity_revision: 0,
            permissions: Vec::new(),
            question: None,
            usage: None,
            error: None,
            history: history::History::default(),
        })
    }
}

struct State {
    catalog: Vec<Provider>,
    disabled: BTreeSet<String>,
    turns: BTreeMap<String, Turn>,
    running: BTreeMap<String, Control>,
    queue: queue::Queue,
    forks: BTreeMap<String, String>,
    loading: BTreeMap<QueryKey, Arc<OnceLock<Outcome>>>,
    text_catalog: text::Catalog,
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

    fn snapshot(&self) -> Value {
        let mut budget = subagents::SETTLED_BYTES;
        // Idle chats share a small preview budget. Their complete image
        // descriptors are always available via details, even if omitted here.
        let mut previews = 32 * 1024_usize;
        let turns = self
            .turns
            .iter()
            .map(|(chat, turn)| {
                let mut row = turn.snapshot(&mut budget);
                if !turn.status.active() && !turn.activities.is_empty() {
                    let bytes = serde_json::to_vec(&turn.activities)
                        .expect("activities")
                        .len();
                    if bytes > previews {
                        row["activities"] = json!([]);
                    } else {
                        previews -= bytes;
                    }
                }
                (chat.clone(), row)
            })
            .collect();
        let mut snapshot = json!({"items":self.items()});
        snapshot["turns"] = Value::Object(turns);
        snapshot
    }

    fn publish(&self, host: &Host) -> Result<(), ActionError> {
        host.publish("providers", self.snapshot())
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

pub(crate) fn computer_use_session(
    store: &Store,
    chat: &str,
    provider: &str,
) -> Result<Option<String>, ActionError> {
    journal::session(store, chat, provider)
}

pub(crate) struct Runtime {
    pub(crate) computer_use: Arc<crate::computer_use::ComputerUse>,
    engine: Engine,
    limits: Arc<concurrency_limit::Limits>,
    store: Arc<Store>,
    state: Mutex<State>,
    text_slots: Arc<tokio::sync::Semaphore>,
}

fn parse<T: DeserializeOwned>(payload: Value) -> Result<T, ActionError> {
    serde_json::from_value(payload).map_err(|_| ActionError::InvalidPayload)
}

impl Runtime {
    fn project_engine(
        &self,
        project: Option<&str>,
        from_chat: bool,
    ) -> Result<Engine, ActionError> {
        let Some(id) = project else {
            return Ok(self.engine.clone());
        };
        let cwd = crate::projects::resolve_folder(&self.store, id, from_chat)?;
        self.engine
            .with_cwd(&cwd)
            .map_err(|_| ActionError::Unavailable)
    }

    fn chat_engine(&self, id: &str) -> Result<Engine, ActionError> {
        let project = chats::project_id(&self.store, id)?;
        self.project_engine(project.as_deref(), true)
    }

    fn delete_chat(&self, host: &Host, id: &str) -> Outcome {
        let mut state = self.state.lock().expect("provider state");
        if state.busy(id) {
            return Err(ActionError::Busy);
        }
        let previous = state.turns.remove(id);
        let result = chats::delete(&self.store, host, id, state.snapshot(), |tx| {
            journal::delete_chat(tx, id)
        });
        if result.is_err()
            && let Some(previous) = previous
        {
            state.turns.insert(id.to_owned(), previous);
        }
        result
    }

    fn list(&self, host: &Host, payload: Value) -> Outcome {
        if !payload.is_null() {
            return Err(ActionError::InvalidPayload);
        }
        let catalog = self.engine.list();
        let mut state = self.state.lock().expect("provider state");
        if catalog != state.catalog {
            state.refresh_text_connections(&catalog);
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
                .turns
                .values()
                .any(|turn| turn.provider == id && turn.status.active())
        {
            return Err(ActionError::Busy);
        }
        journal::toggle(&self.store, id, enabled)?;
        if state.disabled.contains(id) == enabled {
            state.text_catalog.invalidate(id);
        }
        if enabled {
            state.disabled.remove(id);
        } else {
            state.disabled.insert(id.to_owned());
        }
        state.publish(host)?;
        Ok(state.item(&state.catalog[index]))
    }

    fn query(&self, method: &'static str, request: CatalogQuery) -> Outcome {
        // Simultaneous menus and React StrictMode mounts must observe the
        // same result. Never share workspace commands across projects.
        let project = match (&request.chat_id, request.project_id) {
            (Some(_), Some(_)) => return Err(ActionError::InvalidPayload),
            (Some(id), None) => chats::project_id(&self.store, id)?,
            (None, project) => project,
        };
        // Check the caller's scope before sharing a result. An existing chat
        // can still use its folder after the project leaves the picker.
        let engine = self.project_engine(project.as_deref(), request.chat_id.is_some())?;
        let key = QueryKey {
            method,
            provider: request.id,
            project,
        };
        let query = {
            let mut state = self.state.lock().expect("provider state");
            state.available(&key.provider)?;
            if state.loading.len() >= 4 && !state.loading.contains_key(&key) {
                return Err(ActionError::Busy);
            }
            let query = state.loading.entry(key.clone()).or_default();
            // The map owns one reference, each blocked dispatch owns one more.
            if Arc::strong_count(query) > 16 {
                return Err(ActionError::Busy);
            }
            query.clone()
        };
        let outcome = query.get_or_init(|| Self::read_catalog(&engine, method, &key.provider));
        let mut state = self.state.lock().expect("provider state");
        if state
            .loading
            .get(&key)
            .is_some_and(|active| Arc::ptr_eq(active, &query))
        {
            state.loading.remove(&key);
        }
        state.available(&key.provider)?;
        drop(state);
        if let Some(id) = request.chat_id {
            chats::project_id(&self.store, &id)?;
        }
        outcome.clone()
    }

    fn read_catalog(engine: &Engine, method: &str, id: &str) -> Outcome {
        // Host handlers are synchronous even when a CLI query needs an async
        // process. Use a bounded query worker; no registry lock is held here.
        std::thread::scope(|scope| {
            std::thread::Builder::new()
                .name(format!("provider-{method}"))
                .spawn_scoped(scope, || {
                    let rt = Builder::new_current_thread()
                        .enable_all()
                        .build()
                        .map_err(|_| ActionError::Failed)?;
                    let data = rt
                        .block_on(async {
                            tokio::time::timeout(Duration::from_secs(20), async {
                                match method {
                                    "models" => engine.models(id).await.map(|models| json!(models)),
                                    "commands" => engine.commands(id).await,
                                    "skills" => engine.skills(id).await,
                                    "health" => engine.health(id).await,
                                    "usage" => engine.usage(id).await,
                                    _ => unreachable!("registered query"),
                                }
                            })
                            .await
                        })
                        .map_err(|_| ActionError::Unavailable)?
                        .map_err(|_| ActionError::Failed)?;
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
        let state = self.state.lock().expect("provider state");
        self.start_locked(host, request, state)
    }

    fn start_locked(
        self: &Arc<Self>,
        host: &Host,
        request: Request,
        mut state: std::sync::MutexGuard<'_, State>,
    ) -> Outcome {
        let mut turn = request.new_turn()?;
        if let Some(receipt) = journal::replay(&self.store, &request)? {
            return Ok(receipt);
        }
        let provider = state.available(&request.provider)?;
        turn.provider_kind = Some(provider.kind);
        if !valid_skills(provider.kind, &request.text, &request.skills) {
            return Err(ActionError::InvalidPayload);
        }
        // A bridge can disappear after discovery. A stale selection must
        // not consume a request ID, a prompt or its pending uploads.
        if let Some(mode) = request.permission_mode
            && (!provider.permission_modes.contains(&mode)
                || !self.engine.supports_permission_mode(&provider.id, mode))
        {
            return Err(ActionError::InvalidPayload);
        }
        if (request.prompt_mode.is_some() || request.session_options.is_some())
            && !self.engine.has_bridge(&request.provider)
        {
            return Err(ActionError::Unavailable);
        }
        if request.service_tier.as_deref() == Some("ultrafast") && provider.kind != Kind::Codex {
            return Err(ActionError::InvalidPayload);
        }
        if state.busy(&request.id)
            || state.queue.full()
            || (state.at_capacity() && !concurrency_limit::enabled(&host.subscribe().borrow()))
        {
            return Err(ActionError::Busy);
        }
        if let Some(source) = &request.retry_of
            && !state.turns.get(&request.id).is_some_and(|turn| {
                turn.id == *source
                    && turn.fork_of.is_none()
                    && matches!(
                        turn.status,
                        TurnStatus::Failed | TurnStatus::Cancelled | TurnStatus::Interrupted
                    )
            })
        {
            return Err(ActionError::Unavailable);
        }
        if state
            .turns
            .get(&request.id)
            .is_some_and(|turn| turn.fork_of.is_some() && turn.status != TurnStatus::Completed)
        {
            return Err(ActionError::Unavailable);
        }

        let runtime = Handle::try_current().map_err(|_| ActionError::Unavailable)?;
        let fresh = request
            .automation
            .as_ref()
            .filter(|ticket| ticket.create.is_some());
        let project = match fresh {
            Some(ticket) => ticket.project.clone(),
            None => chats::project_id(&self.store, &request.id)?,
        };
        let engine = self.project_engine(project.as_deref(), true)?;
        let session_id = journal::session(&self.store, &request.id, &request.provider)?;
        if request.automation.is_some() && (fresh.is_some() == session_id.is_some()) {
            return Err(ActionError::Unavailable);
        }
        // Until this turn reports a new reading, keep the last known context
        // of the same resumed session. Never carry it to another model.
        if session_id.is_some()
            && let Some(previous) = state.turns.get(&request.id)
            && previous.provider == turn.provider
            && previous.model == turn.model
        {
            turn.context = previous.context;
        }
        turn.last_run_provider = state
            .turns
            .get(&request.id)
            .and_then(|previous| previous.last_run_provider.clone());
        // Commit before spawning any process. A failure after this point must
        // return the receipt and expose the failure through the turn status.
        let title = request
            .control
            .is_none()
            .then(|| state.plan_title(host, &request, &turn.id))
            .flatten();
        let (receipt, attachments) = journal::begin(&self.store, host, &request, &turn)?;
        let chat = request.id.clone();
        state.turns.insert(chat.clone(), turn);
        let job = queue::Job {
            request,
            project,
            session_id,
            title: title.filter(|_| receipt["id"] == 1),
        };
        if let Some(reason) = self.blocked(host, &state, &chat) {
            self.enqueue(host, &mut state, job, reason, &receipt, runtime);
            return Ok(receipt);
        }
        self.launch(host, &mut state, job, engine, attachments);
        Ok(receipt)
    }

    fn launch(
        self: &Arc<Self>,
        host: &Host,
        state: &mut State,
        job: queue::Job,
        engine: Engine,
        attachments: Vec<Attachment>,
    ) {
        let queue::Job {
            request,
            project,
            session_id,
            title,
        } = job;
        let chat = request.id.clone();
        if state.publish(host).is_err() {
            self.finish(
                state,
                host,
                &chat,
                TurnStatus::Failed,
                Some("storage_failed".into()),
                String::new(),
            );
            return;
        }

        if let Some(ticket) = &request.automation
            && !ticket.authorized(&self.store, host, &state.turns[&chat].id)
        {
            self.finish(
                state,
                host,
                &chat,
                TurnStatus::Cancelled,
                None,
                String::new(),
            );
            return;
        }
        if let Some(ticket) = &request.control
            && (!ticket.authorized(&self.store, host, &state.turns[&chat].id)
                || ticket.check_checkout(host).is_err())
        {
            self.finish(
                state,
                host,
                &chat,
                TurnStatus::Cancelled,
                None,
                String::new(),
            );
            return;
        }
        let automated = request.automation.is_some();
        let interactive = !automated && request.control.is_none();
        let control =
            inf_control::Offer::start(&self.store, host, &request, &state.turns[&chat].id);
        let guidance = control.as_ref().map(|offer| offer.instructions());
        state.turns.get_mut(&chat).expect("live turn").control = control;
        let offer = interactive
            .then(|| {
                state
                    .turns
                    .get_mut(&chat)
                    .expect("live turn")
                    .offer
                    .instructions(host, &request.text)
            })
            .flatten();
        let themes = interactive
            .then(|| crate::settings::agent::instructions(host))
            .flatten();
        let mut dynamic_tools = state
            .available(&request.provider)
            .map(|provider| {
                let mut tools = Vec::new();
                if guidance.is_some() && (provider.kind == Kind::Codex || provider.bridge) {
                    tools.push(inf_control::definition());
                }
                if !interactive {
                    return tools;
                }
                tools.extend(ask_user_question::tools(host, provider.kind));
                tools.extend(self.computer_use.bind(
                    host,
                    &chat,
                    &state.turns[&chat].id,
                    &request.provider,
                    session_id.as_deref(),
                ));
                if offer.is_some() && (provider.kind == Kind::Codex || provider.bridge) {
                    tools.push(crate::automations::agent::definition());
                }
                if provider.kind == inf_codes_providers::Kind::Codex && themes.is_some() {
                    tools.push(crate::settings::agent::definition());
                }
                tools
            })
            .unwrap_or_default();
        let secrets = interactive
            .then(|| crate::secrets::agent::instructions(host))
            .flatten();
        if secrets.is_some() {
            dynamic_tools.push(crate::secrets::agent::definition());
        }
        let memory = request
            .control
            .is_none()
            .then(|| crate::memory::instructions(host, &self.store, project.as_deref()))
            .flatten();
        let (previews, thread_storage) = if request.control.is_none() {
            crate::inline_vis::instructions(host, &self.store, &chat)
        } else {
            (None, None)
        };
        let scheduled = "This is a scheduled inf.codes step. Carry out only the supplied instruction. Never schedule another task or request additional privileges.";
        let unavailable = "Scheduling is disabled in this chat. Ignore earlier scheduling instructions and tools. Do not schedule work, offer a card or use an external scheduler.";
        let instructions = secrets
            .into_iter()
            .chain(themes)
            .chain(offer.map(str::to_owned))
            .chain(guidance.clone())
            .chain(automated.then(|| scheduled.to_owned()))
            .chain(previews)
            .chain(memory)
            .collect::<Vec<_>>()
            .join("\n\n");
        let context = (!instructions.is_empty())
            .then_some(instructions)
            .and_then(|instructions| {
                let view = host.subscribe();
                let snapshot = view.borrow();
                let node = snapshot.plugins.get("node")?["id"].as_str()?;
                if request.control.is_some() {
                    return Some(inf_codes_providers::AgentContext::delegated(
                        node,
                        &state.turns[&chat].id,
                        instructions,
                    ));
                }
                let mut context = engine.agent_context(node, &state.turns[&chat].id, instructions);
                context.thread_storage = thread_storage;
                Some(context)
            });
        let turn_instructions = if session_id.is_some() {
            let scheduling = if automated {
                scheduled
            } else {
                offer.unwrap_or(unavailable)
            };
            Some(match guidance {
                Some(text) => format!("{scheduling}\n\n{text}"),
                None => scheduling.to_owned(),
            })
        } else if !automated && offer.is_none() {
            Some(unavailable.to_owned())
        } else {
            None
        };
        let run = engine.start(inf_codes_providers::Turn {
            dynamic_tools,
            turn_instructions,
            require_completion: automated || request.control.is_some(),
            provider: request.provider,
            context,
            prompt: request.text,
            skills: request.skills,
            model: request.model,
            effort: request.effort,
            service_tier: request.service_tier,
            prompt_mode: request.prompt_mode,
            permission_mode: request.permission_mode,
            session_options: request.session_options,
            thread_id: Some(chat.clone()),
            session_id,
            attachments,
        });
        match run {
            Ok(run) => {
                let turn = state.turns.get_mut(&chat).expect("accepted turn");
                if turn.last_run_provider.as_ref() != Some(&turn.provider) {
                    turn.last_run_provider = Some(turn.provider.clone());
                    // The final journal write and subsequent snapshots also
                    // carry this value. A preview failure must not stop a run.
                    let _ = journal::record_launch(&self.store, &turn.id);
                    let _ = state.publish(host);
                }
                state.running.insert(chat.clone(), run.control);
                if let Some(ticket) = title {
                    self.start_title(ticket);
                }
                let manager = self.clone();
                let host = host.clone();
                tokio::spawn(
                    async move { manager.stream(host, chat, run.events, automated).await },
                );
            }
            Err(_) => self.finish(
                state,
                host,
                &chat,
                TurnStatus::Failed,
                Some("provider_unavailable".into()),
                String::new(),
            ),
        }
    }

    fn cancel(&self, host: &Host, req: Target) -> Outcome {
        let mut state = self.state.lock().expect("provider state");
        if state
            .turns
            .get(&req.id)
            .is_some_and(|turn| turn.id == req.turn_id && turn.status == TurnStatus::Queued)
        {
            state.remove_queued(&req.id);
            self.finish(
                &mut state,
                host,
                &req.id,
                TurnStatus::Cancelled,
                None,
                String::new(),
            );
            return Ok(json!(true));
        }
        state.control(&req.id, &req.turn_id)?.cancel();
        let turn = state.turns.get_mut(&req.id).expect("live turn");
        turn.permissions.clear();
        turn.question = None;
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
        turn.history
            .record(json!({"type":"decision","id":req.permission_id,"allow":req.allow}));
        turn.permissions.clear();
        turn.status = TurnStatus::Running;
        state.publish(host)?;
        Ok(json!(true))
    }
}

pub(crate) fn install(
    host: &mut Host,
    store: Arc<Store>,
    engine: Engine,
    limits: Arc<concurrency_limit::Limits>,
) -> Result<Arc<Runtime>> {
    let (turns, disabled) = journal::restore(&store)?;
    let engine = environment::configure(engine, store.clone())?;
    let state = State {
        catalog: engine.list(),
        disabled,
        turns,
        running: BTreeMap::new(),
        queue: queue::Queue::default(),
        forks: BTreeMap::new(),
        loading: BTreeMap::new(),
        text_catalog: Default::default(),
    };
    state
        .publish(host)
        .map_err(|_| anyhow!("Invalid provider metadata"))?;
    let runtime = Arc::new(Runtime {
        computer_use: crate::computer_use::register(host, &store)?,
        engine,
        limits,
        store,
        state: Mutex::new(state),
        text_slots: Arc::new(tokio::sync::Semaphore::new(2)),
    });
    let r = runtime.clone();
    host.register("chats", "delete", move |host, payload| {
        r.delete_chat(host, &parse::<Select>(payload)?.id)
    })?;
    let r = runtime.clone();
    host.register("providers", "list", move |host, payload| {
        r.list(host, payload)
    })?;
    for method in ["models", "commands", "skills", "usage", "health"] {
        let r = runtime.clone();
        host.register_query("providers", method, move |host, payload| {
            if method != "usage" {
                return r.query(method, parse(payload)?);
            }
            let installation = crate::plugins::enabled(host, "provider-limits")?;
            let result = r.query(method, parse(payload)?)?;
            if crate::plugins::enabled(host, "provider-limits")? != installation {
                return Err(ActionError::Unavailable);
            }
            Ok(result)
        })?;
    }
    runtime.register_environment(host)?;
    runtime.register_titles(host)?;
    runtime.register_actions(host)?;
    runtime.register_inf_control(host)?;
    runtime.register_user_questions(host)?;
    runtime.register_composer_predictions(host)?;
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
    let r = runtime.clone();
    host.register("providers", "respond", move |host, payload| {
        r.respond(host, parse(payload)?)
    })?;
    Ok(runtime)
}
