use crate::{
    Event, Model, Turn,
    process::{Client, items, result, setup, text, usage},
};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};

fn option<'a>(session: &'a Value, aliases: &[&str]) -> Option<&'a Value> {
    items(&session["configOptions"]).iter().find(|option| {
        ["category", "id"]
            .iter()
            .any(|key| text(option, key).is_some_and(|s| aliases.contains(&s)))
    })
}

fn choices(option: &Value) -> Vec<&Value> {
    let mut values = Vec::new();
    for row in items(&option["options"]) {
        if row.get("options").is_some() {
            values.extend(items(&row["options"]));
        } else {
            values.push(row);
        }
    }
    values
}

fn values(option: Option<&Value>) -> Vec<String> {
    option
        .into_iter()
        .flat_map(choices)
        .filter_map(|row| text(row, "value").map(String::from))
        .collect()
}

const EFFORT: &[&str] = &["thought_level", "reasoning_effort", "reasoning", "effort"];
const SPEED: &[&str] = &["speed", "service_tier", "fast"];

fn catalog(session: &Value) -> Vec<Model> {
    let model = option(session, &["model"]);
    let current = model
        .and_then(|m| text(m, "currentValue"))
        .or_else(|| text(&session["models"], "currentModelId"));
    let options = model.map(choices).unwrap_or_default();
    let rows = if options.is_empty() {
        items(&session["models"]["availableModels"])
            .iter()
            .collect()
    } else {
        options
    };
    rows.into_iter()
        .filter_map(|row| {
            let id = text(row, "value").or_else(|| text(row, "modelId"))?;
            let default = current == Some(id);
            let mut model = Model {
                id: id.into(),
                name: text(row, "name").unwrap_or(id).into(),
                default,
                ..Default::default()
            };
            // ACP reports these choices for the current model only.
            if default {
                model.efforts = values(option(session, EFFORT));
                let speed = option(session, SPEED);
                if speed.is_some_and(|x| x["type"] == "boolean") {
                    model.service_tiers = vec!["default".into(), "fast".into()];
                } else {
                    model.service_tiers = values(speed)
                        .into_iter()
                        .filter(|v| matches!(v.as_str(), "default" | "fast"))
                        .collect();
                }
            }
            Some(model)
        })
        .collect()
}

async fn permission(client: &mut Client, id: &Value, params: &Value, active: bool) -> Result<()> {
    let pick = |kind: &str| {
        items(&params["options"])
            .iter()
            .find(|opt| opt["kind"] == kind)
            .and_then(|opt| text(opt, "optionId"))
    };
    let call = &params["toolCall"];
    let tool = text(call, "kind").unwrap_or("tool");
    let mut description = text(call, "title").unwrap_or(tool).to_owned();
    if !call["rawInput"].is_null() {
        description.push('\n');
        description.push_str(&call["rawInput"].to_string());
    }
    // The host offers a one-shot approval. Never substitute a persistent grant.
    let choice =
        if active && pick("allow_once").is_some() && client.permission(tool, &description).await? {
            pick("allow_once")
        } else {
            pick("reject_once")
        };
    let outcome = match choice {
        Some(id) => json!({"outcome":"selected","optionId":id}),
        None => json!({"outcome":"cancelled"}),
    };
    client.respond(id, json!({"outcome":outcome})).await
}

async fn update(client: &Client, event: &Value) -> Result<()> {
    let kind = event["sessionUpdate"].as_str().unwrap_or_default();
    match kind {
        "agent_message_chunk" | "agent_thought_chunk" if event["content"]["type"] == "text" => {
            if let Some(delta) = text(&event["content"], "text") {
                client
                    .emit(if kind == "agent_message_chunk" {
                        Event::Text {
                            delta: delta.into(),
                        }
                    } else {
                        Event::Thinking {
                            delta: delta.into(),
                        }
                    })
                    .await?;
            }
        }
        "tool_call" | "tool_call_update" => {
            if let Some(id) = text(event, "toolCallId") {
                if let Some(output) = text(event, "rawOutput") {
                    crate::activity::publish(client,&json!({"kind":"item.close","item":{"type":"tool","id":id,"result":output}})).await?;
                }
                if let Some(command) = text(&event["rawInput"], "command") {
                    crate::activity::publish(client,&json!({"kind":"item.open","item":{"type":"command","id":id,"command":command}})).await?;
                }
                client
                    .emit(Event::Tool {
                        id: id.into(),
                        name: text(event, "title")
                            .or_else(|| text(event, "kind"))
                            .unwrap_or("tool")
                            .into(),
                        status: text(event, "status").unwrap_or("in_progress").into(),
                    })
                    .await?;
            }
        }
        "plan" => {
            let steps: Vec<_> = items(&event["entries"])
                .iter()
                .take(32)
                .map(|step| json!({"step":step["content"],"status":step["status"]}))
                .collect();
            crate::activity::publish(
                client,
                &json!({"kind":"item.close","item":{"type":"planSteps","steps":steps}}),
            )
            .await?;
        }
        "usage_update" => {
            crate::activity::publish(
                client,
                &json!({"kind":"contextWindow","size":event["size"],"used":event["used"]}),
            )
            .await?;
        }
        _ => {}
    }
    Ok(())
}

