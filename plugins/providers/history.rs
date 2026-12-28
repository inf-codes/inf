use super::{Runtime, Target, Turn};
use crate::{chats::encoded_len, storage::Store};
use inf_codes_sync::{ActionError, Outcome};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;

// Details can include both an ordered timeline and projections of the same
// events. Reserve enough space for both in a single bounded RPC response.
const MAX_HISTORY: usize = 208 * 1024;
const MAX_CONTENT: usize = MAX_HISTORY - 16 * 1024;

// Offsets count UTF-16 code units, the index used by String.slice on both
// clients. Order breaks ties between tool and activity projections.
#[derive(Clone, Copy, Default, Serialize, Deserialize)]
pub(super) struct Position {
    offset: usize,
    order: u64,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub(super) struct History {
    events: Vec<Value>,
    truncated: bool,
    #[serde(skip)]
    size: usize,
    #[serde(skip)]
    dirty: bool,
    #[serde(skip)]
    cursor: Position,
    #[serde(skip)]
    calls: BTreeMap<String, Position>,
}

fn event_bytes(event: &Value) -> usize {
    serde_json::to_vec(event).expect("serializable event").len() + 1
}

impl History {
    pub(super) fn advance(&mut self, delta: &str) {
        self.cursor.offset += delta.encode_utf16().count();
    }

    pub(super) fn position(&mut self, id: Option<&str>) -> Position {
        self.cursor.order += 1;
        let Some(id) = id.filter(|id| !id.is_empty()) else {
            return self.cursor;
        };
        // A late result, a status update and the original call occupy one
        // place even when their first event has left the live window.
        if let Some(position) = self.calls.get(id) {
            return *position;
        }
        // A positioned event costs more than 64 bytes. Bound the index even
        // when the journal fills up, but still correlate live calls after
        // a single large command exhausts the output budget.
        if self.calls.len() < MAX_HISTORY / 64 {
            self.calls.insert(id.to_owned(), self.cursor);
        }
        self.cursor
    }

    pub(super) fn has_image(&self) -> bool {
        self.events
            .iter()
            .any(|e| e["activity"]["kind"] == "imageGeneration")
    }

    pub(super) fn record(&mut self, mut event: Value) {
        if self.size == 0 && !self.events.is_empty() {
            self.size = self.events.iter().map(event_bytes).sum();
        }
        // A child can report the same cumulative patch many times, with other
        // steps interleaved. Preserve its first timestamp and position. Never
        // merge a start without source, a sibling's step or a parent edit.
        let activity = &event["activity"];
        if activity["kind"] == "subagent"
            && activity["blocks"].is_array()
            && let Some(previous) = self.events.iter_mut().rev().find(|entry| {
                let row = &entry["activity"];
                row["kind"] == "subagent"
                    && row["id"] == activity["id"]
                    && row["step"]["id"] == activity["step"]["id"]
                    && row["step"]["kind"] == activity["step"]["kind"]
                    && row["blocks"].is_array()
            })
        {
            event["activity"]["at"] = previous["activity"]["at"].clone();
            if *previous == event {
                return;
            }
            let size = self.size - event_bytes(previous) + event_bytes(&event);
            self.dirty = true;
            if size > MAX_CONTENT.max(self.size) {
                self.truncated = true;
            } else {
                *previous = event;
                self.size = size;
            }
            return;
        }
        let bytes = event_bytes(&event);
        self.dirty = true;
        let image = event["activity"]["kind"] == "imageGeneration";
        // Keep one small record at the invocation's original position. Even
        // when other activity filled the log, the result must remain reachable.
        if image
            && let Some(previous) = self.events.iter_mut().find(|row| {
                row["activity"]["kind"] == "imageGeneration"
                    && row["activity"]["id"] == event["activity"]["id"]
            })
        {
            self.size -= event_bytes(previous);
            *previous = event;
            self.size += bytes;
            return;
        }
        let large = matches!(event["type"].as_str(), Some("thinking" | "tool"))
            || (event["type"] == "activity"
                && !matches!(event["activity"]["kind"].as_str(), Some("context" | "plan")));
        // Keep room for usage, decisions and plans if a command floods stdout.
        let budget = if image {
            MAX_HISTORY
        } else if large {
            MAX_CONTENT
        } else {
            MAX_HISTORY - 8 * 1024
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
            if self.size + bytes > MAX_CONTENT {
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
        self.checkpoint_with_image(store, None)
    }

    pub(super) fn checkpoint_with_image(
        &mut self,
        store: &Store,
        image: Option<(&str, &[u8])>,
    ) -> Result<(), ActionError> {
        if self.history.dirty {
            // Write the child projection together with the event log. Avoid
            // persisting the transient prompt, permission or response buffers.
            let body = serde_json::to_string(&self.history).map_err(|_| ActionError::Failed)?;
            let children =
                serde_json::to_string(&self.subagents).map_err(|_| ActionError::Failed)?;
            let revision = i64::try_from(self.activity_revision).unwrap_or(i64::MAX);
            let updated = store
                .with_connection(|db| {
                    let update = |conn: &Connection| {
                        conn.execute(
                            "UPDATE provider_turns SET history=?2,
                         state=json_set(state,'$.subagents',json(?3),'$.activityRevision',?4)
                         WHERE turn_id=?1 AND active=1",
                            params![self.id, body, children, revision],
                        )
                    };
                    let Some((id, bytes)) = image else {
                        return update(db);
                    };
                    let tx = db.unchecked_transaction()?;
                    let updated = update(&tx)?;
                    if updated == 1 {
                        tx.execute(
                            "INSERT INTO provider_images(turn_id,image_id,data) VALUES (?1,?2,?3)",
                            params![self.id, id, bytes],
                        )?;
                        tx.commit()?;
                    }
                    Ok(updated)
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
                    turn.id == request.turn_id && turn.fork_of.is_none() && turn.status.active()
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replaying_a_child_source_recounts_bytes_and_preserves_a_full_journal() {
        let source = |at: u64, text: &str| {
            json!({"type":"activity","activity":{
                "kind":"subagent","id":"worker","at":at,
                "step":{"id":1,"kind":"edit","status":"completed"},
                "blocks":[{"kind":"diff","text":text}]
            }})
        };
        let mut history = History::default();
        history.record(source(1, "+original"));
        history.thinking(&"x".repeat(MAX_CONTENT - history.size - 128));
        let size = history.size;
        let mut restored: History = serde_json::from_value(json!(history)).unwrap();
        restored.record(source(2, "+original"));
        assert_eq!(restored.size, size);
        assert!(!restored.dirty && !restored.truncated);
        restored.record(source(3, &"+more\n".repeat(1024)));
        assert!(restored.dirty && restored.truncated);
        assert_eq!(restored.size, size);
        assert_eq!(restored.events[0], source(1, "+original"));
        restored.record(source(4, "+last"));
        assert_eq!(restored.events.len(), 2);
        assert_eq!(restored.events[0], source(1, "+last"));
        assert_eq!(restored.size, size - 4);
    }
}
