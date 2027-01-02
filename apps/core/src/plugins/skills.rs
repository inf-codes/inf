//! An explicit mention binds a skill to one turn and one plugin generation.
//! Only private references live in turn options. Markdown stays in the plugin.
use super::{Core, Error, Manifest, Plugin, Request, Result, denied, tools};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::BTreeSet, sync::Arc};

pub(super) const PREFIX: &str = "inf_skill_";
const MAX_SKILLS: usize = 8;
const MAX_CONTEXT: usize = 64 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Definition {
    name: String,
    description: String,
    body: String,
    #[serde(default, deserialize_with = "present")]
    method: Option<String>,
}

// Optional fields can be omitted but must have their declared type if present.
pub(super) fn present<'de, T: Deserialize<'de>, D: Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

impl Definition {
    pub(super) fn summary(&self) -> Value {
        json!({"name":self.name,"description":self.description})
    }

    fn valid(&self, m: &Manifest) -> bool {
        let text = |s: &str, limit| !s.trim().is_empty() && s.len() <= limit && !s.contains('\0');
        self.name.starts_with(|c: char| c.is_ascii_lowercase())
            && self.name.len() <= 40
            && self
                .name
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            && text(&self.description, 512)
            && text(&self.body, 16 * 1024)
            && self.method.as_ref().is_none_or(|method| {
                m.tool.is_none()
                    && !method.starts_with("provider.")
                    && !method.starts_with("worker.")
                    && method != "tool.run"
                    && method != "peer.handle"
                    && !m.is_context_method(method)
                    && !m.is_admission(method)
                    && !m.is_scheduler(method)
                    && m.methods.contains(method)
                    && m.schemas.contains_key(method)
            })
    }
}

pub(super) fn validate(manifest: &Manifest) -> Result<()> {
    if manifest.skills.is_some() != manifest.has("skills.provide") {
        return Err(denied());
    }
    let Some(skills) = &manifest.skills else {
        return Ok(());
    };
    let mut names = BTreeSet::new();
    if !(1..=MAX_SKILLS).contains(&skills.len())
        || skills
            .iter()
            .any(|skill| !names.insert(&skill.name) || !skill.valid(manifest))
    {
        return Err(Error::new("invalid_manifest", "Invalid skill declaration"));
    }
    Ok(())
}

fn tool_name(id: &str, skill: &str) -> String {
    let digest = format!("{:x}", Sha256::digest(id.as_bytes()));
    format!("{PREFIX}{skill}_{}", &digest[..12])
}

fn mentions(text: &str) -> impl Iterator<Item = (&str, &str)> {
    text.split_whitespace().filter_map(|token| {
        let token = token.strip_prefix('$')?.trim_end_matches([
            '.', ',', ':', ';', '!', '?', ')', ']', '}', '»', '”', '’', '"', '\'', '…', '。', '，',
            '、', '！', '？',
        ]);
        token.split_once(':')
    })
}

#[derive(Deserialize, Serialize)]
struct Binding {
    plugin: String,
    name: String,
    generation: String,
}

fn generation(plugin: &Plugin) -> String {
    format!(
        "{:x}",
        Sha256::digest(plugin.session_id.lock().unwrap().as_bytes())
    )
}

impl Core {
    pub(crate) fn bind_skills(
        &self,
        db: &Connection,
        text: &str,
        owner: Option<&str>,
        options: String,
    ) -> Result<String> {
        if !text.contains('$') {
            return Ok(options);
        }
        let mut bindings = Vec::new();
        let mut seen = BTreeSet::new();
        let mut bodies = 0;
        let mut schemas = 0;
        let mut tool_names = BTreeSet::new();
        let mut plugins = self.0.plugins.snapshot();
        for plugin in self.0.market.packages() {
            plugins.insert(plugin.manifest.id.clone(), plugin);
        }
        for (id, name) in mentions(text) {
            if owner.is_some_and(|owner| owner != id) {
                continue;
            }
            let Some(plugin) = plugins.get(id) else {
                continue;
            };
            let Some(skill) = plugin
                .manifest
                .skills
                .as_ref()
                .and_then(|list| list.iter().find(|s| s.name == name))
            else {
                continue;
            };
            if !seen.insert((id, name)) || plugin.optional() && !Self::enabled(db, id)? {
                continue;
            }
            bodies += skill.body.len();
            if let Some(method) = &skill.method {
                schemas += serde_json::to_vec(&plugin.manifest.schemas[method])?.len();
                if !tool_names.insert(tool_name(id, name)) {
                    return Err(Error::new("invalid_manifest", "Ambiguous skill tool name"));
                }
            }
            if bindings.len() >= MAX_SKILLS || bodies > MAX_CONTEXT || schemas > MAX_CONTEXT {
                return Err(Error::new(
                    "skill_limit",
                    "Choose at most 8 skills with up to 64 KiB of instructions and 64 KiB of tool schemas per turn",
                ));
            }
            bindings.push(Binding {
                plugin: id.into(),
                name: name.into(),
                generation: generation(plugin),
            });
        }
        if bindings.is_empty() {
            return Ok(options);
        }
        let mut options: Value = serde_json::from_str(&options)?;
        options["skillBindings"] = json!(bindings);
        Ok(options.to_string())
    }
}

