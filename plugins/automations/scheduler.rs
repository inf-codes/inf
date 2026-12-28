use super::{
    ID, Installation, Run, Store, Target, Task, failed, new_id, now, project, read_task, update,
};
use crate::{plugins, providers};
use inf_codes_sync::{ActionError, Host, Outcome};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};

/// Constructed only by the owning scheduler. A new chat, its prompt, the
/// provider receipt and this ticket's turn ID commit in the same transaction.
#[derive(Clone)]
pub(crate) struct Ticket {
    id: String,
    version: i64,
    installation: Installation,
    source: String,
    pub project: Option<String>,
    pub create: Option<String>,
    pub previous: Option<String>,
}

impl Ticket {
    fn check(&self, db: &Connection, host: &Host) -> Result<(), ActionError> {
        if plugins::enabled(host, ID)? != self.installation
            || project(db, &self.source)? != self.project
        {
            return Err(ActionError::Unavailable);
        }
        if let Some(id) = &self.project {
            crate::projects::require_listed(db, id)?;
        }
        Ok(())
    }

    pub(crate) fn bind(
        &self,
        db: &Connection,
        host: &Host,
        turn_id: &str,
    ) -> Result<(), ActionError> {
        self.check(db, host)?;
        let changed = db
            .execute(
                "UPDATE automation_jobs SET turn_id=?1
             WHERE id=?2 AND json_extract(body,'$.version')=?3 AND turn_id IS NULL",
                params![turn_id, self.id, self.version],
            )
            .map_err(failed)?;
        if changed != 1 {
            return Err(ActionError::Unavailable);
        }
        Ok(())
    }

    // A concurrency slot may only become available after a pause or disable.
    pub(crate) fn authorized(&self, store: &Store, host: &Host, turn_id: &str) -> bool {
        store
            .with_connection(|db| {
                if self.check(db, host).is_err() {
                    return Ok(false);
                }
                db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM automation_jobs WHERE id=?1
                 AND json_extract(body,'$.version')=?2 AND turn_id=?3)",
                    params![self.id, self.version, turn_id],
                    |r| r.get(0),
                )
            })
            .unwrap_or(false)
    }
}

struct Receipt {
    turn: String,
    active: bool,
    status: String,
    error: Option<String>,
}

fn receipt(db: &Connection, id: &str) -> rusqlite::Result<Option<Receipt>> {
    db.query_row(
        "SELECT a.turn_id, COALESCE(t.active,0), COALESCE(json_extract(t.state,'$.status'),'missing'),
         json_extract(t.state,'$.error') FROM automation_jobs a
         LEFT JOIN provider_turns t ON t.turn_id=a.turn_id
         WHERE a.id=?1 AND a.turn_id IS NOT NULL",
        [id], |r| Ok(Receipt { turn: r.get(0)?, active: r.get(1)?, status: r.get(2)?, error: r.get(3)? }),
    ).optional()
}

impl Task {
    fn claim(&mut self, at: i64) -> Result<(), ActionError> {
        let chat_id = match self.plan.target {
            Target::Source => self.source.clone(),
            Target::New => new_id()?,
        };
        self.active = Some(Run {
            id: new_id()?,
            chat_id,
            scheduled_at: self.next_at.take().ok_or(ActionError::Unavailable)?,
            started_at: at,
            finished_at: None,
            step: 0,
            total: self.plan.steps.len(),
            timezone: self.plan.timezone.clone(),
            instructions: self.plan.steps.clone(),
            status: "running".into(),
            error: None,
            previous: None,
        });
        self.notice = None;
        Ok(())
    }

    fn finish(&mut self, at: i64, error: Option<&str>) {
        let mut run = self.active.take().expect("active run");
        run.finished_at = Some(at);
        run.previous = None;
        run.status = match error {
            None => "completed",
            Some("disabled" | "cancelled") => "cancelled",
            Some(_) => "failed",
        }
        .into();
        run.error = error.map(Into::into);
        // Fail closed on ambiguous delivery, missing targets and unmet grants.
        if error.is_some_and(|e| e != "disabled") {
            self.paused = true;
        }
        if self.plan.schedule.recurring() && !self.paused {
            self.next_at = self.plan.next(at.max(run.scheduled_at)).ok();
            self.paused = self.next_at.is_none();
        }
        self.recent.insert(0, run);
        self.recent.truncate(5);
    }

    fn reenable(&mut self, installation: Installation, at: i64) {
        self.installation = installation;
        if !self.paused && self.next_at.is_some_and(|t| t <= at) {
            self.notice = Some("skipped".into());
            self.next_at = if self.plan.schedule.recurring() {
                self.plan.next(at).ok()
            } else {
                None
            };
            self.paused = self.next_at.is_none();
        }
    }

    fn submit(&self, runtime: &Arc<providers::Runtime>, host: &Host) -> Outcome {
        let run = self.active.as_ref().expect("claimed run");
        let ticket = Ticket {
            id: self.id.clone(),
            version: self.version,
            installation: self.installation.clone(),
            source: self.source.clone(),
            project: self.project_id.clone(),
            create: (self.plan.target == Target::New && run.step == 0)
                .then(|| self.plan.title.clone()),
            previous: run.previous.clone(),
        };
        let request_id = format!("automation:{}:{}", run.id, run.step);
        runtime.scheduled(
            host,
            ticket,
            &self.agent,
            &run.chat_id,
            &request_id,
            &self.plan.steps[run.step],
        )
    }
}

pub(crate) struct Scheduler {
    store: Arc<Store>,
    runtime: Arc<providers::Runtime>,
    gate: Mutex<()>,
}

