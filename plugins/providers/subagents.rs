use super::{Turn, TurnStatus};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

const MAX_AGENTS: usize = 16;
const LIVE_BYTES: usize = 8 * 1024;
// Completed chats share a separate budget. Their details remain available
// without competing with active children in the node's 1 MiB snapshot.
pub(super) const SETTLED_BYTES: usize = 64 * 1024;

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Subagent {
    id: String,
    status: TurnStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    task: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<String>,
}

fn label(value: Option<String>, max: usize) -> Option<String> {
    let text: String = value?
        .trim()
        .chars()
        .take(max)
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    (!text.trim().is_empty()).then_some(text)
}

impl TurnStatus {
    fn active(&self) -> bool {
        matches!(self, Self::Running | Self::Waiting | Self::Cancelling)
    }
}

impl Turn {
    pub(super) fn merge_subagent(&mut self, data: Value) -> Option<Value> {
        let mut next: Subagent = serde_json::from_value(data).ok()?;
        if next.id.is_empty()
            || next.id.len() > 128
            || next.id.trim() != next.id
            || next.id.chars().any(char::is_control)
            || matches!(
                next.status,
                TurnStatus::Cancelling | TurnStatus::Interrupted
            )
        {
            return None;
        }
        next.name = label(next.name, 80);
        next.task = label(next.task, 256);
        next.result = label(next.result, 512);

        // Keep only the event's own fields in the log. Status-only updates
        // must not erase the task or repeatedly append it to the timeline.
        let mut event = json!(next);
        event["kind"] = json!("subagent");
        if let Some(index) = self.subagents.iter().position(|old| old.id == next.id) {
            if !self.subagents[index].status.active() && next.status.active() {
                return None;
            }
            let old = self.subagents.remove(index);
            next.name = next.name.or(old.name);
            next.task = next.task.or(old.task);
            next.result = next.result.or(old.result);
        }

        // Most recently updated first within each group. A burst of completed
        // helpers must not evict an active one from the panel.
        let index = if next.status.active() {
            0
        } else {
            self.subagents.partition_point(|item| item.status.active())
        };
        self.subagents.insert(index, next);
        self.subagents.truncate(MAX_AGENTS);
        Some(event)
    }

    pub(super) fn settle_subagents(&mut self) {
        if self.status.active() {
            return;
        }
        for item in &mut self.subagents {
            if item.status.active() {
                // Completion of the parent does not attest to a child result.
                item.status = if self.status == TurnStatus::Cancelled {
                    TurnStatus::Cancelled
                } else {
                    TurnStatus::Interrupted
                };
            }
        }
    }

    pub(super) fn from_record(state: &str) -> serde_json::Result<Self> {
        let mut turn: Self = serde_json::from_str(state)?;
        // Startup marks unfinished parents interrupted in SQLite. Reconcile
        // their last checkpoint for both restored snapshots and older details.
        turn.settle_subagents();
        Ok(turn)
    }

