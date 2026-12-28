use crate::storage::Store;
use anyhow::{Result, anyhow};
use inf_codes_sync::{ActionError, Host, Outcome};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

#[path = "files.rs"]
mod files;
#[path = "worktrees.rs"]
mod git;
pub(crate) use git::Checkout;
#[path = "../worktrees/server.rs"]
pub(crate) mod worktrees;

#[cfg(test)]
#[path = "tests.rs"]
mod tests;

#[derive(Deserialize, Serialize)]
struct Project {
    id: String,
    name: String,
    #[serde(
        default,
        rename = "worktreeOf",
        skip_serializing_if = "Option::is_none"
    )]
    worktree_of: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Create {
    path: String,
    name: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Rename {
    id: String,
    name: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Target {
    id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ChatFolder {
    chat_id: String,
}

fn parse<T: DeserializeOwned>(payload: Value) -> Result<T, ActionError> {
    if !payload.is_object() {
        return Err(ActionError::InvalidPayload);
    }
    serde_json::from_value(payload).map_err(|_| ActionError::InvalidPayload)
}

fn project_name(raw: &str) -> Result<&str, ActionError> {
    let name = raw.trim();
    if name.is_empty()
        || name.chars().count() > 120
        || name.contains(['/', '\\'])
        || name.chars().any(char::is_control)
    {
        return Err(ActionError::InvalidPayload);
    }
    Ok(name)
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
    resolve_folder(store, id, false)
}

pub(crate) fn resolve_folder(
    store: &Store,
    id: &str,
    from_chat: bool,
) -> Result<PathBuf, ActionError> {
    let stored: String = store
        .with_connection(|db| {
            db.query_row(
                "SELECT path FROM projects WHERE id=?1 AND (listed OR ?2)",
                params![id, from_chat],
                |row| row.get(0),
            )
            .optional()
        })
        .map_err(|_| ActionError::Failed)?
        .ok_or(ActionError::Unavailable)?;
    directory(&stored)
        .filter(|actual| actual == Path::new(&stored))
        .ok_or(ActionError::Unavailable)
}

// Directory validation happens outside the write transaction. Recheck the
// registration while committing a new chat in case another client removed it.
pub(crate) fn require_listed(db: &Connection, id: &str) -> Result<(), ActionError> {
    db.query_row(
        "SELECT 1 FROM projects WHERE id=?1 AND listed",
        [id],
        |_| Ok(()),
    )
    .optional()
    .map_err(|_| ActionError::Failed)?
    .ok_or(ActionError::Unavailable)
}

pub(crate) fn forget_unlisted(db: &Connection, id: &str) -> Result<(), ActionError> {
    db.execute("DELETE FROM projects WHERE id=?1 AND NOT listed", [id])
        .map_err(|_| ActionError::Failed)?;
    Ok(())
}

// The trusted list also includes paths. Keep it within one reply, including
// when a rename expands a name near the limit.
fn check_list_size(db: &Connection) -> Result<(), ActionError> {
    let size: i64 = db
        .query_row(
            "SELECT 1+sum(length(CAST(json_object('id',id,'name',name,'path',path) AS BLOB))+1)
             FROM projects WHERE listed",
            [],
            |row| row.get(0),
        )
        .map_err(|_| ActionError::Failed)?;
    if size > 512 * 1024 {
        return Err(ActionError::InvalidPayload);
    }
    Ok(())
}

fn create(store: &Store, host: &Host, input: Create, origin: Option<&str>) -> Outcome {
    let canonical = directory(&input.path).ok_or(ActionError::InvalidPayload)?;
    let path = canonical.to_str().ok_or(ActionError::InvalidPayload)?;
    store.update_with_tx(host, "projects", |projects: &mut Vec<Project>, tx| {
        let existing = tx
            .query_row(
                "SELECT id,name,listed FROM projects WHERE path=?1",
                [path],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, bool>(2)?,
                    ))
                },
            )
            .optional()
            .map_err(|_| ActionError::Failed)?;
        let mut requested = input.name;
        let mut worktree_of = None;
        let id = match existing {
            Some((id, name, true)) => return Ok(json!({"id":id,"name":name})),
            Some((id, saved, false)) => {
                if origin.is_some() {
                    requested = Some(saved);
                }
                // Keep chat bindings, but give the re-added folder a fresh
                // rowid so list and snapshot are both newest-first.
                forget_unlisted(tx, &id)?;
                id
            }
            None => {
                if let Some(parent) = origin {
                    let source = projects
                        .iter()
                        .find(|row| row.id == parent)
                        .ok_or(ActionError::Unavailable)?;
                    let root = source
                        .worktree_of
                        .as_ref()
                        .and_then(|id| projects.iter().find(|row| row.id == *id))
                        .unwrap_or(source);
                    worktree_of = Some(root.id.clone());
                    let suffix = requested.as_deref().ok_or(ActionError::InvalidPayload)?;
                    let skip = suffix.chars().count().saturating_sub(48);
                    let suffix = suffix.chars().skip(skip).collect::<String>();
                    let stem = root
                        .name
                        .chars()
                        .take(117 - suffix.chars().count())
                        .collect::<String>();
                    requested = Some(format!("{stem} · {suffix}"));
                }
                let mut bytes = [0; 16];
                getrandom::fill(&mut bytes).map_err(|_| ActionError::Failed)?;
                hex::encode(bytes)
            }
        };
        let name = project_name(
            requested
                .as_deref()
                .or_else(|| canonical.file_name().and_then(|value| value.to_str()))
                .unwrap_or_default(),
        )?;
        tx.execute(
            "INSERT INTO projects(id,name,path) VALUES (?1,?2,?3)",
            params![id, name, path],
        )
        .map_err(|_| ActionError::Failed)?;
        check_list_size(tx)?;
        projects.insert(
            0,
            Project {
                id,
                name: name.into(),
                worktree_of,
            },
        );
        Ok(json!(projects[0]))
    })
}

