use crate::{
    Event, Model, Turn,
    activity::images::Images,
    process::{Client, items, result, setup, text, usage},
};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::collections::BTreeSet;

mod automations;

async fn rpc(client: &mut Client, method: &str, params: Value) -> Result<Value> {
    let id = client.request(method, params).await?;
    loop {
        let message = client.read().await?;
        if message.get("method").is_some() {
            if let Some(req) = message.get("id") {
                client.unsupported(req).await?;
            }
        } else if message["id"] == id {
            if method == "thread/resume" && message.get("error").is_some() {
                bail!("resume_unavailable");
            }
            return result(message);
        }
    }
}

async fn initialize(client: &mut Client) -> Result<automations::Catalog> {
    let hello = rpc(client,"initialize",json!({
        "clientInfo":{"name":"inf_codes","title":"inf.codes","version":env!("CARGO_PKG_VERSION")},
        "capabilities":{"experimentalApi":true}
    })).await?;
    client
        .send(json!({"jsonrpc":"2.0","method":"initialized"}))
        .await?;
    Ok(automations::catalog(
        text(&hello, "userAgent").unwrap_or_default(),
    ))
}

fn model(row: &Value) -> Option<Model> {
    if row["hidden"] == true {
        return None;
    }
    let id = text(row, "model").or_else(|| text(row, "id"))?;
    let efforts = items(&row["supportedReasoningEfforts"])
        .iter()
        .filter_map(|v| {
            text(v, "reasoningEffort")
                .or_else(|| v.as_str())
                .map(String::from)
        })
        .collect();
    let mut service_tiers = vec!["default".into()];
    for tier in items(
        row.get("serviceTiers")
            .unwrap_or(&row["additionalSpeedTiers"]),
    ) {
        let tier = match text(tier, "id").or_else(|| tier.as_str()) {
            Some("priority" | "fast") => "fast",
            Some("ultrafast") => "ultrafast",
            _ => continue,
        };
        if !service_tiers.iter().any(|name| name == tier) {
            service_tiers.push(tier.into());
        }
    }
    Some(Model {
        id: id.into(),
        name: text(row, "displayName").unwrap_or(id).into(),
        efforts,
        default: row["isDefault"] == true,
        service_tiers,
        session_options: Vec::new(),
    })
}

pub(crate) async fn skills(client: &mut Client, workspace: Option<&str>) -> Result<Vec<Value>> {
    if workspace.is_some() {
        initialize(client).await?;
    }
    let cwd = workspace.unwrap_or(&client.cwd).to_owned();
    let response = rpc(
        client,
        "skills/list",
        json!({"cwds":[cwd],"forceReload":true}),
    )
    .await?;
    let group = items(&response["data"])
        .iter()
        .find(|row| row["cwd"] == cwd)
        .context("missing skill workspace")?;
    let skills = group["skills"].as_array().context("missing skill list")?;
    Ok(skills
        .iter()
        .filter(|row| row["enabled"] == true && text(row, "path").is_some_and(|p| !p.is_empty()))
        .cloned()
        .collect())
}

pub(crate) async fn models(client: &mut Client) -> Result<Vec<Model>> {
    initialize(client).await?;
    let mut rows = Vec::new();
    let mut params = json!({"limit":100,"includeHidden":false});
    let mut cursors = BTreeSet::new();
    loop {
        let answer = rpc(client, "model/list", params.clone()).await?;
        rows.extend(items(&answer["data"]).iter().filter_map(model));
        let Some(next) = text(&answer, "nextCursor") else {
            break;
        };
        ensure!(
            cursors.len() < 32 && cursors.insert(next.to_owned()),
            "invalid model cursor"
        );
        params["cursor"] = json!(next);
    }
    Ok(rows)
}

