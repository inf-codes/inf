//! A model cannot construct an approval. Review payloads are reconstructed
//! from private rows written with the original, successful assistant message.
use super::{
    ActionError, Arc, Change, Chat, Connection, Edit, Grant, Host, ID, Index, OptionalExtension,
    Outcome, Plan, Runtime, Settings, Source, ToolResult, Transaction, Value, chats, digest,
    failed, json, mail, now, params, random_id, receipt,
};
use crate::projects::worktrees;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub(super) struct Proposal {
    key: String,
    secret: String,
    expires: u64,
    plan: Plan,
}

impl Proposal {
    pub fn new(key: &str, plan: Plan) -> ToolResult<Self> {
        Ok(Self {
            key: key.to_owned(),
            secret: random_id().map_err(|_| super::UNAVAILABLE)?,
            expires: now() + 15 * 60 * 1000,
            plan,
        })
    }

    fn proof(&self, host: &Host) -> String {
        digest(json!([self.secret, self.key, host.phone_id()]))
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub(super) struct Card {
    links: Vec<String>,
    proposals: Vec<Proposal>,
    pub result: Option<Value>,
    pub problem: Option<String>,
}

impl Card {
    pub fn present(&self) -> bool {
        !self.links.is_empty()
            || !self.proposals.is_empty()
            || self.result.is_some()
            || self.problem.is_some()
    }

    // Reserve room before the host can create a chat or enqueue a model call.
    // An existing link is reusable even when the response is full.
    pub fn with_link<T>(
        &mut self,
        chat: &str,
        accept: impl FnOnce() -> ToolResult<T>,
    ) -> ToolResult<T> {
        let new = !self.links.iter().any(|id| id == chat);
        if new && self.links.len() >= 16 {
            return Err("Too many links in one response.");
        }
        let result = accept()?;
        if new {
            self.links.push(chat.into());
        }
        Ok(result)
    }

    pub fn offer(&mut self, proposal: Proposal) -> ToolResult<()> {
        if self.proposals.len() >= 4 {
            return Err("At most four proposals per response.");
        }
        self.proposals.push(proposal);
        Ok(())
    }

    pub fn save(&self, db: &Connection, source: &Source, id: i64) -> Result<(), ActionError> {
        let mut card = self.clone();
        let created: i64 = db
            .query_row(
                "SELECT created_at FROM chat_messages
                 WHERE chat_id=?1 AND id=?2 AND role='assistant' AND turn_id=?3",
                params![source.chat, id, source.turn],
                |r| r.get(0),
            )
            .map_err(failed)?;
        // The assistant row itself advances the current chat by one message.
        // No other change to the expected target is authorized by this write.
        for proposal in &mut card.proposals {
            let chat = &mut proposal.plan.chat;
            if chat.id == source.chat && chat.message_count + 1 == id {
                chat.updated_at = created;
                chat.message_count = id;
            }
        }
        let data = json!([source, card]).to_string();
        db.execute(
            "UPDATE chat_messages SET inf_control=?3 WHERE chat_id=?1 AND id=?2",
            params![source.chat, id, data],
        )
        .map_err(failed)?;
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Review {
    node_id: String,
    scope: String,
    chat_id: String,
    turn_id: String,
    proof: Option<String>,
}

fn read(db: &Connection, host: &Host, req: &Review) -> Result<(Source, Card), ActionError> {
    let grant = Grant::read(host)?;
    if req.scope != grant.scope || req.node_id != grant.node {
        return Err(ActionError::Forbidden);
    }
    let raw: String = db
        .query_row(
            "SELECT m.inf_control FROM chat_messages m
        JOIN provider_turns t ON t.chat_id=m.chat_id AND t.turn_id=m.turn_id
        WHERE m.role='assistant' AND m.chat_id=?1 AND m.turn_id=?2
        AND t.active=0 AND json_extract(t.state,'$.status')='completed'
        AND json_extract(t.state,'$.forkOf') IS NULL AND m.inf_control IS NOT NULL",
            params![req.chat_id, req.turn_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(failed)?
        .ok_or(ActionError::Unavailable)?;
    let (source, card): (Source, Card) =
        serde_json::from_str(&raw).map_err(|_| ActionError::Failed)?;
    if source.grant != grant || source.chat != req.chat_id || source.turn != req.turn_id {
        return Err(ActionError::Forbidden);
    }
    Ok((source, card))
}

impl Runtime {
    fn card(&self, host: &Host, req: &Review) -> Result<(Source, Card), ActionError> {
        self.store
            .with_connection(|db| Ok(read(db, host, req)))
            .map_err(failed)?
    }

    pub(super) fn review(&self, host: &Host, req: Review) -> Outcome {
        if req.proof.is_some() {
            return Err(ActionError::InvalidPayload);
        }
        let (source, card) = self.card(host, &req)?;
        let index = Index::read(host, &source.grant).map_err(|_| ActionError::Unavailable)?;
        let mut links = card.links;
        let mut problem = card.problem;
        let mut drafts = Vec::new();
        for proposal in card.proposals {
            let plan = &proposal.plan;
            let (spent, live) = self
                .store
                .with_connection(|db| {
                    let status = db
                        .query_row(
                            "SELECT status FROM inf_control_receipts WHERE id=?1",
                            [&proposal.key],
                            |r| r.get::<_, String>(0),
                        )
                        .optional()?;
                    let live = status.is_none() && verify(host, db, &source, &proposal).is_ok();
                    Ok((status, live))
                })
                .map_err(failed)?;
            if spent.as_deref() == Some("done") {
                links.push(plan.chat.id.clone());
                continue;
            }
            if plan
                .worktree
                .as_ref()
                .is_some_and(|tree| tree.access.check(host).is_err())
            {
                // Replacing an installation revokes the old plan and its
                // private paths. Other results in this card remain usable.
                problem = Some("stale".into());
                continue;
            }
            let valid = live
                && (plan.fresh() || index.chat(&plan.chat.id) == Ok(&plan.chat))
                && plan
                    .project
                    .as_ref()
                    .is_none_or(|p| index.project_by_id(Some(&p.id)) == Some(p));
            let title = if let Change::Edit(Edit::Rename(name)) = &plan.change {
                Some(name)
            } else {
                None
            };
            let tree = plan.worktree.as_ref().map(worktrees::Plan::details);
            drafts.push(json!({
                "proof":valid.then(||proposal.proof(host)), "expiresAt":proposal.expires,
                "action":plan.action(),"id":plan.chat.id,"title":plan.chat.title,
                "newTitle":title, "message":plan.message(), "agent":plan.agent,
                "project":plan.project,"worktree":tree,
                "uncertain":spent.as_deref()==Some("reserved"),
                "declined":spent.as_deref()==Some("declined")
            }));
        }
        let links = links
            .into_iter()
            .filter_map(|id| {
                let row = index.chat(&id).ok()?;
                Some(json!({"id":id,"title":row.title,"projectId":row.project_id}))
            })
            .collect::<Vec<_>>();
        source.grant.check(host)?;
        Ok(
            json!({"nodeId":req.node_id,"scope":req.scope,"chatId":req.chat_id,"turnId":req.turn_id,
            "proposals":drafts,"links":links,"result":card.result,"problem":problem}),
        )
    }

    // Both decisions consume the same unique key. A stale confirmation on
    // another device cannot revive a declined action, even after a restart.
    pub(super) fn decline(&self, host: &Host, req: Review) -> Outcome {
        let proof = req.proof.as_ref().ok_or(ActionError::InvalidPayload)?;
        let (source, card) = self.card(host, &req)?;
        let proposal = card
            .proposals
            .iter()
            .find(|p| p.proof(host) == *proof)
            .ok_or(ActionError::Forbidden)?;
        self.store
            .update_with_tx(host, ID, |state: &mut Settings, tx| {
                source.check(host, tx, true)?;
                let inserted = tx
                    .execute(
                        "INSERT OR IGNORE INTO inf_control_receipts(id,source,target,status)
                     VALUES (?1,?2,?3,'declined')",
                        params![proposal.key, source.chat, proposal.plan.chat.id],
                    )
                    .map_err(failed)?;
                if inserted == 1 {
                    state.revision += 1;
                } else {
                    let declined: bool = tx
                        .query_row(
                            "SELECT status='declined' FROM inf_control_receipts
                         WHERE id=?1 AND source=?2",
                            params![proposal.key, source.chat],
                            |row| row.get(0),
                        )
                        .map_err(failed)?;
                    if !declined {
                        return Err(ActionError::Busy);
                    }
                }
                Ok(json!(true))
            })
    }

    fn check_model(&self, plan: &Plan) -> Result<(), ActionError> {
        if let Some(mut agent) = plan.agent.clone() {
            self.validate_agent(&mut agent, plan.project.as_ref())
                .map_err(|_| ActionError::Unavailable)?;
            if Some(&agent) != plan.agent.as_ref() {
                return Err(ActionError::Unavailable);
            }
        }
        Ok(())
    }

    pub(super) fn confirm(self: &Arc<Self>, host: &Host, req: Review) -> Outcome {
        let proof = req.proof.as_ref().ok_or(ActionError::InvalidPayload)?;
        let (source, card) = self.card(host, &req)?;
        let proposal = card
            .proposals
            .iter()
            .find(|p| p.proof(host) == *proof)
            .ok_or(ActionError::Forbidden)?;
        let index = Index::read(host, &source.grant).map_err(|_| ActionError::Unavailable)?;
        if let Some((_, receipt)) = self.receipt(&source, &proposal.key, &index)? {
            return Ok(receipt);
        }
        let mut plan = proposal.plan.clone();
        let check = || {
            self.store
                .with_connection(|db| Ok(verify(host, db, &source, proposal)))
                .map_err(failed)?
        };
        check()?;
        self.check_model(&plan)?;
        if let Some(tree) = &plan.worktree {
            let project = plan.project.as_ref().ok_or(ActionError::Unavailable)?;
            // Reserve only after re-reading Git, immediately before the first
            // side effect. Never redo a checkout with an uncertain outcome.
            let reserve = || {
                self.store
                    .with_connection(|db| {
                        Ok(verify(host, db, &source, proposal).and_then(|_| {
                            db.execute(
                                "INSERT INTO inf_control_receipts(id,source,target,status)
                        VALUES (?1,?2,?3,'reserved')",
                                params![proposal.key, source.chat, plan.chat.id],
                            )
                            .map_err(|_| ActionError::Busy)?;
                            Ok(())
                        }))
                    })
                    .map_err(failed)?
            };
            let id = tree.materialize(&self.store, host, &project.id, reserve, check)?;
            let index = Index::read(host, &source.grant).map_err(|_| ActionError::Unavailable)?;
            plan.project = Some(
                index
                    .project_by_id(Some(&id))
                    .ok_or(ActionError::Unavailable)?
                    .clone(),
            );
            plan.chat.project_id = Some(id);
            self.check_model(&plan)?;
            tree.check_checkout(host)?;
        }
        self.commit_control(host, &source, &proposal.key, &plan, Some(proposal))
            .map(|(receipt, _)| receipt)
    }

    pub(super) fn commit_control(
        self: &Arc<Self>,
        host: &Host,
        source: &Source,
        key: &str,
        plan: &Plan,
        approval: Option<&Proposal>,
    ) -> Result<(Value, Chat), ActionError> {
        let index = Index::read(host, &source.grant).map_err(|_| ActionError::Unavailable)?;
        let ticket = plan
            .message()
            .map(|body| self.prepare_ticket(source, key, plan, body, &index))
            .transpose()?;
        if let Some(ticket) = &ticket {
            ticket.check_checkout(host)?;
        }
        let guard = |tx: &Transaction<'_>| {
            if let Some(review) = approval {
                verify(host, tx, source, review)?;
            } else {
                source.check(host, tx, false)?;
            }
            if let Some(project) = &plan.project {
                project.check(tx)?;
            }
            if let Some(agent) = &plan.agent {
                if !host.subscribe().borrow().plugins["providers"]["items"]
                    .as_array()
                    .is_some_and(|items| {
                        items.iter().any(|p| {
                            p["id"] == agent.provider
                                && p["enabled"] == true
                                && p["available"] == true
                        })
                    })
                {
                    return Err(ActionError::Unavailable);
                }
            }
            let task = ticket.as_ref().map(|t| &t.task.id);
            let changed = if approval.is_some_and(|p| p.plan.worktree.is_some()) {
                tx.execute(
                    "UPDATE inf_control_receipts SET status='done',task=?4 WHERE id=?1
                    AND source=?2 AND target=?3 AND status='reserved'",
                    params![key, source.chat, plan.chat.id, task],
                )
            } else {
                tx.execute(
                    "INSERT OR IGNORE INTO inf_control_receipts(id,source,target,status,task)
                    VALUES (?1,?2,?3,'done',?4)",
                    params![key, source.chat, plan.chat.id, task],
                )
            }
            .map_err(failed)?;
            if changed != 1 {
                return Err(ActionError::Busy);
            }
            if let Some(ticket) = &ticket {
                ticket.stage(tx)?;
                if matches!(plan.change, Change::Start(_)) {
                    ticket.track_worker(tx, host, &source.turn)?;
                }
            }
            Ok(())
        };
        let row = match &plan.change {
            Change::Create | Change::Start(_) => {
                let data = chats::create(&self.store, host, plan.chat.clone(), guard)?;
                serde_json::from_value::<Chat>(data).map_err(|_| ActionError::Failed)?
            }
            Change::Edit(edit) => {
                let data =
                    chats::edit(&self.store, host, &plan.chat.id, edit.clone(), |tx, row| {
                        if row != &plan.chat {
                            return Err(ActionError::Busy);
                        }
                        guard(tx)
                    })?;
                serde_json::from_value::<Chat>(data).map_err(|_| ActionError::Failed)?
            }
            Change::Send { .. } => {
                self.store
                    .update_with_tx(host, ID, |state: &mut Settings, tx| {
                        let index = Index::read(host, &source.grant)
                            .map_err(|_| ActionError::Unavailable)?;
                        if index.chat(&plan.chat.id) != Ok(&plan.chat) {
                            return Err(ActionError::Busy);
                        }
                        guard(tx)?;
                        state.revision += 1;
                        Ok(Value::Null)
                    })?;
                plan.chat.clone()
            }
        };
        let answer = receipt(&index, &row, ticket.as_ref().map(|t| t.task.id.as_str()));
        if let Some(ticket) = ticket {
            self.wake_control(host);
            self.deliver(host, ticket);
        }
        Ok((answer, row))
    }
}

fn verify(
    host: &Host,
    db: &Connection,
    source: &Source,
    proposal: &Proposal,
) -> Result<(), ActionError> {
    if now() >= proposal.expires {
        return Err(ActionError::Unavailable);
    }
    source.check(host, db, true)?;
    if let Some(tree) = &proposal.plan.worktree {
        tree.access.check(host)?;
    }
    if proposal.plan.message().is_some() {
        mail::check_capacity(db, &source.root, source.began, &source.grant)?;
    } else if proposal.plan.worktree.is_some() {
        mail::check_chain(db, &source.root, source.began)?;
    }
    if let Some(project) = &proposal.plan.project {
        project.check(db)?;
    }
    Ok(())
}
