use super::{Runtime, Select, parse};
use crate::storage::Store;
use inf_codes_providers::Engine;
use inf_codes_sync::{ActionError, Host, Outcome};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    id: String,
    name: String,
    // Required. Only an explicit null removes an override.
    value: Value,
}

fn allowed(name: &str) -> bool {
    if name.is_empty()
        || name.len() > 128
        || name.as_bytes()[0].is_ascii_digit()
        || !name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
    {
        return false;
    }
    let key = name.to_ascii_uppercase();
    // Never let the form replace the launcher, dynamic loader or private IPC.
    !matches!(
        key.as_str(),
        "PATH"
            | "HOME"
            | "USERPROFILE"
            | "SYSTEMROOT"
            | "COMSPEC"
            | "PATHEXT"
            | "SHELL"
            | "ENV"
            | "BASH_ENV"
            | "ZDOTDIR"
            | "IFS"
            | "SHELLOPTS"
            | "CLAUDECODE"
            | "CLAUDE_CODE_ENTRYPOINT"
            | "CODEX_THREAD_ID"
            | "CODEX_INTERNAL_ORIGINATOR_OVERRIDE"
            | "RUBYOPT"
            | "RUBYLIB"
            | "PERL5OPT"
            | "PERL5LIB"
            | "GCONV_PATH"
    ) && ![
        "BB_",
        "INF_CODES_",
        "DYLD_",
        "LD_",
        "NODE_",
        "BUN_",
        "PYTHON",
        "GIT_",
        "XPC_",
        "__",
    ]
    .iter()
    .any(|prefix| key.starts_with(prefix))
}

pub(super) fn configure(engine: Engine, store: Arc<Store>) -> anyhow::Result<Engine> {
    // Private to this node. Never use Store::update, which publishes its value.
    store.with_connection(|db| {
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS provider_env (
            provider TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL,
            PRIMARY KEY(provider, name)
        );",
        )
    })?;
    Ok(engine.with_environment(move |id| {
        let vars = store.with_connection(|db| {
            let mut query =
                db.prepare("SELECT name, value FROM provider_env WHERE provider = ?1")?;
            query
                .query_map([id], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect()
        })?;
        Ok(vars)
    }))
}

impl Runtime {
    fn environment(&self, id: &str, change: Option<&Change>) -> Outcome {
        let mut state = self.state.lock().expect("provider state");
        state.available(id)?;
        let names = self
            .store
            .with_connection(|db| {
                let mut query =
                    db.prepare("SELECT name FROM provider_env WHERE provider = ?1 ORDER BY name")?;
                query
                    .query_map([id], |row| row.get::<_, String>(0))?
                    .collect::<Result<Vec<_>, _>>()
            })
            .map_err(|_| ActionError::Failed)?;
        let Some(change) = change else {
            return Ok(json!(names));
        };
        let name = &change.name;
        if !allowed(name) {
            return Err(ActionError::InvalidPayload);
        }
        let mut names = names;
        match &change.value {
            Value::String(value)
                if !value.is_empty() && value.len() <= 8192 && !value.contains('\0') =>
            {
                if !names.contains(name) {
                    if names.len() >= 32 {
                        return Err(ActionError::InvalidPayload);
                    }
                    names.push(name.clone());
                    names.sort();
                }
                self.store
                    .with_connection(|db| {
                        db.execute(
                            "INSERT INTO provider_env(provider, name, value) VALUES (?1, ?2, ?3)
                     ON CONFLICT(provider, name) DO UPDATE SET value = excluded.value",
                            [id, name, value],
                        )
                    })
                    .map_err(|_| ActionError::Failed)?;
            }
            Value::Null => {
                self.store
                    .with_connection(|db| {
                        db.execute(
                            "DELETE FROM provider_env WHERE provider = ?1 AND name = ?2",
                            [id, name],
                        )
                    })
                    .map_err(|_| ActionError::Failed)?;
                names.retain(|key| key != name);
            }
            _ => return Err(ActionError::InvalidPayload),
        }
        if matches!(
            (id, name.as_str()),
            ("codex", "CODEX_HOME") | ("claude-code", "ANTHROPIC_API_KEY")
        ) {
            state.text_catalog.invalidate(id);
        }
        Ok(json!(names))
    }

    pub(super) fn register_environment(self: &Arc<Self>, host: &mut Host) -> anyhow::Result<()> {
        let r = self.clone();
        host.register("providers", "env", move |_, payload| {
            r.environment(&parse::<Select>(payload)?.id, None)
        })?;
        let r = self.clone();
        host.register("providers", "set-env", move |_, payload| {
            let change: Change = parse(payload)?;
            r.environment(&change.id, Some(&change))
        })
    }
}
