use super::{Runtime, Target, Turn};
use crate::{chats::encoded_len, storage::Store};
use inf_codes_sync::{ActionError, Outcome};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;

// Details can include both an ordered timeline and projections of the same
// events. Reserve enough space for both in a single bounded RPC response.
const MAX_HISTORY: usize = 208 * 1024;

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub(super) struct History {
    events: Vec<Value>,
    truncated: bool,
    #[serde(skip)]
    size: usize,
    #[serde(skip)]
    dirty: bool,
}

impl History {
    pub(super) fn record(&mut self, event: Value) {
        let bytes = serde_json::to_vec(&event)
            .expect("serializable event")
            .len()
            + 1;
        self.dirty = true;
        let large = matches!(event["type"].as_str(), Some("thinking" | "tool"))
            || (event["type"] == "activity"
                && !matches!(event["activity"]["kind"].as_str(), Some("context" | "plan")));
        // Keep room for usage, decisions and plans if a command floods stdout.
        let budget = if large {
            MAX_HISTORY - 16 * 1024
        } else {
            MAX_HISTORY
        };
        if self.size + bytes > budget {
            self.truncated = true;
        } else {
            self.size += bytes;
            self.events.push(event);
        }
    }

    pub(super) fn thinking(&mut self, delta: &str) {
        if delta.is_empty() {
            return;
        }
        // Coalesce adjacent deltas. One row per token makes long replies
        // expensive to checkpoint and loses most of the useful text.
        if let Some(last) = self.events.last_mut()
            && last["type"] == "thinking"
            && let Some(Value::String(text)) = last.get_mut("delta")
        {
            let bytes = encoded_len(delta);
            self.dirty = true;
            if self.size + bytes > MAX_HISTORY - 16 * 1024 {
                self.truncated = true;
            } else {
                self.size += bytes;
                text.push_str(delta);
            }
        } else {
            self.record(json!({"type":"thinking","delta":delta}));
        }
    }
}

impl Turn {
    pub(super) fn checkpoint(&mut self, store: &Store) -> Result<(), ActionError> {
        if self.history.dirty {
            // Write the child projection together with the event log. Avoid
            // persisting the transient prompt, permission or response buffers.
            let body = serde_json::to_string(&self.history).map_err(|_| ActionError::Failed)?;
            let children =
                serde_json::to_string(&self.subagents).map_err(|_| ActionError::Failed)?;
            let revision = i64::try_from(self.activity_revision).unwrap_or(i64::MAX);
            let updated = store
                .with_connection(|db| {
                    db.execute(
                        "UPDATE provider_turns SET history=?2,
                         state=json_set(state,'$.subagents',json(?3),'$.activityRevision',?4)
                         WHERE turn_id=?1 AND active=1",
                        params![self.id, body, children, revision],
                    )
                })
                .map_err(|_| ActionError::Failed)?;
            if updated != 1 {
                return Err(ActionError::Failed);
            }
            self.history.dirty = false;
        }
        Ok(())
    }
}

impl History {
    fn details(&self, turn: &Turn, prompt_id: i64) -> Outcome {
        let mut result = json!(turn);
        // The text is already in chats.messages (or in the live snapshot).
        result["text"] = json!("");
        let mut thinking = String::new();
        let mut tools: Vec<&Value> = Vec::new();
        let mut activities = Vec::new();
        let mut positions = BTreeMap::new();
        for event in &self.events {
            match event["type"].as_str() {
                Some("thinking") => thinking.push_str(event["delta"].as_str().unwrap_or_default()),
                Some("activity") => activities.push(&event["activity"]),
                Some("tool") => {
                    let tool = &event["tool"];
                    let id = tool["id"].as_str().unwrap_or_default();
                    let index = *positions.entry(id).or_insert(tools.len());
                    if index == tools.len() {
                        tools.push(tool);
                    } else {
                        tools[index] = tool;
                    }
                }
                Some("usage") if turn.usage.is_none() => result["usage"] = event["usage"].clone(),
                _ => {}
            }
        }
        result["thinking"] = json!(thinking);
        result["tools"] = json!(tools);
        result["activityRevision"] = json!(turn.activity_revision.max(activities.len() as u64));
        result["activities"] = json!(activities);
        result["events"] = json!(self.events);
        result["truncated"] = json!(self.truncated);
        result["promptId"] = json!(prompt_id);
        if serde_json::to_vec(&result)
            .map_err(|_| ActionError::Failed)?
            .len()
            > 512 * 1024
        {
            return Err(ActionError::Failed);
        }
        Ok(result)
    }
}

impl Runtime {
    pub(super) fn details(&self, request: Target) -> Outcome {
        // Take the live view first. If the task settles concurrently, the
        // subsequent storage read will already have the terminal record.
        let live = {
            let state = self.state.lock().expect("provider state");
            state
                .turns
                .get(&request.id)
                .filter(|turn| {
                    turn.id == request.turn_id && state.running.contains_key(&request.id)
                })
                .cloned()
        };
        // A fork can read copied ancestor turns, but knowing a turn ID alone
        // must never grant access to an unrelated chat's private history.
        let (state, prompt_id, history) = self
            .store
            .with_connection(|db| {
                db.query_row(
                    "SELECT t.state, t.prompt_id, t.history FROM (
                        SELECT turn_id,prompt_id,state,history FROM provider_turns WHERE turn_id=?2
                        UNION ALL
                        SELECT turn_id,prompt_id,state,history FROM provider_ancestry WHERE turn_id=?2
                     ) t
                     JOIN chat_messages m ON m.chat_id=?1 AND m.id=t.prompt_id AND m.turn_id=t.turn_id
                     WHERE t.turn_id=?2",
                    params![request.id, request.turn_id],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, i64>(1)?,
                            row.get::<_, String>(2)?,
                        ))
                    },
                )
                .optional()
            })
            .map_err(|_| ActionError::Failed)?
            .ok_or(ActionError::Unavailable)?;
        let turn = Turn::from_record(&state).map_err(|_| ActionError::Failed)?;
        if let Some(turn) = live.filter(|_| turn.status == super::TurnStatus::Running) {
            return turn.history.details(&turn, prompt_id);
        }
        let history: History = serde_json::from_str(&history).map_err(|_| ActionError::Failed)?;
        history.details(&turn, prompt_id)
    }
}
