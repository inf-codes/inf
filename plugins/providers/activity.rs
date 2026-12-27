use super::Turn;
use serde_json::{Value, json};
use std::time::{SystemTime, UNIX_EPOCH};
use url::Url;

const LIVE_BYTES: usize = 8 * 1024;
const LIVE_ITEMS: usize = 16;

#[derive(Clone, Copy, Debug, serde::Serialize, serde::Deserialize)]
pub(super) struct ContextUsage {
    used: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    limit: Option<u64>,
}

// Only forward known presentation fields. A file name is a display label,
// never a capability to load a path, and an image must already be inline.
fn normalize(mut activity: Value) -> Option<Value> {
    let item = activity.as_object_mut()?;
    match item.get("kind")?.as_str()? {
        "command" | "output" | "result" | "diff" | "code" | "plan" | "citation" | "context"
        | "image" | "status" => {}
        _ => return None,
    }
    let output = item["kind"] == "output";
    item.retain(|key, value| match key.as_str() {
        "kind" | "id" | "title" | "text" | "status" | "language" => value.is_string(),
        "snapshot" => output && value.is_boolean(),
        "used" | "limit" => value.is_u64(),
        "path" => {
            let Some(name) = value
                .as_str()
                .and_then(|path| path.rsplit(['/', '\\']).next())
            else {
                return false;
            };
            if matches!(name, "" | "." | "..") || name.chars().any(char::is_control) {
                return false;
            }
            *value = json!(name);
            true
        }
        "url" => {
            let Some(mut url) = value.as_str().and_then(|url| Url::parse(url).ok()) else {
                return false;
            };
            if !matches!(url.scheme(), "https" | "http")
                || !url.username().is_empty()
                || url.password().is_some()
                || !url.has_host()
            {
                return false;
            }
            url.set_query(None);
            url.set_fragment(None);
            *value = json!(url.as_str());
            true
        }
        "image" => value.as_str().is_some_and(|data| {
            let Some((header, payload)) = data.split_once(',') else {
                return false;
            };
            matches!(
                header,
                "data:image/png;base64" | "data:image/jpeg;base64" | "data:image/webp;base64"
            ) && !payload.is_empty()
                && payload
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/' | b'='))
        }),
        "steps" => {
            let Some(steps) = value.as_array_mut() else {
                return false;
            };
            steps.retain_mut(|step| {
                let Some(step) = step.as_object_mut() else {
                    return false;
                };
                step.retain(|key, value| {
                    matches!(key.as_str(), "text" | "status") && value.is_string()
                });
                step.contains_key("text")
            });
            true
        }
        _ => false,
    });
    Some(activity)
}

impl Turn {
    pub(super) fn activity(&mut self, data: Value) {
        let normalized = if data["kind"] == "subagent" {
            self.merge_subagent(data)
        } else {
            normalize(data)
        };
        let Some(mut activity) = normalized else {
            return;
        };
        // Timestamp observations on the owning computer, never on a client
        // opening an old log. Keep the extra field out of live snapshots.
        if activity["kind"] == "subagent"
            && let Ok(now) = SystemTime::now().duration_since(UNIX_EPOCH)
        {
            activity["at"] = json!(now.as_millis());
        }
        // Store the latest reading outside the bounded activity window so a
        // long tool output or finishing the turn cannot hide the meter.
        if activity["kind"] == "context" {
            let Some(used) = activity["used"].as_u64() else {
                return;
            };
            self.context = Some(ContextUsage {
                used,
                limit: activity["limit"].as_u64().filter(|n| *n > 0),
            });
        }
        self.record_activity(activity);
    }

