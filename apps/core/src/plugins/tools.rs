//! Only a live provider invocation can dispatch a tool. Never trust model-supplied origins.
use super::{Core, Error, Invocation, Request, Result, denied};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeSet;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Definition {
    pub(super) name: String,
    description: String,
    input_schema: crate::schema::Input,
    #[serde(default)]
    instructions: String,
}

impl Definition {
    pub(super) fn valid(&self) -> bool {
        !self.name.is_empty()
            && self.name.len() <= 64
            && self
                .name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
            && !self.description.trim().is_empty()
            && self.input_schema.valid()
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Model {
    id: String,
    name: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Call {
    name: String,
    call_id: String,
    arguments: Value,
    #[serde(default)]
    fallback: bool,
    models: Option<Vec<Model>>,
}

pub(super) fn active_chat(
    core: &Core,
    turn: &str,
    provider: &str,
    tool: Option<&str>,
) -> Result<(String, Option<String>)> {
    let c = core.0.db.read()?;
    if let Some(plugin) = tool {
        core.require_enabled(&c, plugin)?;
    }
    c.query_row(
        "SELECT chat_id, json_extract(options, '$.toolOwner') FROM turns
         WHERE id=? AND provider_id=? AND status='running'",
        params![turn, provider],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .optional()?
    .ok_or_else(|| Error::new("turn_closed", "No active provider turn"))
}

pub(super) struct Session<'a> {
    turn: &'a str,
    provider: &'a str,
    marker: String,
    calls: BTreeSet<String>,
    used_fallback: bool,
}

impl<'a> Session<'a> {
    pub(super) fn new(turn: &'a str, provider: &'a str) -> Self {
        Self {
            turn,
            provider,
            marker: crate::database::id(),
            calls: BTreeSet::new(),
            used_fallback: false,
        }
    }

    pub(super) fn call(
        &mut self,
        core: &Core,
        op: &str,
        input: Value,
        chain: &[String],
    ) -> Result<Value> {
        let (chat, owner) = active_chat(core, self.turn, self.provider, None)?;
        let allowed = |id: &str| owner.as_deref().is_none_or(|required| required == id);
        if op == "turn.tools" {
            if !input.as_object().is_some_and(|o| o.is_empty()) {
                return Err(Error::invalid("Tool discovery takes no parameters"));
            }
            let c = core.0.db.read()?;
            let mut list = Vec::new();
            for (id, plugin) in &core.0.plugins.snapshot() {
                if let Some(tool) = &plugin.manifest.tool
                    && allowed(id)
                    && (!plugin.optional() || Core::enabled(&c, id)?)
                {
                    let mut descriptor = json!(tool);
                    descriptor["marker"] = json!(self.marker);
                    list.push(descriptor);
                }
            }
            return Ok(Value::Array(list));
        }

        let call: Call = serde_json::from_value(input)?;
        // Pin only the selected generation while validating and invoking it.
        // A slow tool must not make unrelated plugins appear busy.
        let (plugin, selected) = core
            .0
            .plugins
            .snapshot()
            .into_iter()
            .find(|(id, plugin)| {
                allowed(id)
                    && plugin
                        .manifest
                        .tool
                        .as_ref()
                        .is_some_and(|tool| tool.name == call.name)
            })
            .ok_or_else(denied)?;
        let tool = selected.manifest.tool.as_ref().ok_or_else(denied)?;
        if call.call_id.trim().is_empty()
            || call.call_id.len() > 512
            || call.models.as_ref().is_some_and(|models| {
                models.len() > 512
                    || models.iter().any(|m| {
                        [&m.id, &m.name]
                            .iter()
                            .any(|s| s.trim().is_empty() || s.len() > 512)
                    })
            })
        {
            return Err(Error::invalid("Invalid tool request"));
        }
        tool.input_schema.check(&call.arguments)?;
        if (call.fallback && self.used_fallback) || !self.calls.insert(call.call_id.clone()) {
            return Err(Error::new(
                "duplicate_tool_call",
                "Tool call already submitted",
            ));
        }
        self.used_fallback |= call.fallback;
        let mut params = json!({
            "chatId": chat, "turnId": self.turn, "providerId": self.provider,
            "callId": call.call_id, "arguments": call.arguments, "fallback": call.fallback,
        });
        if let Some(models) = call.models {
            params["models"] = json!(models);
        }
        core.invoke_method(
            Request {
                plugin,
                method: "tool.run".into(),
                params,
            },
            chain,
            Invocation::Tool {
                turn: self.turn,
                provider: self.provider,
            },
        )
    }
}