    pub(super) fn snapshot(&self, settled_bytes: &mut usize) -> Value {
        let mut snapshot = json!(self);
        let Some(items) = snapshot.get_mut("subagents").and_then(Value::as_array_mut) else {
            return snapshot;
        };
        let active = self.status.active();
        let limit = if active {
            LIVE_BYTES
        } else {
            LIVE_BYTES.min(*settled_bytes)
        };
        let mut bytes = serde_json::to_vec(&items).expect("subagents").len();
        // Prefer all IDs and statuses to the full result of one busy helper.
        for field in ["result", "task", "name"] {
            if bytes <= limit {
                break;
            }
            for item in items.iter_mut().rev() {
                if let Some(value) = item.as_object_mut().and_then(|object| object.remove(field)) {
                    // JSON key, quotes, colon and the preceding comma.
                    bytes -= field.len() + 4 + serde_json::to_vec(&value).expect("field").len();
                }
                if bytes <= limit {
                    break;
                }
            }
        }
        if bytes > limit {
            snapshot.as_object_mut().expect("turn").remove("subagents");
        } else if !active {
            *settled_bytes -= bytes;
        }
        snapshot
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::Request;

    fn turn() -> Turn {
        let request: Request = serde_json::from_value(json!({
            "provider":"local","requestId":"request","id":"chat","text":"test"
        }))
        .unwrap();
        request.new_turn().unwrap()
    }

    #[test]
    fn sparse_updates_and_evicted_activities_keep_a_single_child_summary() {
        let mut turn = turn();
        turn.activity(json!({"kind":"subagent","id":"a","name":"Worker","task":"Check","status":"running","session":"secret"}));
        turn.activity(json!({"kind":"subagent","id":"b","status":"running"}));
        turn.activity(json!({"kind":"subagent","id":"a","status":"waiting"}));
        assert_eq!(json!(turn)["subagents"][0]["id"], "a");
        turn.activity(json!({"kind":"subagent","id":"a","status":"completed","result":"Ready","rawOutput":"secret"}));
        // A stale event cannot bring a closed child back to life.
        turn.activity(json!({"kind":"subagent","id":"a","status":"running"}));
        assert_eq!(turn.activity_revision, 4);
        for _ in 0..30 {
            turn.activity(json!({"kind":"output","text":"more"}));
        }
        assert!(
            turn.activities
                .iter()
                .all(|activity| activity["kind"] == "output")
        );
        let mut budget = SETTLED_BYTES;
        let snapshot = turn.snapshot(&mut budget);
        assert_eq!(
            snapshot["subagents"],
            json!([
                {"id":"b","status":"running"},
                {"id":"a","status":"completed","name":"Worker","task":"Check","result":"Ready"}
            ])
        );
        assert!(!snapshot.to_string().contains("secret"));
        assert!(!json!(turn.history).to_string().contains("secret"));
    }

    #[test]
    fn a_parent_cannot_claim_success_for_unfinished_children() {
        for (status, expected) in [
            (TurnStatus::Completed, "interrupted"),
            (TurnStatus::Failed, "interrupted"),
            (TurnStatus::Interrupted, "interrupted"),
            (TurnStatus::Cancelled, "cancelled"),
        ] {
            let mut turn = turn();
            for value in ["running", "waiting", "failed", "completed", "cancelled"] {
                turn.activity(json!({"kind":"subagent","id":value,"status":value}));
            }
            turn.status = status;
            turn.settle_subagents();
            for item in json!(turn)["subagents"].as_array().unwrap() {
                let id = item["id"].as_str().unwrap();
                let status = if matches!(id, "running" | "waiting") {
                    expected
                } else {
                    id
                };
                assert_eq!(item["status"], status);
            }
        }
    }

    #[test]
    fn wire_budget_keeps_active_ids_and_details_even_with_large_results() {
        let mut turn = turn();
        for event in [
            json!({"kind":"subagent","id":"","status":"waiting"}),
            json!({"kind":"subagent","id":"a","status":"ok"}),
            json!({"kind":"subagent","id":"a","status":"interrupted"}),
            json!({"kind":"subagent","id":"bad\nid","status":"failed"}),
            json!({"kind":"subagent","id":"x".repeat(129),"status":"failed"}),
            json!({"kind":"subagent","name":"No ID","status":"failed"}),
        ] {
            turn.activity(event);
        }
        assert_eq!(turn.activity_revision, 0);
        turn.activity(json!({"kind":"subagent","id":"current","status":"waiting"}));
        for index in 0..40 {
            turn.activity(json!({
                "kind":"subagent","id":format!("agent-{index}"),"status":"completed",
                "name":"\\\"".repeat(100),"task":"🦀".repeat(500),"result":"🙂".repeat(900)
            }));
        }
        let mut remaining = 0;
        let items = &turn.snapshot(&mut remaining)["subagents"];
        assert_eq!(items.as_array().unwrap().len(), MAX_AGENTS);
        assert_eq!(items[0]["id"], "current");
        assert_eq!(items[1]["id"], "agent-39");
        assert!(serde_json::to_vec(items).unwrap().len() <= LIVE_BYTES);
        assert_eq!(remaining, 0);
        turn.status = TurnStatus::Completed;
        turn.settle_subagents();
        assert!(turn.snapshot(&mut remaining).get("subagents").is_none());
        remaining = SETTLED_BYTES;
        let items = &turn.snapshot(&mut remaining)["subagents"];
        assert_eq!(items[0]["status"], "interrupted");
        assert_eq!(
            remaining,
            SETTLED_BYTES - serde_json::to_vec(items).unwrap().len()
        );
        let full = &json!(turn)["subagents"][1];
        for (field, length) in [("name", 80), ("task", 256), ("result", 512)] {
            assert_eq!(full[field].as_str().unwrap().chars().count(), length);
        }
    }
}