impl Scheduler {
    pub(crate) fn new(store: Arc<Store>, runtime: Arc<providers::Runtime>) -> Self {
        Self {
            store,
            runtime,
            gate: Mutex::new(()),
        }
    }

    pub(crate) async fn run(&self, host: &Host) {
        let mut view = host.subscribe();
        loop {
            let (revision, catalog) = {
                let snapshot = view.borrow_and_update();
                (
                    snapshot.plugins[ID].clone(),
                    snapshot.plugins["plugins"][ID].clone(),
                )
            };
            let wait = self
                .tick(host, now())
                .unwrap_or(Some(Duration::from_secs(2)));
            tokio::select! {
                _ = tokio::time::sleep(wait.unwrap_or_default()), if wait.is_some() => {}
                result = view.wait_for(|v| v.plugins[ID] != revision || v.plugins["plugins"][ID] != catalog) => {
                    if result.is_err() { return; }
                }
            }
        }
    }

    // The node's Store already holds the exclusive process lease. Serialize
    // service loops too, and use version checks against concurrent UI writes.
    pub(super) fn tick(&self, host: &Host, at: i64) -> Result<Option<Duration>, ActionError> {
        let _guard = self.gate.lock().expect("automation scheduler");
        let enabled = plugins::enabled(host, ID)
            .ok()
            .map(|value| json!(value).to_string());
        let rows = self
            .store
            .with_connection(|db| {
                db.prepare(
                    "SELECT id, json_extract(body,'$.active') IS NOT NULL,
                 json_extract(body,'$.installation'), json_extract(body,'$.nextAt'),
                 json_extract(body,'$.paused') FROM automation_jobs ORDER BY rowid",
                )?
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, bool>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, Option<i64>>(3)?,
                        r.get::<_, bool>(4)?,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()
            })
            .map_err(failed)?;
        // Disabled, empty and paused queues sleep until an owner action or
        // catalog update. Wake periodically only for live clock adjustments.
        let mut wait: Option<i64> = None;
        for (id, active, installation, next, paused) in rows {
            if !active {
                let Some(epoch) = &enabled else { continue };
                if &installation == epoch {
                    let Some(due) = next.filter(|_| !paused) else {
                        continue;
                    };
                    if due > at {
                        wait = Some(wait.unwrap_or(30_000).min(due - at));
                        continue;
                    }
                }
            }
            // Never hold the store lock across provider dispatch or cancellation.
            if let Err(error) = self.advance(host, &id, at)
                && !matches!(error, ActionError::Busy | ActionError::Unavailable)
            {
                return Err(error);
            }
            wait = Some(wait.unwrap_or(1_000).min(1_000));
        }
        Ok(wait.map(|ms| Duration::from_millis(ms as u64)))
    }

    fn persist(&self, host: &Host, task: &mut Task) -> Outcome {
        update(&self.store, host, |db| {
            if task.version != read_task(db, &task.id)?.version {
                return Err(ActionError::Busy);
            }
            task.write(db, None)
        })
    }

    fn advance(&self, host: &Host, id: &str, at: i64) -> Outcome {
        let (task, receipt) = self
            .store
            .with_connection(|db| Ok((read_task(db, id), receipt(db, id)?)))
            .map_err(failed)?;
        let mut task = task?;
        let epoch = plugins::enabled(host, ID).ok();
        let stale = epoch.as_ref() != Some(&task.installation);
        if task.active.is_none() {
            if stale {
                let Some(epoch) = epoch else {
                    return Ok(Value::Null);
                };
                task.reenable(epoch, at);
                return self.persist(host, &mut task);
            }
            if task.paused || task.next_at.is_none_or(|next| next > at) {
                return Ok(Value::Null);
            }
            task.claim(at)?;
            self.persist(host, &mut task)?;
        }
        let run = task.active.as_mut().expect("claimed run");
        if let Some(receipt) = receipt.as_ref().filter(|r| r.active) {
            if stale || task.paused {
                self.runtime
                    .cancel_scheduled(host, &run.chat_id, &receipt.turn);
            }
            return Ok(Value::Null);
        }
        if stale || task.paused {
            // A completed step can have side effects even if the user stopped
            // the pipeline before the scheduler observed its receipt.
            let completed = receipt.as_ref().is_some_and(|r| r.status == "completed");
            let reason = if completed && run.step + 1 == run.total {
                None
            } else {
                if completed {
                    run.step += 1;
                }
                Some(if stale { "disabled" } else { "cancelled" })
            };
            task.finish(at, reason);
            return self.persist(host, &mut task);
        }
        if let Some(receipt) = receipt {
            if receipt.status == "completed" && run.step + 1 < task.plan.steps.len() {
                run.step += 1;
                run.previous = Some(receipt.turn);
                self.persist(host, &mut task)?;
            } else {
                let reason = match receipt.status.as_str() {
                    "completed" => None,
                    "interrupted" | "missing" => Some("unknown"),
                    "cancelled" => Some("cancelled"),
                    _ => Some(receipt.error.as_deref().unwrap_or("provider_failed")),
                };
                task.finish(at, reason);
                return self.persist(host, &mut task);
            }
        }
        // No receipt means the atomic provider transaction has never committed.
        // On restart with a receipt, the journal above is the only authority.
        match task.submit(&self.runtime, host) {
            Ok(value) => Ok(value),
            Err(error) => {
                let reason = match error {
                    ActionError::Busy => "busy",
                    ActionError::Forbidden => "forbidden",
                    ActionError::Unavailable => "unavailable",
                    ActionError::OutcomeUnknown => "unknown",
                    _ => "provider_failed",
                };
                task.finish(at, Some(reason));
                self.persist(host, &mut task)
            }
        }
    }
}
