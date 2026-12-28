//! One short-lived grant on this owner, bound once to a foreground chat turn.
//! A requested action stays private until reviewed, never in replicated state.
use super::{
    ComputerUse, Deadline, Installation, Phase, Problem,
    browser::{Pairing, Tab},
    driver::{self, Driver, Window},
    parse, random_id,
    tools::{self, Element, Invocation, Tool},
    verified_node,
};
use inf_codes_providers::{Control, DynamicTool};
use inf_codes_sync::{ActionError, Host, Outcome};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
use tokio::{
    runtime::Handle,
    sync::mpsc,
    time::{sleep_until, timeout_at},
};

const LIMIT: Duration = Duration::from_secs(15 * 60);
const PAIRING: Duration = Duration::from_secs(2 * 60);
const DENIED: &str = "Computer Use was denied, expired or disconnected. Do not retry the action.";

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Mode {
    Window,
    Tab,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Route {
    Auto,
    Driver,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Status {
    Pairing,
    Connecting,
    Connected,
    Executing,
    Paused,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Connect {
    chat_id: String,
    provider: String,
    mode: Mode,
    route: Route,
    target: Option<String>,
    tools: Vec<Tool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Action {
    id: String,
    chat_id: String,
    ticket: Option<String>,
    allow: Option<bool>,
    proof: Option<String>,
}

struct Request {
    id: String,
    ticket: String,
    proof: String,
    control: Control,
    invocation: Invocation,
}

impl Request {
    fn live(&self) -> bool {
        self.control.tool_live(&self.id)
    }

    fn deny(self) {
        self.control.tool_result(&self.id, Err(DENIED));
    }
}

pub(super) struct Session {
    id: String,
    generation: Installation,
    grant: Connect,
    target: String,
    status: Status,
    turn: Option<String>,
    fresh_codex: bool,
    until: Deadline,
    request: Option<Request>,
    elements: Vec<Element>,
    approved: mpsc::Sender<String>,
}

impl Drop for Session {
    fn drop(&mut self) {
        if let Some(request) = self.request.take() {
            request.deny();
        }
    }
}

impl Session {
    pub(super) fn snapshot(&self) -> Value {
        let ticket = self
            .request
            .as_ref()
            .filter(|_| self.status == Status::Connected)
            .map(|p| &p.ticket);
        json!({
            "id":self.id, "chatId":self.grant.chat_id, "provider":self.grant.provider,
            "mode":self.grant.mode, "route":self.grant.route, "tools":self.grant.tools,
            "status":self.status, "expiresAt":self.until.timestamp(), "ticket":ticket
        })
    }

    fn valid(&self, plugin: &ComputerUse, host: &Host) -> bool {
        self.until.live()
            && plugin.installation(host).as_ref() == Ok(&self.generation)
            && self.grant.valid(host, self.turn.as_deref())
    }

    fn executing(&self, ticket: &str) -> bool {
        self.status == Status::Executing
            && self.request.as_ref().is_some_and(|request| {
                request.ticket == ticket
                    && request.live()
                    && self.grant.tools.contains(&request.invocation.tool)
            })
    }

    fn decide(&mut self, action: Action) -> Outcome {
        let allow = action.allow.ok_or(ActionError::InvalidPayload)?;
        let request = self.request.as_ref().ok_or(ActionError::Unavailable)?;
        if self.status != Status::Connected
            || action.ticket.as_ref() != Some(&request.ticket)
            || !request.live()
            || (allow && action.proof.as_ref() != Some(&request.proof))
        {
            return Err(ActionError::Forbidden);
        }
        if allow {
            self.approved
                .try_send(request.ticket.clone())
                .map_err(|_| ActionError::Unavailable)?;
            self.status = Status::Executing;
        } else if let Some(request) = self.request.take() {
            request.deny();
        }
        Ok(json!(true))
    }

    fn review(&self, ticket: Option<String>) -> Outcome {
        let mut result = json!({"id":self.id,"target":self.target});
        if let Some(ticket) = ticket {
            let request = self
                .request
                .as_ref()
                .filter(|request| {
                    request.ticket == ticket && request.live() && self.status == Status::Connected
                })
                .ok_or(ActionError::Unavailable)?;
            result["ticket"] = json!(ticket);
            result["tool"] = json!(request.invocation.tool);
            result["label"] = json!(request.invocation.label);
            result["parameter"] = json!(request.invocation.parameter);
            result["proof"] = json!(request.proof);
        }
        Ok(result)
    }
}

impl Connect {
    fn valid(&self, host: &Host, turn_id: Option<&str>) -> bool {
        let view = host.subscribe();
        let data = view.borrow();
        let Some(chats) = data.plugins.get("chats").and_then(Value::as_array) else {
            return false;
        };
        let Some(providers) = data.plugins.get("providers") else {
            return false;
        };
        if !chats
            .iter()
            .any(|chat| chat["id"] == self.chat_id && chat["archived"] == false)
            || !providers["items"].as_array().is_some_and(|items| {
                items.iter().any(|p| {
                    p["id"] == self.provider
                        && p["enabled"] == true
                        && p["available"] == true
                        && (p["kind"] == "codex" || p["bridge"] == true)
                })
            })
        {
            return false;
        }
        turn_id.is_none_or(|id| {
            let turn = &providers["turns"][&self.chat_id];
            turn["id"] == id
                && turn["provider"] == self.provider
                && matches!(turn["status"].as_str(), Some("running" | "waiting"))
        })
    }

    fn idle(&self, host: &Host) -> bool {
        host.subscribe()
            .borrow()
            .plugins
            .get("providers")
            .is_some_and(|view| {
                !matches!(
                    view["turns"][&self.chat_id]["status"].as_str(),
                    Some("queued" | "running" | "waiting" | "cancelling")
                )
            })
    }
}

enum Target {
    Window(Window),
    Tab(Pairing, Deadline),
}
enum Connection {
    Window(Driver, Window),
    Tab(Tab),
}

impl Connection {
    async fn closed(&mut self) -> Problem {
        match self {
            Self::Window(driver, _) => {
                driver.closed().await;
                Problem::Lost
            }
            Self::Tab(tab) => {
                tab.closed().await;
                Problem::Tab
            }
        }
    }
}

impl ComputerUse {
    pub(super) fn connect(
        self: &Arc<Self>,
        host: &Host,
        generation: Installation,
        grant: Connect,
    ) -> Outcome {
        let runtime = Handle::try_current().map_err(|_| ActionError::Unavailable)?;
        let mut state = self.state();
        if state.busy() {
            return Err(ActionError::Busy);
        }
        if !grant.valid(host, None)
            || !grant.idle(host)
            || state.stopped
            || self.installation(host)? != generation
        {
            return Err(ActionError::Forbidden);
        }
        if self
            .available(host, &grant.chat_id, &grant.provider)?
            .is_some_and(|known| !tools::valid(&grant.tools, &known))
        {
            return Err(ActionError::Unavailable);
        }
        let id = random_id()?;
        let (target, status, label, result) = match grant.mode {
            Mode::Tab
                if grant.route == Route::Driver
                    && grant.target.is_none()
                    && tools::valid(&grant.tools, &tools::TAB) =>
            {
                let (pairing, code) = Pairing::new()?;
                (
                    Target::Tab(pairing, Deadline::new(PAIRING)),
                    Status::Pairing,
                    String::new(),
                    json!({"id":id,"code":code}),
                )
            }
            Mode::Window
                if state.phase == Phase::Ready
                    && tools::valid(&grant.tools, &state.health.tools) =>
            {
                let window = state
                    .windows
                    .iter()
                    .find(|row| {
                        grant.target.as_ref() == Some(&row.id)
                            && row.expires.live()
                            && row.installation == generation
                    })
                    .ok_or(ActionError::Unavailable)?
                    .window
                    .clone();
                let label = window.label();
                (
                    Target::Window(window),
                    Status::Connecting,
                    label,
                    json!(true),
                )
            }
            _ => return Err(ActionError::InvalidPayload),
        };
        let (approved, receiver) = mpsc::channel(1);
        let until = Deadline::new(LIMIT);
        state.windows.clear();
        state.error = None;
        state.session = Some(Session {
            id: id.clone(),
            generation,
            grant,
            target: label,
            status,
            turn: None,
            fresh_codex: false,
            until,
            request: None,
            elements: Vec::new(),
            approved,
        });
        if let Err(error) = self.publish(host, &state) {
            state.session.take();
            return Err(error);
        }
        let plugin = self.clone();
        let host = host.clone();
        runtime.spawn(async move {
            let error = tokio::select! {
                biased;
                _ = sleep_until(until.instant.into()) => Problem::Expired,
                _ = plugin.invalidated(&host, &id) => Problem::Cancelled,
                result = plugin.serve(&host, &id, target, receiver) => result.err().unwrap_or(Problem::Cancelled),
            };
            let mut state = plugin.state();
            if state.session.as_ref().is_some_and(|session| session.id == id) {
                state.session.take();
                match error {
                    Problem::Changed
                    | Problem::Driver
                    | Problem::Permission
                    | Problem::SecureInput
                    | Problem::Protocol
                    | Problem::Storage => state.fail(error),
                    _ => state.error = Some(error),
                }
                let _ = plugin.publish(&host, &state);
            }
        });
        Ok(result)
    }

    pub(super) fn session_action(&self, host: &Host, method: &str, payload: Value) -> Outcome {
        let action: Action = parse(payload)?;
        let mut state = self.state();
        let session = state
            .session
            .as_mut()
            .filter(|session| {
                session.id == action.id
                    && session.grant.chat_id == action.chat_id
                    && session.valid(self, host)
            })
            .ok_or(ActionError::Unavailable)?;
        if method != "decide" && (action.allow.is_some() || action.proof.is_some())
            || !matches!(method, "review" | "decide") && action.ticket.is_some()
        {
            return Err(ActionError::InvalidPayload);
        }
        match method {
            "review" => return session.review(action.ticket),
            "decide" => {
                session.decide(action)?;
            }
            "pause" if session.status == Status::Connected => {
                session.status = Status::Paused;
                session.elements.clear();
                if let Some(request) = session.request.take() {
                    request.deny();
                }
            }
            "resume" if session.status == Status::Paused => session.status = Status::Connected,
            "disconnect" | "pause" if session.status == Status::Executing => {
                state.session.take();
                state.error = Some(Problem::Lost);
            }
            "disconnect" => {
                state.session.take();
            }
            _ => return Err(ActionError::Unavailable),
        }
        if let Err(error) = self.publish(host, &state) {
            state.session.take();
            return Err(error);
        }
        Ok(json!(true))
    }

    fn live(&self, host: &Host, id: &str, ticket: Option<&str>) -> bool {
        let state = self.state();
        !state.stopped
            && state.session.as_ref().is_some_and(|session| {
                session.id == id
                    && session.valid(self, host)
                    && ticket.is_none_or(|ticket| session.executing(ticket))
            })
    }

    async fn invalidated(&self, host: &Host, id: &str) {
        let mut changes = host.subscribe();
        let mut shutdown = self.shutdown.subscribe();
        while self.live(host, id, None) {
            tokio::select! {
                _ = shutdown.changed() => break,
                _ = changes.changed() => {}
            }
        }
    }

    async fn serve(
        &self,
        host: &Host,
        id: &str,
        target: Target,
        mut approved: mpsc::Receiver<String>,
    ) -> Result<(), Problem> {
        let live = || self.live(host, id, None);
        let mut connection = match target {
            Target::Window(window) => {
                let root = self.root().map_err(|_| Problem::Storage)?;
                driver::bounded(async {
                    let mut driver =
                        Driver::start(&root, &|| live() && verified_node(&self.store).is_ok())
                            .await?;
                    let health = driver.handshake(&live).await?;
                    if !health.ready() {
                        return Err(Problem::Permission);
                    }
                    if self
                        .state()
                        .session
                        .as_ref()
                        .is_none_or(|s| !tools::valid(&s.grant.tools, &health.tools))
                    {
                        return Err(Problem::Protocol);
                    }
                    driver.verify_window(&window, &live).await?;
                    Ok(Connection::Window(driver, window))
                })
                .await?
            }
            Target::Tab(pairing, deadline) => {
                let tab = timeout_at(deadline.instant.into(), pairing.accept())
                    .await
                    .map_err(|_| Problem::Expired)??;
                if !deadline.live() {
                    return Err(Problem::Expired);
                }
                Connection::Tab(tab)
            }
        };
        {
            let mut state = self.state();
            let session = state
                .session
                .as_mut()
                .filter(|s| s.id == id && s.valid(self, host))
                .ok_or(Problem::Cancelled)?;
            if let Connection::Tab(tab) = &connection {
                session.target = tab.origin.clone();
            }
            session.status = Status::Connected;
            self.publish(host, &state).map_err(|_| Problem::Storage)?;
        }
        loop {
            let ticket = tokio::select! {
                biased;
                error = connection.closed() => return Err(error),
                next = approved.recv() => next.ok_or(Problem::Cancelled)?,
            };
            let executing = || self.live(host, id, Some(&ticket));
            let invocation = {
                let state = self.state();
                state
                    .session
                    .as_ref()
                    .filter(|s| s.id == id && s.executing(&ticket))
                    .and_then(|s| s.request.as_ref())
                    .ok_or(Problem::Cancelled)?
                    .invocation
                    .clone()
            };
            let result = driver::bounded(async {
                match &mut connection {
                    Connection::Window(driver, window) => {
                        driver
                            .execute(window, &invocation, &|| {
                                executing() && verified_node(&self.store).is_ok()
                            })
                            .await
                    }
                    Connection::Tab(tab) => tab.execute(&invocation, &executing).await,
                }
            })
            .await?;
            let mut state = self.state();
            let session = state
                .session
                .as_mut()
                .filter(|s| s.id == id && s.valid(self, host) && s.executing(&ticket))
                .ok_or(Problem::Cancelled)?;
            let request = session.request.take().ok_or(Problem::Cancelled)?;
            session.status = Status::Connected;
            result.deliver(&request.control, &request.id, &mut session.elements);
            self.publish(host, &state).map_err(|_| Problem::Storage)?;
        }
    }

    /// Called only from the foreground provider launch path, after the owning
    /// runtime has published the actual turn, including its provider identity.
    pub(crate) fn bind(
        &self,
        host: &Host,
        chat: &str,
        turn: &str,
        provider: &str,
        native_session: Option<&str>,
    ) -> Vec<DynamicTool> {
        let mut state = self.state();
        let Some(session) = state
            .session
            .as_mut()
            .filter(|s| s.grant.chat_id == chat && s.turn.is_none())
        else {
            return Vec::new();
        };
        let codex = super::routes::codex(host, provider);
        let compatible = !codex
            || native_session.is_none_or(|id| {
                self.known(chat, provider, id)
                    .is_ok_and(|known| tools::valid(&session.grant.tools, &known))
            });
        if !compatible
            || session.status != Status::Connected
            || session.grant.provider != provider
            || !session.valid(self, host)
            || !session.grant.valid(host, Some(turn))
        {
            state.session.take();
            state.error = Some(Problem::Cancelled);
            let _ = self.publish(host, &state);
            return Vec::new();
        }
        session.turn = Some(turn.into());
        session.fresh_codex = codex && native_session.is_none();
        session
            .grant
            .tools
            .iter()
            .map(|tool| tool.definition(session.grant.route == Route::Auto))
            .collect()
    }

    pub(crate) fn record_catalog(
        &self,
        host: &Host,
        chat: &str,
        turn: &str,
        native: &str,
        control: &Control,
    ) {
        let state = self.state();
        if let Some(session) = state.session.as_ref().filter(|s| {
            s.fresh_codex
                && s.grant.chat_id == chat
                && s.turn.as_deref() == Some(turn)
                && s.valid(self, host)
        }) {
            let offered: Vec<_> = session
                .grant
                .tools
                .iter()
                .copied()
                .filter(|tool| control.offered_tool(tool.name()))
                .collect();
            self.remember(chat, &session.grant.provider, native, turn, &offered);
        }
    }

    pub(crate) fn request(
        &self,
        host: &Host,
        chat: &str,
        turn: &str,
        control: &Control,
        call: (&str, &str, Value),
    ) {
        let (id, name, args) = call;
        let mut state = self.state();
        let valid = state.session.as_mut().filter(|s| {
            s.grant.chat_id == chat
                && s.turn.as_deref() == Some(turn)
                && s.status == Status::Connected
                && s.valid(self, host)
                && s.request.is_none()
                && control.tool_live(id)
        });
        let opened = valid.and_then(|session| {
            let tool = session
                .grant
                .tools
                .iter()
                .find(|t| t.name() == name && control.offered_tool(name))?;
            let invocation = Invocation::parse(*tool, &args, &session.elements)?;
            // A review consumes the last observation even if the owner declines
            // it. A later request cannot redirect the same handle to a new field.
            session.elements.clear();
            session.request = Some(Request {
                id: id.into(),
                ticket: random_id().ok()?,
                proof: random_id().ok()?,
                control: control.clone(),
                invocation,
            });
            Some(())
        });
        if opened.is_none() {
            control.tool_result(
                id,
                Err("Computer Use is unavailable or the action is invalid. Do not retry."),
            );
        } else if self.publish(host, &state).is_err() {
            state.session.take();
        }
    }

    pub(crate) fn withdraw(&self, host: &Host, chat: &str, turn: &str, id: &str) {
        let mut state = self.state();
        if let Some(session) = state.session.as_mut().filter(|s| {
            s.grant.chat_id == chat
                && s.turn.as_deref() == Some(turn)
                && s.request.as_ref().is_some_and(|r| r.id == id)
        }) {
            if session.status == Status::Executing {
                state.session.take();
                state.error = Some(Problem::Lost);
            } else {
                session.request.take();
            }
            let _ = self.publish(host, &state);
        }
    }

    pub(crate) fn finish(&self, host: &Host, chat: &str, turn: &str) {
        let mut state = self.state();
        if state
            .session
            .as_ref()
            .is_some_and(|s| s.grant.chat_id == chat && s.turn.as_deref() == Some(turn))
        {
            state.session.take();
            let _ = self.publish(host, &state);
        }
    }
}
