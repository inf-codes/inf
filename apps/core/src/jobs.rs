//! Recurring schedules and one-off work share the same durable claim. Only a
//! committed queued -> running transition authorizes execution outside SQLite.
use crate::{
    Core, Error, Result,
    database::{emit, id},
    entities::field,
};
use chrono::{DateTime, Utc};
use croner::Cron;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, sync::Arc, thread, time::Duration};

mod next;

pub(crate) type Definitions = BTreeMap<String, Schedule>;

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Schedule {
    #[serde(skip_serializing_if = "Option::is_none")]
    cron: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    interval_seconds: Option<i64>,
}

const MAX_WORKERS: i64 = 4;
const MAX_PAYLOAD: usize = 8192;

fn now() -> i64 {
    Utc::now().timestamp_millis()
}
fn invalid_schedule() -> Error {
    Error::new(
        "invalid_manifest",
        "Expected a five-field UTC cron or an interval in seconds",
    )
}

impl Schedule {
    pub(crate) fn validate(&self) -> Result<()> {
        self.next(now()).map(|_| ())
    }

    fn next(&self, after: i64) -> Result<Option<i64>> {
        match (&self.cron, self.interval_seconds) {
            (None, None) => Ok(None), // enqueue/manual only
            (None, Some(seconds @ 1..=31_536_000)) => Ok(Some(after + seconds * 1000)),
            (Some(expr), None) if expr.len() <= 128 && expr.split_whitespace().count() == 5 => {
                let cron = expr.parse::<Cron>().map_err(|_| invalid_schedule())?;
                let start =
                    DateTime::<Utc>::from_timestamp_millis(after).ok_or_else(invalid_schedule)?;
                let occurrence = cron
                    .find_next_occurrence(&start, false)
                    .map_err(|_| invalid_schedule())?;
                Ok(Some(occurrence.timestamp_millis()))
            }
            _ => Err(invalid_schedule()),
        }
    }
}

pub(crate) fn run(c: &Connection, id: &str) -> Result<Value> {
    let raw: String = c.query_row(
        "SELECT json_object('id',id,'plugin',plugin,'job',job,'operationId',operation_id,'kind',kind,
         'dueAt',due_at,'params',json(params),'status',status,'startedAt',started_at,
         'finishedAt',finished_at,'result',json(result),'error',error) FROM job_runs WHERE id=?",
        [id],
        |row| row.get(0),
    )?;
    let mut record: Value = serde_json::from_str(&raw)?;
    if matches!(
        record["status"].as_str(),
        Some("transferring" | "transferred")
    ) {
        let (transfer, peer, ack, generation): (String, String, bool, i64) = c.query_row(
            "SELECT transfer_id,peer,acknowledged,generation
             FROM job_transfers WHERE run_id=? AND direction='out'",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )?;
        record["transferId"] = json!(transfer);
        record["transferPeer"] = json!(peer);
        record["acknowledged"] = json!(ack);
        record["generation"] = json!(generation);
    }
    Ok(record)
}

// Check eligibility before opening a write transaction and again inside it.
// A queued run for an inactive plugin or an occupied worker must stay queued.
fn next_run(c: &Connection, time: i64) -> Result<Option<String>> {
    let mut query = c.prepare_cached(
        "SELECT q.id FROM job_runs q JOIN job_schedules s
             ON s.plugin=q.plugin AND s.job=q.job AND s.active=1
         WHERE q.plugin NOT IN (SELECT id FROM disabled_plugins) AND q.status='queued' AND q.due_at<=?
             AND (SELECT count(*) FROM job_runs WHERE status='running') < ?
             AND NOT EXISTS (SELECT 1 FROM job_runs r
                 WHERE r.status='running' AND r.plugin=q.plugin AND r.job=q.job)
         ORDER BY q.due_at,q.rowid LIMIT 1",
    )?;
    Ok(query
        .query_row([time, MAX_WORKERS], |r| r.get(0))
        .optional()?)
}

fn changed(c: &Connection, id: &str) -> Result<Value> {
    let record = run(c, id)?;
    emit(
        c,
        "job.changed",
        json!({"id":id,"plugin":record["plugin"],"job":record["job"],"status":record["status"]}),
    )?;
    Ok(record)
}

