use super::{initialize, interaction, options, rpc};
use crate::{
    Event, Kind, ProviderConfig, Turn,
    process::{Client, items, setup, text, usage},
};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    sync::atomic::{AtomicU64, Ordering},
};
use tokio::{
    sync::mpsc,
    time::{Duration, Instant, sleep_until},
};

// The bridge validates the request prefix, alphabet and exact suffix length.
// IDs only correlate inputs on this process, they never authorize a request.
fn request_id() -> String {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    const ALPHABET: &[u8] = b"23456789abcdefghijkmnpqrstuvwxyz";
    let mut counter = NEXT.fetch_add(1, Ordering::Relaxed);
    let mut id = String::from("creq_");
    for _ in 0..10 {
        id.push(ALPHABET[(counter & 31) as usize] as char);
        counter >>= 5;
    }
    id
}

struct EarlyCall {
    request: Value,
    params: Value,
    deadline: Instant,
}

struct Active {
    kind: Kind,
    images: crate::activity::images::Images,
    subagents: crate::activity::Subagents,
    thread: String,
    native: String,
    provider_turn: Option<String>,
    early: Option<EarlyCall>,
    options: Value,
    injecting: bool,
    require_turn_id: bool,
    input_id: String,
    start: u64,
    streamed: BTreeSet<String>,
}

impl Active {
    fn interrupt(&self, client: &mut Client) {
        client.interrupt = Some(
            json!({"jsonrpc":"2.0","id":client.id(),"method":"thread/stop","params":{
                "threadId":self.thread,"providerThreadId":self.native,"activeTurnId":self.provider_turn,"intent":"interrupt"
            }}),
        );
    }

    async fn identity(&mut self, client: &mut Client, id: &str) -> Result<()> {
        if id != self.native {
            client.session(id).await?;
            self.native = id.into();
            self.interrupt(client);
        }
        Ok(())
    }

    async fn submit(&mut self, client: &mut Client, input: Value, steer: bool) -> Result<u64> {
        let id = if steer {
            request_id()
        } else {
            self.input_id.clone()
        };
        let mut params = json!({"threadId":self.thread,"providerThreadId":self.native,
            "input":input,
            "options":self.options,"clientRequestId":id});
        if steer {
            params["expectedTurnId"] = json!(self.provider_turn.as_ref().unwrap_or(&self.input_id));
        }
        client
            .request(if steer { "turn/steer" } else { "turn/start" }, params)
            .await
    }

    async fn begin(client: &mut Client, entry: &ProviderConfig, turn: &Turn) -> Result<Self> {
        let capabilities = initialize(client).await?;
        let thread = turn.thread_id.clone().unwrap_or_else(request_id);
        let options = options(entry, Some(turn));
        let mut params = json!({"cwd":client.cwd,"threadId":thread,"instructionMode":"append","options":options});
        client.configure_tools(&mut params, &turn.dynamic_tools, Some(&capabilities));
        // ACP agents may ignore session instructions on resume. Send a fresh
        // context block with the input instead, exactly once per turn.
        if entry.kind != Kind::Acp
            && let Some(context) = &turn.context
        {
            params["options"]["instructions"] = json!(context.instructions);
        }
        let method = if let Some(session) = &turn.session_id {
            params["providerThreadId"] = json!(session);
            params["providerThreadPrompted"] = json!(true);
            "thread/resume"
        } else {
            "thread/start"
        };
        let ready = rpc(client, method, params).await?;
        let native = text(&ready, "providerThreadId").context("missing bridge session")?;
        ensure!(
            turn.session_id.as_deref().is_none_or(|id| id == native),
            "session_mismatch"
        );
        client.session(native).await?;
        let mut state = Self {
            kind: entry.kind,
            images: Default::default(),
            subagents: crate::activity::Subagents::default(),
            thread,
            native: native.into(),
            provider_turn: None,
            early: None,
            options,
            injecting: capabilities["steerMode"] == "inject",
            require_turn_id: entry.kind == Kind::Codex,
            input_id: request_id(),
            start: 0,
            streamed: BTreeSet::new(),
        };
        state.interrupt(client);
        // Notifications and requests may arrive before the turn/start reply.
        // Consume them in the main loop, not in the setup RPC helper.
        state.start = state
            .submit(
                client,
                turn.input(if entry.kind == Kind::Acp {
                    crate::attachment::Format::BridgeAcp
                } else {
                    crate::attachment::Format::Bridge
                })?,
                false,
            )
            .await?;
        Ok(state)
    }

