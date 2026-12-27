use super::history::Position;
use serde::Serialize;
use serde_json::{Value, json};
use std::time::{SystemTime, UNIX_EPOCH};

const LIMIT: usize = 16;
const LIVE_BYTES: usize = 8 * 1024;
const OUTPUT_BYTES: usize = 256;

// Output deltas can evict both the start event and the generic tool from
// their respective live windows. Keep only a small, display-only projection.
#[derive(Clone, Default)]
pub(super) struct RunningCommands(Vec<Command>);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Command {
    id: String,
    text: String,
    position: Position,
    started_at: u64,
    #[serde(skip_serializing_if = "String::is_empty")]
    output: String,
}

fn finished(status: &str) -> bool {
    matches!(
        status,
        "complete"
            | "completed"
            | "success"
            | "done"
            | "error"
            | "failed"
            | "cancelled"
            | "canceled"
            | "interrupted"
            | "declined"
            | "denied"
    )
}

impl RunningCommands {
    pub(super) fn status(&mut self, id: &str, status: &str) -> bool {
        if finished(status) {
            self.0.retain(|entry| entry.id != id);
            return true;
        }
        false
    }

    pub(super) fn observe(&mut self, activity: &Value, position: Position) {
        let Some(kind @ ("command" | "output" | "result")) = activity["kind"].as_str() else {
            return;
        };
        let Some(id) = activity["id"]
            .as_str()
            .filter(|id| !id.is_empty() && id.len() <= 128 && !id.chars().any(char::is_control))
        else {
            return;
        };
        if activity["status"]
            .as_str()
            .is_some_and(|status| self.status(id, status))
        {
            return;
        }
        let Some(text) = activity["text"].as_str() else {
            return;
        };
        if let Some(entry) = self.0.iter_mut().find(|entry| entry.id == id) {
            if kind == "output" {
                if activity["snapshot"] == true || text.len() >= OUTPUT_BYTES {
                    entry.output.clear();
                }
                let offset = text.ceil_char_boundary(text.len().saturating_sub(OUTPUT_BYTES));
                entry.output.push_str(&text[offset..]);
                let keep = entry.output.len().saturating_sub(OUTPUT_BYTES);
                let start = entry.output.ceil_char_boundary(keep);
                entry.output.drain(..start);
            }
        } else if kind == "command" && !text.trim().is_empty() && self.0.len() < LIMIT {
            let started_at = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64;
            self.0.push(Command {
                id: id.into(),
                text: text[..text.floor_char_boundary(512)].into(),
                started_at,
                position,
                output: String::new(),
            });
        }
    }

    pub(super) fn project(&self, turn: &mut Value) {
        if self.0.is_empty() {
            return;
        }
        let mut rows = json!(self.0);
        // Prefer all concurrent commands to one lengthy excerpt. This also
        // bounds JSON escaping without cutting a multi-byte character.
        if serde_json::to_vec(&rows).expect("live commands").len() > LIVE_BYTES {
            for entry in rows.as_array_mut().expect("command array") {
                entry.as_object_mut().expect("command").remove("output");
                let text = entry["text"].as_str().expect("command text");
                entry["text"] = json!(&text[..text.floor_char_boundary(64)]);
            }
        }
        turn["runningCommands"] = rows;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::{Request, TurnStatus};

    #[test]
    fn commands_survive_a_noisy_window_and_close_independently() {
        let request: Request = serde_json::from_value(json!({
            "provider":"local", "requestId":"request", "id":"chat", "text":"test"
        }))
        .unwrap();
        let mut turn = request.new_turn().unwrap();
        turn.history.advance("🔎");
        for id in ["a", "b"] {
            turn.activity(json!({"kind":"command","id":id,"text":"bun test"}));
        }
        let live = turn.snapshot(&mut 0);
        let commands = &live["runningCommands"];
        assert_eq!(commands[0]["position"], live["activities"][0]["position"]);
        assert_eq!(commands[1]["position"], live["activities"][1]["position"]);
        assert!(commands[0]["startedAt"].as_u64().unwrap() > 0);
        turn.history.advance("Testing");
        turn.activity(json!({"kind":"command","id":"a","text":"bun test","status":"inProgress"}));
        for _ in 0..40 {
            turn.activity(json!({"kind":"output","id":"a","text":"░░░░░░░░"}));
        }
        turn.activity(json!({"kind":"output","id":"b","text":"noise"}));
        turn.activity(json!({"kind":"output","id":"b","text":"line","snapshot":true}));
        turn.activity(json!({"kind":"output","id":"b","text":" 2\n"}));
        let live = turn.snapshot(&mut 0);
        assert!(
            live["activities"]
                .as_array()
                .unwrap()
                .iter()
                .all(|row| row["kind"] == "output")
        );
        let latest = &live["runningCommands"];
        assert_eq!(latest.as_array().unwrap().len(), 2);
        assert_eq!(latest[0]["startedAt"], commands[0]["startedAt"]);
        assert_eq!(latest[0]["position"], commands[0]["position"]);
        assert_eq!(latest[0]["output"], "░".repeat(OUTPUT_BYTES / 3));
        assert_eq!(latest[1]["output"], "line 2\n");
        turn.running_commands.status("b", "completed");
        turn.activity(json!({"kind":"output","id":"b","text":"late"}));
        assert_eq!(turn.snapshot(&mut 0)["runningCommands"], json!([latest[0]]));
        turn.status = TurnStatus::Interrupted;
        assert!(turn.snapshot(&mut 0).get("runningCommands").is_none());
        turn.status = TurnStatus::Running;
        turn.activity(json!({"kind":"command","id":"a","text":"bun test","status":"failed"}));
        assert!(turn.snapshot(&mut 0).get("runningCommands").is_none());
        assert!(json!(turn).get("runningCommands").is_none());
    }

    #[test]
    fn command_summary_fits_the_live_budget_including_json_escapes() {
        let mut running = RunningCommands::default();
        for n in 0..LIMIT + 1 {
            let id = format!("{n:02}{}", "\\".repeat(126));
            running.observe(
                &json!({"id":id,"kind":"command","text":"\"".repeat(1000)}),
                Position::default(),
            );
            running.observe(
                &json!({"id":id,"kind":"output","text":"🙂".repeat(4000)}),
                Position::default(),
            );
        }
        let mut snapshot = json!({});
        running.project(&mut snapshot);
        let commands = &snapshot["runningCommands"];
        assert_eq!(commands.as_array().unwrap().len(), LIMIT);
        assert!(serde_json::to_vec(commands).unwrap().len() <= LIVE_BYTES);
    }
}