async fn rpc(client: &mut Client, method: &str, params: Value, stream: bool) -> Result<Value> {
    let session = text(&params, "sessionId").map(String::from);
    let id = client.request(method, params).await?;
    let mut options = None;
    let mut subagents = crate::activity::Subagents::default();
    loop {
        let message = client.read().await?;
        let p = &message["params"];
        let same_session = session
            .as_deref()
            .is_none_or(|id| text(p, "sessionId") == Some(id));
        if let Some(method) = text(&message, "method") {
            if let Some(req) = message.get("id") {
                if method == "session/request_permission" {
                    permission(client, req, p, stream && same_session).await?;
                } else {
                    client.unsupported(req).await?;
                }
            } else if method == "session/update" && same_session {
                if stream {
                    if let Some(rows) = subagents.acp(&p["update"]) {
                        crate::activity::publish_rows(client, rows).await?;
                    } else {
                        update(client, &p["update"]).await?;
                    }
                } else if p["update"]["sessionUpdate"] == "config_option_update" {
                    options = p["update"].get("configOptions").cloned();
                }
                // Messages replayed by session/load belong to the previous turn.
            } else if method == "session/update" && stream {
                crate::activity::publish_rows(client, subagents.acp_child(p)).await?;
            }
        } else if message["id"] == id {
            ensure!(message["error"]["code"] != -32000, "auth_required");
            if matches!(method, "session/load" | "session/resume") && message.get("error").is_some()
            {
                bail!("resume_unavailable");
            }
            let mut answer = result(message)?;
            if let Some(options) = options
                && answer.is_object()
                && answer["configOptions"].is_null()
            {
                answer["configOptions"] = options;
            }
            return Ok(answer);
        }
    }
}

async fn initialize(client: &mut Client) -> Result<Value> {
    let result = rpc(
        client,
        "initialize",
        json!({
            "protocolVersion":1,
            "clientInfo":{"name":"inf.codes","version":env!("CARGO_PKG_VERSION")},
            "clientCapabilities":{"session":{"configOptions":{"boolean":{}}},"subagents":{}}
        }),
        false,
    )
    .await?;
    ensure!(result["protocolVersion"] == 1, "unsupported ACP version");
    Ok(result["agentCapabilities"].clone())
}

fn supports(caps: &Value, name: &str) -> bool {
    let flag = &caps["sessionCapabilities"][name];
    flag.is_object() || flag == true
}

pub(crate) async fn models(client: &mut Client) -> Result<Vec<Model>> {
    let caps = initialize(client).await?;
    let mut params = json!({"cwd":client.cwd});
    let method = if supports(&caps, "options") {
        "session/options"
    } else {
        params["mcpServers"] = json!([]);
        "session/new"
    };
    let session = rpc(client, method, params, false).await?;
    Ok(catalog(&session))
}

async fn set(
    client: &mut Client,
    id: &str,
    session: &mut Value,
    aliases: &[&str],
    value: &str,
) -> Result<()> {
    let Some(opt) = option(session, aliases) else {
        if aliases == ["model"] && text(&session["models"], "currentModelId") != Some(value) {
            rpc(
                client,
                "session/set_model",
                json!({"sessionId":id,"modelId":value}),
                false,
            )
            .await?;
        }
        return Ok(());
    };
    let Some(key) = text(opt, "id") else {
        return Ok(());
    };
    let selected = if opt["type"] == "boolean" && aliases == SPEED {
        json!(value == "fast")
    } else {
        if !values(Some(opt)).iter().any(|s| s == value) {
            ensure!(aliases != ["model"], "unknown ACP model");
            return Ok(());
        }
        json!(value)
    };
    if opt["currentValue"] == selected {
        return Ok(());
    }
    let next = rpc(
        client,
        "session/set_config_option",
        json!({"sessionId":id,"configId":key,"value":selected}),
        false,
    )
    .await?;
    if next["configOptions"].is_array() {
        session["configOptions"] = next["configOptions"].clone();
    }
    Ok(())
}

async fn begin(client: &mut Client, turn: &Turn) -> Result<String> {
    let caps = initialize(client).await?;
    if turn
        .attachments
        .iter()
        .any(|file| file.mime_type.starts_with("image/"))
    {
        ensure!(
            caps["promptCapabilities"]["image"] == true,
            "image_input_unsupported"
        );
    }
    let mut params = json!({"cwd":client.cwd,"mcpServers":[]});
    let method = if let Some(id) = &turn.session_id {
        params["sessionId"] = json!(id);
        if supports(&caps, "resume") {
            "session/resume"
        } else if caps["loadSession"] == true {
            "session/load"
        } else {
            bail!("ACP session resume unavailable");
        }
    } else {
        "session/new"
    };
    let mut session = rpc(client, method, params, false).await?;
    let id = text(&session, "sessionId")
        .or(turn.session_id.as_deref())
        .context("missing ACP session ID")?
        .to_owned();
    ensure!(
        turn.session_id.as_ref().is_none_or(|old| old == &id),
        "ACP session mismatch"
    );
    client.session(&id).await?;
    for (aliases, value) in [
        (&["model"][..], &turn.model),
        (EFFORT, &turn.effort),
        (SPEED, &turn.service_tier),
    ] {
        if let Some(value) = value {
            set(client, &id, &mut session, aliases, value).await?;
        }
    }
    Ok(id)
}

pub(crate) async fn run(client: &mut Client, turn: &Turn) -> Result<()> {
    let id = setup(begin(client, turn)).await?;
    client.interrupt =
        Some(json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":id}}));
    let answer = rpc(
        client,
        "session/prompt",
        json!({"sessionId":id,"prompt":turn.input(crate::attachment::Format::Acp)?}),
        true,
    )
    .await?;
    if let Some(tokens) = usage(&answer["usage"], "inputTokens", "outputTokens") {
        client.emit(tokens).await?;
    }
    match text(&answer, "stopReason") {
        Some("end_turn") => Ok(()),
        Some("max_tokens" | "max_turn_requests") if !turn.require_completion => {
            client.emit(Event::IncompleteOutput).await
        }
        Some("cancelled") => bail!("ACP turn interrupted"),
        _ => bail!("ACP turn stopped"),
    }
}
