//! Child tools are observations, never commands or messages in the parent chat.
use super::{Agent, LIMIT, brief, status, terminal, text, valid_key};
use crate::activity::{file_changes, source_block};
use crate::process::items;
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Default)]
pub(super) struct Steps {
    calls: BTreeMap<String, Value>,
    diff_steps: BTreeMap<String, u32>,
    last_progress: Option<String>,
    sequence: u32,
}

impl Steps {
    fn full(&self) -> bool {
        self.calls.len() + self.diff_steps.len() >= LIMIT
    }
}

// Keep the tool's public name only. Descriptions, arguments, command lines and
// output may contain unrelated conversation text or credentials.
fn tool_name(name: Option<&str>) -> Option<String> {
    let name = name?;
    if name.len() > 80
        || !name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
    {
        return None;
    }
    brief(name, 80)
}

pub(super) fn filename(path: &str) -> Option<String> {
    let name = path.rsplit(['/', '\\']).next()?;
    brief(super::super::safe::relative(name)?, 80)
}

fn executable(token: &str) -> Option<&str> {
    let token = token.trim_matches(['\'', '"']);
    if token.contains(['=', ':', '?', '#', '@']) || token.starts_with('-') {
        return None;
    }
    token.rsplit(['/', '\\']).next()
}

// Shell wrappers are common in Codex. Do not copy the command line into
// the journal. Only show a program name and recognized operation, if any.
fn command(program: &str) -> Option<String> {
    let mut parts = program.split_whitespace();
    let mut name = executable(parts.next()?)?;
    if matches!(name, "bash" | "sh" | "zsh") && matches!(parts.next(), Some("-c" | "-lc")) {
        name = executable(parts.next()?)?;
    }
    let program = tool_name(Some(name))?;
    let operation = parts.next().unwrap_or_default().trim_matches(['\'', '"']);
    if matches!(
        (name, operation),
        (
            "cargo" | "bun",
            "test" | "build" | "run" | "check" | "fmt" | "clippy" | "install"
        ) | (
            "git",
            "diff" | "log" | "show" | "status" | "branch" | "add" | "commit"
        )
    ) {
        return Some(format!("{program} {operation}"));
    }
    Some(program)
}

pub(super) fn tool(name: Option<&str>, input: &Value) -> (&'static str, Option<String>) {
    match name {
        Some("Read" | "read_file") => ("read", text(input, "file_path").and_then(filename)),
        Some("Edit" | "MultiEdit" | "Write" | "NotebookEdit") => {
            ("edit", text(input, "file_path").and_then(filename))
        }
        Some("Bash") => ("command", text(input, "command").and_then(command)),
        Some("Grep" | "Glob") => ("search", tool_name(name)),
        Some("WebSearch" | "WebFetch") => ("web", None),
        _ => ("tool", tool_name(name)),
    }
}

impl Agent {
    fn step_event(&self, step: &Value) -> Value {
        json!({"kind":"subagent","id":self.last["id"],"status":self.last["status"],"step":step})
    }

    // Only explicit diff events on a linked, active child reach its journal.
    // Do not project child tool arguments, output, messages or reasoning.
    pub(super) fn turn_diff(&mut self, data: &Value) -> Vec<Value> {
        if !matches!(text(&self.last, "status"), Some("running" | "waiting")) {
            return vec![];
        }
        let Some(block) = source_block(data, "diff") else {
            return vec![];
        };
        // A turn diff is a cumulative snapshot. Reuse its local step across
        // intervening tools, without keeping any source in the provider map.
        let turn = text(data, "providerTurnId").or_else(|| text(data, "turnId"));
        if turn.is_some_and(|id| !valid_key(id)) {
            return vec![];
        }
        let key = turn.unwrap_or_default();
        let id = if let Some(id) = self.steps.diff_steps.get(key) {
            *id
        } else {
            if self.steps.full() {
                return vec![];
            }
            self.steps.sequence += 1;
            self.steps
                .diff_steps
                .insert(key.to_owned(), self.steps.sequence);
            self.steps.sequence
        };
        let mut row = self.step_event(&json!({"id":id,"kind":"edit","status":"completed"}));
        attach_changes(&mut row, [block]);
        vec![row]
    }

