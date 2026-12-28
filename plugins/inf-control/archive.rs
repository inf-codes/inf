//! A final report is still just a message until both provider turns settle.
//! Either dispatcher can finish last. Revisit only that chain, never history.
use super::{ActionError, Connection, Host, ID, LIFETIME, Runtime, Task, Ticket, failed, params};
use crate::chats::{self, Edit};
use crate::providers::TurnStatus;

fn enabled(host: &Host) -> bool {
    host.subscribe().borrow().plugins[ID]["autoArchive"] == true
}

impl Ticket {
    pub(in super::super) fn track_worker(
        &self,
        db: &Connection,
        host: &Host,
        turn: &str,
    ) -> Result<(), ActionError> {
        if enabled(host) {
            db.execute(
                "INSERT INTO temp.inf_control_workers(chat,task,root,title,started_by,expires)
                 VALUES (?1,?2,?3,?4,?5,?6)",
                params![
                    self.task.worker.id,
                    self.task.id,
                    self.task.root,
                    self.task.worker.title,
                    turn,
                    (self.task.began + LIFETIME) as i64
                ],
            )
            .map_err(failed)?;
        }
        Ok(())
    }

    fn ready(&self, db: &Connection, host: &Host) -> Result<(), ActionError> {
        let task = &self.task;
        task.grant.check(host)?;
        task.check(db)?;
        if let Some(tree) = &task.workspace {
            tree.access.check(host)?;
        }
        // A later message supersedes the final report, including a follow-up
        // sent while the coordinator was processing another worker's report.
        // A subsequent user prompt, steer or a second task claims the chat.
        let eligible: bool = db
            .query_row(
                "SELECT EXISTS(
                SELECT 1 FROM temp.inf_control_workers w
                JOIN provider_turns t ON t.turn_id=w.started_by
                WHERE w.chat=?1 AND w.task=?2 AND t.chat_id=?3 AND t.active=0
                  AND json_extract(t.state,'$.status')='completed'
                  AND (SELECT id FROM inf_control_mail WHERE task=?2 ORDER BY seq DESC LIMIT 1)=?4
                  AND NOT EXISTS(SELECT 1 FROM inf_control_mail
                      WHERE root=?5 AND status IN ('pending','admitted'))
                  AND NOT EXISTS(SELECT 1 FROM inf_control_mail
                      WHERE task=?2 AND status<>'completed')
                  AND NOT EXISTS(SELECT 1 FROM inf_control_mail
                      WHERE (destination=?1 OR source=?1) AND task<>?2)
                  AND NOT EXISTS(SELECT 1 FROM chat_messages m WHERE m.chat_id=?1
                      AND NOT EXISTS(SELECT 1 FROM inf_control_mail p
                          WHERE p.turn_id=m.turn_id AND p.task=?2 AND p.destination=?1))
                  AND NOT EXISTS(SELECT 1 FROM provider_steers WHERE chat_id=?1)
            )",
                params![task.worker.id, task.id, task.owner.id, self.id, task.root],
                |r| r.get(0),
            )
            .map_err(failed)?;
        if !eligible || !enabled(host) {
            return Err(ActionError::Unavailable);
        }
        Ok(())
    }
}

impl Runtime {
    // A coordinator requesting more work did not accept the report, even
    // when the budget prevented a new delivery from reaching the queue.
    pub(in super::super) fn keep_worker_open(&self, root: &str, task: &str) {
        let _ = self.store.with_connection(|db| {
            db.execute(
                "DELETE FROM temp.inf_control_workers WHERE root=?1 AND task=?2",
                params![root, task],
            )
        });
    }

    pub(super) fn archive_workers(&self, host: &Host, task: &Task) {
        if !enabled(host) || task.grant.check(host).is_err() {
            return;
        }
        // Only the most recent delivery to or from each enrolled worker
        // can close its task. A later change can still win before edit.
        let Ok(reports) = self.store.with_connection(|db| {
            db.prepare(
                "SELECT m.data FROM temp.inf_control_workers w
                 JOIN inf_control_mail m ON m.seq=(
                     SELECT seq FROM inf_control_mail WHERE task=w.task ORDER BY seq DESC LIMIT 1
                 )
                 WHERE w.root=?1 AND m.source=w.chat AND m.status='completed'
                   AND NOT EXISTS(SELECT 1 FROM inf_control_mail
                       WHERE root=?1 AND status IN ('pending','admitted'))
                   AND json_extract(m.data,'$.final_for') IS NOT NULL",
            )?
            .query_map([&task.root], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()
        }) else {
            return;
        };
        for data in reports {
            let Ok(report) = serde_json::from_str::<Ticket>(&data) else {
                continue;
            };
            let worker = &report.task.worker;
            let owner = &report.task.owner;
            let state = self.state.lock().expect("provider state");
            if report.from != worker.id
                || report.to != owner.id
                || worker.id == owner.id
                || state.busy(&worker.id)
                || state.busy(&owner.id)
                || !state.turns.get(&worker.id).is_some_and(|turn| {
                    turn.delegated
                        && turn.status == TurnStatus::Completed
                        && turn.question.is_none()
                        && report.final_for.as_ref() == Some(&turn.id)
                })
            {
                continue;
            }
            // Use the ordinary reversible operation. It also checks the
            // provider journal and publishes the committed chat list.
            let _ = chats::edit(
                &self.store,
                host,
                &worker.id,
                Edit::Archive(true),
                |tx, chat| {
                    if chat.archived
                        || chat.pinned
                        || chat.title != worker.title
                        || chat.project_id != worker.project
                    {
                        return Err(ActionError::Busy);
                    }
                    report.ready(tx, host)
                },
            );
        }
    }
}