    async fn content(&mut self, client: &Client, delta: &Value) -> Result<()> {
        let item = &delta["item"];
        let key = &delta["key"];
        if !key["parentRef"].is_null() {
            return Ok(());
        }
        let kind = text(delta, "kind").unwrap_or_default();
        let channel = text(delta, "channel")
            .or_else(|| text(item, "type"))
            .unwrap_or_default();
        if matches!(
            channel,
            "agentMessage" | "reasoningText" | "reasoningSummary" | "reasoning" | "plan"
        ) {
            let id = text(key, "providerItemId")
                .or_else(|| text(key, "channel"))
                .unwrap_or_default();
            if kind == "item.open" {
                self.streamed.remove(id);
                return Ok(());
            }
            let Some(content) = text(delta, "text").or_else(|| text(item, "text")) else {
                return Ok(());
            };
            if kind != "item.textDelta" && self.streamed.contains(id) {
                return Ok(());
            }
            self.streamed.insert(id.into());
            let event = if channel == "agentMessage" || channel == "plan" {
                Event::Text {
                    delta: content.into(),
                }
            } else {
                Event::Thinking {
                    delta: content.into(),
                }
            };
            client.emit(event).await?;
        } else if matches!(kind, "item.open" | "item.close" | "item.progress") {
            let id = crate::activity::item_id(delta)
                .or_else(|| text(key, "channel"))
                .or_else(|| text(item, "type"))
                .unwrap_or("tool");
            let name = text(item, "tool")
                .or_else(|| text(item, "command"))
                .or_else(|| text(&delta["presentation"], "title"))
                .or_else(|| text(item, "type"))
                .unwrap_or("tool");
            let status = crate::activity::item_status(delta).unwrap_or(if kind == "item.close" {
                "completed"
            } else {
                "in_progress"
            });
            client
                .emit(Event::Tool {
                    id: id.into(),
                    name: name.into(),
                    status: status.into(),
                })
                .await?;
        }
        Ok(())
    }

    async fn delta(
        &mut self,
        client: &mut Client,
        d: &Value,
        steer: &mpsc::Sender<String>,
    ) -> Result<bool> {
        let kind = text(d, "kind").unwrap_or_default();
        if self.kind == Kind::Codex
            && self
                .provider_turn
                .as_deref()
                .is_some_and(|active| Some(active) != text(d, "providerTurnId"))
            && let Some(rows) = self.subagents.child_turn(d)
        {
            crate::activity::publish_rows(client, rows).await?;
            return Ok(false);
        }
        if !d["parentRef"].is_null() {
            return Ok(false);
        }
        if let Some(id) = text(d, "providerTurnId") {
            if self
                .provider_turn
                .as_deref()
                .is_some_and(|active| id != active)
            {
                return Ok(false);
            }
            if self.provider_turn.is_none()
                && matches!(kind, "turn.open" | "input.accepted")
                && d["key"]["parentRef"].is_null()
                && text(d, "clientRequestId").is_none_or(|input| input == self.input_id)
            {
                self.provider_turn = Some(id.into());
                self.interrupt(client);
            }
        }
        if let Some(rows) = self.subagents.bridge(self.kind, d) {
            crate::activity::publish_rows(client, rows).await?;
            return Ok(false);
        }
        if !d["key"]["parentRef"].is_null() {
            return Ok(false);
        }
        if d["item"]["type"] == "imageGeneration" && matches!(kind, "item.open" | "item.close") {
            if let Some(key) = text(&d["key"], "providerItemId").or_else(|| text(&d["item"], "id"))
                && let Some(event) =
                    self.images
                        .update(key, &d["item"], text(d, "status"), kind == "item.close")
            {
                client.emit(event).await?;
            }
            return Ok(false);
        }
        if client.listed_tool(&d["item"]) {
            return Ok(false);
        }
        crate::activity::publish(client, d).await?;
        match kind {
            "turn.open" | "input.accepted" if self.injecting => {
                if self.provider_turn.is_some()
                    || (!self.require_turn_id && d["clientRequestId"] == self.input_id)
                {
                    *client.control.steer.lock().expect("steer") = Some(steer.clone());
                }
            }
            "thread.identity" => {
                if let Some(id) = text(d, "providerThreadId") {
                    self.identity(client, id).await?;
                }
            }
            "item.textDelta"
            | "item.textClose"
            | "item.open"
            | "item.close"
            | "item.progress"
            | "item.outputDelta"
            | "command.outputSnapshot" => self.content(client, d).await?,
            "usage" => {
                if let Some(event) = usage(&d["last"], "inputTokens", "outputTokens")
                    .or_else(|| usage(&d["total"], "inputTokens", "outputTokens"))
                {
                    client.emit(event).await?;
                }
            }
            "turn.boundary" => {
                ensure!(d["status"] == "completed", "provider turn failed");
                if matches!(
                    text(d, "stopReason"),
                    Some("max_tokens" | "max_turn_requests" | "model_context_window_exceeded")
                ) {
                    client.emit(Event::IncompleteOutput).await?;
                }
                return Ok(true);
            }
            "provider.error" if d["willRetry"] != true && d["settlesTurn"] != false => {
                if d["errorInfo"]["httpStatusCode"] == 401 {
                    bail!("auth_required");
                }
                bail!("provider turn failed");
            }
            "session.ended" => bail!("provider disconnected"),
            _ => {}
        }
        Ok(false)
    }