    pub(super) fn progress(&mut self, summary: Option<&str>) -> Vec<Value> {
        let Some(label) = summary.and_then(|s| brief(s, 256)) else {
            return vec![];
        };
        if !matches!(text(&self.last, "status"), Some("running" | "waiting"))
            || self.steps.last_progress.as_ref() == Some(&label)
            || self.last["task"] == label
        {
            return vec![];
        }
        self.steps.last_progress = Some(label.clone());
        self.steps.sequence += 1;
        vec![self.step_event(
            &json!({"id":self.steps.sequence,"kind":"progress","status":"completed","label":label}),
        )]
    }

    pub(super) fn tool_step(
        &mut self,
        key: Option<&str>,
        kind: Option<&str>,
        label: Option<String>,
        state: &str,
    ) -> Vec<Value> {
        let Some(key) = key.filter(|s| valid_key(s)) else {
            return vec![];
        };
        if !matches!(text(&self.last, "status"), Some("running" | "waiting")) {
            return vec![];
        }
        let previous = self.steps.calls.get(key);
        let mut step = if let Some(value) = previous {
            if text(value, "status").is_some_and(terminal) {
                return vec![];
            }
            value.clone()
        } else {
            let Some(kind) = kind else { return vec![] };
            if self.steps.full() {
                return vec![];
            }
            self.steps.sequence += 1;
            json!({"id":self.steps.sequence,"kind":kind})
        };
        if let Some(label) = label {
            step["label"] = json!(label);
        }
        step["status"] = json!(state);
        if previous == Some(&step) {
            return vec![];
        }
        self.steps.calls.insert(key.to_owned(), step.clone());
        vec![self.step_event(&step)]
    }

    pub(super) fn item_step(
        &mut self,
        key: Option<&str>,
        item: &Value,
        close: bool,
        state: Option<&str>,
    ) -> Vec<Value> {
        let (kind, label) = match text(item, "type") {
            Some("command" | "commandExecution") => {
                ("command", text(item, "command").and_then(command))
            }
            Some("mcpToolCall" | "dynamicToolCall" | "tool") => tool(
                text(item, "tool"),
                item.get("args").unwrap_or(&item["arguments"]),
            ),
            Some("fileChange") => {
                let file = items(&item["changes"])
                    .first()
                    .and_then(|change| text(change, "path"))
                    .and_then(filename);
                ("edit", file)
            }
            Some("webSearch" | "webFetch") => ("web", None),
            Some("plan" | "planSteps") => ("plan", None),
            None if close => {
                return self.tool_step(
                    key,
                    None,
                    None,
                    state.and_then(status).unwrap_or("completed"),
                );
            }
            _ => return vec![],
        };
        let state = state
            .or_else(|| text(item, "status"))
            .and_then(status)
            .unwrap_or(if close { "completed" } else { "running" });
        let mut rows = self.tool_step(key, Some(kind), label, state);
        if close
            && item["type"] == "fileChange"
            && let Some(row) = rows.first_mut()
        {
            attach_changes(row, file_changes(item));
        }
        rows
    }

    pub(super) fn bridge_step(&mut self, delta: &Value) -> Vec<Value> {
        let item = match text(delta, "kind") {
            Some("turn.diff") => return self.turn_diff(delta),
            Some("item.open" | "item.close") => &delta["item"],
            Some("item.progress") => &delta["snapshot"],
            _ => return vec![],
        };
        self.item_step(
            crate::activity::item_id(delta),
            item,
            delta["kind"] == "item.close",
            text(delta, "status"),
        )
    }
}

// Bound the entire step, even if a single call edited many files. Keep the
// excerpts off the step itself so neither the live summary nor the call map
// retains the patch. No external identifiers accompany these display rows.
fn attach_changes(row: &mut Value, changes: impl IntoIterator<Item = Value>) {
    let mut remaining = 8192;
    let mut blocks = Vec::new();
    for mut change in changes {
        let Some(body) = text(&change, "text") else {
            continue;
        };
        if body.len() > remaining {
            break;
        }
        remaining -= body.len();
        if let Some(path) = text(&change, "path") {
            change["path"] = json!(path.rsplit('/').next());
        }
        blocks.push(change);
    }
    if !blocks.is_empty() {
        row["blocks"] = Value::Array(blocks);
    }
}