    pub(super) fn record_activity(&mut self, mut activity: Value) {
        let kind = activity["kind"].as_str().unwrap_or_default();
        if !matches!(kind, "context" | "citation" | "subagent") {
            let id = match kind {
                "status" | "plan" => None,
                _ => activity["id"].as_str(),
            };
            let position = self.history.position(id);
            self.running_commands.observe(&activity, position);
            activity["position"] = json!(position);
        }
        self.activity_revision = self.activity_revision.saturating_add(1);
        self.history
            .record(json!({"type":"activity","activity":activity}));
        // The snapshot already has merged child cards. Avoid duplicating them
        // in the small activity window or displacing unrelated commands.
        if activity["kind"] == "subagent"
            || activity.get("image").is_some()
            || serde_json::to_vec(&activity).expect("activity").len() + 2 > LIVE_BYTES
        {
            return;
        }
        if matches!(activity["kind"].as_str(), Some("context" | "plan")) {
            self.activities
                .retain(|previous| previous["kind"] != activity["kind"]);
        }
        if activity["kind"] == "imageGeneration"
            && let Some(previous) = self
                .activities
                .iter_mut()
                .find(|row| row["kind"] == "imageGeneration" && row["id"] == activity["id"])
        {
            *previous = activity;
        } else {
            self.activities.push(activity);
        }
        while self.activities.len() > LIVE_ITEMS
            || serde_json::to_vec(&self.activities)
                .expect("activities")
                .len()
                > LIVE_BYTES
        {
            // A stream of command output must not unmount an image mid-load.
            let oldest = self
                .activities
                .iter()
                .position(|row| row["kind"] != "imageGeneration")
                .unwrap_or(0);
            self.activities.remove(oldest);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::Request;

    #[test]
    fn full_output_snapshots_and_repeated_deltas_remain_distinguishable() {
        for snapshot in [true, false] {
            let value = json!({"kind":"output","text":"again","snapshot":snapshot});
            assert_eq!(normalize(value.clone()), Some(value));
        }
        for event in [
            json!({"kind":"result","snapshot":true}),
            json!({"kind":"output","snapshot":"true"}),
        ] {
            assert!(normalize(event).unwrap().get("snapshot").is_none());
        }
    }

    #[test]
    fn large_artifacts_remain_private_and_unknown_fields_never_reach_the_snapshot() {
        let request: Request = serde_json::from_value(json!({
            "provider":"local", "requestId":"request", "id":"chat", "text":"test"
        }))
        .unwrap();
        let mut turn = request.new_turn().unwrap();
        turn.activity(json!({"kind":"context","used":12,"limit":1000}));
        turn.activity(json!({"kind":"context","used":15,"limit":1000}));
        turn.activity(
            json!({"kind":"plan","steps":[{"text":"Read","status":"pending","payload":"secret"}]}),
        );
        turn.activity(
            json!({"kind":"diff","path":"src/folder/demo.rs","text":"large".repeat(3000)}),
        );
        turn.activity(json!({"kind":"image","image":"data:image/png;base64,AAAA"}));
        turn.activity(json!({"kind":"citation","url":"https://example.test/docs?token=secret","path":"src/folder/readme","raw":"secret"}));
        turn.activity(json!({"kind":"unsafe","text":"drop"}));
        let snapshot = json!(turn);
        assert_eq!(snapshot["activityRevision"], 6);
        assert_eq!(snapshot["activities"].as_array().unwrap().len(), 3);
        assert_eq!(snapshot["activities"][0]["used"], 15);
        assert_eq!(snapshot["activities"][2]["path"], "readme");
        assert_eq!(
            snapshot["activities"][2]["url"],
            "https://example.test/docs"
        );
        for disallowed in ["secret", "base64", "large", "folder", "unsafe"] {
            assert!(!snapshot.to_string().contains(disallowed));
        }
        let history = json!(turn.history);
        assert!(history.to_string().contains("large"));
        assert!(history.to_string().contains("base64"));
        assert!(!history.to_string().contains("secret"));
        assert!(!history.to_string().contains("folder"));
        for _ in 0..50 {
            turn.activity(json!({"kind":"output","text":"x".repeat(1200)}));
        }
        assert!(serde_json::to_vec(&turn.activities).unwrap().len() <= LIVE_BYTES);
        turn.activities.clear();
        turn.activity(json!({"kind":"context","used":-1,"limit":1000}));
        assert_eq!(json!(turn)["context"], json!({"used":15,"limit":1000}));
    }

    #[test]
    fn unsupported_urls_images_and_local_files_do_not_become_fetchable_resources() {
        let value = normalize(json!({"kind":"image","url":"file:///local","image":"https://example.test/image","path":"../.."})).unwrap();
        assert_eq!(value, json!({"kind":"image"}));
        let citation =
            normalize(json!({"kind":"citation","url":"https://user:pass@example.test/page"}))
                .unwrap();
        assert_eq!(citation, json!({"kind":"citation"}));
    }
}
