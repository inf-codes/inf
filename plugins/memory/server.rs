//! Only the change counter goes into the synchronized view. Contents and
//! history stay on this node and are fetched explicitly by trusted clients.
#[path = "catalog.rs"]
mod catalog;
#[cfg(test)]
#[path = "tests.rs"]
mod tests;
#[path = "validation.rs"]
mod validation;

use crate::{chats, plugins, projects, storage::Store};
use anyhow::{Result, anyhow};
use inf_codes_sync::{ActionError, Host, Outcome};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Clone, Copy, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Scope {
    Global,
    Project,
    #[default]
    All,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    #[default]
    Fact,
    Preference,
    Decision,
    Procedure,
    Episode,
    Reference,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    id: String,
    scope: Scope,
    project_id: Option<String>,
    name: String,
    summary: String,
    details: String,
    kind: Kind,
    tags: Vec<String>,
    importance: u8,
    pinned: bool,
    version: i64,
    source_chat_id: Option<String>,
    write_reason: String,
    created_at: i64,
    updated_at: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Add {
    scope: Scope,
    name: String,
    summary: String,
    details: String,
    reason: String,
    #[serde(default)]
    kind: Kind,
    #[serde(default)]
    tags: Vec<String>,
    importance: Option<u8>,
    #[serde(default)]
    pinned: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Change {
    id: String,
    expected_version: i64,
    reason: String,
    summary: Option<String>,
    details: Option<String>,
    kind: Option<Kind>,
    tags: Option<Vec<String>>,
    importance: Option<u8>,
    pinned: Option<bool>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Get {
    id: String,
    #[serde(default)]
    scope: Scope,
}

struct Context {
    project: Option<String>,
    chat: Option<String>,
}

impl Context {
    fn take(store: &Store, input: &mut Value) -> Result<Self, ActionError> {
        let map = input.as_object_mut().ok_or(ActionError::InvalidPayload)?;
        let chat: Option<String> = map.remove("chatId").map(parse).transpose()?;
        let project: Option<String> = map.remove("projectId").map(parse).transpose()?;
        let project = match (chat.as_deref(), project) {
            (Some(id), None) => chats::project_id(store, id)?,
            (None, id) => id,
            _ => return Err(ActionError::InvalidPayload),
        };
        Ok(Self { project, chat })
    }

    fn filter(&self, scope: Scope) -> Result<(bool, Option<&str>), ActionError> {
        match scope {
            Scope::Global => Ok((true, None)),
            Scope::Project if self.project.is_none() => Err(ActionError::InvalidPayload),
            _ => Ok((scope == Scope::All, self.project.as_deref())),
        }
    }
}

fn now() -> Result<i64, ActionError> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|time| time.as_millis() as i64)
        .map_err(|_| ActionError::Failed)
}

fn parse<T: DeserializeOwned>(input: Value) -> Result<T, ActionError> {
    serde_json::from_value(input).map_err(|_| ActionError::InvalidPayload)
}

fn failed(_: rusqlite::Error) -> ActionError {
    ActionError::Failed
}

fn find(
    db: &Connection,
    context: &Context,
    input: Get,
    by_name: bool,
) -> Result<Record, ActionError> {
    let (global, project) = context.filter(input.scope)?;
    let raw: String = db
        .query_row(
            "SELECT record FROM memories WHERE forgotten = 0 AND (id = ?1 OR (?2 AND name = ?1 COLLATE NOCASE))
         AND ((?3 AND project_id IS NULL) OR project_id = ?4)
         ORDER BY id = ?1 DESC, project_id IS NOT NULL DESC LIMIT 1",
            params![input.id, by_name, global, project],
            |row| row.get(0),
        )
        .optional()
        .map_err(failed)?
        .ok_or(ActionError::Unavailable)?;
    serde_json::from_str(&raw).map_err(|_| ActionError::Failed)
}

fn create(db: &Connection, context: Context, input: Add) -> Result<Record, ActionError> {
    if input.scope == Scope::All {
        return Err(ActionError::InvalidPayload);
    }
    let (_, project) = context.filter(input.scope)?;
    if let Some(id) = project
        && context.chat.is_none()
    {
        projects::require_listed(db, id)?;
    }
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes).map_err(|_| ActionError::Failed)?;
    let time = now()?;
    Ok(Record {
        id: format!("mem_{}", hex::encode(bytes)),
        scope: input.scope,
        project_id: project.map(str::to_owned),
        name: validation::slug(&input.name, 80)?,
        summary: validation::text(&input.summary, 400)?,
        details: validation::text(&input.details, 16_000)?,
        kind: input.kind,
        tags: validation::tags(&input.tags)?,
        importance: input.importance.unwrap_or(50),
        pinned: input.pinned,
        version: 1,
        source_chat_id: context.chat,
        write_reason: validation::text(&input.reason, 500)?,
        created_at: time,
        updated_at: time,
    })
}

