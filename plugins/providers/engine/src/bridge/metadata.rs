use super::{initialize, options, provider_options, rpc};
use crate::{
    Model, ProviderConfig,
    catalog::valid_option,
    process::{Client, items, text},
};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};

pub(crate) enum Query<'a> {
    Commands,
    Health,
    Usage,
    Fork {
        session: &'a str,
        target_chat_id: &'a str,
    },
}

fn option(row: &Value) -> Option<Value> {
    let id = short(row, "id")?;
    if !super::SESSION_KEYS.contains(&id) {
        return None;
    }
    let current = &row["value"];
    let mut option =
        json!({"id":id,"name":short(row,"label").unwrap_or(id),"currentValue":current});
    if current.is_boolean() {
        return Some(option);
    }
    if !current.as_str().is_some_and(|s| valid_option(s, 64)) {
        return None;
    }
    let values = items(&row["values"])
        .iter()
        .filter_map(|choice| {
            let value = short(choice, "id").filter(|s| valid_option(s, 64))?;
            Some(json!({"value":value,"name":short(choice,"label").unwrap_or(value)}))
        })
        .take(32)
        .collect::<Vec<_>>();
    if values.is_empty() {
        return None;
    }
    option["options"] = Value::Array(values);
    Some(option)
}

fn model(row: &Value) -> Option<Model> {
    let id = text(row, "model").or_else(|| text(row, "id"))?;
    let efforts = items(&row["supportedReasoningEfforts"])
        .iter()
        .filter_map(|v| text(v, "reasoningEffort").or_else(|| v.as_str()))
        .filter(|s| valid_option(s, 64))
        .take(32)
        .map(String::from)
        .collect();
    let mut service_tiers = vec!["default".into()];
    for tier in items(&row["supportedServiceTiers"]) {
        let tier = match text(tier, "id").or_else(|| tier.as_str()) {
            Some("priority" | "fast") => "fast",
            Some("ultrafast") => "ultrafast",
            _ => continue,
        };
        if !service_tiers.iter().any(|t| t == tier) {
            service_tiers.push(tier.into());
        }
    }
    Some(Model {
        id: id.into(),
        name: text(row, "displayName")
            .unwrap_or(id)
            .chars()
            .take(256)
            .collect(),
        efforts,
        service_tiers,
        session_options: items(&row["sessionOptions"])
            .iter()
            .filter_map(option)
            .take(16)
            .collect(),
        default: row["isDefault"] == true,
    })
}

pub(crate) async fn models(client: &mut Client, entry: &ProviderConfig) -> Result<Vec<Model>> {
    initialize(client).await?;
    let response = rpc(
        client,
        "model/list",
        json!({"cwd":client.cwd,"providerOptions":provider_options(entry)}),
    )
    .await?;
    ensure!(response["models"].is_array(), "invalid model list");
    Ok(items(&response["models"])
        .iter()
        .filter_map(model)
        .collect())
}

fn short<'a>(v: &'a Value, k: &str) -> Option<&'a str> {
    text(v, k).filter(|s| s.len() <= 256 && !s.chars().any(char::is_control))
}

// Deliberately omit emails, local paths, login commands, arbitrary provider
// diagnostics and plugin-specific extensions from the information sent to peers.
fn health(data: &Value) -> Value {
    let status = text(data, "status")
        .filter(|s| {
            matches!(
                *s,
                "ready" | "expired" | "unauthenticated" | "unsupported_version" | "not_installed"
            )
        })
        .unwrap_or("unknown");
    json!({"supported":true,"health":{
        "status":status,"installedVersion":short(data,"installedVersion"),
        "minimumSupportedVersion":short(data,"minimumSupportedVersion"),"planLabel":short(data,"planLabel"),
        "canInstall":data["canInstall"]==true,"canUpdate":data["canUpdate"]==true
    }})
}

fn usage(data: &Value) -> Value {
    let status = text(data, "status")
        .filter(|s| matches!(*s, "ok" | "expired" | "unauthenticated" | "not_installed"))
        .unwrap_or("error");
    let windows=items(&data["windows"]).iter().take(32).filter_map(|v|{
        let mut row=json!({"label":short(v,"label")?,"resetsAt":short(v,"resetsAt"),"usedPercent":v["usedPercent"].as_number()?});
        if let (Some(limit),Some(used))=(v["cost"]["limitUsdCents"].as_u64(),v["cost"]["usedUsdCents"].as_u64()){
            row["cost"]=json!({"limitUsdCents":limit,"usedUsdCents":used});
        }
        Some(row)
    }).collect::<Vec<_>>();
    json!({"supported":true,"usage":{"status":status,"planLabel":short(data,"planLabel"),"windows":windows}})
}

pub(crate) async fn query(
    client: &mut Client,
    entry: &ProviderConfig,
    q: Query<'_>,
) -> Result<Value> {
    let caps = initialize(client).await?;
    let params =
        json!({"providerId":entry.id,"cwd":client.cwd,"providerOptions":provider_options(entry)});
    match q {
        Query::Commands => {
            if caps["commands"]["list"] != true {
                return Ok(json!([]));
            }
            let response = rpc(client, "commands/list", params).await?;
            let commands=items(&response["commands"]).iter().take(512).filter_map(|v|{
                let mut row=json!({"name":short(v,"name")?,"description":text(v,"description").unwrap_or_default().chars().take(512).collect::<String>()});
                if let Some(hint)=short(v,"inputHint"){row["inputHint"]=json!(hint);}
                Some(row)
            }).collect();
            Ok(Value::Array(commands))
        }
        Query::Health | Query::Usage => {
            let check = matches!(q, Query::Health);
            let method = if check {
                "provider/health"
            } else {
                "provider/usage"
            };
            let response = rpc(client, method, params).await?;
            Ok(if response["supported"] != true {
                json!({"supported":false})
            } else if check {
                health(&response["health"])
            } else {
                usage(&response["usage"])
            })
        }
        Query::Fork {
            session,
            target_chat_id,
        } => {
            if !matches!(text(&caps, "fork"), Some("tip" | "checkpoint")) {
                bail!("fork unsupported");
            }
            let response = rpc(
                client,
                "thread/fork",
                json!({"cwd":client.cwd,"threadId":target_chat_id,"sourceProviderThreadId":session,
              "instructionMode":"append","options":options(entry,None)}),
            )
            .await?;
            let id = text(&response, "providerThreadId").context("missing fork ID")?;
            ensure!(id != session && valid_option(id, 256), "invalid fork ID");
            Ok(json!(id))
        }
    }
}
