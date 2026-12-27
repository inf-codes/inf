//! Native Claude Code and ACP task updates.
use super::{Subagents, Value, background_agent, status, text};
use crate::process::items;

impl Subagents {
    pub(crate) fn claude_block(&mut self, block: &Value) -> Option<Vec<Value>> {
        match text(block, "type")? {
            "tool_use" if matches!(text(block, "name"), Some("Agent" | "Task")) => {
                let Some(agent) = self.resolve(text(block, "id"), None, None) else {
                    return Some(vec![]);
                };
                let input = &block["input"];
                agent.background |= input["run_in_background"] == true;
                let task = text(input, "description").or_else(|| text(input, "prompt"));
                Some(agent.update(
                    Some("running"),
                    text(input, "subagent_type").or_else(|| text(input, "name")),
                    task,
                    None,
                ))
            }
            "tool_result" => {
                let index = *self.calls.get(text(block, "tool_use_id")?)?;
                let agent = &mut self.agents[index];
                let failed = block["is_error"] == true;
                if agent.background && !failed {
                    return Some(vec![]);
                }
                let result = text(block, "content").or_else(|| {
                    items(&block["content"])
                        .iter()
                        .find(|c| c["type"] == "text")
                        .and_then(|c| text(c, "text"))
                });
                Some(agent.update(
                    Some(if failed { "failed" } else { "completed" }),
                    None,
                    None,
                    result,
                ))
            }
            _ => None,
        }
    }

    pub(crate) fn claude_task(&mut self, event: &Value) -> Vec<Value> {
        let Some(id) = text(event, "task_id") else {
            return vec![];
        };
        let call = text(event, "tool_use_id");
        let patch = &event["patch"];
        let Some(subtype) = text(event, "subtype") else {
            return vec![];
        };
        if subtype == "task_started" {
            if !background_agent(event, "task_type")
                && (event["task_type"].is_string()
                    || !call.is_some_and(|id| self.calls.contains_key(id)))
            {
                return vec![];
            }
        } else if !self.tasks.contains_key(id) {
            return vec![];
        }
        let Some(agent) = self.resolve(call, None, Some(id)) else {
            return vec![];
        };
        let state = match subtype {
            "task_started" => {
                agent.background |= event["is_backgrounded"] == true;
                Some("running")
            }
            "task_updated" => {
                agent.background |= patch["is_backgrounded"] == true;
                text(patch, "status").and_then(status)
            }
            "task_progress" => None,
            "task_notification" => text(event, "status").and_then(status),
            _ => return vec![],
        };
        let task = text(patch, "description").or_else(|| text(event, "description"));
        agent.update(
            state,
            text(event, "subagent_type"),
            task,
            text(event, "summary"),
        )
    }

    pub(crate) fn acp(&mut self, event: &Value) -> Option<Vec<Value>> {
        match text(event, "sessionUpdate")? {
            "subagent_update" => {
                let Some(agent) = self.resolve(None, text(event, "sessionId"), None) else {
                    return Some(vec![]);
                };
                let state = &event["state"];
                let next = match text(state, "state") {
                    Some("idle") => text(state, "stopReason")
                        .and_then(status)
                        .or(Some("waiting")),
                    Some(s) => status(s),
                    None => None,
                };
                Some(agent.update(next, text(event, "title"), text(event, "description"), None))
            }
            "tool_call" | "tool_call_update" => {
                let call = text(event, "toolCallId")?;
                let spawn = event["_meta"]["x.ai/tool"]["name"] == "spawn_subagent";
                if !spawn && !self.calls.contains_key(call) {
                    return None;
                }
                let Some(agent) = self.resolve(Some(call), None, None) else {
                    return Some(vec![]);
                };
                let input = &event["rawInput"];
                let state = text(event, "status")
                    .and_then(status)
                    .or_else(|| spawn.then_some("running"));
                Some(agent.update(
                    state,
                    text(input, "subagent_type"),
                    text(input, "description").or_else(|| text(input, "prompt")),
                    text(event, "rawOutput"),
                ))
            }
            _ => None,
        }
    }
}
