use super::{Attachment, Engine, Request, Runtime, State, TurnStatus};
use crate::concurrency_limit::Wait;
use inf_codes_sync::Host;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::VecDeque, sync::Arc};
use tokio::runtime::Handle;

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Position {
    #[serde(flatten)]
    reason: Wait,
    position: usize,
    since: u64,
}

// Only small, validated launch arguments stay in memory while paused. The
// original prompt and attachments already have a durable, idempotent receipt.
pub(super) struct Job {
    pub request: Request,
    pub project: Option<String>,
    pub session_id: Option<String>,
    pub title: Option<super::titles::Ticket>,
}

#[derive(Default)]
pub(super) struct Queue {
    jobs: VecDeque<Job>,
    watching: bool,
}

impl Queue {
    pub(super) fn full(&self) -> bool {
        self.jobs.len() >= 64
    }
}

impl State {
    pub(super) fn remove_queued(&mut self, chat: &str) {
        self.queue.jobs.retain(|job| job.request.id != chat);
        // A new send can arrive before the dispatcher wakes. Publishing gaps
        // here could give the new tail the same position as an older job.
        self.update_positions(None);
    }

    fn update_positions(&mut self, reason: Option<&Wait>) -> bool {
        let mut changed = false;
        for (i, job) in self.queue.jobs.iter().enumerate() {
            let turn = self.turns.get_mut(&job.request.id).expect("pending turn");
            let queue = turn.queue.as_mut().expect("queue position");
            if queue.position != i + 1 {
                queue.position = i + 1;
                changed = true;
            }
            if let Some(reason) = reason
                && *reason != queue.reason
            {
                queue.reason = reason.clone();
                changed = true;
            }
        }
        changed
    }
}

impl Runtime {
    pub(super) fn blocked(&self, host: &Host, state: &State, chat: &str) -> Option<Wait> {
        // A newly arriving request cannot jump ahead of the wake-up for an older one.
        if let Some(first) = state.queue.jobs.front() {
            return state.turns[&first.request.id]
                .queue
                .as_ref()
                .map(|q| q.reason.clone());
        }
        self.limits.wait(
            host,
            state.running.len(),
            state.forks.len(),
            &state.turns[chat].id,
        )
    }

    pub(super) fn enqueue(
        self: &Arc<Self>,
        host: &Host,
        state: &mut State,
        job: Job,
        reason: Wait,
        receipt: &Value,
        runtime: Handle,
    ) {
        let chat = &job.request.id;
        let turn = state.turns.get_mut(chat).expect("accepted turn");
        turn.status = TurnStatus::Queued;
        turn.queue = Some(Position {
            reason,
            position: state.queue.jobs.len() + 1,
            since: receipt["createdAt"].as_u64().unwrap_or_default(),
        });
        if state.publish(host).is_err() {
            self.finish(
                state,
                host,
                chat,
                TurnStatus::Failed,
                Some("storage_failed".into()),
                String::new(),
            );
            return;
        }
        state.queue.jobs.push_back(job);
        if state.queue.watching {
            return;
        }
        state.queue.watching = true;
        let (owner, mut network) = self.limits.connection().clone();
        let mut local = host.subscribe();
        let manager = Arc::downgrade(self);
        runtime.spawn(async move {
            loop {
                // Subscribe before checking. Coalesced changes include completions,
                // cancellations, catalog toggles, settings edits and remote grants.
                local.borrow_and_update();
                network.borrow_and_update();
                {
                    let (Some(manager), Some(host)) = (manager.upgrade(), owner.upgrade()) else {
                        return;
                    };
                    let mut state = manager.state.lock().expect("provider state");
                    manager.drain(&host, &mut state);
                    if state.queue.jobs.is_empty() {
                        state.queue.watching = false;
                        return;
                    }
                }
                tokio::select! {
                    changed = local.changed() => if changed.is_err() { return },
                    changed = network.changed() => if changed.is_err() { return },
                }
            }
        });
    }

    fn drain(self: &Arc<Self>, host: &Host, state: &mut State) {
        while let Some(first) = state.queue.jobs.front() {
            let turn = &state.turns[&first.request.id];
            if first
                .request
                .automation
                .as_ref()
                .is_some_and(|ticket| !ticket.authorized(&self.store, host, &turn.id))
                || first
                    .request
                    .control
                    .as_ref()
                    .is_some_and(|ticket| !ticket.authorized(&self.store, host, &turn.id))
            {
                let job = state.queue.jobs.pop_front().expect("pending job");
                self.finish(
                    state,
                    host,
                    &job.request.id,
                    TurnStatus::Cancelled,
                    None,
                    String::new(),
                );
                continue;
            }
            if let Some(reason) =
                self.limits
                    .wait(host, state.running.len(), state.forks.len(), &turn.id)
            {
                if state.update_positions(Some(&reason)) {
                    let _ = state.publish(host);
                }
                break;
            }
            let job = state.queue.jobs.pop_front().expect("pending job");
            let chat = &job.request.id;
            let turn = state.turns.get_mut(chat).expect("pending turn");
            turn.status = TurnStatus::Running;
            turn.queue = None;
            let id = turn.id.clone();
            match self.prepare(state, &job, &id) {
                Ok((engine, files)) => self.launch(host, state, job, engine, files),
                Err(reason) => self.finish(
                    state,
                    host,
                    chat,
                    TurnStatus::Failed,
                    Some(reason.into()),
                    String::new(),
                ),
            }
        }
    }

    fn prepare(
        &self,
        state: &State,
        job: &Job,
        turn: &str,
    ) -> Result<(Engine, Vec<Attachment>), &'static str> {
        let request = &job.request;
        let engine = state
            .available(&request.provider)
            .and_then(|_| self.project_engine(job.project.as_deref(), true))
            .map_err(|_| "provider_unavailable")?;
        if request.attachments.is_empty() {
            return Ok((engine, Vec::new()));
        }
        let files = self
            .store
            .with_connection(|db| {
                db.prepare_cached(
                    "SELECT a.id,a.name,a.mime_type,a.data FROM chat_attachments a
                 JOIN provider_turns t ON t.chat_id=a.chat_id AND t.prompt_id=a.message_id
                 WHERE t.chat_id=?1 AND t.turn_id=?2 AND t.active=1 ORDER BY a.ordinal",
                )?
                .query_map(params![request.id, turn], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        Attachment {
                            name: row.get(1)?,
                            mime_type: row.get(2)?,
                            data: row.get(3)?,
                        },
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()
            })
            .map_err(|_| "storage_failed")?;
        if !files.iter().map(|(id, _)| id).eq(&request.attachments) {
            return Err("storage_failed");
        }
        Ok((engine, files.into_iter().map(|(_, file)| file).collect()))
    }
}
