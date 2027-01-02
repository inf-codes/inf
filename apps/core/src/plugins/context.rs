//! Trusted plugins can contribute read-only context for a single provider request.
//! Only an opaque reference may be stored in turn options. Keep the actual
//! contribution out of the saved user message and fork history.
use super::{Core, Error, Invocation, Manifest, Request, Result, denied, tools};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Definition {
    method: String,
    #[serde(default, rename = "selectedOnly")]
    selected_only: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reference<'a> {
    plugin: &'a str,
    id: &'a str,
}

impl Manifest {
    pub(super) fn is_context_method(&self, method: &str) -> bool {
        self.context.as_ref().is_some_and(|c| c.method == method)
    }
}

pub(super) fn validate(manifest: &Manifest) -> Result<()> {
    if manifest.context.is_some() != manifest.has("context.provide") {
        return Err(denied());
    }
    if let Some(hook) = &manifest.context
        && (manifest.provider.is_some()
            || !manifest.methods.contains(&hook.method)
            || hook.method.starts_with("provider.")
            || hook.method.starts_with("worker.")
            || matches!(hook.method.as_str(), "tool.run" | "peer.handle"))
    {
        return Err(Error::new(
            "invalid_manifest",
            "Invalid context registration",
        ));
    }
    Ok(())
}

fn contribution(value: &Value) -> Option<&str> {
    let text = value["text"].as_str()?;
    (value.as_object()?.len() == 1
        && !text.trim().is_empty()
        && !text.contains('\0')
        && text.chars().count() <= 3900)
        .then_some(text)
}

