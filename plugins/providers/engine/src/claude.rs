use crate::{
    Event, Model, Turn,
    process::{Client, items, setup, text, usage},
};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use tokio::process::Command;

pub(crate) fn configure(cmd: &mut Command, turn: Option<&Turn>) {
    cmd.args([
        "--print",
        "--verbose",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--include-partial-messages",
        "--permission-mode",
        "default",
        "--permission-prompt-tool=stdio",
    ]);
    if let Some(turn) = turn {
        for (flag, value) in [
            ("--model", &turn.model),
            ("--effort", &turn.effort),
            ("--resume", &turn.session_id),
        ] {
            if let Some(value) = value {
                cmd.arg(format!("{flag}={value}"));
            }
        }
        if let Some(tier) = &turn.service_tier {
            cmd.arg("--settings")
                .arg(json!({"fastMode":tier=="fast"}).to_string());
        }
    }
}

fn request(id: u64, subtype: &str) -> Value {
    json!({"type":"control_request","request_id":id.to_string(),"request":{"subtype":subtype}})
}

async fn control(client: &mut Client, message: &Value, active: bool) -> Result<()> {
    let id = &message["request_id"];
    let request = &message["request"];
    let response = if request["subtype"] == "can_use_tool" {
        let name = text(request, "tool_name").unwrap_or("tool");
        let input = &request["input"];
        let allowed =
            active && input.is_object() && client.permission(name, &input.to_string()).await?;
        let answer = if allowed {
            json!({"behavior":"allow","updatedInput":input})
        } else {
            json!({"behavior":"deny","message":"Permission denied"})
        };
        json!({"subtype":"success","request_id":id,"response":answer})
    } else {
        json!({"subtype":"error","request_id":id,"error":"Unsupported control request"})
    };
    client
        .send(json!({"type":"control_response","response":response}))
        .await
}

async fn initialize(client: &mut Client) -> Result<Value> {
    let id = client.id();
    client.send(request(id, "initialize")).await?;
    loop {
        let message = client.read().await?;
        match text(&message, "type") {
            Some("control_response")
                if text(&message["response"], "request_id").and_then(|s| s.parse::<u64>().ok())
                    == Some(id) =>
            {
                ensure!(
                    message["response"]["subtype"] == "success",
                    "Claude initialization failed"
                );
                return Ok(message["response"]["response"].clone());
            }
            Some("control_request") => control(client, &message, false).await?,
            Some("result") => bail!("Claude initialization failed"),
            _ => {}
        }
    }
}

pub(crate) async fn models(client: &mut Client) -> Result<Vec<Model>> {
    let init = initialize(client).await?;
    Ok(items(&init["models"])
        .iter()
        .filter_map(|row| {
            let id = text(row, "value").or_else(|| text(row, "id"))?;
            let efforts = items(&row["supportedEffortLevels"])
                .iter()
                .filter_map(Value::as_str)
                .map(String::from)
                .collect();
            let mut service_tiers = vec!["default".into()];
            if row["supportsFastMode"] == true || id.contains("opus") {
                service_tiers.push("fast".into());
            }
            Some(Model {
                id: id.into(),
                name: text(row, "displayName").unwrap_or(id).into(),
                default: id == "default" || row["isDefault"] == true,
                efforts,
                service_tiers,
                session_options: Vec::new(),
            })
        })
        .collect())
}

struct ActiveTool {
    name: String,
    command_recorded: bool,
}

#[derive(Default)]
struct Stream {
    subagents: crate::activity::Subagents,
    session: Option<String>,
    tools: BTreeMap<String, ActiveTool>,
    partial_text: bool,
    partial_thinking: bool,
    any_text: bool,
    truncated: bool,
}

impl Stream {
    fn note_stop(&mut self, message: &Value) {
        self.truncated |= matches!(
            text(message, "stop_reason"),
            Some("max_tokens" | "max_turn_requests" | "model_context_window_exceeded")
        );
    }

    async fn item(&mut self, client: &Client, block: &Value) -> Result<()> {
        if let Some(rows) = self.subagents.claude_block(block) {
            return crate::activity::publish_rows(client, rows).await;
        }
        match text(block, "type") {
            Some("tool_use" | "server_tool_use") => {
                let Some(id) = text(block, "id") else {
                    return Ok(());
                };
                // content_block_start can have empty input. Capture the command
                // once the assistant block supplies it, without a second launch.
                let first = !self.tools.contains_key(id);
                let tool = self.tools.entry(id.into()).or_insert_with(|| ActiveTool {
                    name: text(block, "name").unwrap_or("tool").into(),
                    command_recorded: false,
                });
                if !tool.command_recorded
                    && let Some(command) = text(&block["input"], "command")
                {
                    crate::activity::publish(
                        client,
                        &json!({"kind":"item.open","item":{"id":id,"type":"command","command":command}}),
                    ).await?;
                    tool.command_recorded = true;
                }
                if first {
                    client
                        .emit(Event::Tool {
                            id: id.into(),
                            name: tool.name.clone(),
                            status: "in_progress".into(),
                        })
                        .await?;
                }
            }
            Some("tool_result") => {
                if let Some(id) = text(block, "tool_use_id")
                    && let Some(ActiveTool { name, .. }) = self.tools.remove(id)
                {
                    let status = if block["is_error"] == true {
                        "failed"
                    } else {
                        "completed"
                    };
                    crate::activity::publish(client,&json!({"kind":"item.close","item":{"type":"tool","id":id,"tool":name,"result":{"content":block["content"]}},"resultText":block["content"],"status":status})).await?;
                    client
                        .emit(Event::Tool {
                            id: id.into(),
                            name,
                            status: status.into(),
                        })
                        .await?;
                }
            }
            _ => {}
        }
        Ok(())
    }