async fn begin(client: &mut Client, turn: &Turn) -> Result<(String, String)> {
    let catalog = initialize(client).await?;
    let mut params = json!({"cwd":client.cwd,"approvalPolicy":"on-request","sandbox":"read-only"});
    let policy = automations::configure(client, &mut params, catalog).await?;
    client.configure_tools(&mut params, &turn.dynamic_tools, None);
    if let Some(context) = &turn.context {
        params["developerInstructions"] = json!(context.instructions);
    }
    if let Some(model) = &turn.model {
        params["model"] = json!(model);
    }
    let method = if let Some(id) = &turn.session_id {
        params["threadId"] = json!(id);
        params["excludeTurns"] = json!(true);
        "thread/resume"
    } else {
        "thread/start"
    };
    let session = rpc(client, method, params).await?;
    let thread = text(&session["thread"], "id")
        .context("missing Codex thread ID")?
        .to_owned();
    ensure!(
        turn.session_id.as_ref().is_none_or(|old| old == &thread),
        "session_mismatch"
    );
    if let Some(policy) = policy {
        policy.verify(client, &thread).await?;
    }
    client.session(&thread).await?;
    let mut input = turn.input(crate::attachment::Format::Codex)?;
    if !turn.skills.is_empty() {
        let available = skills(client, None).await?;
        let mut seen = BTreeSet::new();
        for skill in &turn.skills {
            if seen.insert(&skill.name) {
                let path = available
                    .iter()
                    .find(|row| row["name"] == skill.name)
                    .and_then(|row| text(row, "path"))
                    .context("skill unavailable")?;
                input.as_array_mut().expect("Codex input").push(json!({
                    "type":"skill", "name":skill.name, "path":path
                }));
            }
        }
    }
    let mut params = json!({"threadId":thread,"input":input});
    if let Some(instructions) = turn.turn_instructions.as_deref() {
        params["additionalContext"] = turn_context(instructions);
    }
    if let Some(model) = &turn.model {
        params["model"] = json!(model);
    }
    if let Some(effort) = &turn.effort {
        params["effort"] = json!(effort);
    }
    if let Some(tier) = &turn.service_tier {
        params["serviceTier"] = if tier == "default" {
            Value::Null
        } else {
            json!(tier)
        };
    }
    let started = rpc(client, "turn/start", params).await?;
    let turn = text(&started["turn"], "id")
        .context("missing Codex turn ID")?
        .to_owned();
    Ok((thread, turn))
}

pub(crate) fn turn_context(instructions: &str) -> Value {
    json!({"inf_scheduling":{"kind":"application","value":instructions}})
}

async fn approval(client: &mut Client, method: &str, id: &Value, p: &Value) -> Result<()> {
    let response = match method {
        "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => {
            let tool = if method.contains("commandExecution") {
                "commandExecution"
            } else {
                "fileChange"
            };
            let mut description = ["command", "cwd", "grantRoot", "reason"]
                .iter()
                .filter_map(|k| text(p, k))
                .collect::<Vec<_>>()
                .join("\n");
            if !p["networkApprovalContext"].is_null() {
                description.push('\n');
                description.push_str(&p["networkApprovalContext"].to_string());
            }
            // grantRoot requests a persistent, session-wide write grant.
            let allow = p["grantRoot"].is_null()
                && (!p["availableDecisions"].is_array()
                    || items(&p["availableDecisions"])
                        .iter()
                        .any(|d| d == "accept"))
                && client.permission(tool, &description).await?;
            json!({"decision":if allow{"accept"}else{"decline"}})
        }
        "item/permissions/requestApproval" => {
            let requested = &p["permissions"];
            let allow = requested.is_object()
                && client
                    .permission("permissions", &requested.to_string())
                    .await?;
            json!({"scope":"turn","permissions":if allow{requested.clone()}else{json!({})}})
        }
        "mcpServer/elicitation/request" => json!({"action":"decline","content":null,"_meta":null}),
        "item/tool/requestUserInput" => json!({"answers":{}}),
        _ => return client.unsupported(id).await,
    };
    client.respond(id, response).await
}

async fn item(
    client: &Client,
    method: &str,
    item: &Value,
    streamed: &mut BTreeSet<String>,
) -> Result<()> {
    if client.listed_tool(item) {
        return Ok(());
    }
    let Some(kind) = text(item, "type") else {
        return Ok(());
    };
    let id = text(item, "id").unwrap_or_default();
    let completed = method == "item/completed";
    if kind != "agentMessage" && kind != "reasoning" {
        crate::activity::publish(
            client,
            &json!({"kind":if completed{"item.close"}else{"item.open"},"item":item}),
        )
        .await?;
    }
    match kind {
        "agentMessage" => {
            if completed
                && !streamed.remove(id)
                && let Some(delta) = text(item, "text")
            {
                client
                    .emit(Event::Text {
                        delta: delta.into(),
                    })
                    .await?;
            }
        }
        "commandExecution" | "fileChange" | "mcpToolCall" | "dynamicToolCall" | "webSearch"
        | "imageView" => {
            let status = text(item, "status").unwrap_or(if completed {
                "completed"
            } else {
                "in_progress"
            });
            let name = text(item, "tool")
                .or_else(|| text(item, "command"))
                .unwrap_or(kind);
            client
                .emit(Event::Tool {
                    id: id.into(),
                    name: name.into(),
                    status: status.into(),
                })
                .await?;
        }
        _ => {}
    }
    Ok(())
}

