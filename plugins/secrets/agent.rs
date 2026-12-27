//! Adapter for providers that can call host tools. Keep the provider's
//! correlation ID separate from the random ticket issued to the chat.
use crate::plugins;
use inf_codes_providers::DynamicTool;
use inf_codes_sync::{Action, ActionError, Host, Outcome};
use serde_json::{Value, json};

pub(crate) const TOOL: &str = "request_secrets";
const UNAVAILABLE: &str = "The secret form is unavailable. Never ask for values in chat.";
const INVALID: &str =
    "Specify variable names and a dotenv path inside the chat workspace. Never supply values.";

pub(crate) fn instructions(host: &Host) -> Option<String> {
    plugins::enabled(host, "secrets").ok()?;
    Some(include_str!("instructions.md").trim().to_owned())
}

pub(crate) fn definition() -> DynamicTool {
    DynamicTool {
        name: TOOL,
        description: "Ask the user for credentials in a masked form. Supply variable names only. The user approves writing a dotenv file in this workspace. The result contains only its path, names and counts.",
        input_schema: json!({
            "type":"object", "additionalProperties":false,
            "properties":{
                "names":{"type":"array","minItems":1,"maxItems":super::MAX_FIELDS,"uniqueItems":true,
                    "items":{"type":"string","pattern":"^[a-zA-Z_][a-zA-Z0-9_]{0,127}$"}},
                "purpose":{"type":"string","description":"Why these credentials are needed"},
                "describe":{"type":"object","description":"Optional short descriptions keyed by variable name",
                    "additionalProperties":{"type":"string"}},
                "writeEnv":{"type":"string","description":"Private workspace dotenv path, e.g. .env.local"}
            },
            "required":["names","writeEnv"]
        }),
        native_capability: "supportsNativeSecretRequest",
    }
}

fn dispatch(host: &Host, method: &str, payload: Value) -> Outcome {
    host.dispatch(Action {
        plugin: "secrets".into(),
        action: method.into(),
        payload,
    })
}

pub(crate) struct Call {
    pub id: String,
    ticket: Value,
}

impl Call {
    pub async fn open(
        host: &Host,
        chat: &str,
        turn: &str,
        id: String,
        mut args: Value,
    ) -> Result<Self, &'static str> {
        let Some(input) = args.as_object_mut() else {
            return Err(INVALID);
        };
        if input.contains_key("chatId") || input.contains_key("turnId") {
            return Err(INVALID);
        }
        input.insert("chatId".into(), json!(chat));
        input.insert("turnId".into(), json!(turn));
        // Preflight can touch disk. Don't hold the provider lock while doing so.
        let host = host.clone();
        let reply = tokio::task::spawn_blocking(move || dispatch(&host, "request", args))
            .await
            .map_err(|_| UNAVAILABLE)?
            .map_err(|err| match err {
                ActionError::Busy => "A secret form is already open.",
                ActionError::InvalidPayload => INVALID,
                _ => UNAVAILABLE,
            })?;
        let request = reply["requestId"]
            .as_str()
            .ok_or("Resolve duplicate or multiline assignments before requesting secrets.")?;
        Ok(Self {
            id,
            ticket: json!({"chatId":chat, "requestId":request}),
        })
    }

    pub fn withdraw(self, host: &Host) {
        let _ = dispatch(host, "cancel", self.ticket);
    }

    pub async fn wait(host: &Host, call: Option<&Self>) -> Result<Value, &'static str> {
        let Some(call) = call else {
            return std::future::pending().await;
        };
        let chat = call.ticket["chatId"].as_str().expect("secret chat");
        let mut view = host.subscribe();
        view.wait_for(|snap| {
            snap.plugins.get("secrets").and_then(|v| v.get(chat)) != Some(&call.ticket["requestId"])
        })
        .await
        .map_err(|_| UNAVAILABLE)?;
        let mut reply = dispatch(host, "status", call.ticket.clone()).map_err(|_| UNAVAILABLE)?;
        match reply["status"].as_str() {
            Some("written") => Ok(reply["result"].take()),
            Some("cancelled") => Err("The secret request was cancelled or expired."),
            Some("conflict") => Err("The requested assignments changed. Request them again."),
            _ => Err("Unable to write the dotenv file."),
        }
    }
}