fn change(
    db: &Connection,
    context: Context,
    input: Change,
    forget: bool,
) -> Result<Record, ActionError> {
    let changes = input.summary.is_some()
        || input.details.is_some()
        || input.kind.is_some()
        || input.tags.is_some()
        || input.importance.is_some()
        || input.pinned.is_some();
    if forget == changes || input.expected_version < 1 {
        return Err(ActionError::InvalidPayload);
    }
    let mut record = find(
        db,
        &context,
        Get {
            id: input.id,
            scope: Scope::All,
        },
        false,
    )?;
    if input.expected_version != record.version {
        return Err(ActionError::Busy);
    }
    if let Some(summary) = input.summary {
        record.summary = validation::text(&summary, 400)?;
    }
    if let Some(details) = input.details {
        record.details = validation::text(&details, 16_000)?;
    }
    if let Some(tags) = input.tags {
        record.tags = validation::tags(&tags)?;
    }
    record.kind = input.kind.unwrap_or(record.kind);
    record.importance = input.importance.unwrap_or(record.importance);
    record.pinned = input.pinned.unwrap_or(record.pinned);
    record.source_chat_id = context.chat;
    record.write_reason = validation::text(&input.reason, 500)?;
    record.updated_at = now()?;
    record.version += 1;
    Ok(record)
}

fn write(db: &Connection, context: Context, method: &str, input: Value) -> Outcome {
    let forget = method == "forget";
    let record = if method == "add" {
        create(db, context, parse(input)?)?
    } else {
        change(db, context, parse(input)?, forget)?
    };
    if record.importance > 100 {
        return Err(ActionError::InvalidPayload);
    }
    let raw = serde_json::to_string(&record).map_err(|_| ActionError::Failed)?;
    let count = if method == "add" {
        db.execute(
            "INSERT INTO memories(record) VALUES (?1) ON CONFLICT DO NOTHING",
            [&raw],
        )
    } else {
        db.execute(
            "UPDATE memories SET record = ?1, forgotten = ?2 WHERE id = ?3 AND forgotten = 0
             AND json_extract(record, '$.version') = ?4",
            params![raw, forget, record.id, record.version - 1],
        )
    }
    .map_err(failed)?;
    if count != 1 {
        return Err(ActionError::Busy);
    }
    db.execute(
        "INSERT INTO memory_history(memory_id, version, action, record) VALUES (?1, ?2, ?3, ?4)",
        params![
            record.id,
            record.version,
            if method == "add" { "create" } else { method },
            raw
        ],
    )
    .map_err(failed)?;
    if forget {
        Ok(json!({"id":record.id, "version":record.version}))
    } else {
        Ok(json!(record))
    }
}

fn read(db: &Connection, context: Context, method: &str, input: Value) -> Outcome {
    match method {
        "get" => {
            let record = find(db, &context, parse(input)?, true)?;
            db.execute(
                "UPDATE memories SET last_read = ?1 WHERE id = ?2",
                params![now()?, record.id],
            )
            .map_err(failed)?;
            Ok(json!(record))
        }
        "history" => catalog::history(db, &context, input),
        _ => catalog::page(db, &context, method, input),
    }
}

pub(crate) fn instructions(host: &Host, store: &Store, project: Option<&str>) -> Option<String> {
    store
        .with_connection(|db| {
            if plugins::enabled(host, "memory").is_err() {
                return Ok(None);
            }
            Ok(catalog::instructions(db, project).ok())
        })
        .ok()
        .flatten()
}

pub(crate) fn install(host: &mut Host, store: Arc<Store>) -> Result<()> {
    store.with_connection(|db| db.execute_batch(include_str!("schema.sql")))?;
    host.publish("memory", json!(store.get::<u64>("memory")?))
        .map_err(|_| anyhow!("Invalid memory revision"))?;
    for method in [
        "catalog", "list", "get", "search", "history", "add", "update", "forget",
    ] {
        let store = store.clone();
        host.register("memory", method, move |host, mut input| {
            plugins::enabled(host, "memory")?;
            if input.is_null() && matches!(method, "catalog" | "list") {
                input = json!({});
            }
            let context = Context::take(&store, &mut input)?;
            if matches!(method, "add" | "update" | "forget") {
                return store.update_with_tx(host, "memory", |revision: &mut u64, tx| {
                    plugins::enabled(host, "memory")?;
                    let reply = write(tx, context, method, input)?;
                    *revision += 1;
                    Ok(reply)
                });
            }
            store
                .with_connection(|db| {
                    Ok(plugins::enabled(host, "memory")
                        .and_then(|_| read(db, context, method, input)))
                })
                .map_err(failed)?
        })?;
    }
    Ok(())
}
