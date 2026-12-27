//! Explicit projection of provider events for the timeline. Never open files,
//! fetch links, forward raw events, or serialize arbitrary arguments and results.
use crate::{
    Event,
    process::{Client, items, text},
};
use anyhow::Result;
use serde_json::{Value, json};

pub(crate) mod images;
mod safe;
mod subagent;

pub(crate) use subagent::Subagents;

#[cfg(test)]
mod tests;

pub(crate) async fn publish(client: &Client, d: &Value) -> Result<()> {
    publish_rows(client, project(d)).await
}

pub(crate) async fn publish_rows(client: &Client, rows: Vec<Value>) -> Result<()> {
    for activity in rows {
        if serde_json::to_vec(&activity)?.len() <= 48 * 1024 {
            client.emit(Event::Activity { activity }).await?;
        }
    }
    Ok(())
}

pub(crate) use safe::redact;

fn excerpt(value: &str) -> String {
    safe::redact(value, 8192)
}

// Rich activity and the generic tool lifecycle must refer to the same call.
pub(crate) fn item_id(delta: &Value) -> Option<&str> {
    text(&delta["key"], "providerItemId").or_else(|| text(&delta["item"], "id"))
}

pub(crate) fn item_status(delta: &Value) -> Option<&str> {
    text(delta, "status").or_else(|| text(&delta["item"], "status"))
}

fn project(d: &Value) -> Vec<Value> {
    let mut list = Vec::new();
    let item = &d["item"];
    let mut add = |mut row: Value| {
        if let Some(id) = item_id(d) {
            row["id"] = json!(safe::redact(id, 128));
        }
        if let Some(status) = item_status(d) {
            row["status"] = json!(safe::redact(status, 48));
        }
        list.push(row);
    };
    match text(d, "kind") {
        Some("contextWindow") => {
            let used = d["used"]
                .as_u64()
                .or_else(|| d["snapshot"]["usedTokens"].as_u64());
            let limit = d["size"]
                .as_u64()
                .or_else(|| d["snapshot"]["contextWindowTokens"].as_u64());
            if let Some(used) = used {
                let mut row = json!({"kind":"context","used":used});
                if let Some(size) = limit {
                    row["limit"] = json!(size);
                }
                add(row);
            }
        }
        Some("turn.diff") => {
            if let Some(diff) = text(d, "diff") {
                add(json!({"kind":"diff","text":excerpt(diff)}));
            }
        }
        Some("item.outputDelta" | "command.outputSnapshot") => {
            if let Some(delta) = text(d, "text") {
                add(
                    json!({"kind":"output","text":excerpt(delta),"snapshot":d["kind"]=="command.outputSnapshot"}),
                );
            }
        }
        Some("item.progress") => {
            if let Some(message) = text(d, "message") {
                add(json!({"kind":"status","text":excerpt(message)}));
            }
        }
        Some("item.open" | "item.close") => {
            let close = d["kind"] == "item.close";
            match text(item, "type") {
                Some("command" | "commandExecution") => {
                    if let Some(command) = text(item, "command") {
                        add(json!({"kind":"command","text":excerpt(command),"language":"shell"}));
                    }
                    if close && let Some(output) = text(item, "aggregatedOutput") {
                        add(json!({"kind":"output","text":excerpt(output),"snapshot":true}));
                    }
                }
                Some("fileChange") if close => {
                    for change in items(&item["changes"]).iter().take(16) {
                        let path = text(change, "path").and_then(safe::relative);
                        let Some(diff) = text(change, "diff") else {
                            continue;
                        };
                        let mut row = json!({"kind":"diff","text":excerpt(diff)});
                        if let Some(value) = path {
                            row["path"] = json!(value);
                        }
                        add(row);
                    }
                }
                Some("planSteps") => {
                    let steps = items(&item["steps"])
                        .iter()
                        .take(32)
                        .filter_map(|s| {
                            let label = text(s, "step").or_else(|| text(s, "text"))?;
                            let mut step = json!({"text":safe::redact(label,512)});
                            if let Some(status) = text(s, "status") {
                                step["status"] = json!(safe::redact(status, 32));
                            }
                            Some(step)
                        })
                        .collect::<Vec<_>>();
                    if !steps.is_empty() {
                        add(json!({"kind":"plan","steps":steps}));
                    }
                }
                Some("plan") if close => {
                    if let Some(body) = text(item, "text") {
                        add(json!({"kind":"plan","text":excerpt(body)}));
                    }
                }
                Some("webFetch" | "webSearch" | "citation") => {
                    if let Some(url) = text(item, "url")
                        .or_else(|| text(&item["action"], "url"))
                        .and_then(safe::link)
                    {
                        let mut row = json!({"kind":"citation","url":url});
                        if let Some(title) = text(item, "title") {
                            row["title"] = json!(safe::redact(title, 240));
                        }
                        add(row);
                    }
                }
                Some("tool" | "mcpToolCall" | "dynamicToolCall") if close => {
                    let title = text(item, "tool").map(|s| safe::redact(s, 128));
                    let output = text(d, "resultText")
                        .or_else(|| text(item, "result"))
                        .or_else(|| text(&item["result"], "text"));
                    if let Some(body) = output {
                        let mut row = json!({"kind":"result","text":excerpt(body)});
                        if let Some(title) = title {
                            row["title"] = json!(title);
                        }
                        add(row);
                    }
                    for result in items(&item["result"]["content"]).iter().take(8) {
                        if result["type"] == "text"
                            && let Some(body) = text(result, "text")
                        {
                            add(json!({"kind":"result","text":excerpt(body)}));
                        }
                    }
                    if let Some(code) =
                        text(&item["args"], "code").or_else(|| text(&item["arguments"], "code"))
                    {
                        let mut row = json!({"kind":"code","text":excerpt(code)});
                        if let Some(language) = text(&item["args"], "language") {
                            row["language"] = json!(safe::redact(language, 32));
                        }
                        add(row);
                    }
                }
                Some("backgroundTask") => {
                    if let Some(title) = text(item, "summary")
                        .or_else(|| text(item, "description"))
                        .or_else(|| text(item, "label"))
                    {
                        add(json!({"kind":"status","text":excerpt(title)}));
                    }
                }
                _ => {}
            }
        }
        _ => {}
    }
    list
}
