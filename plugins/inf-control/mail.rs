//! A message is admitted once by the recipient's normal provider queue.
//! A busy recipient is never interrupted. Replies are explicit tool calls,
//! not copies of assistant messages, transcript history or permission grants.
use super::{
    ActionError, Agent, Arc, Change, Chat, Connection, EXPIRED, Grant, Host, ID, Index, LIFETIME,
    Limit, OptionalExtension, Outcome, Plan, Request, Runtime, STALE, Settings, Source, Store,
    Target, ToolResult, Value, failed, json, now, params, random_id,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, btree_map::Entry},
    time::Duration,
};

#[path = "archive.rs"]
mod archive;

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub(super) struct Endpoint {
    pub id: String,
    title: String,
    project: Option<String>,
    pub agent: Agent,
    anchor: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    checkout: Option<crate::projects::Checkout>,
}

impl Endpoint {
    fn new(store: &Store, chat: &Chat, agent: Agent) -> Result<Self, ActionError> {
        let checkout = match &chat.project_id {
            Some(project) => crate::projects::Checkout::project(store, project)?,
            None => None,
        };
        Ok(Self {
            id: chat.id.clone(),
            title: chat.title.clone(),
            project: chat.project_id.clone(),
            agent,
            anchor: chat.message_count,
            checkout,
        })
    }

    pub fn check(&self, chat: &Chat, agent: Option<&Agent>) -> Result<(), ActionError> {
        if self.id != chat.id
            || chat.archived
            || self.project != chat.project_id
            || (agent != Some(&self.agent)
                && !(agent.is_none() && self.anchor == 0 && chat.message_count == 0))
        {
            return Err(ActionError::Unavailable);
        }
        Ok(())
    }

    // Completing a busy recipient or delivering a prior report in this
    // chain is safe. A later user prompt or unrelated task must never
    // receive a pending message by accident.
    fn current(
        &self,
        db: &Connection,
        root: &str,
        admitting: Option<&str>,
    ) -> Result<(), ActionError> {
        let changed: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM chat_messages m
             WHERE m.chat_id=?1 AND m.id>?2 AND m.role='user'
             AND (m.turn_id IS NULL OR m.turn_id IS NOT ?4)
             AND NOT EXISTS(SELECT 1 FROM inf_control_mail p
                 WHERE p.turn_id=m.turn_id AND p.root=?3 AND p.destination=?1))",
                params![self.id, self.anchor, root, admitting],
                |r| r.get(0),
            )
            .map_err(failed)?;
        if changed {
            return Err(ActionError::Busy);
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub(super) struct Task {
    pub id: String,
    pub root: String,
    pub began: u64,
    pub(super) grant: Grant,
    pub owner: Endpoint,
    worker: Endpoint,
    // Private approval details never appear in tool results or messages.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    workspace: Option<Box<crate::projects::worktrees::Plan>>,
}

impl Task {
    fn other(&self, chat: &str) -> Result<&Endpoint, ActionError> {
        if self.owner.id == chat {
            Ok(&self.worker)
        } else if self.worker.id == chat {
            Ok(&self.owner)
        } else {
            Err(ActionError::Forbidden)
        }
    }

    fn check(&self, db: &Connection) -> Result<(), ActionError> {
        check_chain(db, &self.root, self.began)
    }
}

pub(super) fn check_chain(db: &Connection, root: &str, began: u64) -> Result<(), ActionError> {
    if now() >= began + LIFETIME
        || db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM inf_control_stopped WHERE root=?1)",
                [root],
                |r| r.get::<_, bool>(0),
            )
            .map_err(failed)?
    {
        return Err(ActionError::Forbidden);
    }
    Ok(())
}

const MAX_ACTIVE: usize = 64;