    async fn delta(&mut self, client: &Client, block: &Value, partial: bool) -> Result<()> {
        match text(block, "type") {
            Some("text_delta" | "text") if partial || !self.partial_text => {
                if let Some(delta) = text(block, "text") {
                    self.partial_text = partial;
                    self.any_text = true;
                    client
                        .emit(Event::Text {
                            delta: delta.into(),
                        })
                        .await?;
                }
            }
            Some("thinking_delta" | "thinking") if partial || !self.partial_thinking => {
                if let Some(delta) = text(block, "thinking") {
                    self.partial_thinking = partial;
                    client
                        .emit(Event::Thinking {
                            delta: delta.into(),
                        })
                        .await?;
                }
            }
            _ => {}
        }
        Ok(())
    }

    async fn receive(&mut self, client: &mut Client, turn: &Turn, message: Value) -> Result<bool> {
        // A subagent can emit its own partial and complete messages. Those do
        // not belong to the outer assistant response or its native session.
        if !message["parent_tool_use_id"].is_null() && message["type"] != "control_request" {
            let rows = self.subagents.claude_child(&message);
            crate::activity::publish_rows(client, rows).await?;
            return Ok(false);
        }
        if let Some(id) = text(&message, "session_id") {
            ensure!(
                turn.session_id.as_deref().is_none_or(|old| old == id)
                    && self.session.as_deref().is_none_or(|old| old == id),
                "session_mismatch"
            );
            if self.session.is_none() {
                client.session(id).await?;
                self.session = Some(id.into());
            }
        }
        ensure!(message["error"] != "authentication_failed", "auth_required");
        match text(&message, "type") {
            Some("system") => {
                crate::activity::publish_rows(client, self.subagents.claude_task(&message)).await?;
            }
            Some("control_request") => control(client, &message, true).await?,
            Some("stream_event") => {
                let event = &message["event"];
                match text(event, "type") {
                    Some("message_start") => {
                        self.partial_text = false;
                        self.partial_thinking = false;
                    }
                    Some("content_block_delta") => {
                        self.delta(client, &event["delta"], true).await?
                    }
                    Some("content_block_start") => {
                        self.item(client, &event["content_block"]).await?
                    }
                    Some("message_delta") => self.note_stop(&event["delta"]),
                    _ => {}
                }
            }
            Some("assistant" | "user") => {
                if message["type"] == "assistant" {
                    self.note_stop(&message["message"]);
                }
                for block in items(&message["message"]["content"]) {
                    if message["type"] == "assistant" {
                        self.delta(client, block, false).await?;
                    }
                    self.item(client, block).await?;
                }
            }
            Some("result") => {
                if let Some(tokens) = usage(&message["usage"], "input_tokens", "output_tokens") {
                    client.emit(tokens).await?;
                }
                ensure!(
                    message["is_error"] != true && message["subtype"] == "success",
                    "Claude turn failed"
                );
                if !self.any_text
                    && let Some(delta) = text(&message, "result")
                {
                    client
                        .emit(Event::Text {
                            delta: delta.into(),
                        })
                        .await?;
                }
                self.session.as_ref().context("missing Claude session ID")?;
                self.note_stop(&message);
                if self.truncated {
                    client.emit(Event::IncompleteOutput).await?;
                }
                return Ok(true);
            }
            _ => {}
        }
        Ok(false)
    }
}

pub(crate) async fn run(client: &mut Client, turn: &Turn) -> Result<()> {
    setup(initialize(client)).await?;
    client.interrupt = Some(request(client.id(), "interrupt"));
    client.send(json!({"type":"user","session_id":turn.session_id.as_deref().unwrap_or_default(),"parent_tool_use_id":null,
        "message":{"role":"user","content":turn.input(crate::attachment::Format::Claude)?}})).await?;
    let mut stream = Stream::default();
    loop {
        let message = client.read().await?;
        if stream.receive(client, turn, message).await? {
            return Ok(());
        }
    }
}
