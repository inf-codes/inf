use super::{Request, Turn, TurnStatus};
use crate::{
    chats::{self, Author},
    storage::Store,
};
use anyhow::Result;
use inf_codes_sync::{ActionError, Host, Outcome};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

pub(super) fn restore(store: &Store) -> Result<(BTreeMap<String, Turn>, BTreeSet<String>)> {
    let (turns, disabled) = store.with_connection(|db| {
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS provider_settings (
                 id TEXT PRIMARY KEY, enabled INTEGER NOT NULL
             );
             CREATE TABLE IF NOT EXISTS provider_turns (
                 request_id TEXT PRIMARY KEY, turn_id TEXT NOT NULL UNIQUE,
                 chat_id TEXT NOT NULL, provider TEXT NOT NULL,
                 prompt_id INTEGER NOT NULL, state TEXT NOT NULL,
                 active INTEGER NOT NULL, native_session TEXT,
                 UNIQUE(chat_id,prompt_id)
             );
             CREATE UNIQUE INDEX IF NOT EXISTS one_active_turn
                 ON provider_turns(chat_id) WHERE active=1;
             CREATE INDEX IF NOT EXISTS native_sessions
                 ON provider_turns(chat_id,provider,prompt_id) WHERE native_session IS NOT NULL;
             UPDATE provider_turns SET active=0, state=json_set(state,'$.status','interrupted')
                 WHERE active=1;",
        )?;
        let turns = db
            .prepare(
                "SELECT chat_id,state FROM provider_turns
             WHERE (chat_id,prompt_id) IN (
                SELECT chat_id,MAX(prompt_id) FROM provider_turns GROUP BY chat_id
             )",
            )?
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let disabled = db
            .prepare("SELECT id FROM provider_settings WHERE enabled=0")?
            .query_map([], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<_>>()?;
        Ok((turns, disabled))
    })?;
    let turns = turns
        .into_iter()
        .map(|(chat, json)| Ok((chat, serde_json::from_str(&json)?)))
        .collect::<Result<_>>()?;
    Ok((turns, disabled))
}

pub(crate) fn busy(db: &Connection, id: &str) -> Result<bool, ActionError> {
    if !db
        .table_exists(None, "provider_turns")
        .map_err(|_| ActionError::Failed)?
    {
        return Ok(false);
    }
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM provider_turns WHERE chat_id=?1 AND active=1)",
        [id],
        |row| row.get(0),
    )
    .map_err(|_| ActionError::Failed)
}

pub(super) fn toggle(store: &Store, id: &str, enabled: bool) -> Result<(), ActionError> {
    store
        .with_connection(|db| {
            db.execute(
                "INSERT INTO provider_settings(id,enabled) VALUES (?1,?2)
         ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled",
                params![id, enabled],
            )
        })
        .map(|_| ())
        .map_err(|_| ActionError::Failed)
}

// A lost acknowledgement must never submit a second (possibly billable) turn.
// Reusing a key with a different request is a conflict, not a way to read a chat.
pub(super) fn replay(store: &Store, request: &Request) -> Result<Option<Value>, ActionError> {
    let receipt = store
        .with_connection(|db| {
            db.query_row(
                "SELECT t.chat_id,t.state,m.id,m.text,m.created_at FROM provider_turns t
         JOIN chat_messages m ON m.chat_id=t.chat_id AND m.id=t.prompt_id
         WHERE t.request_id=?1",
                [&request.request_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, i64>(4)?,
                    ))
                },
            )
            .optional()
        })
        .map_err(|_| ActionError::Failed)?;
    let Some((chat, state, id, text, created_at)) = receipt else {
        return Ok(None);
    };
    let turn: Turn = serde_json::from_str(&state).map_err(|_| ActionError::Failed)?;
    if chat != request.id
        || text != request.text
        || turn.provider != request.provider
        || turn.model != request.model
        || turn.effort != request.effort
        || turn.service_tier != request.service_tier
    {
        return Err(ActionError::InvalidPayload);
    }
    Ok(Some(
        json!({"id":id,"text":text,"role":"user","createdAt":created_at,"turnId":turn.id}),
    ))
}

pub(super) fn session(
    store: &Store,
    chat: &str,
    provider: &str,
) -> Result<Option<String>, ActionError> {
    store
        .with_connection(|db| {
            db.query_row(
                "SELECT native_session FROM provider_turns
         WHERE chat_id=?1 AND provider=?2 AND native_session IS NOT NULL
         ORDER BY prompt_id DESC LIMIT 1",
                params![chat, provider],
                |row| row.get(0),
            )
            .optional()
        })
        .map_err(|_| ActionError::Failed)
}

pub(super) fn save_session(store: &Store, turn: &str, session: &str) -> Result<(), ActionError> {
    store
        .with_connection(|db| {
            db.execute(
                "UPDATE provider_turns SET native_session=?2 WHERE turn_id=?1 AND active=1",
                params![turn, session],
            )
        })
        .map_err(|_| ActionError::Failed)
        .and_then(|n| {
            if n == 1 {
                Ok(())
            } else {
                Err(ActionError::Failed)
            }
        })
}