pub(super) fn check_capacity(
    db: &Connection,
    root: &str,
    began: u64,
    grant: &Grant,
) -> Result<(), ActionError> {
    check_chain(db, root, began)?;
    // Changing the policy or reinstalling the plugin closes the old chain.
    // A retry of its user prompt may propose a different command, but must
    // never acquire a second allowance from the new policy.
    let original = db
        .query_row(
            "SELECT json_extract(data,'$.task.grant')
             FROM inf_control_mail WHERE root=?1 ORDER BY seq LIMIT 1",
            [root],
            |r| r.get::<_, Option<String>>(0),
        )
        .optional()
        .map_err(failed)?;
    if let Some(row) = original
        && row
            .as_deref()
            .and_then(|row| serde_json::from_str::<Grant>(row).ok())
            .as_ref()
            != Some(grant)
    {
        return Err(ActionError::Forbidden);
    }
    if let Limit::Count(limit) = grant.limit
        && db
            .query_row(
                "SELECT count(*) FROM inf_control_mail WHERE root=?1",
                [root],
                |r| r.get::<_, i64>(0),
            )
            .map_err(failed)?
            >= limit
    {
        return Err(ActionError::Forbidden);
    }
    if db
        .query_row(
            "SELECT count(*)>=?1 FROM inf_control_mail WHERE status IN ('pending','admitted')",
            [MAX_ACTIVE as i64],
            |r| r.get::<_, bool>(0),
        )
        .map_err(failed)?
    {
        return Err(ActionError::Busy);
    }
    Ok(())
}

#[derive(Clone, Serialize, Deserialize)]
pub(in crate::providers) struct Ticket {
    id: String,
    pub(super) task: Task,
    from: String,
    to: String,
    text: String,
    // The host binds a final report to the worker turn that sent it. A
    // follow-up can overtake a report that is still in the owner's queue.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) final_for: Option<String>,
}

impl Ticket {
    pub(in crate::providers) fn check_checkout(&self, host: &Host) -> Result<(), ActionError> {
        if self.to == self.task.worker.id
            && let Some(tree) = &self.task.workspace
        {
            return tree.check_checkout(host);
        }
        if let Some(checkout) = &self.task.other(&self.from)?.checkout {
            checkout.check()?;
        }
        Ok(())
    }

    pub(super) fn sender(&self) -> String {
        self.task.grant.reference("chat", &self.from)
    }

    pub(super) fn stage(&self, db: &Connection) -> Result<(), ActionError> {
        check_capacity(db, &self.task.root, self.task.began, &self.task.grant)?;
        self.task
            .other(&self.from)?
            .current(db, &self.task.root, None)?;
        db.execute(
            "INSERT INTO inf_control_mail(id,root,task,source,destination,status,data)
            VALUES (?1,?2,?3,?4,?5,'pending',?6)",
            params![
                self.id,
                self.task.root,
                self.task.id,
                self.from,
                self.to,
                json!(self).to_string()
            ],
        )
        .map_err(failed)?;
        Ok(())
    }

    pub(in crate::providers) fn bind(
        &self,
        db: &Connection,
        host: &Host,
        turn: &str,
    ) -> Result<(), ActionError> {
        self.task.grant.check(host)?;
        self.task.check(db)?;
        let destination = self.task.other(&self.from)?;
        destination.current(db, &self.task.root, Some(turn))?;
        if let Some(project) = &destination.project {
            crate::projects::require_listed(db, project)?;
        }
        let index = Index::read(host, &self.task.grant).map_err(|_| ActionError::Unavailable)?;
        let target = index.chat(&self.to).map_err(|_| ActionError::Unavailable)?;
        destination.check(target, index.agent(target).as_ref())?;
        if db
            .execute(
                "UPDATE inf_control_mail SET turn_id=?2,status='admitted'
            WHERE id=?1 AND status='pending' AND turn_id IS NULL",
                params![self.id, turn],
            )
            .map_err(failed)?
            != 1
        {
            return Err(ActionError::Unavailable);
        }
        let from = self.task.other(&self.to)?;
        let origin = json!({"taskId":self.task.id,"senderId":from.id,"title":from.title});
        if db
            .execute(
                "UPDATE chat_messages SET inf_control=?2 WHERE turn_id=?1 AND role='user'",
                params![turn, origin.to_string()],
            )
            .map_err(failed)?
            != 1
        {
            return Err(ActionError::Failed);
        }
        Ok(())
    }

