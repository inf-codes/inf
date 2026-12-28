use super::{
    PermissionMode, Request, Runtime, State, Turn, TurnStatus, chats, journal, parse, random_id,
    valid,
};
use anyhow::Result;
use inf_codes_sync::{ActionError, Host, Outcome};
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::json;
use std::{sync::Arc, time::Duration};
use tokio::runtime::Handle;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Retry {
    id: String,
    turn_id: String,
    request_id: String,
    permission_mode: Option<PermissionMode>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Steer {
    id: String,
    turn_id: String,
    request_id: String,
    text: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Fork {
    id: String,
    turn_id: String,
    request_id: String,
    title: String,
}

impl State {
    pub(super) fn busy(&self, chat: &str) -> bool {
        self.turns
            .get(chat)
            .is_some_and(|turn| turn.status.active())
            || self.forks.values().any(|source| source == chat)
    }

    pub(super) fn at_capacity(&self) -> bool {
        self.running.len() + self.forks.len() >= super::MAX_RUNNING
    }
}

impl Runtime {
    pub(super) fn register_actions(self: &Arc<Self>, host: &mut Host) -> Result<()> {
        let runtime = self.clone();
        host.register("providers", "details", move |_, payload| {
            runtime.details(parse(payload)?)
        })?;
        let runtime = self.clone();
        host.register_query("providers", "image", move |_, payload| {
            runtime.read_image(parse(payload)?)
        })?;
        let runtime = self.clone();
        host.register("providers", "answer", move |host, payload| {
            runtime.answer(host, parse(payload)?)
        })?;
        let runtime = self.clone();
        host.register("providers", "steer", move |_, payload| {
            runtime.steer(parse(payload)?)
        })?;
        let runtime = self.clone();
        host.register("providers", "retry", move |host, payload| {
            runtime.retry(host, parse(payload)?)
        })?;
        let runtime = self.clone();
        host.register("providers", "fork", move |host, payload| {
            runtime.fork(host, parse(payload)?)
        })?;
        Ok(())
    }

    fn retry(self: &Arc<Self>, host: &Host, req: Retry) -> Outcome {
        let (state, text, attachments) = self
            .store
            .with_connection(|db| {
                db.query_row(
                    "SELECT t.state, m.text, m.id FROM provider_turns t
                 JOIN chat_messages m ON m.chat_id=t.chat_id AND m.id=t.prompt_id
                 WHERE t.chat_id=?1 AND t.turn_id=?2 AND t.active=0",
                    params![req.id, req.turn_id],
                    |row| {
                        let attachments = chats::attachments::list(db, &req.id, row.get(2)?)?
                            .into_iter()
                            .map(|file| file.id)
                            .collect();
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            attachments,
                        ))
                    },
                )
                .optional()
            })
            .map_err(|_| ActionError::Failed)?
            .ok_or(ActionError::Unavailable)?;
        let turn: Turn = serde_json::from_str(&state).map_err(|_| ActionError::Failed)?;
        // A task retry must not turn an agent message into a fresh user
        // request with a new budget or a broader set of tools.
        if turn.delegated {
            return Err(ActionError::Forbidden);
        }
        self.start(
            host,
            Request {
                id: req.id,
                automation: None,
                control: None,
                retry_of: Some(req.turn_id),
                // Retry only the original text loaded from the local journal.
                from_question: text.chars().count() > chats::TEXT_LIMIT,
                text,
                attachments,
                request_id: req.request_id,
                provider: turn.provider,
                skills: turn.skills,
                model: turn.model,
                effort: turn.effort,
                service_tier: turn.service_tier,
                prompt_mode: turn.prompt_mode,
                // The original grant applied only to the original turn.
                permission_mode: req.permission_mode,
                session_options: turn.session_options,
            },
        )
    }

    fn steer(&self, req: Steer) -> Outcome {
        if !valid(&req.request_id, 128)
            || req.text.trim().is_empty()
            || req.text.chars().count() > chats::TEXT_LIMIT
        {
            return Err(ActionError::InvalidPayload);
        }
        let mut state = self.state.lock().expect("provider state");
        let previous = self
            .store
            .with_connection(|db| {
                db.query_row(
                    "SELECT chat_id=?2 AND turn_id=?3 AND text=?4, accepted
                 FROM provider_steers WHERE request_id=?1",
                    params![req.request_id, req.id, req.turn_id, req.text],
                    |row| Ok((row.get::<_, bool>(0)?, row.get::<_, Option<bool>>(1)?)),
                )
                .optional()
            })
            .map_err(|_| ActionError::Failed)?;
        if let Some((matches, accepted)) = previous {
            return match (matches, accepted) {
                (false, _) => Err(ActionError::InvalidPayload),
                (_, Some(true)) => Ok(json!(true)),
                (_, Some(false)) => Err(ActionError::Unavailable),
                (_, None) => Err(ActionError::OutcomeUnknown),
            };
        }
        let control = state.control(&req.id, &req.turn_id)?;
        if state.turns[&req.id].status != TurnStatus::Running {
            return Err(ActionError::Busy);
        }
        // Persist the key before injecting text. An unknown delivery must
        // never cause the next client request to inject the same text twice.
        self.store
            .with_connection(|db| {
                db.execute(
                    "INSERT INTO provider_steers(request_id,chat_id,turn_id,text)
                     VALUES (?1,?2,?3,?4)",
                    params![req.request_id, req.id, req.turn_id, req.text],
                )
            })
            .map_err(|_| ActionError::Failed)?;
        let accepted = control.steer(req.text.clone());
        self.store
            .with_connection(|db| {
                db.execute(
                    "UPDATE provider_steers SET accepted=?2 WHERE request_id=?1",
                    params![req.request_id, accepted],
                )
            })
            .map_err(|_| ActionError::OutcomeUnknown)?;
        if !accepted {
            return Err(ActionError::Unavailable);
        }
        let turn = state.turns.get_mut(&req.id).expect("live turn");
        turn.history.record(json!({"type":"steer","text":req.text}));
        turn.checkpoint(&self.store)
            .map_err(|_| ActionError::OutcomeUnknown)?;
        Ok(json!(true))
    }

    fn fork(self: &Arc<Self>, host: &Host, req: Fork) -> Outcome {
        if !valid(&req.request_id, 128) {
            return Err(ActionError::InvalidPayload);
        }
        let mut state = self.state.lock().expect("provider state");
        if journal::retired_fork(&self.store, &req.request_id)? {
            return Err(ActionError::Unavailable);
        }
        let previous = self
            .store
            .with_connection(|db| {
                db.query_row(
                    "SELECT source=?2 AND turn_id=?3 AND title=?4, receipt
                 FROM provider_forks WHERE request_id=?1",
                    params![req.request_id, req.id, req.turn_id, req.title],
                    |row| Ok((row.get::<_, bool>(0)?, row.get::<_, String>(1)?)),
                )
                .optional()
            })
            .map_err(|_| ActionError::Failed)?;
        if let Some((matches, receipt)) = previous {
            if !matches {
                return Err(ActionError::InvalidPayload);
            }
            return serde_json::from_str(&receipt).map_err(|_| ActionError::Failed);
        }
        if state.busy(&req.id) || state.at_capacity() || state.forks.len() >= 4 {
            return Err(ActionError::Busy);
        }
        let parent = state
            .turns
            .get(&req.id)
            .filter(|t| t.id == req.turn_id && t.status == TurnStatus::Completed)
            .ok_or(ActionError::Unavailable)?;
        state.available(&parent.provider)?;
        let engine = self.chat_engine(&req.id)?;
        if !engine.has_bridge(&parent.provider) {
            return Err(ActionError::Unavailable);
        }
        let provider = parent.provider.clone();
        let native =
            journal::session(&self.store, &req.id, &provider)?.ok_or(ActionError::Unavailable)?;
        let runtime = Handle::try_current().map_err(|_| ActionError::Unavailable)?;
        let chat = random_id()?;
        let mut turn = parent.clone();
        turn.automation_proposal = None;
        turn.offer = Default::default();
        turn.control = None;
        turn.delegated = false;
        turn.automated = false;
        turn.question = None;
        turn.id = random_id()?;
        turn.fork_of = Some(req.turn_id.clone());
        turn.retry_of = None;
        turn.permission_mode = None;
        turn.status = TurnStatus::Running;
        let snapshot = serde_json::to_string(&turn).map_err(|_| ActionError::Failed)?;
        let receipt = chats::fork(
            &self.store,
            host,
            &req.id,
            &chat,
            &req.title,
            |tx, receipt| {
                tx.execute(
                    "UPDATE chat_messages SET turn_id=?1 WHERE chat_id=?2 AND turn_id=?3",
                    params![turn.id, chat, req.turn_id],
                )
                .map_err(|_| ActionError::Failed)?;
                // No other session from the parent is carried into this chat.
                let count = tx
                    .execute(
                        "INSERT INTO provider_turns(
                         request_id,turn_id,chat_id,provider,prompt_id,state,active,history
                     )
                     SELECT ?1,?2,?3,provider,prompt_id,?4,1,history FROM provider_turns
                     WHERE turn_id=?5 AND chat_id=?6 AND active=0",
                        params![req.request_id, turn.id, chat, snapshot, req.turn_id, req.id],
                    )
                    .map_err(|_| ActionError::InvalidPayload)?;
                if count != 1 {
                    return Err(ActionError::Unavailable);
                }
                tx.execute(
                    "INSERT INTO provider_images(turn_id,image_id,data)
                     SELECT ?1,image_id,data FROM provider_images WHERE turn_id=?2",
                    params![turn.id, req.turn_id],
                )
                .map_err(|_| ActionError::Failed)?;
                tx.execute(
                    "INSERT INTO provider_forks(request_id,source,turn_id,title,receipt)
                 VALUES (?1,?2,?3,?4,?5)",
                    params![
                        req.request_id,
                        req.id,
                        req.turn_id,
                        req.title,
                        receipt.to_string()
                    ],
                )
                .map_err(|_| ActionError::Failed)?;
                Ok(())
            },
        )?;
        state.forks.insert(chat.clone(), req.id);
        state.turns.insert(chat.clone(), turn);
        let visible = state.publish(host).is_ok();
        let manager = self.clone();
        let host = host.clone();
        runtime.spawn(async move {
            let session = if visible {
                tokio::time::timeout(
                    Duration::from_secs(20),
                    engine.fork(&provider, &native, &chat),
                )
                .await
                .ok()
                .and_then(Result::ok)
                .filter(|session| valid(session, 256) && *session != native)
            } else {
                None
            };
            manager.finish_fork(&host, &chat, session.as_deref());
        });
        Ok(receipt)
    }

    fn finish_fork(&self, host: &Host, chat: &str, session: Option<&str>) {
        let mut state = self.state.lock().expect("provider state");
        state.forks.remove(chat);
        let turn = state.turns.get_mut(chat).expect("pending fork");
        if session.is_some() {
            turn.status = TurnStatus::Completed;
        } else {
            turn.status = TurnStatus::Failed;
            turn.error = Some("fork_unavailable".into());
        }
        let updated = self.store.with_connection(|db| {
            db.execute(
                "UPDATE provider_turns SET native_session=?2, state=?3,active=0
             WHERE turn_id=?1 AND active=1",
                params![turn.id, session, json!(turn).to_string()],
            )
        });
        if !matches!(updated, Ok(1)) {
            turn.status = TurnStatus::Failed;
            turn.error = Some("storage_failed".into());
        }
        let _ = state.publish(host);
    }
}
