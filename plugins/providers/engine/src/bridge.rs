//! JSON-RPC v2 client of the bundled provider host. A process belongs to a
//! single request or turn. Never attempt the native transport after spawning it.

mod interaction;
mod metadata;
mod stream;

pub(super) use interaction::valid_answers;
pub(super) use metadata::{Query, models, query};
pub(super) use stream::run;

use crate::{
    Kind, ProviderConfig, Turn,
    catalog::valid_option,
    process::{Client, items, result, text},
};
use anyhow::{Result, bail, ensure};
use serde_json::{Value, json};

const SESSION_KEYS: &[&str] = &[
    "reasoning",
    "reasoning_effort",
    "thought_level",
    "effort",
    "verbosity",
    "speed",
    "service_tier",
    "fast",
    "thinking",
    "thinking_level",
    "reasoning_summary",
];

pub(super) fn validate_options(turn: &Turn) -> Result<()> {
    ensure!(
        turn.prompt_mode
            .as_deref()
            .is_none_or(|mode| mode == "plan"),
        "unsupported prompt mode"
    );
    if let Some(options) = &turn.session_options {
        ensure!(
            options
                .as_object()
                .is_some_and(|s| s.iter().all(|(k, v)| SESSION_KEYS.contains(&k.as_str())
                    && (v.is_boolean() || v.as_str().is_some_and(|s| valid_option(s, 64))))),
            "unsupported session option"
        );
    }
    Ok(())
}

fn provider_options(entry: &ProviderConfig) -> Value {
    if entry.kind != Kind::Acp {
        return json!({});
    }
    let mut args = json!({
        "acpLaunchSpec":{
            "command":entry.command,
            "args":entry.args,
            "displayName":entry.name,
            "env":{}
        },
        "acpDialect":entry.id.strip_prefix("acp-").unwrap_or(&entry.id)
    });
    if entry.id == "acp-hermes-agent" {
        args["acpLaunchSpec"]["nativeReasoning"] = json!({"configId":"reasoning_effort","supportedLevels":["none","low","medium","high","xhigh","max"],"defaultLevel":"medium"});
    }
    args
}

fn options(entry: &ProviderConfig, turn: Option<&Turn>) -> Value {
    let mut options = json!({
        "permissionMode":"accept-edits",
        "permissionScope":"workspace",
        "permissionEscalation":"ask",
        "approvalReviewer":"user",
        "providerOptions":provider_options(entry)
    });
    if let Some(turn) = turn {
        for (key, value) in [
            ("model", &turn.model),
            ("reasoningLevel", &turn.effort),
            ("serviceTier", &turn.service_tier),
            ("promptMode", &turn.prompt_mode),
        ] {
            if let Some(value) = value {
                options[key] = json!(value);
            }
        }
        if let Some(map) = &turn.session_options {
            options["sessionOptions"] = map.clone();
        }
    }
    options
}

async fn rpc(client: &mut Client, method: &str, params: Value) -> Result<Value> {
    let id = client.request(method, params).await?;
    loop {
        let message = client.read().await?;
        if let Some(method) = text(&message, "method") {
            if let Some(id) = message.get("id") {
                interaction::handle(client, id, method, &message["params"], false).await?;
            } else if method == "provider/recovery" && message["params"]["kind"] == "authRequired" {
                bail!("auth_required");
            }
        } else if message["id"] == id {
            if message["error"]["data"]["recovery"]["kind"] == "authRequired" {
                bail!("auth_required");
            }
            if method == "thread/resume" && message.get("error").is_some() {
                bail!("resume_unavailable");
            }
            return result(message);
        }
    }
}

async fn initialize(client: &mut Client) -> Result<Value> {
    let answer = rpc(
        client,
        "initialize",
        json!({
            "protocolVersion":2,
            "grammarVersions":[3,3],
            "client":{"name":"inf.codes","version":env!("CARGO_PKG_VERSION")}
        }),
    )
    .await?;
    ensure!(
        answer["protocolVersion"] == 2,
        "unsupported provider bridge"
    );
    let caps = answer["capabilities"].clone();
    let versions = items(&caps["grammarVersions"]);
    ensure!(
        versions.len() == 2
            && versions[0].as_u64().is_some_and(|v| v <= 3)
            && versions[1].as_u64().is_some_and(|v| v >= 3),
        "unsupported provider grammar"
    );
    Ok(caps)
}