pub(super) struct Selected {
    binding: Binding,
    plugin: Arc<Plugin>,
    index: usize,
    pub(super) tool: Option<String>,
}

// Re-resolve on each host call so a disable, upgrade, rollback or restart
// revokes the old binding without keeping any package busy between calls.
pub(super) fn selected(
    core: &Core,
    turn: &str,
    provider: &str,
    owner: Option<&str>,
) -> Result<Vec<Selected>> {
    let db = core.0.db.read()?;
    let raw: Option<String> = db
        .query_row(
            "SELECT json_extract(options,'$.skillBindings') FROM turns
             WHERE id=? AND provider_id=? AND status='running'",
            params![turn, provider],
            |row| row.get(0),
        )
        .optional()?
        .ok_or_else(denied)?;
    let Some(raw) = raw else {
        return Ok(Vec::new());
    };
    let pins: Vec<Binding> = serde_json::from_str(&raw)?;
    let mut resolved = Vec::new();
    for binding in pins {
        let id = &binding.plugin;
        if owner.is_some_and(|owner| owner != id) {
            continue;
        }
        let Some(plugin) = core.0.plugins.get(id).or_else(|| core.0.market.plugin(id)) else {
            continue;
        };
        if generation(&plugin) != binding.generation
            || (plugin.optional() && !Core::enabled(&db, id)?)
        {
            continue;
        }
        let Some(skills) = plugin.manifest.skills.as_ref() else {
            continue;
        };
        let Some(index) = skills.iter().position(|skill| skill.name == binding.name) else {
            continue;
        };
        let tool = skills[index]
            .method
            .as_ref()
            .map(|_| tool_name(id, &binding.name));
        resolved.push(Selected {
            binding,
            plugin,
            index,
            tool,
        });
    }
    Ok(resolved)
}

impl Selected {
    fn skill(&self) -> &Definition {
        &self.plugin.manifest.skills.as_ref().unwrap()[self.index]
    }

    pub(super) fn context(&self) -> Value {
        let mut value = self.skill().summary();
        value["plugin"] = json!(self.binding.plugin);
        value["body"] = json!(self.skill().body);
        if let Some(name) = &self.tool {
            value["tool"] = json!(name)
        }
        value
    }

    pub(super) fn descriptor(&self, marker: &str) -> Option<Value> {
        let skill = self.skill();
        let method = skill.method.as_ref()?;
        Some(json!({
            "name":self.tool,"description":skill.description,"instructions":"",
            "inputSchema":self.plugin.manifest.schemas[method],"marker":marker,
        }))
    }

    pub(super) fn request(&self, arguments: Value) -> Result<Request> {
        let method = self.skill().method.as_ref().ok_or_else(denied)?;
        self.plugin.manifest.schemas[method].check(&arguments)?;
        Ok(Request {
            plugin: self.binding.plugin.clone(),
            method: method.clone(),
            params: arguments,
        })
    }
}

// Propagate the original turn and generation through ordinary nested RPCs.
// The implementation never receives provider, worker or tool.run privileges.
#[derive(Clone, Copy)]
pub(super) struct Scope<'a> {
    pub(super) turn: &'a str,
    pub(super) provider: &'a str,
    pub(super) selected: &'a Selected,
}

