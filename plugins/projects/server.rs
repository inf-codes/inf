use crate::storage::Store;
use anyhow::{Result, anyhow};
use inf_codes_sync::{ActionError, Host, Outcome};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

#[cfg(test)]
#[path = "tests.rs"]
mod tests;

#[derive(Deserialize, Serialize)]
struct Project {
    id: String,
    name: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Create {
    path: String,
    name: Option<String>,
}

fn directory(raw: &str) -> Option<PathBuf> {
    let path = Path::new(raw);
    if !path.is_absolute() || raw.len() > 4096 || raw.chars().any(char::is_control) {
        return None;
    }
    let canonical = path.canonicalize().ok()?;
    let canonical_name = canonical.to_str()?;
    if !canonical.is_dir()
        || canonical_name.len() > 4096
        || canonical_name.chars().any(char::is_control)
    {
        return None;
    }
    Some(canonical)
}

/// A project binding is immutable. Fail closed if its directory disappears or
/// is redirected through a new symlink between two turns.
pub(crate) fn resolve(store: &Store, id: &str) -> Result<PathBuf, ActionError> {
    let stored: String = store
        .with_connection(|db| {
            db.query_row("SELECT path FROM projects WHERE id=?1", [id], |row| {
                row.get(0)
            })
            .optional()
        })
        .map_err(|_| ActionError::Failed)?
        .ok_or(ActionError::Unavailable)?;
    directory(&stored)
        .filter(|actual| actual == Path::new(&stored))
        .ok_or(ActionError::Unavailable)
}

fn create(store: &Store, host: &Host, input: Create) -> Outcome {
    let canonical = directory(&input.path).ok_or(ActionError::InvalidPayload)?;
    let path = canonical.to_str().ok_or(ActionError::InvalidPayload)?;
    store.update_with_tx(host, "projects", |projects: &mut Vec<Project>, tx| {
        if let Some(project) = tx
            .query_row(
                "SELECT id,name FROM projects WHERE path=?1",
                [path],
                |row| {
                    Ok(Project {
                        id: row.get(0)?,
                        name: row.get(1)?,
                    })
                },
            )
            .optional()
            .map_err(|_| ActionError::Failed)?
        {
            return Ok(json!(project));
        }
        let name = input
            .name
            .as_deref()
            .or_else(|| canonical.file_name().and_then(|value| value.to_str()))
            .unwrap_or_default()
            .trim();
        if name.is_empty()
            || name.chars().count() > 120
            || name.contains(['/', '\\'])
            || name.chars().any(char::is_control)
        {
            return Err(ActionError::InvalidPayload);
        }
        let mut bytes = [0; 16];
        getrandom::fill(&mut bytes).map_err(|_| ActionError::Failed)?;
        let project = Project {
            id: hex::encode(bytes),
            name: name.into(),
        };
        tx.execute(
            "INSERT INTO projects(id,name,path) VALUES (?1,?2,?3)",
            params![project.id, project.name, path],
        )
        .map_err(|_| ActionError::Failed)?;
        // The trusted list also includes paths. Keep it within one reply.
        let size: i64 = tx
            .query_row(
                "SELECT 1+sum(length(CAST(json_object('id',id,'name',name,'path',path) AS BLOB))+1)
             FROM projects",
                [],
                |row| row.get(0),
            )
            .map_err(|_| ActionError::Failed)?;
        if size > 512 * 1024 {
            return Err(ActionError::InvalidPayload);
        }
        projects.insert(0, project);
        Ok(json!(projects[0]))
    })
}

pub fn install(host: &mut Host, store: Arc<Store>) -> Result<()> {
    store.with_connection(|db| {
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS projects (
            id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL UNIQUE
         )",
        )
    })?;
    let public: Vec<Project> = store.get("projects")?;
    host.publish("projects", json!(public))
        .map_err(|_| anyhow!("Invalid project data"))?;
    let owner = store.clone();
    host.register("projects", "create", move |host, payload| {
        let input = serde_json::from_value(payload).map_err(|_| ActionError::InvalidPayload)?;
        create(&owner, host, input)
    })?;
    host.register("projects", "list", move |_, payload| {
        if !payload.is_null() {
            return Err(ActionError::InvalidPayload);
        }
        store
            .with_connection(|db| {
                let mut query =
                    db.prepare("SELECT id,name,path FROM projects ORDER BY rowid DESC")?;
                let rows = query.query_map([], |row| {
                    Ok(json!({
                        "id":row.get::<_, String>(0)?,
                        "name":row.get::<_, String>(1)?,
                        "path":row.get::<_, String>(2)?,
                    }))
                })?;
                Ok(Value::Array(rows.collect::<rusqlite::Result<_>>()?))
            })
            .map_err(|_| ActionError::Failed)
    })?;
    Ok(())
}
