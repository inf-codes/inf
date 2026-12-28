//! Match tool calls to child sessions and background tasks for this turn only.
//! External identifiers, full prompts and nested agent conversations stay local.
use super::redact;
use crate::{Kind, process::text};
use serde_json::{Value, json};
use std::collections::BTreeMap;

mod codex;
mod native;
mod steps;
#[cfg(test)]
mod tests;

const LIMIT: usize = 256;

#[derive(Default)]
pub(crate) struct Subagents {
    calls: BTreeMap<String, usize>,
    children: BTreeMap<String, usize>,
    tasks: BTreeMap<String, usize>,
    child_turns: BTreeMap<String, usize>,
    agents: Vec<Agent>,
}

struct Agent {
    background: bool,
    last: Value,
    steps: steps::Steps,
}

// Keep the first display line only. A tool prompt can also include instructions,
// serialized payloads and private metadata after the user-facing description.
fn brief(value: &str, max: usize) -> Option<String> {
    let line = value.trim().lines().next()?.trim();
    let lower = line.to_ascii_lowercase();
    if line.starts_with(['[', '{', '<', '/', '\\'])
        || [
            "agentid:",
            "system:",
            "developer:",
            "system prompt",
            "system_prompt",
            "system message",
            "developer message",
            "you are ",
            "your instructions",
            "system instruction",
            "developer instruction",
            "<system",
            "<developer",
            "agents.md",
            "<usage>",
            "instructions:",
        ]
        .iter()
        .any(|marker| lower.contains(marker))
    {
        return None;
    }
    let clean: String = redact(line, max * 4).chars().take(max).collect();
    (!clean.is_empty() && clean != "[redacted]").then_some(clean)
}

fn status(s: &str) -> Option<&'static str> {
    match s {
        "pendingInit" | "pending_init" | "pending" | "running" | "inProgress" | "in_progress"
        | "started" | "interacted" => Some("running"),
        "waiting" | "paused" | "requires_action" | "waitingForInput" => Some("waiting"),
        "completed" | "done" | "end_turn" | "success" => Some("completed"),
        "error" | "failed" | "errored" | "notFound" | "not_found" => Some("failed"),
        "declined" | "interrupted" | "cancelled" | "canceled" | "killed" | "stopped"
        | "shutdown" | "shutDown" => Some("cancelled"),
        _ => None,
    }
}

fn terminal(s: &str) -> bool {
    matches!(s, "completed" | "failed" | "cancelled")
}

impl Agent {
    fn update(
        &mut self,
        state: Option<&str>,
        name: Option<&str>,
        task: Option<&str>,
        result: Option<&str>,
    ) -> Vec<Value> {
        let mut row = self.last.clone();
        if let Some(state) = state {
            if let Some(old) = text(&self.last, "status")
                && terminal(old)
                && state != old
            {
                return Vec::new();
            }
            row["status"] = json!(state);
        }
        let Some(state) = text(&row, "status") else {
            return Vec::new();
        };
        let finished = terminal(state);
        for (key, value, limit) in [
            ("name", name, 80),
            ("task", task, 256),
            ("result", result.filter(|_| finished), 512),
        ] {
            if let Some(short) = value.and_then(|s| brief(s, limit)) {
                row[key] = json!(short);
            }
        }
        if self.last == row {
            return Vec::new();
        }
        let previous = std::mem::replace(&mut self.last, row.clone());
        if let Some(fields) = row.as_object_mut() {
            fields.retain(|key, value| {
                matches!(key.as_str(), "kind" | "id" | "status") || previous[key] != *value
            });
        }
        vec![row]
    }
}

fn valid_key(id: &str) -> bool {
    !id.is_empty() && id.len() <= 512 && !id.chars().any(char::is_control)
}

impl Subagents {
    fn resolve(
        &mut self,
        call: Option<&str>,
        child: Option<&str>,
        task: Option<&str>,
    ) -> Option<&mut Agent> {
        let call = call.filter(|s| valid_key(s));
        let child = child.filter(|s| valid_key(s));
        let task = task.filter(|s| valid_key(s));
        if call.is_none() && child.is_none() && task.is_none() {
            return None;
        }
        let index = call
            .and_then(|key| self.calls.get(key))
            .or_else(|| child.and_then(|key| self.children.get(key)))
            .or_else(|| task.and_then(|key| self.tasks.get(key)))
            .copied()
            .unwrap_or(self.agents.len());
        if index == self.agents.len() {
            if index >= LIMIT {
                return None;
            }
            self.agents.push(Agent {
                background: false,
                last: json!({"kind":"subagent","id":format!("agent-{}",index+1)}),
                steps: Default::default(),
            });
        }
        for (map, key) in [
            (&mut self.calls, call),
            (&mut self.children, child),
            (&mut self.tasks, task),
        ] {
            if let Some(key) = key
                && map.len() < LIMIT * 4
            {
                map.entry(key.to_owned()).or_insert(index);
            }
        }
        self.agents.get_mut(index)
    }

