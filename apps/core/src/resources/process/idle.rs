//! Reusable stdio streams belong to a profile and a single conversation.
//! Only the provider knows how to resume its protocol. Core owns the child,
//! authorizes every checkout and never lends a stream to two turns at once.
use super::{
    Core, Cwd, Launch, Mode, Operation, Path, PathBuf, Result, Running, Session, id, images,
};
use rusqlite::{OptionalExtension, params};
use std::{collections::VecDeque, sync::Mutex, time::Instant};

const MAX_IDLE: usize = 4;

#[derive(PartialEq, Eq)]
pub(super) struct Scope {
    plugin: String,
    activation: String,
    revision: i64,
    binary: String,
    operation: String,
    capture_images: bool,
    cwd: PathBuf,
    #[cfg(unix)]
    directory: (u64, u64),
    chat: String,
    initiator: String,
    options: String,
}

struct Idle {
    scope: Scope,
    turn: String,
    process: Running,
}

impl Idle {
    fn alive(&mut self, now: Instant) -> bool {
        now < self.process.deadline.at && matches!(self.process.child.try_wait(), Ok(None))
    }
}

#[derive(Default)]
pub(crate) struct IdleProcesses {
    streams: Mutex<VecDeque<Idle>>,
    pub(super) interactions: super::companion::Interactions,
}

impl IdleProcesses {
    pub(crate) fn reap(&self) {
        let now = Instant::now();
        self.interactions.reap(now);
        self.streams
            .lock()
            .unwrap()
            .retain_mut(|item| item.alive(now));
    }

    pub(crate) fn discard_plugin(&self, plugin: &str) {
        self.interactions.discard(plugin);
        self.streams
            .lock()
            .unwrap()
            .retain(|item| item.scope.plugin != plugin);
    }

    pub(crate) fn discard_chat(&self, chat: &str) {
        self.streams
            .lock()
            .unwrap()
            .retain(|item| item.scope.chat != chat);
    }

    pub(crate) fn discard_turn(&self, turn: &str) {
        self.streams
            .lock()
            .unwrap()
            .retain(|item| item.turn != turn);
    }

    pub(super) fn take(&self, scope: &Scope, previous: Option<&str>) -> Option<Running> {
        let mut idle = self.streams.lock().unwrap();
        let index = idle.iter().position(|item| item.scope.chat == scope.chat)?;
        let mut item = idle.remove(index)?;
        drop(idle);
        if item.scope != *scope
            || Some(item.turn.as_str()) != previous
            || !item.alive(Instant::now())
        {
            return None;
        }
        let mut process = item.process;
        process.scope = Some(item.scope);
        process.id = id();
        process.images = scope.capture_images.then(images::Images::default);
        Some(process)
    }

    fn put(&self, scope: Scope, turn: &str, mut process: Running) {
        // Never carry cancellation frames or single-use image references across
        // turns. Preserve partial stdout frames and the stream budget. Idle
        // time has no separate cutoff and never extends an approved deadline.
        process.cancellation = None;
        process.images = None;
        let mut idle = self.streams.lock().unwrap();
        idle.retain(|item| item.scope.chat != scope.chat);
        if idle.len() == MAX_IDLE {
            idle.pop_front();
        }
        idle.push_back(Idle {
            scope,
            turn: turn.into(),
            process,
        });
    }
}

impl Session<'_> {
    pub(super) fn process_scope(
        &self,
        launch: &Launch,
        op: &Operation,
        revision: Option<i64>,
        cwd: &Path,
    ) -> Result<Option<(Scope, Option<String>)>> {
        let (Some(turn), Some(revision)) = (self.turn_id, revision) else {
            return Ok(None);
        };
        if !launch.reusable
            || op.mode != Mode::Stdio
            || op.cwd != Cwd::Workspace
            || op.timeout() != inf_plugin_host::PROVIDER_TIMEOUT
            || !self.permissions.iter().any(|p| p == "provider.run")
        {
            return Ok(None);
        }
        #[cfg(unix)]
        let directory = {
            use std::os::unix::fs::MetadataExt;
            let meta = cwd.metadata()?;
            (meta.dev(), meta.ino())
        };
        // Keep model, access, skill bindings and tool ownership scoped to the
        // session. Effort and service tier are selected on each turn.
        Ok(self
            .core
            .0
            .db
            .read()?
            .query_row(
                "SELECT t.chat_id, t.initiator,
               json_remove(t.options,'$.attachments','$.retryOf','$.effort','$.serviceTier'),
               (SELECT CASE WHEN p.status='completed' THEN p.id END FROM turns p
                WHERE p.chat_id=t.chat_id AND p.rowid<t.rowid ORDER BY p.rowid DESC LIMIT 1)
             FROM turns t WHERE t.id=? AND t.provider_id=? AND t.status='running'",
                params![turn, self.plugin],
                |r| {
                    Ok((
                        Scope {
                            plugin: self.plugin.into(),
                            activation: self.activation.into(),
                            revision,
                            binary: launch.binary.clone(),
                            operation: launch.operation.clone(),
                            capture_images: launch.capture_images,
                            cwd: cwd.into(),
                            #[cfg(unix)]
                            directory,
                            chat: r.get(0)?,
                            initiator: r.get(1)?,
                            options: r.get(2)?,
                        },
                        r.get(3)?,
                    ))
                },
            )
            .optional()?)
    }

    pub(crate) fn keep_alive(&mut self) {
        let (Some(turn), Some(mut process)) = (self.turn_id, self.process.take()) else {
            return;
        };
        let Some(scope) = process.scope.take() else {
            return;
        };
        if process.keep_alive.is_none() || process.deadline.check(Instant::now()).is_err() {
            return;
        }
        // Serialize with cancellation and changes to the owner-approved binding.
        let Ok(db) = self.core.0.db.read() else {
            return;
        };
        if Core::binding_revision(&db, self.plugin).ok() == Some(scope.revision)
            && db
                .query_row(
                    "SELECT status='running' FROM turns WHERE id=?",
                    [turn],
                    |row| row.get::<_, bool>(0),
                )
                .unwrap_or(false)
        {
            self.resources.idle.put(scope, turn, process);
        }
    }
}
