//! Node-local schedules. Only a change counter is replicated. Prompts and run
//! history stay on the owner and are read explicitly by the built-in UI.
#[path = "agent.rs"]
pub(crate) mod agent;
#[path = "schedule.rs"]
mod schedule;
#[path = "scheduler.rs"]
mod scheduler;
#[cfg(test)]
#[path = "tests.rs"]
mod tests;

use crate::{chats, plugins, storage::Store};
use anyhow::{Result, anyhow};
use inf_codes_sync::{ActionError, Host, Outcome};
use rusqlite::{Connection, OptionalExtension, params};
use schedule::Schedule;
pub(crate) use scheduler::{Scheduler, Ticket};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

const ID: &str = "automations";
const LIMIT: i64 = 24;
const MAX_PLAN: usize = 12 * 1024;
type Installation = (u64, String);

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

fn new_id() -> Result<String, ActionError> {
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes).map_err(|_| ActionError::Failed)?;
    Ok(hex::encode(bytes))
}

fn parse<T: DeserializeOwned>(input: Value) -> Result<T, ActionError> {
    serde_json::from_value(input).map_err(|_| ActionError::InvalidPayload)
}

fn failed(_: rusqlite::Error) -> ActionError {
    ActionError::Failed
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Target {
    Source,
    New,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Plan {
    title: String,
    timezone: String,
    schedule: Schedule,
    target: Target,
    steps: Vec<String>,
}

impl Plan {
    fn validate(&self) -> Result<(), ActionError> {
        if self.title.trim().is_empty()
            || self.title.chars().count() > 80
            || self.title.chars().any(char::is_control)
            || !(1..=8).contains(&self.steps.len())
            || self.steps.iter().any(|text| {
                text.trim().is_empty()
                    || !chats::prompt_fits(text, false)
                    || text
                        .chars()
                        .any(|c| c.is_control() && !matches!(c, '\n' | '\t' | '\r'))
            })
            || json!(self).to_string().len() > MAX_PLAN
        {
            return Err(ActionError::InvalidPayload);
        }
        Ok(())
    }

    fn next(&self, now: i64) -> Result<i64, ActionError> {
        self.schedule
            .next(&self.timezone, now)
            .map_err(|_| ActionError::InvalidPayload)
    }
}

// Read this allowlist from the owner's journal. In particular, never persist
// a previous turn's grant, attachments, skill selections or native session ID.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Agent {
    pub provider: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub service_tier: Option<String>,
    pub prompt_mode: Option<String>,
    pub session_options: Option<Value>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Run {
    id: String,
    chat_id: String,
    scheduled_at: i64,
    started_at: i64,
    finished_at: Option<i64>,
    step: usize,
    total: usize,
    timezone: String,
    // Keep an immutable copy for the run inspector. A later edit must not
    // relabel an old failure, and list responses should stay compact.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    instructions: Vec<String>,
    status: String,
    error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    previous: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Task {
    id: String,
    version: i64,
    installation: Installation,
    source: String,
    project_id: Option<String>,
    agent: Agent,
    plan: Plan,
    next_at: Option<i64>,
    paused: bool,
    notice: Option<String>,
    active: Option<Run>,
    recent: Vec<Run>,
}

fn read_task(db: &Connection, id: &str) -> Result<Task, ActionError> {
    let value = db
        .query_row("SELECT body FROM automation_jobs WHERE id=?1", [id], |r| {
            r.get::<_, String>(0)
        })
        .optional()
        .map_err(failed)?
        .ok_or(ActionError::Unavailable)?;
    serde_json::from_str(&value).map_err(|_| ActionError::Failed)
}

fn project(db: &Connection, chat: &str) -> Result<Option<String>, ActionError> {
    db.query_row(
        "SELECT json_extract(c.value,'$.projectId') FROM state s, json_each(s.value) AS c
         WHERE s.plugin='chats' AND json_extract(c.value,'$.id')=?1
         AND COALESCE(json_extract(c.value,'$.archived'),0)=0",
        [chat],
        |r| r.get(0),
    )
    .optional()
    .map_err(failed)?
    .ok_or(ActionError::Unavailable)
}

fn source(db: &Connection, chat: &str, turn: &str) -> Result<Agent, ActionError> {
    let state: String = db
        .query_row(
            "SELECT state FROM provider_turns WHERE chat_id=?1 AND turn_id=?2
         AND active=0 AND json_extract(state,'$.status')='completed'",
            params![chat, turn],
            |r| r.get(0),
        )
        .optional()
        .map_err(failed)?
        .ok_or(ActionError::Unavailable)?;
    serde_json::from_str(&state).map_err(|_| ActionError::Failed)
}

impl Task {
    fn write(&mut self, db: &Connection, turn: Option<&str>) -> Outcome {
        self.version += 1;
        db.execute(
            "INSERT INTO automation_jobs(id,body,turn_id) VALUES (?1,?2,?3)
             ON CONFLICT(id) DO UPDATE SET body=excluded.body, turn_id=excluded.turn_id",
            params![self.id, json!(self).to_string(), turn],
        )
        .map_err(failed)?;
        Ok(json!({"id": self.id, "version": self.version, "nextAt": self.next_at}))
    }
}

fn update(store: &Store, host: &Host, change: impl FnOnce(&Connection) -> Outcome) -> Outcome {
    store.update_with_tx(host, ID, |revision: &mut u64, tx| {
        let result = change(tx)?;
        *revision += 1;
        Ok(result)
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Create {
    source: String,
    turn_id: String,
    request_id: Option<String>,
    #[serde(default)]
    proposal: bool,
    plan: Plan,
}

fn create(store: &Store, host: &Host, input: Value, at: i64) -> Outcome {
    let digest = Sha256::digest(input.to_string().as_bytes());
    let req: Create = parse(input)?;
    req.plan.validate()?;
    let key = match (req.proposal, req.request_id) {
        (true, None) => format!("proposal:{}", req.turn_id),
        (false, Some(id))
            if (16..=80).contains(&id.len())
                && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-') =>
        {
            format!("manual:{id}")
        }
        _ => return Err(ActionError::InvalidPayload),
    };
    update(store, host, |db| {
        let installation = plugins::enabled(host, ID)?;
        let prior = db
            .query_row(
                "SELECT task_id,digest FROM automation_receipts WHERE request_id=?1",
                [&key],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?)),
            )
            .optional()
            .map_err(failed)?;
        if let Some((id, previous)) = prior {
            if previous != digest.as_slice() {
                return Err(ActionError::Busy);
            }
            // Tombstones deliberately outlive deletion and edits.
            let task = read_task(db, &id)?;
            return Ok(json!({"id":id, "version":task.version, "nextAt":task.next_at}));
        }
        if req.proposal {
            agent::proposal(db, &req.source, &req.turn_id, &installation)?;
        }
        let count = db
            .query_row("SELECT COUNT(*) FROM automation_jobs", [], |r| {
                r.get::<_, i64>(0)
            })
            .map_err(failed)?;
        if count >= LIMIT {
            return Err(ActionError::Busy);
        }
        let project_id = project(db, &req.source)?;
        if let Some(id) = &project_id {
            crate::projects::require_listed(db, id)?;
        }
        let agent = source(db, &req.source, &req.turn_id)?;
        let mut task = Task {
            id: new_id()?,
            version: 0,
            installation,
            source: req.source,
            project_id,
            agent,
            next_at: Some(req.plan.next(at)?),
            plan: req.plan,
            paused: false,
            notice: None,
            active: None,
            recent: Vec::new(),
        };
        db.execute(
            "INSERT INTO automation_receipts(request_id,task_id,digest) VALUES (?1,?2,?3)",
            params![key, task.id, digest.as_slice()],
        )
        .map_err(failed)?;
        task.write(db, None)
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    id: String,
    version: i64,
    plan: Option<Plan>,
}

fn change(store: &Store, host: &Host, method: &str, req: Change, at: i64) -> Outcome {
    update(store, host, |db| {
        let installation = plugins::enabled(host, ID)?;
        let mut task = read_task(db, &req.id)?;
        if task.version != req.version || (task.active.is_some() && method != "pause") {
            return Err(ActionError::Busy);
        }
        if matches!(method, "edit" | "restart") != req.plan.is_some() {
            return Err(ActionError::InvalidPayload);
        }
        let ended_once = !task.plan.schedule.recurring() && task.next_at.is_none();
        let mut turn: Option<String> = None;
        match method {
            "delete" => {
                db.execute("DELETE FROM automation_jobs WHERE id=?1", [req.id])
                    .map_err(failed)?;
                return Ok(json!(true));
            }
            "pause" if !task.paused && (task.next_at.is_some() || task.active.is_some()) => {
                task.paused = true;
                if let Some(run) = &mut task.active {
                    run.error = Some("cancelled".into());
                    turn = db
                        .query_row(
                            "SELECT turn_id FROM automation_jobs WHERE id=?1",
                            [&req.id],
                            |r| r.get(0),
                        )
                        .map_err(failed)?;
                }
            }
            "resume" if task.paused && !ended_once => {
                if task.plan.schedule.recurring() {
                    task.next_at = Some(task.plan.next(at)?);
                } else if task.next_at.is_none_or(|next| next <= at) {
                    return Err(ActionError::InvalidPayload);
                }
                task.paused = false;
                task.notice = None;
                task.installation = installation;
            }
            // Starting over can repeat side effects. It requires an explicit
            // review of the entire plan and a new future time.
            "edit" | "restart" if (method == "restart") == ended_once => {
                let plan = req.plan.ok_or(ActionError::InvalidPayload)?;
                plan.validate()?;
                task.next_at = Some(plan.next(at)?);
                if ended_once {
                    task.paused = false;
                }
                task.plan = plan;
                task.notice = None;
                task.installation = installation;
            }
            _ => return Err(ActionError::InvalidPayload),
        }
        task.write(db, turn.as_deref())
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Preview {
    schedule: Schedule,
    timezone: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Proposal {
    source: String,
    turn_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RunTarget {
    id: String,
    run_id: String,
}

fn history(task: Task, id: &str) -> Outcome {
    let run = task
        .active
        .into_iter()
        .chain(task.recent)
        .find(|run| run.id == id)
        .ok_or(ActionError::Unavailable)?;
    let steps = run
        .instructions
        .iter()
        .enumerate()
        .map(|(index, text)| {
            let status = match index.cmp(&run.step) {
                std::cmp::Ordering::Less => "completed",
                std::cmp::Ordering::Equal => run.status.as_str(),
                std::cmp::Ordering::Greater => "not_started",
            };
            json!({"text":text, "status":status})
        })
        .collect::<Vec<_>>();
    Ok(json!(steps))
}

pub(crate) fn install(host: &mut Host, store: Arc<Store>) -> Result<()> {
    store.with_connection(|db| db.execute_batch(include_str!("schema.sql")))?;
    host.publish(ID, json!(store.get::<u64>(ID)?))
        .map_err(|_| anyhow!("Invalid automation revision"))?;
    for method in ["list", "history", "proposal", "preview"] {
        let store = store.clone();
        host.register_query(ID, method, move |host, payload| {
            let installation = plugins::enabled(host, ID)?;
            let result = match method {
                "preview" => {
                    let req: Preview = parse(payload)?;
                    let at = now();
                    match req.schedule.next(&req.timezone, at) {
                        Ok(next) => json!({"now":at, "nextAt":next}),
                        Err(error) => json!({"error":error}),
                    }
                }
                "proposal" => {
                    let req: Proposal = parse(payload)?;
                    store
                        .with_connection(|db| {
                            Ok(agent::proposal(
                                db,
                                &req.source,
                                &req.turn_id,
                                &installation,
                            ))
                        })
                        .map_err(failed)??
                }
                "history" => {
                    let req: RunTarget = parse(payload)?;
                    let task = store
                        .with_connection(|db| Ok(read_task(db, &req.id)))
                        .map_err(failed)??;
                    history(task, &req.run_id)?
                }
                "list" if payload.is_null() => {
                    let rows = store
                        .with_connection(|db| {
                            db.prepare("SELECT body FROM automation_jobs ORDER BY rowid DESC")?
                                .query_map([], |r| r.get::<_, String>(0))?
                                .collect::<rusqlite::Result<Vec<_>>>()
                        })
                        .map_err(failed)?;
                    let mut tasks: Vec<Task> = rows
                        .iter()
                        .map(|s| serde_json::from_str(s))
                        .collect::<Result<_, _>>()
                        .map_err(|_| ActionError::Failed)?;
                    for task in &mut tasks {
                        for run in task.active.iter_mut().chain(&mut task.recent) {
                            run.instructions.clear();
                        }
                    }
                    json!(tasks)
                }
                _ => return Err(ActionError::InvalidPayload),
            };
            if plugins::enabled(host, ID)? != installation {
                return Err(ActionError::Unavailable);
            }
            Ok(result)
        })?;
    }
    for method in ["create", "edit", "restart", "pause", "resume", "delete"] {
        let store = store.clone();
        host.register(ID, method, move |host, payload| {
            plugins::enabled(host, ID)?;
            if method == "create" {
                create(&store, host, payload, now())
            } else {
                change(&store, host, method, parse(payload)?, now())
            }
        })?;
    }
    Ok(())
}