fn list(c: &Connection, plugin: Option<&str>) -> Result<Value> {
    let mut schedules = Vec::new();
    let mut statement = c.prepare(
        "SELECT plugin,job,schedule,paused,next_at FROM job_schedules
        WHERE active=1 AND (?1 IS NULL OR plugin=?1) ORDER BY plugin,job",
    )?;
    let mut rows = statement.query([plugin])?;
    while let Some(row) = rows.next()? {
        schedules.push(
            json!({"plugin":row.get::<_,String>(0)?,"job":row.get::<_,String>(1)?,
            "schedule":serde_json::from_str::<Value>(&row.get::<_,String>(2)?)?,
            "paused":row.get::<_,bool>(3)?,"nextAt":row.get::<_,Option<i64>>(4)?}),
        );
    }
    let mut recent = c.prepare(
        "SELECT id FROM job_runs WHERE ?1 IS NULL OR plugin=?1 ORDER BY rowid DESC LIMIT 100",
    )?;
    let mut runs = Vec::new();
    for row in recent.query_map([plugin], |row| row.get::<_, String>(0))? {
        runs.push(run(c, &row?)?);
    }
    Ok(json!({"schedules":schedules,"runs":runs}))
}

impl Core {
    pub(crate) fn require_job(&self, plugin: &str, job: &str) -> Result<()> {
        self.schedule(plugin, job).map(|_| ())
    }

    fn schedule(&self, plugin: &str, job: &str) -> Result<Schedule> {
        self.0
            .plugins
            .get(plugin)
            .and_then(|p| p.jobs().get(job).cloned())
            .ok_or_else(|| Error::new("job_not_found", "Worker is not registered"))
    }

