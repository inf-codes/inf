use super::{Permission, Runtime, State, Tool, TurnStatus, Usage, journal};
use crate::chats::{ASSISTANT_LIMIT, encoded_len};
use inf_codes_providers::Event;
use inf_codes_sync::Host;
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
        answer: String,
    ) {
        let turn = state.turns.get_mut(chat).expect("live turn");
        turn.status = status;
        turn.error = error;
        turn.text.clear();
        turn.thinking.clear();
        turn.permissions.clear();
        turn.tools.clear();
        if journal::finish(&self.store, host, chat, turn, answer).is_err() {
            turn.status = TurnStatus::Failed;
            turn.error = Some("storage_failed".into());
            // If an assistant row rolled back (e.g. snapshot limit), still
            // close the journal entry. Startup recovers a failed second write.
            let _ = journal::finish(&self.store, host, chat, turn, String::new());
        }
        state.running.remove(chat);
        let _ = state.publish(host);
    }

    pub(super) async fn stream(&self, host: Host, chat: String, mut events: Receiver<Event>) {
        let mut answer = String::new();
        let mut encoded_size = 0;
        let mut dirty = false;
        let mut tick = time::interval(Duration::from_millis(50));
        tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
        loop {
            let event = tokio::select! {
                _ = tick.tick(), if dirty => {
                    let state = self.state.lock().expect("provider state");
                    let _ = state.publish(&host);
                    dirty = false;
                    continue;
                }
                next = events.recv() => next,
            };
            let mut state = self.state.lock().expect("provider state");
            let turn = state.turns.get_mut(&chat).expect("live turn");
            let event = event.unwrap_or(Event::Failed {
                message: "provider_disconnected".into(),
            });
            let mut publish_now = false;
            let mut terminal = None;
            match event {
                Event::Session { id } => {
                    if journal::save_session(&self.store, &turn.id, &id).is_err() {
                        terminal = Some((TurnStatus::Failed, Some("storage_failed".into())));
                    }
                }
                Event::Done => terminal = Some((TurnStatus::Completed, None)),
                Event::Failed { message } => terminal = Some((TurnStatus::Failed, Some(message))),
                Event::Cancelled => terminal = Some((TurnStatus::Cancelled, None)),
                _ if turn.status == TurnStatus::Cancelling => continue,
                Event::Text { delta } => {
                    encoded_size += encoded_len(&delta);
                    if encoded_size > ASSISTANT_LIMIT {
                        terminal = Some((TurnStatus::Failed, Some("output_limit".into())));
                    } else {
                        answer.push_str(&delta);
                        turn.text.push_str(&delta);
                        if turn.text.len() > 16 * 1024 {
                            turn.text = tail(&turn.text, 16 * 1024).to_owned();
                        }
                    }
                }
                Event::Thinking { delta } => {
                    turn.thinking.push_str(&delta);
                    if turn.thinking.len() > 4096 {
                        turn.thinking = tail(&turn.thinking, 4096).to_owned();
                    }
                }
                Event::Tool { id, name, status } => {
                    let tool = Tool {
                        id: id.chars().take(128).collect(),
                        name: name.chars().take(128).collect(),
                        status: status.chars().take(48).collect(),
                    };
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
                    turn.status = TurnStatus::Waiting;
                    publish_now = true;
                }
                Event::PermissionResolved { id } => {
                    if turn
                        .permissions
                        .iter()
                        .any(|permission| permission.id == id)
                    {
                        turn.permissions.clear();
                        turn.status = TurnStatus::Running;
                        publish_now = true;
                    }
                }
                Event::Usage { input, output } => turn.usage = Some(Usage { input, output }),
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