    pub(in crate::providers) fn authorized(&self, store: &Store, host: &Host, turn: &str) -> bool {
        self.task.grant.check(host).is_ok()
            && store
                .with_connection(|db| {
                    if self.task.check(db).is_err() {
                        return Ok(false);
                    }
                    db.query_row(
                        "SELECT EXISTS(SELECT 1 FROM inf_control_mail
                WHERE id=?1 AND turn_id=?2 AND status='admitted')",
                        params![self.id, turn],
                        |r| r.get(0),
                    )
                })
                .unwrap_or(false)
    }

    fn request(&self) -> Result<Request, ActionError> {
        let target = self.task.other(&self.from)?;
        Ok(Request {
            id: target.id.clone(),
            text: self.text.clone(),
            request_id: format!("inf-control:{}", self.id),
            provider: target.agent.provider.clone(),
            model: target.agent.model.clone(),
            effort: None,
            service_tier: None,
            prompt_mode: None,
            permission_mode: None,
            session_options: None,
            attachments: vec![],
            skills: vec![],
            retry_of: None,
            from_question: false,
            automation: None,
            control: Some(self.clone()),
        })
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Address {
    node_id: String,
    scope: String,
    chat_id: String,
    task_id: Option<String>,
    offset: Option<usize>,
    proof: Option<String>,
    #[serde(default)]
    include_unlimited: bool,
}

#[derive(Clone, Copy, PartialEq)]
enum Projection {
    Tool,
    Inbox,
    LegacyInbox,
}

impl Address {
    fn grant(&self, host: &Host) -> Result<Grant, ActionError> {
        let grant = Grant::read(host)?;
        if self.scope != grant.scope || self.node_id != grant.node {
            return Err(ActionError::Forbidden);
        }
        let index = Index::read(host, &grant).map_err(|_| ActionError::Unavailable)?;
        index
            .chat(&self.chat_id)
            .map_err(|_| ActionError::Unavailable)?;
        Ok(grant)
    }
}

impl Runtime {
    fn task(&self, grant: &Grant, chat: &str, id: &str) -> Result<Task, ActionError> {
        let data = self
            .store
            .with_connection(|db| {
                db.query_row(
                    "SELECT data FROM inf_control_mail WHERE task=?1 AND (source=?2 OR destination=?2)
                     AND status<>'removed' ORDER BY seq DESC LIMIT 1",
                    params![id, chat],
                    |r| r.get::<_, String>(0),
                ).optional()
            })
            .map_err(failed)?
            .ok_or(ActionError::Unavailable)?;
        let task = serde_json::from_str::<Ticket>(&data)
            .map_err(|_| ActionError::Failed)?
            .task;
        if &task.grant != grant || task.id != id {
            return Err(ActionError::Forbidden);
        }
        task.other(chat)?;
        Ok(task)
    }

    pub(super) fn destination(
        &self,
        source: &Source,
        id: Option<&str>,
    ) -> ToolResult<(String, Endpoint)> {
        let id = id.or(source.task.as_deref()).ok_or(STALE)?;
        let task = self
            .task(&source.grant, &source.chat, id)
            .map_err(|_| STALE)?;
        if !source.can_reply_to(&task) {
            return Err(STALE);
        }
        Ok((
            id.into(),
            task.other(&source.chat).map_err(|_| STALE)?.clone(),
        ))
    }

    pub(super) fn prepare_ticket(
        &self,
        source: &Source,
        key: &str,
        plan: &Plan,
        text: &str,
        index: &Index<'_>,
    ) -> Result<Ticket, ActionError> {
        // A task can only start where an async provider can actually run.
        tokio::runtime::Handle::try_current().map_err(|_| ActionError::Unavailable)?;
        let sender = index
            .chat(&source.chat)
            .map_err(|_| ActionError::Unavailable)?;
        let agent = plan.agent.clone().ok_or(ActionError::Unavailable)?;
        let task = if let Change::Send { task: Some(id), .. } = &plan.change {
            let mut task = self.task(&source.grant, &source.chat, id)?;
            if !source.can_reply_to(&task) {
                return Err(ActionError::Forbidden);
            }
            task.other(&source.chat)?.check(&plan.chat, Some(&agent))?;
            task.other(&plan.chat.id)?
                .check(sender, Some(&source.agent))?;
            if source.task.is_none() {
                if task.owner.id == sender.id {
                    task.owner.anchor = sender.message_count;
                } else {
                    task.worker.anchor = sender.message_count;
                }
            }
            task
        } else {
            if source.task.is_some() || plan.chat.id == sender.id {
                return Err(ActionError::Forbidden);
            }
            Task {
                id: random_id()?,
                root: source.root.clone(),
                began: source.began,
                grant: source.grant.clone(),
                owner: Endpoint::new(&self.store, sender, source.agent.clone())?,
                worker: Endpoint::new(&self.store, &plan.chat, agent)?,
                workspace: plan.worktree.clone().map(Box::new),
            }
        };
        Ok(Ticket {
            id: key.into(),
            task,
            from: sender.id.clone(),
            to: plan.chat.id.clone(),
            text: text.into(),
            final_for: matches!(
                plan.change,
                Change::Send {
                    final_report: true,
                    ..
                }
            )
            .then(|| source.turn.clone()),
        })
    }

    pub(in super::super) fn wake_control(&self, host: &Host) {
        let _ = self.store.update(host, ID, |state: &mut Settings| {
            state.revision += 1;
            Ok(Value::Null)
        });
    }

    // Only the process that committed this message may admit it. A restart
    // records interrupted work without launching anything from saved rows.
    pub(super) fn deliver(self: &Arc<Self>, host: &Host, ticket: Ticket) {
        let runtime = self.clone();
        let host = host.clone();
        tokio::spawn(async move {
            let mut updates = host.subscribe();
            let mut admitted: Option<String> = None;
            loop {
                updates.borrow_and_update();
                let remaining = (ticket.task.began + LIFETIME).saturating_sub(now());
                let live = remaining > 0
                    && ticket.task.grant.check(&host).is_ok()
                    && runtime
                        .store
                        .with_connection(|db| Ok(ticket.task.check(db).is_ok()))
                        .unwrap_or(false);
                if let Some(turn) = &admitted {
                    if !live {
                        let _ = runtime.cancel(
                            &host,
                            Target {
                                id: ticket.to.clone(),
                                turn_id: turn.clone(),
                            },
                        );
                    }
                    let active = host
                        .subscribe()
                        .borrow()
                        .plugins
                        .get("providers")
                        .is_some_and(|state| {
                            let row = &state["turns"][&ticket.to];
                            row["id"] == *turn
                                && matches!(
                                    row["status"].as_str(),
                                    Some("running" | "waiting" | "queued" | "cancelling")
                                )
                        });
                    if !active || !live {
                        break;
                    }
                } else if !live {
                    runtime.mark_pending(&ticket, "stopped");
                    break;
                } else {
                    match runtime.admit(&host, &ticket) {
                        Ok(Some(turn)) => {
                            admitted = Some(turn);
                            runtime.wake_control(&host);
                            continue;
                        }
                        Ok(None) => {}
                        Err(_) => {
                            runtime.mark_pending(&ticket, "failed");
                            break;
                        }
                    }
                }
                tokio::select! {
                    changed=updates.changed()=>if changed.is_err(){break;},
                    _=tokio::time::sleep(Duration::from_millis(remaining))=>{},
                }
            }
            runtime.archive_workers(&host, &ticket.task);
            // finish already publishes the journal status for admitted turns.
            // A second revision would invalidate a fresh settings snapshot.
            if admitted.is_none() {
                runtime.wake_control(&host);
            }
        });
    }

    fn mark_pending(&self, ticket: &Ticket, status: &str) {
        let _ = self.store.with_connection(|db| {
            db.execute(
                "UPDATE inf_control_mail SET status=?2 WHERE id=?1 AND status='pending'",
                params![ticket.id, status],
            )
        });
    }

    fn admit(
        self: &Arc<Self>,
        host: &Host,
        ticket: &Ticket,
    ) -> Result<Option<String>, ActionError> {
        let state = self.state.lock().expect("provider state");
        if state.busy(&ticket.to) {
            return Ok(None);
        }
        let first = self
            .store
            .with_connection(|db| {
                db.query_row(
                    "SELECT id FROM inf_control_mail WHERE destination=?1 AND status='pending'
                 ORDER BY seq LIMIT 1",
                    [&ticket.to],
                    |row| row.get::<_, String>(0),
                )
                .optional()
            })
            .map_err(failed)?;
        if first.as_deref() != Some(&ticket.id) {
            return Ok(None);
        }
        // Never inject into an unrelated conversation after a provider/model switch.
        let index = Index::read(host, &ticket.task.grant).map_err(|_| ActionError::Unavailable)?;
        let chat = index
            .chat(&ticket.to)
            .map_err(|_| ActionError::Unavailable)?;
        ticket
            .task
            .other(&ticket.from)?
            .check(chat, index.agent(chat).as_ref())?;
        index
            .chat(&ticket.from)
            .map_err(|_| ActionError::Unavailable)?;
        ticket.check_checkout(host)?;
        match self.start_locked(host, ticket.request()?, state) {
            Ok(receipt) => receipt["turnId"]
                .as_str()
                .map(|s| Some(s.to_owned()))
                .ok_or(ActionError::Failed),
            Err(ActionError::Busy) => Ok(None),
            Err(error) => Err(error),
        }
    }

    fn mail(
        &self,
        grant: &Grant,
        chat: &str,
        only: Option<&str>,
        root: Option<&str>,
        offset: Option<usize>,
        projection: Projection,
    ) -> Outcome {
        let full = projection != Projection::Tool;
        let offset = offset.unwrap_or_default().min(i32::MAX as usize);
        // Only the trusted inbox prioritizes live deliveries. They are bounded
        // globally by check_capacity. Keep model pages newest first and
        // never send a model the private bodies or UI-only identifiers.
        let (rows, active_count, counts, total) = self
            .store
            .with_connection(|db| {
                let include_unlimited = projection != Projection::LegacyInbox;
                let visible = "(?2 IS NULL OR m.task=?2)
                    AND m.status<>'removed' AND (?3 IS NULL OR m.root=?3)
                    AND json_extract(m.data,'$.task.grant.node')=?4
                    AND json_extract(m.data,'$.task.grant.scope')=?5
                    AND (?6 OR json_type(m.data,'$.task.grant.limit')='integer')";
                // A sender cannot be its own recipient. Merge two ordered
                // index scans, then load the private data only for this page.
                let history = |filter: &str| format!(
                    "SELECT m.seq FROM inf_control_mail m WHERE m.source=?1 AND {visible} {filter}
                     UNION ALL
                     SELECT m.seq FROM inf_control_mail m WHERE m.destination=?1 AND {visible} {filter}"
                );
                let read = |ids: String, start: usize, limit: usize| {
                    let mut statement = db.prepare(&format!(
                        "SELECT m.data,m.status,m.turn_id,s.root IS NOT NULL
                         FROM inf_control_mail m LEFT JOIN inf_control_stopped s ON m.root=s.root
                         WHERE m.seq IN ({ids} ORDER BY seq DESC LIMIT ?7 OFFSET ?8)
                         ORDER BY m.seq DESC"
                    ))?;
                    statement
                        .query_map(
                            params![
                                chat,
                                only,
                                root,
                                grant.node,
                                grant.scope,
                                include_unlimited,
                                limit as i64,
                                start as i64,
                            ],
                            |r| {
                                let raw = r.get::<_, String>(0)?;
                                let ticket: Ticket =
                                    serde_json::from_str(&raw).map_err(|error| {
                                        rusqlite::Error::FromSqlConversionFailure(
                                            0,
                                            rusqlite::types::Type::Text,
                                            Box::new(error),
                                        )
                                    })?;
                                let stopped = r.get::<_, bool>(3)?
                                    || grant != &ticket.task.grant
                                    || now() >= ticket.task.began + LIFETIME;
                                Ok((
                                    ticket,
                                    r.get::<_, String>(1)?,
                                    r.get::<_, Option<String>>(2)?,
                                    stopped,
                                ))
                            },
                        )?
                        .collect::<rusqlite::Result<Vec<_>>>()
                };
                let (page, active_count) = if full {
                    let active = format!(
                        "SELECT m.seq FROM inf_control_mail m INDEXED BY inf_control_active_roots
                         WHERE m.status IN ('pending','admitted') AND (m.source=?1 OR m.destination=?1)
                         AND {visible}"
                    );
                    let pending = read(active, 0, MAX_ACTIVE)?;
                    let active_count = pending.iter().filter(|row| !row.3).count();
                    let start = offset.saturating_sub(pending.len());
                    let mut page: Vec<_> = pending.into_iter().skip(offset).take(13).collect();
                    if page.len() < 13 {
                        let done = history("AND m.status NOT IN ('pending','admitted')");
                        page.extend(read(done, start, 13 - page.len())?);
                    }
                    (page, active_count)
                } else {
                    (read(history(""), offset, 13)?, 0)
                };
                // Count once per visible chain, even for long exchanges.
                let mut counts = BTreeMap::new();
                for (ticket, ..) in page.iter().take(12) {
                    if let Entry::Vacant(entry) = counts.entry(ticket.task.root.clone()) {
                        entry.insert(db.query_row(
                            "SELECT count(*) FROM inf_control_mail WHERE root=?1",
                            [&ticket.task.root],
                            |r| r.get::<_, i64>(0),
                        )?);
                    }
                }
                // A page can include multiple chains. Only count deliveries
                // visible to this participant, independently of chain usage.
                let total = if offset == 0 && page.len() <= 12 {
                    page.len() as i64
                } else {
                    db.query_row(
                        &format!("SELECT count(*) FROM ({})", history("")),
                        params![chat, only, root, grant.node, grant.scope, include_unlimited],
                        |r| r.get::<_, i64>(0),
                    )?
                };
                Ok((page, active_count, counts, total))
            })
            .map_err(failed)?;
        let more = rows.len() > 12;
        let mut items = Vec::new();
        for (ticket, status, turn, stopped) in rows.into_iter().take(12) {
            let task = &ticket.task;
            let other = task.other(chat)?;
            let mut row = json!({
                "taskId":task.id, "messageId":ticket.id, "incoming":ticket.to==chat,
                "chat":grant.reference("chat",&other.id), "title":other.title, "provider":other.agent.provider,
                "model":other.agent.model, "status":status, "stopped":stopped,
                "used": counts[&task.root], "limit": task.grant.limit, "expiresAt": task.began + LIFETIME,
            });
            if ticket.final_for.is_some() {
                row["final"] = json!(true);
            }
            if full {
                row["targetId"] = json!(other.id);
                row["text"] = json!(ticket.text);
                row["turnId"] = json!(turn);
            }
            items.push(row);
        }
        let mut result = json!({
            "kind": "tasks", "items": items, "total": total,
            "nextOffset": more.then_some(offset + 12)
        });
        if full {
            result["nodeId"] = json!(grant.node);
            result["scope"] = json!(grant.scope);
            result["chatId"] = json!(chat);
            result["activeCount"] = json!(active_count);
        }
        Ok(result)
    }

    pub(super) fn control_tasks(
        &self,
        source: &Source,
        offset: Option<usize>,
    ) -> ToolResult<Value> {
        self.mail(
            &source.grant,
            &source.chat,
            source.task.as_deref().filter(|_| !source.coordinator),
            source.task.as_ref().map(|_| source.root.as_str()),
            offset,
            Projection::Tool,
        )
        .map_err(|_| EXPIRED)
    }

    pub(super) fn inbox(&self, host: &Host, req: Address) -> Outcome {
        if req.proof.is_some() {
            return Err(ActionError::InvalidPayload);
        }
        let grant = req.grant(host)?;
        let mut data = self.mail(
            &grant,
            &req.chat_id,
            req.task_id.as_deref(),
            None,
            req.offset,
            // A legacy client rejects an entire page containing a string
            // limit. Preserve access to current finite tasks and their stop
            // controls after a switch back from unlimited.
            if req.include_unlimited || grant.limit == Limit::Unlimited {
                Projection::Inbox
            } else {
                Projection::LegacyInbox
            },
        )?;
        if let Some(id) = req.task_id.as_deref() {
            let task = self.task(&grant, &req.chat_id, id)?;
            data["stop"] = self
                .store
                .with_connection(|db| Ok(stop_preview(host, db, &task)))
                .map_err(failed)??;
        }
        grant.check(host)?;
        Ok(data)
    }

    pub(super) fn stop_chain(&self, host: &Host, req: Address) -> Outcome {
        let grant = req.grant(host)?;
        let task = self.task(
            &grant,
            &req.chat_id,
            req.task_id.as_deref().ok_or(ActionError::InvalidPayload)?,
        )?;
        self.store
            .update_with_tx(host, ID, |state: &mut Settings, tx| {
                grant.check(host)?;
                let approved = req.proof.as_deref().ok_or(ActionError::InvalidPayload)?;
                if stop_preview(host, tx, &task)?["proof"] != approved {
                    return Err(ActionError::Busy);
                }
                tx.execute(
                    "INSERT OR IGNORE INTO inf_control_stopped(root) VALUES (?1)",
                    [&task.root],
                )
                .map_err(failed)?;
                state.revision += 1;
                Ok(json!(true))
            })
    }
}

// Show every affected chat, even if the request came from a single worker.
// Only the built-in UI gets this projection. A new message, a retitled
// target or a change of active turns invalidates an outstanding review.
fn stop_preview(host: &Host, db: &Connection, task: &Task) -> Outcome {
    task.check(db)?;
    let index = Index::read(host, &task.grant).map_err(|_| ActionError::Unavailable)?;
    let mut statement = db
        .prepare(
            "SELECT id,source,destination,status FROM inf_control_mail
         WHERE root=?1 AND status<>'removed' ORDER BY seq",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map([&task.root], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
            ))
        })
        .map_err(failed)?;
    let mut targets = BTreeMap::new();
    let mut history = Sha256::new();
    for row in rows {
        let row = row.map_err(failed)?;
        history.update(json!(row).to_string());
        let (_, from, to, _) = row;
        for id in [from, to] {
            if let Entry::Vacant(entry) = targets.entry(id) {
                let chat = index
                    .chat(entry.key())
                    .map_err(|_| ActionError::Unavailable)?;
                entry.insert(json!({"id":chat.id, "title":chat.title}));
            }
        }
    }
    let proof = super::digest(json!([
        task.grant,
        task.id,
        host.phone_id(),
        hex::encode(history.finalize()),
        targets
    ]));
    Ok(json!({"proof":proof, "targets":targets.into_values().collect::<Vec<_>>()}))
}

impl Source {
    fn can_reply_to(&self, task: &Task) -> bool {
        self.task.as_ref().is_none_or(|assigned| {
            self.root == task.root
                && (assigned == &task.id || (self.coordinator && self.chat == task.owner.id))
        })
    }
}