pub(crate) async fn run(client: &mut Client, turn: &Turn) -> Result<()> {
    let (thread, active) = setup(begin(client, turn)).await?;
    client.interrupt = Some(
        json!({"jsonrpc":"2.0","id":client.id(),"method":"turn/interrupt","params":{"threadId":thread,"turnId":active}}),
    );
    let mut streamed = BTreeSet::new();
    let mut images = Images::default();
    let mut stored = BTreeSet::new();
    let mut subagents = crate::activity::Subagents::default();
    loop {
        let message = client.read().await?;
        let Some(method) = text(&message, "method") else {
            continue;
        };
        let p = &message["params"];
        if text(p, "threadId").is_some_and(|id| id != thread)
            || text(p, "turnId").is_some_and(|id| id != active)
        {
            if let Some(id) = message.get("id") {
                client.unsupported(id).await?;
            } else if text(p, "threadId").is_some_and(|id| id != thread) {
                let rows = subagents.codex_child(p, method);
                crate::activity::publish_rows(client, rows).await?;
            }
            continue;
        }
        if let Some(id) = message.get("id") {
            if method == "item/tool/call" {
                client
                    .tool_call(id, p, p["threadId"] == thread && p["turnId"] == active)
                    .await?;
            } else if client.tool_pending() {
                client.unsupported(id).await?;
            } else {
                approval(client, method, id, p).await?;
            }
            continue;
        }
        match method {
            "notifications/cancelled" | "serverRequest/resolved" => {
                client.withdraw_tool(&p["requestId"]).await?;
            }
            "item/agentMessage/delta" => {
                if let Some(delta) = text(p, "delta") {
                    streamed.insert(text(p, "itemId").unwrap_or_default().into());
                    client
                        .emit(Event::Text {
                            delta: delta.into(),
                        })
                        .await?;
                }
            }
            "item/reasoning/summaryTextDelta" => {
                if let Some(delta) = text(p, "delta") {
                    client
                        .emit(Event::Thinking {
                            delta: delta.into(),
                        })
                        .await?;
                }
            }
            "item/started" | "item/completed" if p["item"]["type"] == "imageGeneration" => {
                if p["threadId"] != thread || p["turnId"] != active {
                    continue;
                }
                let item = &p["item"];
                let Some(key) = text(item, "id") else {
                    continue;
                };
                let close = method == "item/completed";
                let deferred = close
                    && item["status"] == "completed"
                    && item["failure"].is_null()
                    && item["error"].is_null()
                    && text(item, "result").is_none()
                    && text(item, "fileId").is_some();
                if let Some(event) = images.update(
                    key,
                    item,
                    deferred.then_some("refining"),
                    close && !deferred,
                ) {
                    if deferred {
                        stored.insert(key.to_owned());
                    } else if close {
                        stored.remove(key);
                    }
                    client.emit(event).await?;
                }
            }
            "item/started" | "item/completed" => {
                if let Some(rows) = subagents.codex(&p["item"], method == "item/completed") {
                    crate::activity::publish_rows(client, rows).await?;
                } else {
                    item(client, method, &p["item"], &mut streamed).await?;
                }
            }
            "item/commandExecution/outputDelta" | "item/fileChange/outputDelta" => {
                crate::activity::publish(client,&json!({"kind":"item.outputDelta","text":p["delta"],"key":{"providerItemId":p["itemId"]}})).await?;
            }
            "turn/plan/updated" => {
                crate::activity::publish(
                    client,
                    &json!({"kind":"item.close","item":{"type":"planSteps","steps":p["plan"]}}),
                )
                .await?;
            }
            "turn/diff/updated" => {
                crate::activity::publish(
                    client,
                    &json!({"kind":"turn.diff","diff":p["diff"],
                    "path":p["path"],"language":p["language"]}),
                )
                .await?;
            }
            "thread/tokenUsage/updated" => {
                if let Some(tokens) = usage(&p["tokenUsage"]["last"], "inputTokens", "outputTokens")
                {
                    client.emit(tokens).await?;
                }
                if p["tokenUsage"]["modelContextWindow"].is_u64() {
                    crate::activity::publish(client,&json!({"kind":"contextWindow","used":p["tokenUsage"]["last"]["totalTokens"],"size":p["tokenUsage"]["modelContextWindow"]})).await?;
                }
            }
            "turn/completed" if p["turn"]["id"] == active => {
                // This RPC reads persisted items. Wait for the boundary so it
                // cannot race the write or consume live text/approval events.
                for key in stored {
                    let params = json!({"threadId":thread,"turnId":active,"itemId":key,"index":0});
                    let response = tokio::time::timeout(
                        std::time::Duration::from_secs(5),
                        rpc(client, "thread/images/read", params),
                    )
                    .await;
                    let mut result = response.ok().and_then(Result::ok).unwrap_or_default();
                    if let Some(fields) = result.as_object_mut() {
                        fields.retain(|name, _| name == "result");
                    }
                    if let Some(event) = images.update(&key, &result, Some("completed"), true) {
                        client.emit(event).await?;
                    }
                }
                if p["turn"]["status"] == "completed" {
                    return Ok(());
                }
                return Err(turn_error(&p["turn"]["error"]));
            }
            "error" if p["willRetry"] == false => return Err(turn_error(&p["error"])),
            _ => {}
        }
    }
}

fn turn_error(error: &Value) -> anyhow::Error {
    match text(error, "codexErrorInfo") {
        Some("unauthorized") => anyhow::anyhow!("auth_required"),
        Some("modelNotFound") => anyhow::anyhow!("invalid_model"),
        _ => anyhow::anyhow!("Codex turn failed"),
    }
}
