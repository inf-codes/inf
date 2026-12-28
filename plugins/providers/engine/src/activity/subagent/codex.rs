use super::{LIMIT, Subagents, Value, status, text, valid_key};
use crate::process::items;

fn agent_state(s: &Value) -> (Option<&'static str>, Option<&str>) {
    if let Some(state) = s.as_str().or_else(|| text(s, "status")) {
        return (status(state), text(s, "message"));
    }
    for key in ["completed", "errored", "failed", "interrupted"] {
        if let Some(value) = s.get(key) {
            return (status(key), value.as_str());
        }
    }
    (None, None)
}

impl Subagents {
    // Only the child turn explicitly linked to an observed delegation can
    // finish that delegation. Never treat its boundary as the parent's.
    pub(crate) fn child_turn(&mut self, delta: &Value) -> Option<Vec<Value>> {
        let id = text(delta, "providerTurnId")?;
        if delta["kind"] == "turn.open"
            && let Some(parent) = text(delta, "parentRef")
        {
            if valid_key(id)
                && self.child_turns.len() < LIMIT
                && let Some(index) = self.calls.get(parent)
            {
                self.child_turns.entry(id.to_owned()).or_insert(*index);
            }
            return Some(vec![]);
        }
        let index = *self.child_turns.get(id)?;
        if [text(delta, "parentRef"), text(&delta["key"], "parentRef")]
            .into_iter()
            .flatten()
            .any(|parent| self.calls.get(parent) != Some(&index))
        {
            return Some(vec![]);
        }
        if delta["kind"] == "turn.boundary" {
            self.child_turns.remove(id);
            return Some(self.agents[index].update(
                text(delta, "status").and_then(status),
                None,
                None,
                None,
            ));
        }
        Some(self.agents[index].bridge_step(delta))
    }

    pub(crate) fn codex_child(&mut self, params: &Value, method: &str) -> Vec<Value> {
        let Some(&index) = text(params, "threadId").and_then(|id| self.children.get(id)) else {
            return vec![];
        };
        let agent = &mut self.agents[index];
        let item = &params["item"];
        match method {
            "turn/diff/updated" => agent.turn_diff(params),
            "item/started" | "item/completed" => {
                agent.item_step(text(item, "id"), item, method == "item/completed", None)
            }
            _ => vec![],
        }
    }

    pub(super) fn codex_delegation(
        &mut self,
        delta: &Value,
        item: &Value,
        call: Option<&str>,
        tool_status: Option<&str>,
    ) -> Vec<Value> {
        let child = text(item, "childRef");
        let label = text(item, "label");
        let action = text(&delta["presentation"]["label"], "pending");
        let launch = matches!(action, Some("Spawning agent" | "Resuming agent"));
        let close = delta["kind"] == "item.close";
        let result = text(item, "summary");
        let mut rows = Vec::new();
        let mut reported_primary = false;
        // Codex serializes a wait for several children as one delegation plus
        // one "threadId: {status,message}" line for each reported state.
        if let Some(result) = result {
            for line in result.lines().take(32) {
                let Some((id, value)) = line.split_once(": ") else {
                    continue;
                };
                let Ok(value) = serde_json::from_str::<Value>(value).or_else(|_| {
                    status(value)
                        .map(|_| Value::String(value.to_owned()))
                        .ok_or(())
                }) else {
                    continue;
                };
                let (Some(state), summary) = agent_state(&value) else {
                    continue;
                };
                let primary = Some(id) == child;
                reported_primary |= primary;
                if !primary && !self.children.contains_key(id) {
                    continue;
                }
                if let Some(agent) = self.resolve(call.filter(|_| primary), Some(id), None) {
                    rows.extend(agent.update(
                        Some(state),
                        None,
                        label.filter(|_| primary && launch),
                        summary,
                    ));
                }
            }
        }
        let Some(agent) = self.resolve(call, child, None) else {
            return rows;
        };
        let state = match action {
            Some("Waiting for agents" | "Messaging agent") => None,
            Some("Closing agent") => close
                .then_some("cancelled")
                .filter(|_| tool_status == Some("completed")),
            _ if launch && tool_status == Some("completed") => None,
            _ if delta["kind"] == "item.open" => Some("running"),
            _ => tool_status,
        };
        let activity = action == Some("Running agent");
        let name = label
            .filter(|_| activity)
            .and_then(|s| s.rsplit('/').next());
        let task = label.filter(|_| {
            !activity && (launch || action.is_none() || action == Some("Running subagent"))
        });
        if !reported_primary {
            let state =
                state.or_else(|| (launch && agent.last["status"].is_null()).then_some("running"));
            rows.extend(agent.update(state, name, task, None));
        }
        rows
    }

    pub(super) fn collab(
        &mut self,
        item: &Value,
        call: Option<&str>,
        tool_status: Option<&str>,
        close: bool,
    ) -> Vec<Value> {
        let native = item["type"] == "collabAgentToolCall";
        let args = if native { item } else { &item["args"] };
        let states = if native {
            &item["agentsStates"]
        } else {
            &item["result"]
        };
        let tool = text(item, "tool");
        let launch = matches!(tool, Some("spawnAgent" | "resumeAgent"));
        let mut receivers: Vec<_> = items(&args["receiverThreadIds"])
            .iter()
            .filter_map(Value::as_str)
            .take(32)
            .collect();
        if receivers.is_empty()
            && let Some(map) = states.as_object()
        {
            receivers.extend(map.keys().map(String::as_str).take(32));
        }
        if receivers.is_empty() && !launch {
            return vec![];
        }
        let mut rows = Vec::new();
        for index in 0..receivers.len().max(1) {
            let child = receivers.get(index).copied();
            let (current, result) = child.map(|id| agent_state(&states[id])).unwrap_or_default();
            let next = current.or(match (tool, tool_status) {
                (Some("closeAgent"), Some("completed")) if close => Some("cancelled"),
                (_, Some(s @ ("failed" | "cancelled"))) if launch => Some(s),
                (_, _) if launch => Some("running"),
                _ => None,
            });
            if next.is_none() {
                continue;
            }
            if let Some(agent) = self.resolve(call.filter(|_| index == 0), child, None) {
                rows.extend(agent.update(
                    next,
                    None,
                    text(args, "prompt").filter(|_| launch),
                    result,
                ));
            }
        }
        rows
    }

    pub(crate) fn codex(&mut self, item: &Value, close: bool) -> Option<Vec<Value>> {
        let call = text(item, "id");
        match text(item, "type")? {
            "collabAgentToolCall" => {
                Some(self.collab(item, call, text(item, "status").and_then(status), close))
            }
            "subAgentActivity" => {
                let Some(agent) = self.resolve(call, text(item, "agentThreadId"), None) else {
                    return Some(vec![]);
                };
                let name = text(item, "agentPath").and_then(|s| s.rsplit('/').next());
                Some(agent.update(text(item, "kind").and_then(status), name, None, None))
            }
            _ => None,
        }
    }
}