    fn live_tool(&self, params: &Value) -> bool {
        params["threadId"] == self.thread
            && params["providerThreadId"] == self.native
            && match text(params, "turnId") {
                Some(id) => self.provider_turn.as_deref() == Some(id),
                None => !self.require_turn_id && params.get("turnId") == Some(&Value::Null),
            }
    }

    async fn message(
        &mut self,
        client: &mut Client,
        message: &Value,
        steer: &mpsc::Sender<String>,
    ) -> Result<bool> {
        let Some(method) = text(message, "method") else {
            if message["id"] == self.start && message.get("error").is_some() {
                if message["error"]["message"] == "image_input_unsupported" {
                    bail!("image_input_unsupported");
                }
                bail!("provider turn failed");
            }
            return Ok(false);
        };
        let params = &message["params"];
        let same = text(params, "threadId").is_none_or(|id| id == self.thread);
        if let Some(id) = message.get("id") {
            let active = same
                && text(params, "providerThreadId") == Some(&self.native)
                && text(params, "turnId")
                    .is_none_or(|id| self.provider_turn.as_deref().is_none_or(|t| t == id));
            if method == "item/tool/call" {
                // The compiled Codex host forwards a dynamic tool request
                // synchronously, but batches turn.open in its delta stream.
                // Hold one small call until the independent turn ID arrives.
                // A request alone can never establish a live turn.
                if self.kind == Kind::Codex
                    && self.provider_turn.is_none()
                    && self.early.is_none()
                    && active
                    && params["threadId"] == self.thread
                    && params["tool"] == "inf_control"
                    && text(params, "turnId").is_some()
                    && message.to_string().len() <= 32 * 1024
                {
                    self.early = Some(EarlyCall {
                        request: id.clone(),
                        params: params.clone(),
                        deadline: Instant::now() + Duration::from_secs(2),
                    });
                    return Ok(false);
                }
                if self.early.as_ref().is_some_and(|call| call.request == *id) {
                    self.early = None;
                }
                let live = self.live_tool(params);
                client.tool_call(id, params, live).await?;
            } else {
                interaction::handle(client, id, method, params, active && !client.tool_pending())
                    .await?;
            }
            return Ok(false);
        }
        if !same {
            return Ok(false);
        }
        match method {
            "notifications/cancelled" => {
                self.early
                    .take_if(|call| call.request == params["requestId"]);
                client.withdraw_tool(&params["requestId"]).await?;
            }
            "thread/delta" => {
                for delta in items(&params["deltas"]) {
                    if self.delta(client, delta, steer).await? {
                        return Ok(true);
                    }
                }
                if self.provider_turn.is_some()
                    && let Some(call) = self.early.take()
                {
                    let live = Instant::now() < call.deadline && self.live_tool(&call.params);
                    client.tool_call(&call.request, &call.params, live).await?;
                }
            }
            "thread/identity" | "session/replaced" => {
                ensure!(params["contextLost"] != true, "resume_unavailable");
                if let Some(id) = text(params, "providerThreadId") {
                    self.identity(client, id).await?;
                }
            }
            "provider/recovery" if params["kind"] == "authRequired" => bail!("auth_required"),
            "error" => bail!("provider turn failed"),
            _ => {}
        }
        Ok(false)
    }
}

pub(crate) async fn run(client: &mut Client, entry: &ProviderConfig, turn: &Turn) -> Result<()> {
    let mut state = setup(Active::begin(client, entry, turn)).await?;
    let (steer, mut requests) = mpsc::channel::<String>(4);
    loop {
        let deadline = state.early.as_ref().map(|call| call.deadline);
        tokio::select! {
            _ = sleep_until(deadline.unwrap_or_else(Instant::now)), if deadline.is_some() => {
                let call = state.early.take().expect("early tool call");
                client.tool_call(&call.request, &call.params, false).await?;
            }
            message = client.read_or_reply() => {
                if let Some(message) = message?
                    && state.message(client, &message, &steer).await?
                {
                    return Ok(());
                }
            },
            // A completed tool response must reach the adapter before any
            // newly enabled steering request can interrupt the write.
            Some(prompt) = requests.recv(), if !client.tool_pending() => {
                let input = Value::Array(vec![crate::attachment::Format::Bridge.text(&prompt)]);
                state.submit(client, input, true).await?;
            },
        }
    }
}