fn rename(store: &Store, host: &Host, input: Rename) -> Outcome {
    let name = project_name(&input.name)?;
    store.update_with_tx(host, "projects", |projects: &mut Vec<Project>, tx| {
        let project = projects
            .iter_mut()
            .find(|p| p.id == input.id)
            .ok_or(ActionError::Unavailable)?;
        if project.name != name {
            let changed = tx
                .execute(
                    "UPDATE projects SET name=?2 WHERE id=?1 AND listed",
                    params![project.id, name],
                )
                .map_err(|_| ActionError::Failed)?;
            if changed != 1 {
                return Err(ActionError::Unavailable);
            }
            check_list_size(tx)?;
            project.name = name.into();
        }
        // An explicitly saved label always wins over a generated caption.
        project.worktree_of = None;
        Ok(json!(project))
    })
}

fn delete(store: &Store, host: &Host, input: Target) -> Outcome {
    store.update_with_tx(host, "projects", |projects: &mut Vec<Project>, tx| {
        let index = projects
            .iter()
            .position(|p| p.id == input.id)
            .ok_or(ActionError::Unavailable)?;
        // Never redirect an existing agent session into the default workspace.
        let sql = if crate::chats::uses_project(tx, &input.id)? {
            "UPDATE projects SET listed=0 WHERE id=?1 AND listed"
        } else {
            "DELETE FROM projects WHERE id=?1 AND listed"
        };
        if tx
            .execute(sql, [input.id])
            .map_err(|_| ActionError::Failed)?
            != 1
        {
            return Err(ActionError::Unavailable);
        }
        projects.remove(index);
        Ok(json!(true))
    })
}

pub fn install(host: &mut Host, store: Arc<Store>) -> Result<()> {
    store.with_connection(|db| {
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS projects (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL UNIQUE,
                listed INTEGER NOT NULL DEFAULT 1
             )",
        )?;
        if !db.column_exists(None, "projects", "listed")? {
            db.execute_batch("ALTER TABLE projects ADD COLUMN listed INTEGER NOT NULL DEFAULT 1")?;
        }
        Ok(())
    })?;
    let public: Vec<Project> = store.get("projects")?;
    host.publish("projects", json!(public))
        .map_err(|_| anyhow!("Invalid project data"))?;
    worktrees::install(host, store.clone())?;
    let owner = store.clone();
    host.register("projects", "create", move |host, payload| {
        create(&owner, host, parse(payload)?, None)
    })?;
    let owner = store.clone();
    host.register("projects", "rename", move |host, payload| {
        rename(&owner, host, parse(payload)?)
    })?;
    let owner = store.clone();
    host.register("projects", "delete", move |host, payload| {
        delete(&owner, host, parse(payload)?)
    })?;
    let owner = store.clone();
    host.register_query("projects", "search", move |_, payload| {
        files::search(&owner, parse(payload)?)
    })?;
    let owner = store.clone();
    host.register_query("projects", "file", move |_, payload| {
        files::file(&owner, parse(payload)?)
    })?;
    host.register("projects", "list", move |_, payload| {
        let bound = if payload.is_null() {
            None
        } else {
            let input: ChatFolder = parse(payload)?;
            let Some(id) = crate::chats::project_id(&store, &input.chat_id)? else {
                return Ok(json!([]));
            };
            Some(id)
        };
        store
            .with_connection(|db| {
                let mut query = db.prepare(
                    "SELECT id,name,path FROM projects WHERE (?1 IS NULL AND listed) OR id=?1
                     ORDER BY rowid DESC",
                )?;
                let rows = query.query_map([bound], |row| {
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
