use super::{Permission, Runtime, State, Tool, TurnStatus, Usage, interactions::Question, journal};
use crate::chats::{ASSISTANT_LIMIT, encoded_len};
use crate::secrets::agent as secrets;
use inf_codes_providers::Event;
use inf_codes_sync::Host;
use serde_json::json;
use std::time::Duration;
use tokio::{
    sync::mpsc::Receiver,
    time::{self, MissedTickBehavior},
};

fn tail(value: &str, bytes: usize) -> &str {
    let start = value.ceil_char_boundary(value.len().saturating_sub(bytes));
    &value[start..]
}

impl Runtime {
    pub(super) fn finish(
        &self,
        state: &mut State,
        host: &Host,
        chat: &str,
        status: TurnStatus,
        error: Option<String>,
        mut answer: String,
    ) {
        let turn = state.turns.get_mut(chat).expect("live turn");
        self.computer_use.finish(host, chat, &turn.id);
        if status == TurnStatus::Completed && !turn.automated && !turn.delegated {
            turn.automation_proposal = turn.offer.finish(host, &mut answer);
        }
        if status != TurnStatus::Completed {
            turn.control = None;
        }
        turn.status = status;
        turn.queue = None;
        turn.settle_subagents();
        turn.error = error;
        turn.text.clear();
        turn.text_start = None;
        turn.thinking.clear();
        turn.permissions.clear();
        // A successful boundary may precede the reply to a host tool. Keep
        // its card in memory only, never restore it as a new call on restart.
        let pending = turn.question.take().filter(|q| q.plugin.is_some());
        turn.tools.clear();
        turn.running_commands = Default::default();
        // Keep only small image references across the live -> saved handoff.
        // The text and all other activities are loaded from the transcript.
        turn.activities
            .retain(|row| row["kind"] == "imageGeneration");
        if journal::finish(&self.store, host, chat, turn, answer).is_err() {
            turn.status = TurnStatus::Failed;
            turn.error = Some("storage_failed".into());
            turn.control = None;
            // If an assistant row rolled back (e.g. snapshot limit), still
            // close the journal entry. Startup recovers a failed second write.
            let _ = journal::finish(&self.store, host, chat, turn, String::new());
        }
        turn.control = None;
        if turn.delegated {
            self.wake_control(host);
        }
        if turn.status == TurnStatus::Completed {
            turn.question = pending;
        }
        turn.history = Default::default();
        state.running.remove(chat);
        let _ = state.publish(host);
    }

