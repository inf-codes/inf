use super::{Context, Scope, failed, parse, validation};
use inf_codes_sync::{ActionError, Outcome};
use rusqlite::{Connection, params};
use serde::Deserialize;
use serde_json::{Value, json};

// Include room for the CLI invocation supplied by the provider engine.
const MAX_CATALOG: usize = 3900 - 150;

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct Page {
    #[serde(default)]
    scope: Scope,
    query: Option<String>,
    limit: Option<u32>,
    #[serde(default)]
    offset: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct History {
    id: String,
    limit: Option<u32>,
    #[serde(default)]
    offset: u32,
}

fn limit(input: Option<u32>) -> Result<u32, ActionError> {
    match input.unwrap_or(20) {
        size @ 1..=100 => Ok(size),
        _ => Err(ActionError::InvalidPayload),
    }
}

fn decode(raw: String) -> Result<Value, ActionError> {
    serde_json::from_str(&raw).map_err(|_| ActionError::Failed)
}

pub(super) fn page(db: &Connection, context: &Context, method: &str, input: Value) -> Outcome {
    let args: Page = parse(input)?;
    if (method == "search" && args.query.is_none()) || (method == "catalog" && args.query.is_some())
    {
        return Err(ActionError::InvalidPayload);
    }
    let (global, project) = context.filter(args.scope)?;
    // The settings page can review all projects, including folders no longer
    // listed. A chat and the agent CLI always stay in their own scope.
    let all_projects = method == "list"
        && args.scope == Scope::All
        && context.chat.is_none()
        && context.project.is_none();
    summaries(db, global, project, all_projects, args)
}

fn summaries(
    db: &Connection,
    global: bool,
    project: Option<&str>,
    all_projects: bool,
    args: Page,
) -> Outcome {
    let size = limit(args.limit)?;
    let search = args.query.as_deref().map(validation::search).transpose()?;
    let (source, order) = if search.is_some() {
        (
            "JOIN memory_fts ON m.rowid = memory_fts.rowid WHERE memory_fts MATCH ?4",
            "rank,",
        )
    } else {
        ("WHERE ?4 IS NULL", "")
    };
    let filter = format!(
        "FROM memories m {source} AND m.forgotten = 0 AND
         (?3 OR (?1 AND m.project_id IS NULL) OR m.project_id = ?2)"
    );
    let total: i64 = db
        .query_row(
            &format!("SELECT count(*) {filter}"),
            params![global, project, all_projects, search],
            |row| row.get(0),
        )
        .map_err(failed)?;
    let mut statement = db
        .prepare(&format!(
        "SELECT json_remove(m.record, '$.details', '$.sourceChatId', '$.writeReason', '$.createdAt')
         {filter} ORDER BY {order} m.pinned DESC, m.project_id IS NOT NULL DESC,
         m.importance DESC, m.last_read DESC, m.updated DESC, m.name, m.id LIMIT ?5 OFFSET ?6"
    ))
        .map_err(failed)?;
    let mut rows = statement
        .query(params![
            global,
            project,
            all_projects,
            search,
            size,
            args.offset
        ])
        .map_err(failed)?;
    let mut records = Vec::new();
    while let Some(row) = rows.next().map_err(failed)? {
        records.push(decode(row.get(0).map_err(failed)?)?);
    }
    Ok(json!({"memories":records, "total":total}))
}

pub(super) fn history(db: &Connection, context: &Context, input: Value) -> Outcome {
    let args: History = parse(input)?;
    let size = limit(args.limit)?;
    let total: i64 = db
        .query_row(
            "SELECT count(*) FROM memory_history h JOIN memories m ON m.id = h.memory_id
         WHERE m.id = ?1 AND (m.project_id IS NULL OR m.project_id = ?2)",
            params![args.id, context.project],
            |row| row.get(0),
        )
        .map_err(failed)?;
    if total == 0 {
        return Err(ActionError::Unavailable);
    }
    let mut statement = db
        .prepare(
            "SELECT action, record FROM memory_history WHERE memory_id = ?1
         ORDER BY version DESC LIMIT ?2 OFFSET ?3",
        )
        .map_err(failed)?;
    let mut rows = statement
        .query(params![args.id, size, args.offset])
        .map_err(failed)?;
    let mut history = Vec::new();
    let mut bytes = 0;
    while let Some(row) = rows.next().map_err(failed)? {
        let raw: String = row.get(1).map_err(failed)?;
        bytes += raw.len();
        if bytes > 500 * 1024 {
            break;
        }
        let action: String = row.get(0).map_err(failed)?;
        history.push(json!({"action":action,"memory":decode(raw)?}));
    }
    Ok(json!({"history":history, "total":total}))
}

pub(super) fn instructions(db: &Connection, project: Option<&str>) -> Result<String, ActionError> {
    let page = summaries(
        db,
        true,
        project,
        false,
        Page {
            limit: Some(100),
            ..Page::default()
        },
    )?;
    let total = page["total"].as_u64().ok_or(ActionError::Failed)?;
    let mut text = include_str!("instructions.md").trim().to_owned();
    let mut shown = 0;
    for row in page["memories"].as_array().ok_or(ActionError::Failed)? {
        let value = |key: &str| row[key].as_str().unwrap_or_default();
        let tags = row["tags"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .take(3)
            .collect::<Vec<_>>()
            .join(",");
        let pin = if row["pinned"] == true { " pinned" } else { "" };
        let summary = value("summary")
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        let line = format!(
            "\n- {} [{}/{}{} {}] {} v{} {}",
            value("id"),
            value("scope"),
            value("kind"),
            pin,
            tags,
            value("name"),
            row["version"],
            json!(summary)
        );
        if text.encode_utf16().count() + line.encode_utf16().count() + 80 > MAX_CATALOG {
            break;
        }
        text.push_str(&line);
        shown += 1;
    }
    if shown < total {
        text.push_str(&format!(
            "\nShowing {shown} of {total}. Use memory catalog --offset {shown} for more."
        ));
    }
    Ok(text)
}