pub(super) fn begin(store: &Store, host: &Host, request: &Request, turn: &Turn) -> Outcome {
    let state = serde_json::to_string(turn).map_err(|_| ActionError::Failed)?;
    chats::append(
        store,
        host,
        &request.id,
        request.text.clone(),
        Author::Prompt(&turn.id),
        |tx, prompt| {
            tx.execute(
                "INSERT INTO provider_turns(request_id,turn_id,chat_id,provider,prompt_id,state,active)
                 VALUES (?1,?2,?3,?4,?5,?6,1)",
                params![request.request_id, turn.id, request.id, turn.provider, prompt, state],
            ).map_err(|_| ActionError::Failed)?;
            Ok(())
        },
    )
}

pub(super) fn finish(
    store: &Store,
    host: &Host,
    chat: &str,
    turn: &Turn,
    answer: String,
) -> Result<(), ActionError> {
    let state = serde_json::to_string(turn).map_err(|_| ActionError::Failed)?;
    let settle = |db: &Connection| {
        let n = db.execute(
            "UPDATE provider_turns SET state=?2,active=0 WHERE turn_id=?1 AND active=1",
            params![turn.id, state],
        )?;
        if n != 1 {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        Ok(())
    };
    if answer.trim().is_empty() || matches!(turn.status, TurnStatus::Interrupted) {
        return store
            .with_connection(settle)
            .map_err(|_| ActionError::Failed);
    }
    chats::append(
        store,
        host,
        chat,
        answer,
        Author::Assistant(&turn.id),
        |tx, _| settle(tx).map_err(|_| ActionError::Failed),
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use inf_codes_providers::Engine;
    use inf_codes_sync::Action;
    use std::sync::Arc;

    fn open(store: &Arc<Store>) -> Host {
        let mut host = Host::default();
        chats::install(&mut host, store.clone()).unwrap();
        crate::providers::install(&mut host, store.clone(), Engine::empty()).unwrap();
        host
    }

    fn request(host: &Host) -> (Value, Request) {
        let chat = host
            .dispatch(Action {
                plugin: "chats".into(),
                action: "create".into(),
                payload: json!({"title":"Test"}),
            })
            .unwrap();
        let payload = json!({
            "id":chat["id"], "provider":"local", "text":"question", "requestId":"once",
            "model":"demo", "effort":"medium", "serviceTier":"default"
        });
        (payload.clone(), serde_json::from_value(payload).unwrap())
    }

    #[test]
    fn reopening_interrupts_unfinished_turns_without_replaying_or_exposing_the_native_session() {
        let store = Arc::new(Store::memory().unwrap());
        let host = open(&store);
        let (payload, request) = request(&host);
        let turn = request.new_turn().unwrap();
        let receipt = begin(&store, &host, &request, &turn).unwrap();
        save_session(&store, &turn.id, "private-session").unwrap();
        toggle(&store, "disabled", false).unwrap();
        drop(host);

        let reopened = open(&store);
        let snapshot = reopened.snapshot();
        let current = &snapshot.plugins["providers"]["turns"][&request.id];
        assert_eq!(current["status"], "interrupted");
        assert_eq!(current["model"], "demo");
        assert_eq!(current["effort"], "medium");
        assert_eq!(current["serviceTier"], "default");
        assert!(!current.to_string().contains("private-session"));
        assert_eq!(
            session(&store, &request.id, "local").unwrap().as_deref(),
            Some("private-session")
        );
        assert_eq!(session(&store, &request.id, "other").unwrap(), None);
        assert_eq!(session(&store, "other", "local").unwrap(), None);
        assert_eq!(
            save_session(&store, &turn.id, "new"),
            Err(ActionError::Failed)
        );
        assert!(restore(&store).unwrap().1.contains("disabled"));
        // A retry can recover the same receipt even when the binary has gone away.
        let retry = reopened
            .dispatch(Action {
                plugin: "providers".into(),
                action: "send".into(),
                payload,
            })
            .unwrap();
        assert_eq!(retry, receipt);
        assert_eq!(reopened.snapshot(), snapshot);
        let history = reopened
            .dispatch(Action {
                plugin: "chats".into(),
                action: "messages".into(),
                payload: json!({"id":request.id}),
            })
            .unwrap();
        assert_eq!(history["messages"], json!([receipt]));
    }

    #[test]
    fn rejected_journal_write_rolls_back_the_message_receipt_and_counter_together() {
        for operation in ["INSERT", "UPDATE"] {
            let store = Arc::new(Store::memory().unwrap());
            let host = open(&store);
            let (_, request) = request(&host);
            let mut turn = request.new_turn().unwrap();
            let receipt = if operation == "UPDATE" {
                Some(begin(&store, &host, &request, &turn).unwrap())
            } else {
                None
            };
            let before = host.snapshot();
            store
                .with_connection(|db| {
                    db.execute_batch(&format!(
                        "CREATE TRIGGER reject_journal BEFORE {operation} ON provider_turns
                 BEGIN SELECT RAISE(ABORT, 'reject'); END;"
                    ))
                })
                .unwrap();
            if operation == "INSERT" {
                assert_eq!(
                    begin(&store, &host, &request, &turn),
                    Err(ActionError::Failed)
                );
            } else {
                turn.status = TurnStatus::Completed;
                assert_eq!(
                    finish(&store, &host, &request.id, &turn, "answer".into()),
                    Err(ActionError::Failed)
                );
            }
            assert_eq!(host.snapshot(), before);
            assert_eq!(replay(&store, &request).unwrap(), receipt);
            let count: i64 = store
                .with_connection(|db| {
                    db.query_row("SELECT count(*) FROM chat_messages", [], |row| row.get(0))
                })
                .unwrap();
            assert_eq!(count, i64::from(receipt.is_some()));
        }
    }
}