    pub(super) async fn stream(
        self: &std::sync::Arc<Self>,
        host: Host,
        chat: String,
        mut events: Receiver<Event>,
        automated: bool,
    ) {
        let mut answer = String::new();
        let mut encoded_size = 0;
        let mut dirty = false;
        let mut blocked = None;
        let mut secret_call: Option<secrets::Call> = None;
        let mut tick = time::interval(Duration::from_millis(50));
        tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
        let mut checkpoint = time::interval(Duration::from_secs(1));
        checkpoint.set_missed_tick_behavior(MissedTickBehavior::Skip);
        loop {
            let mut event = tokio::select! {
                result = secrets::Call::wait(&host, secret_call.as_ref()) => {
                    let call = secret_call.take().expect("pending secret request");
                    let mut state = self.state.lock().expect("provider state");
                    state.running[&chat].tool_result(&call.id, result);
                    let turn = state.turns.get_mut(&chat).expect("live turn");
                    if turn.status == TurnStatus::Waiting {
                        turn.status = TurnStatus::Running;
                        let _ = state.publish(&host);
                    }
                    continue;
                }
                _ = checkpoint.tick() => {
                    let mut state = self.state.lock().expect("provider state");
                    let turn = state.turns.get_mut(&chat).expect("live turn");
                    if turn.checkpoint(&self.store).is_err() {
                        self.finish(&mut state, &host, &chat, TurnStatus::Failed, Some("storage_failed".into()), answer);
                        break;
                    }
                    continue;
                }
                _ = tick.tick(), if dirty => {
                    let state = self.state.lock().expect("provider state");
                    let _ = state.publish(&host);
                    dirty = false;
                    continue;
                }
                next = events.recv() => next,
            };
            // A background turn cannot answer an interaction or keep a
            // permission open indefinitely. Wait for process shutdown before
            // settling its receipt, even if a completion raced cancellation.
            if automated
                && let Some(
                    Event::Permission { .. } | Event::Question { .. } | Event::ToolCall { .. },
                ) = &event
            {
                blocked = Some(if matches!(event, Some(Event::Permission { .. })) {
                    "permission_required"
                } else {
                    "input_required"
                });
                let mut state = self.state.lock().expect("provider state");
                state.running[&chat].cancel();
                state.turns.get_mut(&chat).expect("live turn").status = TurnStatus::Cancelling;
                let _ = state.publish(&host);
                continue;
            }
            if let Some(Event::ToolCall {
                id,
                name,
                arguments,
            }) = &mut event
                && name == super::inf_control::TOOL
            {
                self.control_event(&host, &chat, Some(id.clone()), arguments.take())
                    .await;
                continue;
            }
            if matches!(event, Some(Event::Done)) && !automated {
                self.control_fallback(&host, &chat, &mut answer).await;
            }
            if let Some(Event::ToolCall {
                id,
                name,
                arguments,
            }) = &mut event
                && name == secrets::TOOL
            {
                let turn_id = self.state.lock().expect("provider state").turns[&chat]
                    .id
                    .clone();
                let opened =
                    secrets::Call::open(&host, &chat, &turn_id, id.clone(), arguments.take()).await;
                let mut state = self.state.lock().expect("provider state");
                let turn = state.turns.get_mut(&chat).expect("live turn");
                match opened {
                    Ok(call) if turn.status == TurnStatus::Running => {
                        secret_call = Some(call);
                        turn.status = TurnStatus::Waiting;
                        let _ = state.publish(&host);
                    }
                    Ok(call) => {
                        call.withdraw(&host);
                        state.running[&chat].tool_result(id, Err("The turn is no longer active."));
                    }
                    Err(message) => {
                        state.running[&chat].tool_result(id, Err(message));
                    }
                }
                continue;
            }
            let mut state = self.state.lock().expect("provider state");
            let State { turns, running, .. } = &mut *state;
            let turn = turns.get_mut(&chat).expect("live turn");
            let event = event.unwrap_or(Event::Failed {
                message: "provider_disconnected".into(),
            });
            let mut publish_now = false;
            let mut terminal = None;
            match event {
                Event::Session { id } => {
                    if journal::save_session(&self.store, &turn.id, &id).is_err() {
                        terminal = Some((TurnStatus::Failed, Some("storage_failed".into())));
                    } else if !automated {
                        self.computer_use.record_catalog(
                            &host,
                            &chat,
                            &turn.id,
                            &id,
                            &running[&chat],
                        );
                    }
                }
                Event::Done => terminal = Some((TurnStatus::Completed, None)),
                Event::IncompleteOutput => {
                    if let Some(offer) = turn.control.as_mut() {
                        offer.incomplete(&mut answer);
                    }
                }
                Event::Failed { message } => terminal = Some((TurnStatus::Failed, Some(message))),
                Event::Cancelled => terminal = Some((TurnStatus::Cancelled, None)),
                _ if turn.status == TurnStatus::Cancelling => continue,
                Event::ToolCall {
                    id,
                    name,
                    arguments,
                } if crate::computer_use::is_tool(&name) => {
                    if turn.status == TurnStatus::Running {
                        self.computer_use.request(
                            &host,
                            &chat,
                            &turn.id,
                            &running[&chat],
                            (&id, &name, arguments),
                        );
                    } else {
                        running[&chat].tool_result(&id, Err("The turn is no longer active."));
                    }
                    continue;
                }
                Event::ToolCall {
                    id,
                    name,
                    arguments,
                } if name == crate::automations::agent::TOOL => {
                    let State { turns, running, .. } = &mut *state;
                    let turn = turns.get_mut(&chat).expect("live turn");
                    running[&chat].run_tool(&id, || {
                        if turn.status != TurnStatus::Running {
                            return Err("The turn is no longer active.");
                        }
                        turn.offer.propose(&host, arguments)
                    });
                    continue;
                }
                Event::ToolCall {
                    id,
                    name,
                    arguments,
                } if name == crate::settings::agent::TOOL => {
                    let active = turn.status == TurnStatus::Running;
                    state.running[&chat].run_tool(&id, || {
                        if !active {
                            return Err("The turn is no longer active.");
                        }
                        crate::settings::agent::create(&host, arguments)
                    });
                    continue;
                }
                Event::ToolCall {
                    id,
                    name,
                    arguments,
                } => {
                    self.ask_user(&mut state, &host, &chat, id, &name, arguments);
                    continue;
                }
                Event::ToolWithdrawn { id } => {
                    self.computer_use.withdraw(&host, &chat, &turn.id, &id);
                    if let Some(call) = secret_call.take_if(|call| call.id == id) {
                        call.withdraw(&host);
                        turn.status = TurnStatus::Running;
                        let _ = state.publish(&host);
                        continue;
                    }
                    let _ = state.close_question(
                        &host,
                        &chat,
                        &id,
                        "The provider withdrew this question.",
                    );
                    continue;
                }
                Event::Text { delta } => {
                    encoded_size += encoded_len(&delta);
                    if encoded_size > ASSISTANT_LIMIT {
                        terminal = Some((TurnStatus::Failed, Some("output_limit".into())));
                    } else {
                        answer.push_str(&delta);
                        turn.history.advance(&delta);
                        turn.text.push_str(&delta);
                        if turn.text.len() > 16 * 1024 {
                            let start = turn.text.ceil_char_boundary(turn.text.len() - 16 * 1024);
                            *turn.text_start.get_or_insert(0) +=
                                turn.text[..start].encode_utf16().count();
                            turn.text.drain(..start);
                        }
                    }
                }
                Event::Thinking { delta } => {
                    turn.history.thinking(&delta);
                    turn.thinking.push_str(&delta);
                    if turn.thinking.len() > 4096 {
                        turn.thinking = tail(&turn.thinking, 4096).to_owned();
                    }
                }
                Event::Activity { activity } => turn.activity(activity),
                Event::Image { image } => {
                    if turn.image(&self.store, &image).is_err() {
                        terminal = Some((TurnStatus::Failed, Some("storage_failed".into())));
                    }
                }
                Event::Tool { id, name, status } => {
                    let id = id.chars().take(128).collect::<String>();
                    turn.running_commands.status(&id, &status);
                    let tool = Tool {
                        position: Some(turn.history.position(Some(&id))),
                        id,
                        name: name.chars().take(128).collect(),
                        status: status.chars().take(48).collect(),
                    };
                    turn.history.record(json!({"type":"tool","tool":tool}));
                    if let Some(item) = turn.tools.iter_mut().find(|t| t.id == tool.id) {
                        *item = tool;
                    } else {
                        if turn.tools.len() >= 16 {
                            turn.tools.remove(0);
                        }
                        turn.tools.push(tool);
                    }
                }
                Event::Permission {
                    id,
                    tool,
                    description,
                } => {
                    turn.permissions = vec![Permission {
                        id,
                        tool,
                        description,
                    }];
                    // Display command details while a decision is needed. The
                    // durable timeline only needs the reference and tool.
                    let permission = &turn.permissions[0];
                    turn.history
                        .record(json!({"type":"permission","permission":{
                            "id":permission.id, "tool":permission.tool
                        }}));
                    turn.question = None;
                    turn.status = TurnStatus::Waiting;
                    publish_now = true;
                }
                Event::Question { id, questions } => {
                    if let Some(question) = Question::parse(id, questions) {
                        turn.history
                            .record(json!({"type":"question","question":question}));
                        turn.question = Some(question);
                        turn.permissions.clear();
                        turn.status = TurnStatus::Waiting;
                        publish_now = true;
                    } else {
                        terminal = Some((TurnStatus::Failed, Some("invalid_question".into())));
                    }
                }
                Event::PermissionResolved { id } => {
                    if turn
                        .permissions
                        .iter()
                        .any(|permission| permission.id == id)
                        || turn
                            .question
                            .as_ref()
                            .is_some_and(|question| question.id == id)
                    {
                        turn.history.record(json!({"type":"expired","id":id}));
                        turn.permissions.clear();
                        turn.question = None;
                        turn.status = TurnStatus::Running;
                        publish_now = true;
                    }
                }
                Event::Usage { input, output } => {
                    turn.usage = Some(Usage { input, output });
                    turn.history
                        .record(json!({"type":"usage","usage":turn.usage}));
                }
            }
            if publish_now && turn.checkpoint(&self.store).is_err() {
                terminal = Some((TurnStatus::Failed, Some("storage_failed".into())));
            }
            if automated && terminal.is_some() && turn.status == TurnStatus::Cancelling {
                terminal = Some(match blocked {
                    Some(reason) => (TurnStatus::Failed, Some(reason.into())),
                    None => (TurnStatus::Cancelled, None),
                });
            }
            if let Some((status, error)) = terminal {
                self.finish(&mut state, &host, &chat, status, error, answer);
                break;
            }
            if publish_now && state.publish(&host).is_err() {
                // A permission request that was not visible cannot be accepted.
                state.running[&chat].cancel();
            }
            dirty = !publish_now;
        }
    }
}