impl Core {
    pub(crate) fn check_context_ref(
        &self,
        db: &rusqlite::Connection,
        reference: &Value,
        owner: Option<&str>,
    ) -> Result<()> {
        let binding = Reference::deserialize(reference)?;
        if binding.id.is_empty()
            || binding.id.len() > 128
            || !binding
                .id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))
        {
            return Err(Error::invalid("Invalid context reference"));
        }
        if owner.is_some_and(|id| id != binding.plugin)
            || !self
                .0
                .plugins
                .get(binding.plugin)
                .is_some_and(|p| p.manifest.context.is_some())
        {
            return Err(denied());
        }
        self.require_enabled(db, binding.plugin)
    }

    pub(super) fn add_turn_context(
        &self,
        turn: &str,
        provider: &str,
        input: &mut Value,
    ) -> Result<()> {
        let reference = input.as_object_mut().and_then(|o| o.remove("contextRef"));
        let bound = reference.as_ref().and_then(|r| r["plugin"].as_str());
        let mut hooks: Vec<_> = self
            .0
            .plugins
            .snapshot()
            .into_iter()
            .filter_map(|(id, plugin)| {
                let hook = plugin.manifest.context.as_ref()?;
                if hook.selected_only && bound != Some(&id) {
                    return None;
                }
                let activation = plugin.session_id.lock().unwrap().clone();
                Some((id, hook.method.clone(), activation))
            })
            .collect();
        if hooks.is_empty() && bound.is_none() {
            return Ok(());
        }
        // Explicit references are required, so process them before optional context.
        if bound.is_some() {
            hooks.sort_by_key(|(id, _, _)| bound != Some(id));
        }
        let (scope, owner) = self.0.db.read()?.query_row(
            "SELECT c.id,w.id,w.project_id,json_extract(t.options,'$.toolOwner')
             FROM turns t JOIN chats c ON c.id=t.chat_id JOIN workspaces w ON w.id=c.workspace_id
             WHERE t.id=? AND t.provider_id=? AND t.status='running'",
            [turn, provider],
            |r| {
                Ok((
                    json!({
                        "chatId": r.get::<_, String>(0)?, "workspaceId": r.get::<_, String>(1)?,
                        "projectId": r.get::<_, String>(2)?, "turnId": turn,
                    }),
                    r.get::<_, Option<String>>(3)?,
                ))
            },
        )?;
        let mut contributions = Vec::new();
        for (plugin, method, activation) in hooks {
            if owner.as_ref().is_some_and(|id| id != &plugin) {
                continue;
            }
            // A disabled, unavailable or malformed optional contribution must
            // not prevent the provider from receiving the user's request.
            let mut params = scope.clone();
            if bound == Some(&plugin)
                && let Some(reference) = &reference
            {
                params["contextRef"] = reference["id"].clone();
                params["providerId"] = json!(provider);
            }
            let request = Request {
                plugin: plugin.clone(),
                method,
                params,
            };
            if let Ok(value) = self.invoke_method(request, &[], Invocation::Context)
                && let Some(text) = contribution(&value)
            {
                contributions.push((plugin, activation, text.to_owned()));
                if contributions.len() == 8 {
                    break;
                }
            }
        }
        tools::active_chat(self, turn, provider, None)?;
        // Another hook may have taken time. Recheck all activations just
        // before dispatch, including ones whose callbacks finished earlier.
        let context: Vec<_> = contributions
            .into_iter()
            .filter_map(|(id, activation, text)| {
                let plugin = self.0.plugins.get(&id)?;
                let current = activation == *plugin.session_id.lock().unwrap();
                current.then(|| {
                    // A provider can recognize an unchanged contribution
                    // without storing its text. Reactivation invalidates it.
                    let digest = Sha256::new()
                        .chain_update(activation)
                        .chain_update([0])
                        .chain_update(&text)
                        .finalize();
                    json!({"plugin": id, "text": text, "revision": format!("{digest:x}")})
                })
            })
            .collect();
        if let Some(id) = bound
            && !context.iter().any(|entry| entry["plugin"] == id)
        {
            return Err(Error::new(
                "context_unavailable",
                "Selected plugin context is no longer available",
            ));
        }
        if !context.is_empty() {
            input["pluginContext"] = Value::Array(context);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugins;

    fn manifest() -> Value {
        json!({
            "id": "test.hook", "version": "1.0.0", "entries": {"server": "server.js"},
            "methods": ["summary"], "permissions": ["context.provide"],
            "context": {"method": "summary"}
        })
    }

    fn valid(input: &Value) -> bool {
        serde_json::from_value::<Manifest>(input.clone()).is_ok_and(|m| m.validate().is_ok())
    }

    #[test]
    fn trusted_context_requires_a_dedicated_private_export() {
        let input = manifest();
        assert!(valid(&input));
        let package = json!({"manifest": input, "source":"export default () => null"});
        assert!(plugins::check_unified(&package, None).is_err());
        for (field, value) in [
            ("permissions", json!([])),
            ("methods", json!(["public"])),
            ("context", json!({"method":"summary","task":"other"})),
            ("context", Value::Null),
        ] {
            let mut bad = input.clone();
            bad[field] = value;
            assert!(!valid(&bad));
        }
        for name in ["provider.respond", "worker.x", "tool.run"] {
            let mut bad = input.clone();
            bad["methods"] = json!([name]);
            bad["context"]["method"] = json!(name);
            assert!(!valid(&bad));
        }
        let mut bad = input;
        bad["permissions"] = json!(["context.provide", "skills.provide"]);
        bad["skills"] =
            json!([{"name":"test","description":"Test","body":"Test","method":"summary"}]);
        bad["schemas"]["summary"] =
            json!({"type":"object","properties":{},"additionalProperties":false});
        assert!(!valid(&bad));
    }

    #[test]
    fn context_is_bounded_in_characters_and_cannot_override_the_provider_request() {
        let text = "🔎".repeat(3900);
        assert_eq!(contribution(&json!({"text": text})), Some(text.as_str()));
        for value in [
            json!({"text": format!("{text}x")}),
            json!({"text": "  "}),
            json!({"text": "a\0b"}),
            json!({"text": "notes", "permission": "full"}),
            json!({"text": 1}),
            Value::Null,
        ] {
            assert_eq!(contribution(&value), None);
        }
    }

    #[test]
    fn question_fallback_requires_the_tool_and_its_own_grant() {
        let mut input = json!({
            "id":"test.ask", "version":"1.0.0", "entries":{"server":"server.js"},
            "methods":["tool.run"], "permissions":["turn.ask"],
            "tool":{"name":"ask","description":"Ask","fallbackFor":"questions",
                "inputSchema":{"type":"object","properties":{},"additionalProperties":false}}
        });
        assert!(valid(&input));
        let package = json!({"manifest":input,"source":"export default () => null"});
        assert!(plugins::check_unified(&package, None).is_err());
        for value in [json!("other"), Value::Null, json!(true)] {
            let mut bad = input.clone();
            bad["tool"]["fallbackFor"] = value;
            assert!(!valid(&bad));
        }
        input["permissions"] = json!([]);
        assert!(!valid(&input));
        let mut plain = manifest();
        plain["permissions"] = json!(["turn.ask", "context.provide"]);
        assert!(!valid(&plain));
    }
}
