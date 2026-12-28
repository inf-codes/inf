//! JSON-RPC v2 client of the bundled provider host. A process belongs to a
//! single request or turn. Never attempt the native transport after spawning it.

mod interaction;
mod metadata;
mod stream;

pub(super) use interaction::valid_answers;
pub(super) use metadata::{Query, models, query};
pub(super) use stream::run;

use crate::{
    Kind, PermissionMode, ProviderConfig, Turn,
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

pub(super) fn permission_modes(kind: Kind, has_bridge: bool) -> &'static [PermissionMode] {
    use PermissionMode::{AcceptEdits, Auto, Full};
    match (kind, has_bridge) {
        (Kind::Codex | Kind::Claude, true) => &[AcceptEdits, Auto, Full],
        (Kind::Acp, true) => &[AcceptEdits, Full],
        // Pi's RPC transport does not apply the bridge's permission policy.
        (Kind::Pi, true) | (_, false) => &[],
    }
}

fn options(entry: &ProviderConfig, turn: Option<&Turn>) -> Value {
    // Send a complete policy on every start, resume and turn. In particular,
    // the absence of an explicit choice must never inherit earlier full access.
    let mode = turn
        .and_then(|t| t.permission_mode)
        .unwrap_or(PermissionMode::AcceptEdits);
    let (scope, escalation, reviewer) = match mode {
        PermissionMode::AcceptEdits => ("workspace", Some("ask"), Some("user")),
        PermissionMode::Auto => ("workspace", Some("ask"), Some("automatic")),
        PermissionMode::Full => ("full", None, None),
    };
    let mut options = json!({
        "permissionMode":mode,
        "permissionScope":scope,
        "permissionEscalation":escalation,
        "approvalReviewer":reviewer,
        "providerOptions":provider_options(entry)
    });
    if let Some(turn) = turn {
        if entry.kind == Kind::Codex
            && let Some(instructions) = turn.turn_instructions.as_deref()
        {
            options["providerOptions"]["infTurnContext"] = crate::codex::turn_context(instructions);
        }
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
            if message["error"]["message"] == "codex_tools_unavailable" {
                bail!("codex_tools_unavailable");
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