    /// Some(empty) consumes an agent event without emitting a duplicate tool.
    pub(crate) fn bridge(&mut self, kind: Kind, delta: &Value) -> Option<Vec<Value>> {
        let key = &delta["key"];
        let call = text(key, "providerItemId");
        let close = match text(delta, "kind")? {
            "turn.diff" => {
                let index = *self.calls.get(text(key, "parentRef")?)?;
                return Some(self.agents[index].turn_diff(delta));
            }
            "item.open" | "item.progress" => false,
            "item.close" => true,
            "item.outputDelta" | "command.outputSnapshot"
                if call.is_some_and(|id| self.calls.contains_key(id)) =>
            {
                return Some(vec![]);
            }
            _ => return None,
        };
        let item = if delta["kind"] == "item.progress" {
            &delta["snapshot"]
        } else {
            &delta["item"]
        };
        if let Some(parent) = text(key, "parentRef")
            && !matches!(text(item, "type"), Some("backgroundTask" | "delegation"))
        {
            let index = *self.calls.get(parent)?;
            return Some(self.agents[index].bridge_step(delta));
        }
        let state = text(delta, "status").and_then(status);
        let result = text(item, "summary").or_else(|| text(delta, "resultText"));
        match text(item, "type") {
            Some("backgroundTask") if background_agent(item, "taskType") => {
                let Some(agent) = self.resolve(
                    text(key, "parentRef"),
                    None,
                    text(item, "familyId").or(call),
                ) else {
                    return Some(vec![]);
                };
                agent.background = item["foreground"] != true;
                let mut rows = agent.update(
                    text(item, "taskStatus").and_then(status).or(state),
                    None,
                    text(item, "description"),
                    result,
                );
                if delta["kind"] == "item.progress" {
                    rows.extend(agent.progress(text(item, "summary")));
                }
                Some(rows)
            }
            Some("delegation") if kind == Kind::Codex => {
                Some(self.codex_delegation(delta, item, call, state))
            }
            Some("delegation") => {
                let Some(agent) = self.resolve(call, text(item, "childRef"), None) else {
                    return Some(vec![]);
                };
                agent.background |= item["background"] == true;
                let state = state.or_else(|| (delta["kind"] == "item.open").then_some("running"));
                // A background tool returning a launch receipt is not a child completion.
                if agent.background && state == Some("completed") {
                    return Some(vec![]);
                }
                let detail = text(&delta["presentation"], "detail");
                let name = match kind {
                    Kind::Claude => {
                        detail.and_then(|s| s.split_once(" agent").map(|(name, _)| name))
                    }
                    Kind::Acp => detail,
                    _ => None,
                };
                Some(agent.update(state, name, text(item, "label"), result))
            }
            Some("tool")
                if kind == Kind::Codex
                    && item["args"]["receiverThreadIds"].is_array()
                    && matches!(
                        text(item, "tool"),
                        Some("spawnAgent" | "resumeAgent" | "sendInput" | "wait" | "closeAgent")
                    ) =>
            {
                Some(self.collab(item, call, state, close))
            }
            Some("tool")
                if kind == Kind::Pi
                    && item["tool"] == "subagent"
                    && (call.is_some_and(|id| self.calls.contains_key(id))
                        || (text(&item["args"], "agent").is_some()
                            && text(&item["args"], "task").is_some())) =>
            {
                let Some(agent) = self.resolve(call, None, None) else {
                    return Some(vec![]);
                };
                Some(agent.update(
                    state.or(Some(if close { "completed" } else { "running" })),
                    text(&item["args"], "agent"),
                    text(&item["args"], "task"),
                    result,
                ))
            }
            None if call.is_some_and(|id| self.calls.contains_key(id)) => Some(vec![]),
            _ => None,
        }
    }
}

fn background_agent(item: &Value, key: &str) -> bool {
    matches!(text(item, key), Some("local_agent" | "local_subagent"))
}