    pub(crate) fn jobs(&self, method: &str, request: Value, owner: Option<&str>) -> Result<Value> {
        if method == "jobs.next" {
            return next::calculate(request).map(Value::from);
        }
        let selected = request
            .get("plugin")
            .map(|_| field(&request, "plugin"))
            .transpose()?;
        if owner.is_some() && selected.is_some() && selected != owner {
            return Err(Error::new(
                "permission_denied",
                "Cannot manage another plugin's jobs",
            ));
        }
        let plugin = owner.or(selected);
        if method == "jobs.list" {
            return list(&*self.0.db.read()?, plugin);
        }
        let plugin = plugin.ok_or_else(|| Error::invalid("Missing plugin"))?;
        if method == "jobs.cancel" {
            let key = field(&request, "id")?;
            return self.0.db.write(|c| {
                let count = c.execute(
                    "UPDATE job_runs SET status='cancelled',finished_at=?
                    WHERE id=? AND plugin=? AND status='queued'",
                    params![now(), key, plugin],
                )?;
                if count == 0 {
                    return Err(Error::new("job_not_queued", "Job is not queued"));
                }
                changed(c, key)
            });
        }

        self.require_enabled(&*self.0.db.read()?, plugin)?;
        let job = field(&request, "job")?;
        let schedule = self.schedule(plugin, job)?;
        if method == "jobs.pause" {
            let paused = request["paused"]
                .as_bool()
                .ok_or_else(|| Error::invalid("Expected paused flag"))?;
            let next = if paused { None } else { schedule.next(now())? };
            return self.0.db.write(|c| {
                let changed = c.execute(
                    "UPDATE job_schedules SET paused=?,next_at=?
                    WHERE plugin=? AND job=? AND paused<>?",
                    params![paused, next, plugin, job, paused],
                )?;
                let next: Option<i64> = c.query_row(
                    "SELECT next_at FROM job_schedules WHERE plugin=? AND job=?",
                    [plugin, job],
                    |r| r.get(0),
                )?;
                let event = json!({"plugin":plugin,"job":job,"paused":paused,"nextAt":next});
                if changed != 0 {
                    emit(c, "job.schedule", &event)?
                }
                Ok(event)
            });
        }

        let params = request.get("params").cloned().unwrap_or_else(|| json!({}));
        let body = params.to_string();
        if !params.is_object() || body.len() > MAX_PAYLOAD {
            return Err(Error::invalid("Expected job params object up to 8 KiB"));
        }
        let (kind, due_at, operation) = match method {
            "jobs.enqueue" => (
                "once",
                request["dueAt"]
                    .as_i64()
                    .filter(|n| (0..=9_007_199_254_740_991).contains(n))
                    .ok_or_else(|| Error::invalid("Expected dueAt in UTC milliseconds"))?,
                field(&request, "operationId")?.to_owned(),
            ),
            "jobs.run" => (
                "manual",
                now(),
                if request.get("operationId").is_some() {
                    field(&request, "operationId")?.into()
                } else {
                    id()
                },
            ),
            _ => return Err(Error::new("method_not_found", "Unknown job operation")),
        };
        if operation.len() > 256 || operation.starts_with("schedule:") {
            return Err(Error::invalid("Invalid job operation ID"));
        }
        self.0.db.write(|c| {
            let existing: Option<String> = c
                .query_row(
                    "SELECT id FROM job_runs WHERE plugin=? AND operation_id=?",
                    [plugin, &operation],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(key) = existing {
                let prior = run(c, &key)?;
                if prior["job"] != job
                    || prior["params"] != params
                    || prior["kind"] != kind
                    || (kind == "once" && prior["dueAt"] != due_at)
                {
                    return Err(Error::new(
                        "operation_conflict",
                        "Job operation ID reused with different input",
                    ));
                }
                return Ok(prior);
            }
            let key = id();
            c.execute(
                "INSERT INTO job_runs(id,plugin,job,operation_id,kind,due_at,params,status)
                 VALUES(?,?,?,?,?,?,?,'queued')",
                params![key, plugin, job, operation, kind, due_at, body],
            )?;
            changed(c, &key)
        })
    }

    pub(crate) fn sync_schedules(c: &Connection, plugin: &str, jobs: &Definitions) -> Result<()> {
        let time = now();
        for (job, schedule) in jobs {
            let spec = serde_json::to_string(schedule)?;
            c.execute(
                "INSERT INTO job_schedules(plugin,job,schedule,next_at) VALUES(?,?,?,?)
                         ON CONFLICT(plugin,job) DO UPDATE SET active=1,schedule=excluded.schedule,
                         next_at=CASE WHEN paused THEN NULL
                                      WHEN schedule<>excluded.schedule THEN excluded.next_at
                                      ELSE next_at END",
                params![plugin, job, spec, schedule.next(time)?],
            )?;
        }
        Ok(())
    }

    pub(crate) fn start_jobs(&self) -> Result<()> {
        self.0.db.write(|c| {
            let time = now();
            let interrupted = c
                .prepare(
                    "UPDATE job_runs SET status='interrupted',finished_at=?
                 WHERE status='running' RETURNING id",
                )?
                .query_map([time], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            for key in interrupted {
                changed(c, &key)?;
            }
            c.execute("UPDATE job_schedules SET active=0", [])?;
            for (plugin, package) in &self.0.plugins.snapshot() {
                Self::sync_schedules(c, plugin, package.jobs())?;
            }
            Ok(())
        })?;
        let plugins = self.0.plugins.snapshot();
        let jobs =
            self.0.official.status().is_some() || plugins.values().any(|p| !p.jobs().is_empty());
        // A provider can retain a child even in a profile without any jobs.
        if !jobs
            && !plugins
                .values()
                .any(|p| p.installed_tools().is_some_and(|tools| !tools.is_empty()))
        {
            return Ok(());
        }
        let owner = Arc::downgrade(&self.0);
        thread::Builder::new()
            .name("job-scheduler".into())
            .spawn(move || {
                loop {
                    thread::sleep(Duration::from_millis(150));
                    let Some(inner) = owner.upgrade() else { break };
                    inner.resources.idle.reap();
                    if jobs && let Err(e) = Core(inner).tick() {
                        eprintln!("Job scheduler error: {}", e.code)
                    }
                }
            })?;
        Ok(())
    }

    fn tick(&self) -> Result<()> {
        let time = now();
        {
            let db = self.0.db.read()?;
            let due = db
                .prepare_cached(
                    "SELECT 1 FROM job_schedules WHERE active=1 AND paused=0 AND plugin NOT IN (SELECT id FROM disabled_plugins) AND next_at<=?",
                )?
                .exists([time])?;
            if !due && next_run(&db, time)?.is_none() {
                return Ok(());
            }
        }
        let claims = self.0.db.write(|c| {
            self.recurring(c, time)?;
            let mut work = Vec::new();
            while let Some(key) = next_run(c, time)? {
                let claimed = c.execute(
                    "UPDATE job_runs SET status='running',started_at=? WHERE id=? AND status='queued'",
                    params![time, key],
                )?;
                if claimed != 1 {
                    return Err(Error::new("claim_failed", "Unable to claim queued job"));
                }
                work.push(changed(c, &key)?);
            }
            Ok(work)
        })?;
        for claim in claims {
            let core = self.clone();
            let key = field(&claim, "id")?.to_owned();
            let worker = thread::Builder::new()
                .name("scheduled-job".into())
                .spawn(move || {
                    let key = claim["id"].as_str().expect("claimed run ID");
                    let result = core.worker_call(
                        claim["plugin"].as_str().expect("plugin"),
                        claim["job"].as_str().expect("job"),
                        json!({
                            "job":claim["job"],"runId":key,"operationId":claim["operationId"],
                            "scheduledAt":claim["dueAt"],"params":claim["params"]
                        }),
                    );
                    if let Err(e) = core.finish_job(key, result) {
                        eprintln!("Cannot persist job status: {}", e.code)
                    }
                });
            if let Err(e) = worker {
                self.finish_job(&key, Err(e.into()))?;
            }
        }
        Ok(())
    }

    fn recurring(&self, c: &Connection, time: i64) -> Result<()> {
        let due = c.prepare(
            "SELECT plugin,job,next_at FROM job_schedules WHERE active=1 AND paused=0 AND plugin NOT IN (SELECT id FROM disabled_plugins) AND next_at<=?",
        )?
            .query_map([time], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (plugin, job, due_at) in due {
            let next = self.schedule(&plugin, &job)?.next(time)?;
            c.execute(
                "UPDATE job_schedules SET next_at=? WHERE plugin=? AND job=?",
                params![next, plugin, job],
            )?;
            // Coalesce missed occurrences and skip ticks for an occupied worker.
            let key = id();
            let inserted = c.execute(
                "INSERT INTO job_runs(id,plugin,job,operation_id,kind,due_at,params,status)
                SELECT ?1,?2,?3,?4,'scheduled',?5,'{}','queued'
                WHERE NOT EXISTS(SELECT 1 FROM job_runs WHERE plugin=?2 AND job=?3 AND
                    (status='running' OR (status='queued' AND kind='scheduled')))
                ON CONFLICT(plugin,operation_id) DO NOTHING",
                params![key, plugin, job, format!("schedule:{job}:{due_at}"), due_at],
            )?;
            if inserted == 1 {
                changed(c, &key)?;
            }
        }
        Ok(())
    }

    fn finish_job(&self, key: &str, result: Result<Value>) -> Result<()> {
        let (status, result, error) = match result {
            Ok(value) if value.to_string().len() <= MAX_PAYLOAD => {
                ("completed", Some(value.to_string()), None)
            }
            Ok(_) => ("failed", None, Some("result_too_large".to_string())),
            Err(e) => ("failed", None, Some(e.code.chars().take(128).collect())),
        };
        self.0.db.write(|c| {
            let n = c.execute(
                "UPDATE job_runs SET status=?,finished_at=?,result=?,error=?
                 WHERE id=? AND status='running'",
                params![status, now(), result, error, key],
            )?;
            if n == 1 {
                changed(c, key)?;
            }
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cron_weekends_utc_and_invalid_schedules() {
        let friday = "2024-01-05T09:00:00Z".parse::<DateTime<Utc>>().unwrap();
        let monday = "2024-01-08T09:00:00Z".parse::<DateTime<Utc>>().unwrap();
        let weekday = Schedule {
            cron: Some("0 9 * * 1-5".into()),
            interval_seconds: None,
        };
        assert_eq!(
            weekday.next(friday.timestamp_millis()).unwrap(),
            Some(monday.timestamp_millis())
        );
        for value in [
            json!({"cron":"* * * * * *"}),
            json!({"intervalSeconds":0}),
            json!({"cron":"* * * * *","intervalSeconds":10}),
            json!({"cron":"no"}),
        ] {
            let schedule: Schedule = serde_json::from_value(value).unwrap();
            assert!(schedule.validate().is_err());
        }
    }
}