impl Scope<'_> {
    pub(super) fn check(&self, core: &Core) -> Result<()> {
        let selected = self.selected;
        tools::active_chat(
            core,
            self.turn,
            self.provider,
            Some(&selected.binding.plugin),
        )?;
        if generation(&selected.plugin) != selected.binding.generation {
            return Err(denied());
        }
        Ok(())
    }

    pub(super) fn plugin(&self) -> &str {
        &self.selected.binding.plugin
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{database, plugins};

    fn manifest() -> Value {
        json!({
            "id": "test.notes", "version":"1.0.0", "entries":{"server":"server.js"},
            "permissions":["skills.provide"], "methods":[],
            "skills":[{"name":"read","description":"Read notes","body":"Private instructions."}]
        })
    }

    fn validate_package(input: Value) -> Result<()> {
        let data = json!({"manifest": input, "source":"export default () => null"});
        // Both marketplace formats enforce the same community policy.
        plugins::check_community(&serde_json::from_value(data.clone())?)?;
        plugins::check_unified(&data, None)
    }

    #[test]
    fn skills_are_bounded_and_permission_gated() {
        let mut valid = manifest();
        valid["skills"][0]["body"] = json!("я".repeat(8192));
        valid["skills"][0]["description"] = json!("я".repeat(256));
        validate_package(valid.clone()).unwrap();
        for (field, value) in [
            ("name", json!("A")),
            ("name", json!("1x")),
            ("name", json!("a.b")),
            ("name", json!("a".repeat(41))),
            ("name", json!("a_b")),
            ("body", json!("я".repeat(8193))),
            ("body", json!(" \r\n ")),
            ("body", json!("text\u{0}")),
            ("description", json!("я".repeat(257))),
            ("description", json!("\t")),
            ("method", Value::Null),
            ("path", json!("SKILL.md")),
        ] {
            let mut bad = valid.clone();
            bad["skills"][0][field] = value;
            assert!(validate_package(bad).is_err(), "{field}");
        }
        let mut missing = manifest();
        missing["permissions"] = json!([]);
        assert!(validate_package(missing).is_err());
        let mut empty = manifest();
        empty.as_object_mut().unwrap().remove("skills");
        empty["methods"] = json!(["hello"]);
        assert!(validate_package(empty).is_err());
        let mut bad = manifest();
        let skill = bad["skills"][0].clone();
        for list in [json!([]), Value::Null, json!([skill, skill])] {
            bad["skills"] = list;
            assert!(validate_package(bad.clone()).is_err());
        }
        bad["skills"] = Value::Array(
            (0..9)
                .map(|i| {
                    json!({
                        "name":format!("s{i}"),"description":"Read","body":"Read."
                    })
                })
                .collect(),
        );
        assert!(validate_package(bad).is_err());
    }

    #[test]
    fn methods_require_a_public_export_and_a_closed_schema() -> Result<()> {
        let mut input = manifest();
        let schema = json!({"type":"object","properties":{},"additionalProperties":false});
        input["skills"][0]["method"] = json!("notes.read");
        assert!(validate_package(input.clone()).is_err());
        input["methods"] = json!(["notes.read"]);
        assert!(validate_package(input.clone()).is_err());
        input["schemas"] = json!({"notes.read":schema});
        validate_package(input.clone())?;
        for method in ["worker.read", "provider.read", "tool.run"] {
            let mut bad = input.clone();
            bad["skills"][0]["method"] = json!(method);
            bad["methods"] = json!([method]);
            bad["schemas"] = json!({(method):schema});
            assert!(validate_package(bad).is_err());
        }
        input["schemas"]["notes.read"]["additionalProperties"] = json!(true);
        assert!(validate_package(input.clone()).is_err());
        input["schemas"]["notes.read"] = schema.clone();
        input["methods"] = json!(["notes.read", "tool.run"]);
        input["tool"] = json!({"name":"notes","description":"Notes","inputSchema":schema});
        let valid = |m: &Value| {
            serde_json::from_value::<Manifest>(m.clone())
                .unwrap()
                .validate()
                .is_ok()
        };
        assert!(!valid(&input));
        input["skills"] = manifest()["skills"].clone();
        assert!(valid(&input));
        for name in ["inf_skill_read_1", "INF_SKILL_READ_1"] {
            input["tool"]["name"] = json!(name);
            assert!(!valid(&input));
        }
        let slug = "a".repeat(40);
        let name = tool_name("test.notes", &slug);
        assert!(name.len() <= 64 && name.is_ascii());
        assert_eq!(name, tool_name("test.notes", &slug));
        assert_ne!(name, tool_name("test.other", &slug));
        Ok(())
    }

    #[test]
    fn explicit_mentions_pin_a_generation_and_limit_context() -> Result<()> {
        let profile = std::env::temp_dir().join(format!("inf-skills-{}", database::id()));
        database::private_directory(&profile)?;
        let catalog = profile.join("plugins.json");
        let mut data = manifest();
        data["optional"] = json!(true);
        let mut skills = vec![data["skills"][0].clone()];
        skills.extend((0..4).map(
            |i| json!({"name":format!("s{i}"), "description":"Large","body":"a".repeat(16384)}),
        ));
        data["skills"] = json!(skills);
        std::fs::write(
            &catalog,
            serde_json::to_vec(&json!([{"manifest":data,"source":"export default () => null"}]))?,
        )?;
        let open = || Core::open(&profile, std::env::current_exe()?, &catalog);
        let core = open()?;
        let options = core.0.db.write(|db| {
            let bind = |text, owner| core.bind_skills(db, text, owner, "{}".into());
            for text in [
                "$test.notes:reader",
                "x$test.notes:read",
                "$test.notes:read/file",
                "https://a.org/$test.notes:read",
                "$test.notes:read.me",
            ] {
                assert_eq!(bind(text, None)?, "{}");
            }
            assert_eq!(bind("$test.notes:read", Some("foreign.job"))?, "{}");
            let options = bind("$test.notes:read,\n$test.notes:read!", None)?;
            assert!(!options.contains("Private instructions"));
            let pinned: Value = serde_json::from_str(&options)?;
            assert_eq!(pinned["skillBindings"].as_array().unwrap().len(), 1);
            let full = "$test.notes:s0 $test.notes:s1 $test.notes:s2 $test.notes:s3";
            bind(full, None)?;
            let too_large = format!("{full} $test.notes:read");
            assert_eq!(bind(&too_large, None).unwrap_err().code, "skill_limit");
            db.execute_batch(
                "INSERT INTO projects VALUES('p','project','project','repo');
                 INSERT INTO workspaces(id,project_id,node_id,path) SELECT 'w','p',node_id,'path' FROM identity;
                 INSERT INTO chats(id,workspace_id,title) VALUES('c','w','chat');",
            )?;
            db.execute(
                "INSERT INTO pending_turns(id,chat_id,provider_id,initiator,operation_id,input,options)
                 VALUES ('t','c','fixture','user','op','$test.notes:read',?)",
                [&options],
            )?;
            Ok(options)
        })?;
        drop(core);
        let reopened = open()?;
        let db = reopened.0.db.read()?;
        // Recovery preserves the queued request as interrupted. Simulate a
        // running provider with those stored options to test stale authority.
        assert_eq!(
            db.execute(
                "UPDATE turns SET status='running' WHERE id='t' AND status='interrupted'",
                [],
            )?,
            1
        );
        let actual: String =
            db.query_row("SELECT options FROM turns WHERE id='t'", [], |r| r.get(0))?;
        assert_eq!(actual, options);
        drop(db);
        // A restart never restores authority.
        assert!(selected(&reopened, "t", "fixture", None)?.is_empty());
        reopened.0.db.write(|db| {
            let fresh = reopened.bind_skills(db, "$test.notes:read", None, "{}".into())?;
            db.execute("UPDATE turns SET options=? WHERE id='t'", [fresh])?;
            Ok(())
        })?;
        let active = selected(&reopened, "t", "fixture", None)?;
        let scope = Scope {
            turn: "t",
            provider: "fixture",
            selected: &active[0],
        };
        scope.check(&reopened)?;
        for enabled in [false, true] {
            reopened.call(
                "plugins.enable",
                json!({"id":"test.notes", "enabled":enabled}),
            )?;
            assert!(scope.check(&reopened).is_err());
            assert!(selected(&reopened, "t", "fixture", None)?.is_empty());
        }
        Ok(())
    }
}
