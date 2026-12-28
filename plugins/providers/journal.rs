use super::{Request, Turn, TurnStatus};
use crate::{
    chats::{self, Author},
    storage::Store,
};
use anyhow::Result;
use inf_codes_sync::{ActionError, Host};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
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
                 history TEXT NOT NULL DEFAULT '{}',
                 UNIQUE(chat_id,prompt_id)
             );
             CREATE TABLE IF NOT EXISTS provider_steers (
                 request_id TEXT PRIMARY KEY, chat_id TEXT NOT NULL,
                 turn_id TEXT NOT NULL, text TEXT NOT NULL, accepted INTEGER
             );
             CREATE TABLE IF NOT EXISTS provider_images (
                 turn_id TEXT NOT NULL, image_id TEXT NOT NULL, data BLOB NOT NULL,
                 PRIMARY KEY (turn_id, image_id)
             ) WITHOUT ROWID;
             CREATE TABLE IF NOT EXISTS provider_forks (
                 request_id TEXT PRIMARY KEY, source TEXT NOT NULL,
                 turn_id TEXT NOT NULL, title TEXT NOT NULL, receipt TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS provider_ancestry (
                 turn_id TEXT PRIMARY KEY, prompt_id INTEGER NOT NULL,
                 state TEXT NOT NULL, history TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS retired_forks (
                 digest BLOB PRIMARY KEY
             ) WITHOUT ROWID;
             CREATE UNIQUE INDEX IF NOT EXISTS one_active_turn
                 ON provider_turns(chat_id) WHERE active=1;
             CREATE INDEX IF NOT EXISTS native_sessions
                 ON provider_turns(chat_id,provider,prompt_id) WHERE native_session IS NOT NULL;
             UPDATE provider_turns SET active=0, state=json_set(state,'$.status','interrupted')
                 WHERE active=1;",
        )?;
        if !db.column_exists(None, "provider_turns", "history")? {
            db.execute_batch(
                "ALTER TABLE provider_turns ADD COLUMN history TEXT NOT NULL DEFAULT '{}'",
            )?;
        }
        // Old journals could end with a cancelled queue entry or an
        // interrupted request. Resolve those chats in the same query, using
        // only run metadata. A present null is an explicit "no launch".
        let turns = db
            .prepare(
                "WITH latest AS (
                    SELECT chat_id,state FROM provider_turns
                    WHERE (chat_id,prompt_id) IN (
                        SELECT chat_id,MAX(prompt_id) FROM provider_turns GROUP BY chat_id
                    )
                 ), legacy AS (
                    SELECT chat_id,MAX(prompt_id) AS prompt_id FROM provider_turns
                    WHERE chat_id IN (
                        SELECT chat_id FROM latest
                        WHERE json_type(state,'$.lastRunProvider') IS NULL
                          AND json_extract(state,'$.status')<>'completed'
                    ) AND (native_session IS NOT NULL
                           OR json_extract(state,'$.status')='completed'
                           OR json_extract(state,'$.activityRevision')>0
                           OR json_type(state,'$.usage')='object')
                    GROUP BY chat_id
                 )
                 SELECT latest.chat_id,latest.state,run.provider FROM latest
                 LEFT JOIN legacy USING(chat_id)
                 LEFT JOIN provider_turns AS run USING(chat_id,prompt_id)",
            )?
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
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
        .map(|(chat, json, previous)| {
            let mut turn = Turn::from_record(&json)?;
            if turn.last_run_provider.is_none() {
                turn.last_run_provider = if turn.status == TurnStatus::Completed {
                    Some(turn.provider.clone())
                } else {
                    previous
                };
            }
            Ok((chat, turn))
        })
        .collect::<Result<_>>()?;
    Ok((turns, disabled))
}

pub(crate) fn fork_parents(db: &Connection) -> Result<BTreeMap<String, String>, ActionError> {
    db.prepare("SELECT json_extract(receipt, '$.id'), source FROM provider_forks")
        .and_then(|mut stmt| {
            stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
                .collect()
        })
        .map_err(|_| ActionError::Failed)
}

pub(super) fn retired_fork(store: &Store, request_id: &str) -> Result<bool, ActionError> {
    let digest = Sha256::digest(request_id.as_bytes());
    store
        .with_connection(|db| {
            db.query_row(
                "SELECT EXISTS(SELECT 1 FROM retired_forks WHERE digest=?1)",
                [digest.as_slice()],
                |row| row.get(0),
            )
        })
        .map_err(|_| ActionError::Failed)
}

pub(super) fn delete_chat(tx: &rusqlite::Transaction<'_>, chat: &str) -> Result<(), ActionError> {
    purge(tx, chat).map_err(|_| ActionError::Failed)
}

fn purge(db: &Connection, chat: &str) -> rusqlite::Result<()> {
    // A user removing a participant revokes every outstanding wakeup in
    // that chain. Keep spent IDs and counts, never a hidden transcript.
    if db.table_exists(None, "inf_control_mail")? {
        db.execute(
            "INSERT OR IGNORE INTO inf_control_stopped(root)
             SELECT root FROM inf_control_mail WHERE source=?1 OR destination=?1",
            [chat],
        )?;
        db.execute(
            "UPDATE inf_control_mail SET data='{}', status='removed'
             WHERE source=?1 OR destination=?1",
            [chat],
        )?;
    }
    // Older turns retain their IDs in a branch. Their bytes belong to every
    // transcript with the original prompt, including surviving descendants.
    db.execute(
        "DELETE FROM provider_images AS i
         WHERE i.turn_id IN (SELECT turn_id FROM chat_messages WHERE chat_id=?1)
           AND NOT EXISTS (SELECT 1 FROM chat_messages m
             WHERE m.turn_id=i.turn_id AND m.chat_id<>?1 AND m.role='user')",
        [chat],
    )?;
    // Older turns copied into an independent branch still have their original
    // IDs. Retain only the details required by another transcript. No native
    // session, request receipt or owner metadata crosses into this table.
    db.execute(
        "INSERT INTO provider_ancestry(turn_id,prompt_id,state,history)
         SELECT turn_id,prompt_id,state,history FROM provider_turns t
         WHERE chat_id=?1 AND EXISTS (
            SELECT 1 FROM chat_messages m WHERE m.chat_id<>?1
            AND m.id=t.prompt_id AND m.turn_id=t.turn_id
         )",
        [chat],
    )?;
    db.execute(
        "DELETE FROM provider_ancestry AS t
         WHERE t.turn_id IN (SELECT turn_id FROM chat_messages WHERE chat_id=?1)
           AND NOT EXISTS (
              SELECT 1 FROM chat_messages m WHERE m.chat_id<>?1
              AND m.id=t.prompt_id AND m.turn_id=t.turn_id
           )",
        [chat],
    )?;
    // A replay of a fork request targets the surviving parent and could
    // otherwise resurrect a deleted child. Keep an opaque spent key only.
    let mut keys = db.prepare(
        "SELECT request_id FROM provider_forks WHERE source=?1
         OR request_id IN (SELECT request_id FROM provider_turns WHERE chat_id=?1)",
    )?;
    for key in keys.query_map([chat], |row| row.get::<_, String>(0))? {
        let digest = Sha256::digest(key?.as_bytes());
        db.execute(
            "INSERT OR IGNORE INTO retired_forks(digest) VALUES (?1)",
            [digest.as_slice()],
        )?;
    }
    db.execute(
        "DELETE FROM provider_forks WHERE source=?1
         OR request_id IN (SELECT request_id FROM provider_turns WHERE chat_id=?1)",
        [chat],
    )?;
    db.execute("DELETE FROM provider_steers WHERE chat_id=?1", [chat])?;
    db.execute("DELETE FROM provider_turns WHERE chat_id=?1", [chat])?;
    Ok(())
}

pub(crate) fn busy(db: &Connection, id: &str) -> Result<bool, ActionError> {
    if !db
        .table_exists(None, "provider_turns")
        .map_err(|_| ActionError::Failed)?
    {
        return Ok(false);
    }
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM provider_turns WHERE chat_id=?1 AND active=1)
            OR EXISTS(SELECT 1 FROM provider_turns t
                      JOIN provider_forks f ON f.request_id=t.request_id
                      WHERE f.source=?1 AND t.active=1)",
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
                    let chat = row.get::<_, String>(0)?;
                    let id = row.get::<_, i64>(2)?;
                    let files = chats::attachments::list(db, &chat, id)?;
                    Ok((
                        chat,
                        row.get::<_, String>(1)?,
                        id,
                        row.get::<_, String>(3)?,
                        row.get::<_, i64>(4)?,
                        files,
                    ))
                },
            )
            .optional()
        })
        .map_err(|_| ActionError::Failed)?;
    let Some((chat, state, id, text, created_at, files)) = receipt else {
        return Ok(None);
    };
    let turn: Turn = serde_json::from_str(&state).map_err(|_| ActionError::Failed)?;
    if chat != request.id
        || text != request.text
        || turn.skills != request.skills
        || !files.iter().map(|file| &file.id).eq(&request.attachments)
        || turn.provider != request.provider
        || turn.model != request.model
        || turn.effort != request.effort
        || turn.service_tier != request.service_tier
        || turn.prompt_mode != request.prompt_mode
        || turn.permission_mode != request.permission_mode
        || turn.session_options != request.session_options
        || turn.retry_of != request.retry_of
        || turn.fork_of.is_some()
    {
        return Err(ActionError::InvalidPayload);
    }
    let mut receipt =
        json!({"id":id,"text":text,"role":"user","createdAt":created_at,"turnId":turn.id});
    if !files.is_empty() {
        receipt["attachments"] = json!(files);
    }
    Ok(Some(receipt))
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

pub(super) fn begin(
    store: &Store,
    host: &Host,
    request: &Request,
    turn: &Turn,
) -> Result<(Value, Vec<inf_codes_providers::Attachment>), ActionError> {
    let state = serde_json::to_string(turn).map_err(|_| ActionError::Failed)?;
    chats::append(
        store,
        host,
        &request.id,
        request.text.clone(),
        Author::Prompt {
            turn: &turn.id,
            automation: request.automation.as_ref(),
            attachments: &request.attachments,
            retry_of: request.retry_of.as_deref(),
            from_question: request.from_question,
        },
        |tx, prompt| {
            if let Some(ticket) = &request.automation {
                ticket.bind(tx, host, &turn.id)?;
            }
            if let Some(ticket) = &request.control {
                ticket.bind(tx, host, &turn.id)?;
            }
            tx.execute(
                "INSERT INTO provider_turns(request_id,turn_id,chat_id,provider,prompt_id,state,active)
                 VALUES (?1,?2,?3,?4,?5,?6,1)",
                params![request.request_id, turn.id, request.id, turn.provider, prompt, state],
            ).map_err(|_| ActionError::Failed)?;
            Ok(())
        },
    )
}

// Keep the launch through a restart even before the first stream event.
pub(super) fn record_launch(store: &Store, turn: &str) -> Result<(), ActionError> {
    let updated = store
        .with_connection(|db| {
            db.execute(
                "UPDATE provider_turns SET state=json_set(state,'$.lastRunProvider',provider)
                 WHERE turn_id=?1 AND active=1",
                [turn],
            )
        })
        .map_err(|_| ActionError::Failed)?;
    if updated != 1 {
        return Err(ActionError::Failed);
    }
    Ok(())
}

pub(super) fn finish(
    store: &Store,
    host: &Host,
    chat: &str,
    turn: &Turn,
    answer: String,
) -> Result<(), ActionError> {
    let state = serde_json::to_string(turn).map_err(|_| ActionError::Failed)?;
    let history = serde_json::to_string(&turn.history).map_err(|_| ActionError::Failed)?;
    let settle = |db: &Connection| {
        if turn.delegated {
            db.execute(
                "UPDATE inf_control_mail SET status=?2 WHERE turn_id=?1 AND status='admitted'",
                params![turn.id, json!(turn.status).as_str()],
            )?;
        }
        let n = db.execute(
            "UPDATE provider_turns SET state=?2,history=?3,active=0 WHERE turn_id=?1 AND active=1",
            params![turn.id, state, history],
        )?;
        if n != 1 {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        Ok(())
    };
    if (answer.trim().is_empty()
        && !turn.control.as_ref().is_some_and(|offer| offer.has_card())
        && (!turn.history.has_image() || turn.error.as_deref() == Some("storage_failed")))
        || matches!(turn.status, TurnStatus::Interrupted)
    {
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
        |tx, id| {
            if turn.status == TurnStatus::Completed
                && let Some(offer) = &turn.control
            {
                offer.save(tx, host, id)?;
            }
            settle(tx).map_err(|_| ActionError::Failed)
        },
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
        let limits = crate::concurrency_limit::install(&mut host, store.clone()).unwrap();
        crate::providers::install(&mut host, store.clone(), Engine::empty(), limits).unwrap();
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
            "model":"demo", "effort":"medium", "serviceTier":"default",
            "promptMode":"plan", "sessionOptions":{"thinking":true}
        });
        (payload.clone(), serde_json::from_value(payload).unwrap())
    }

    #[test]
    fn child_patch_snapshots_replace_only_their_own_step_and_survive_reopening() {
        let store = Arc::new(Store::memory().unwrap());
        let host = open(&store);
        let (payload, request) = request(&host);
        let mut turn = request.new_turn().unwrap();
        let (receipt, _) = begin(&store, &host, &request, &turn).unwrap();
        for id in ["one", "two"] {
            turn.activity(json!({"kind":"subagent","id":id,"status":"running"}));
        }
        let edit = |child: &str, step: u32, n: u32| {
            let text = format!("+{child}/{step}/{n}\n{}", "+const x = 1;\n".repeat(500));
            json!({"kind":"subagent","id":child,"status":"running",
                   "step":{"id":step,"kind":"edit","status":"completed"},
                   "blocks":[{"kind":"diff","text":text}]})
        };
        turn.activity(edit("one", 1, 0));
        let at = json!(turn.history)["events"][2]["activity"]["at"].clone();
        turn.activity(json!({"kind":"diff","text":"+parent"}));
        for n in 1..=64 {
            turn.activity(edit("one", 2, n));
            turn.activity(edit("two", 1, n));
            turn.activity(edit("one", 1, n));
            if n == 32 {
                turn.activity(json!({"kind":"output","id":"command","text":"between"}));
                turn.checkpoint(&store).unwrap();
            }
        }
        turn.checkpoint(&store).unwrap();
        let saved = json!(turn.history);
        assert_eq!(saved["truncated"], false);
        assert_eq!(saved["events"].as_array().unwrap().len(), 7);
        assert_eq!(saved["events"][2]["activity"]["at"], at);
        drop(host);

        for _ in 0..2 {
            let restored = open(&store);
            let retry = restored
                .dispatch(Action {
                    plugin: "providers".into(),
                    action: "send".into(),
                    payload: payload.clone(),
                })
                .unwrap();
            assert_eq!(retry, receipt);
            let snapshot = restored.snapshot();
            assert!(
                !snapshot.plugins["providers"]["turns"][&request.id]
                    .to_string()
                    .contains("blocks")
            );
            let details = restored
                .dispatch(Action {
                    plugin: "providers".into(),
                    action: "details".into(),
                    payload: json!({"id":request.id,"turnId":turn.id}),
                })
                .unwrap();
            assert_eq!(details["status"], "interrupted");
            assert_eq!(details["events"], saved["events"]);
            let rows = &details["activities"];
            assert_eq!(rows[3]["text"], "+parent");
            assert_eq!(rows[6]["text"], "between");
            for (index, id, step) in [(2, "one", 1), (4, "one", 2), (5, "two", 1)] {
                assert_eq!(rows[index]["blocks"], edit(id, step, 64)["blocks"]);
            }
        }
    }

    #[test]
    fn image_bytes_and_their_timeline_reference_survive_a_full_log_and_reopening() {
        let store = Arc::new(Store::memory().unwrap());
        let host = open(&store);
        let (_, request) = request(&host);
        let mut turn = request.new_turn().unwrap();
        begin(&store, &host, &request, &turn).unwrap();
        turn.history.thinking(&"x".repeat(192 * 1024 - 48));
        for _ in 0..24 {
            turn.activity(json!({"kind":"output","id":"cmd","text":"z".repeat(8100)}));
        }
        let turn_id = turn.id.clone();
        let read = |action: &str, host: &Host| {
            let mut payload = json!({"id":request.id,"turnId":turn_id});
            if action == "image" {
                payload["imageId"] = json!("image-1");
                payload["offset"] = json!(0);
            }
            host.dispatch(Action {
                plugin: "providers".into(),
                action: action.into(),
                payload,
            })
            .unwrap()
        };
        for status in ["generating", "completed"] {
            turn.record_activity(json!({"kind":"imageGeneration","id":"image-1","status":status}));
        }
        turn.checkpoint_with_image(&store, Some(("image-1", b"stored")))
            .unwrap();
        turn.status = TurnStatus::Completed;
        finish(&store, &host, &request.id, &turn, String::new()).unwrap();
        drop(host);
        let restored = open(&store);
        let details = read("details", &restored);
        assert_eq!(details["truncated"], true);
        let mut images = details["activities"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|row| row["kind"] == "imageGeneration");
        assert_eq!(images.next().unwrap()["status"], "completed");
        assert!(images.next().is_none());
        assert_eq!(read("image", &restored)["data"], "c3RvcmVk");
    }

    #[test]
    fn recovery_distinguishes_a_queued_request_from_a_launch_before_the_first_event() {
        let store = Arc::new(Store::memory().unwrap());
        let host = open(&store);
        let (_, mut request) = request(&host);
        let mut queued = request.new_turn().unwrap();
        queued.last_run_provider = Some("previous".into());
        begin(&store, &host, &request, &queued).unwrap();
        drop(host);

        let host = open(&store);
        let row = &host.snapshot().plugins["providers"]["turns"][&request.id];
        assert_eq!(row["status"], "interrupted");
        assert_eq!(row["lastRunProvider"], "previous");
        request.request_id = "next".into();
        let turn = request.new_turn().unwrap();
        begin(&store, &host, &request, &turn).unwrap();
        record_launch(&store, &turn.id).unwrap();
        drop(host);

        let host = open(&store);
        let row = &host.snapshot().plugins["providers"]["turns"][&request.id];
        assert_eq!(row["status"], "interrupted");
        assert_eq!(row["lastRunProvider"], "local");
        assert_eq!(record_launch(&store, &turn.id), Err(ActionError::Failed));
    }

    #[test]
    fn legacy_queue_cancellation_preserves_the_latest_proven_run() {
        let store = Arc::new(Store::memory().unwrap());
        let host = open(&store);
        let (_, mut request) = request(&host);
        for (provider, status) in [
            ("first", TurnStatus::Completed),
            ("second", TurnStatus::Interrupted),
            ("queued", TurnStatus::Cancelled),
        ] {
            request.provider = provider.into();
            request.request_id = provider.into();
            let mut turn = request.new_turn().unwrap();
            begin(&store, &host, &request, &turn).unwrap();
            if provider == "second" {
                save_session(&store, &turn.id, "test-session").unwrap();
            }
            turn.status = status;
            finish(&store, &host, &request.id, &turn, String::new()).unwrap();
        }
        drop(host);
        store
            .with_connection(|db| {
                db.execute(
                    "UPDATE provider_turns SET state=json_remove(state,'$.lastRunProvider')",
                    [],
                )
            })
            .unwrap();

        let host = open(&store);
        let row = &host.snapshot().plugins["providers"]["turns"][&request.id];
        assert_eq!(row["provider"], "queued");
        assert_eq!(row["status"], "cancelled");
        assert_eq!(row["lastRunProvider"], "second");
        assert!(!row.to_string().contains("test-session"));
    }

    #[test]
    fn recovery_preserves_the_original_grant_and_legacy_turns_remain_unspecified() {
        let store = Arc::new(Store::memory().unwrap());
        let host = open(&store);
        let (_, mut request) = request(&host);
        let mut old = request.new_turn().unwrap();
        begin(&store, &host, &request, &old).unwrap();
        old.status = TurnStatus::Completed;
        finish(&store, &host, &request.id, &old, "done".into()).unwrap();

        request.request_id = "explicit".into();
        request.permission_mode = Some(inf_codes_providers::PermissionMode::Full);
        let granted = request.new_turn().unwrap();
        let (receipt, _) = begin(&store, &host, &request, &granted).unwrap();
        drop(host);

        let restored = open(&store);
        let current = &restored.snapshot().plugins["providers"]["turns"][&request.id];
        assert_eq!(current["status"], "interrupted");
        assert_eq!(current["permissionMode"], "full");
        let details = |turn: &Turn| {
            restored
                .dispatch(Action {
                    plugin: "providers".into(),
                    action: "details".into(),
                    payload: json!({"id":request.id, "turnId":turn.id}),
                })
                .unwrap()
        };
        assert!(details(&old).get("permissionMode").is_none());
        assert_eq!(details(&granted)["permissionMode"], "full");
        assert_eq!(replay(&store, &request).unwrap(), Some(receipt));
        request.permission_mode = None;
        assert_eq!(replay(&store, &request), Err(ActionError::InvalidPayload));
    }

    #[test]
    fn interrupted_attachment_turn_replays_a_private_receipt_without_the_original_upload() {
        let store = Arc::new(Store::memory().unwrap());
        let host = open(&store);
        let (mut payload, mut request) = request(&host);
        let file = "ac26279e-6cc3-4ad0-8565-b9505abc206b";
        host.dispatch(Action {
            plugin: "chats".into(),
            action: "upload".into(),
            payload: json!({"id":request.id,"uploadId":file,"name":"private.txt",
                "mimeType":"text/plain","offset":0,"size":2,"data":"aGk="}),
        })
        .unwrap();
        request.attachments.push(file.into());
        payload["attachments"] = json!(request.attachments);
        let turn = request.new_turn().unwrap();
        let (receipt, files) = begin(&store, &host, &request, &turn).unwrap();
        assert_eq!(files[0].data, b"hi");
        drop(host);

        let restarted = open(&store);
        let before = restarted.snapshot();
        let snapshot = serde_json::to_string(&before).unwrap();
        assert!(!snapshot.contains(file) && !snapshot.contains("private.txt"));
        let replayed = restarted
            .dispatch(Action {
                plugin: "providers".into(),
                action: "send".into(),
                payload,
            })
            .unwrap();
        assert_eq!(replayed, receipt);
        assert_eq!(restarted.snapshot(), before);
        assert_eq!(receipt["attachments"][0]["id"], file);
        let bytes = restarted
            .dispatch(Action {
                plugin: "chats".into(),
                action: "attachment".into(),
                payload: json!({
                    "id":request.id, "messageId":receipt["id"],
                    "attachmentId":file, "offset":0
                }),
            })
            .unwrap();
        assert_eq!(bytes, json!({"data":"aGk="}));
    }

    #[test]
    fn reopening_interrupts_unfinished_turns_without_replaying_or_exposing_the_native_session() {
        let store = Arc::new(Store::memory().unwrap());
        let host = open(&store);
        let (payload, request) = request(&host);
        let mut turn = request.new_turn().unwrap();
        let (receipt, _) = begin(&store, &host, &request, &turn).unwrap();
        turn.history.thinking("preserved");
        turn.history
            .record(json!({"type":"tool","tool":{"id":"a","name":"read","status":"pending"}}));
        turn.history
            .record(json!({"type":"usage","usage":{"input":2,"output":1}}));
        turn.activity(json!({"kind":"subagent","id":"first","status":"running","task":"Inspect"}));
        turn.activity(json!({"kind":"subagent","id":"first","status":"waiting"}));
        turn.activity(
            json!({"kind":"subagent","id":"second","status":"completed","result":"Ready"}),
        );
        turn.checkpoint(&store).unwrap();
        save_session(&store, &turn.id, "private-session").unwrap();
        toggle(&store, "disabled", false).unwrap();
        drop(host);

        let reopened = open(&store);
        let snapshot = reopened.snapshot();
        let current = &snapshot.plugins["providers"]["turns"][&request.id];
        assert_eq!(current["status"], "interrupted");
        assert_eq!(current["activityRevision"], 3);
        assert_eq!(
            current["subagents"],
            json!([
                {"id":"first","status":"interrupted","task":"Inspect","position":{"offset":0,"order":1}},
                {"id":"second","status":"completed","result":"Ready","position":{"offset":0,"order":2}}
            ])
        );
        assert_eq!(current["model"], "demo");
        assert_eq!(current["effort"], "medium");
        assert_eq!(current["serviceTier"], "default");
        assert_eq!(current["promptMode"], "plan");
        assert_eq!(current["sessionOptions"], json!({"thinking":true}));
        assert!(!current.to_string().contains("private-session"));
        assert!(!current.to_string().contains("preserved"));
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
        let details = reopened
            .dispatch(Action {
                plugin: "providers".into(),
                action: "details".into(),
                payload: json!({"id":request.id,"turnId":turn.id}),
            })
            .unwrap();
        assert_eq!(details["status"], "interrupted");
        assert_eq!(details["subagents"], current["subagents"]);
        assert_eq!(details["thinking"], "preserved");
        assert_eq!(details["tools"][0]["id"], "a");
        assert_eq!(details["usage"], json!({"input":2,"output":1}));
        assert!(!details.to_string().contains("private-session"));
    }

    #[test]
    fn children_survive_a_full_timeline_and_a_later_turn_without_leaking_into_it() {
        let store = Arc::new(Store::memory().unwrap());
        let host = open(&store);
        let (_, mut request) = request(&host);
        let mut first = request.new_turn().unwrap();
        begin(&store, &host, &request, &first).unwrap();
        // Fill the portion of the journal available to ordinary events.
        first.history.thinking(&"x".repeat(192 * 1024 - 48));
        first.history.advance("ans");
        first.activity(json!({"kind":"subagent","id":"worker","task":"Review","status":"running"}));
        first.activity(
            json!({"kind":"subagent","id":"worker","status":"completed","result":"Done"}),
        );
        first.activities.clear();
        first.status = TurnStatus::Completed;
        finish(&store, &host, &request.id, &first, "answer".into()).unwrap();
        drop(host);

        let expected = json!([{
            "id":"worker","status":"completed","task":"Review","result":"Done",
            "position":{"offset":3,"order":1}
        }]);
        let host = open(&store);
        assert_eq!(
            host.snapshot().plugins["providers"]["turns"][&request.id]["subagents"],
            expected
        );
        request.request_id = "second".into();
        let mut next = request.new_turn().unwrap();
        begin(&store, &host, &request, &next).unwrap();
        next.status = TurnStatus::Completed;
        finish(&store, &host, &request.id, &next, "next".into()).unwrap();
        drop(host);

        let host = open(&store);
        let current = &host.snapshot().plugins["providers"]["turns"][&request.id];
        assert_eq!(current["id"], next.id);
        assert!(current.get("subagents").is_none());
        let details = host
            .dispatch(Action {
                plugin: "providers".into(),
                action: "details".into(),
                payload: json!({"id":request.id,"turnId":first.id}),
            })
            .unwrap();
        assert_eq!(details["truncated"], true);
        assert_eq!(details["activities"], json!([]));
        assert_eq!(details["subagents"], expected);
        assert_eq!(details["activityRevision"], 2);
    }

    #[test]
    fn migration_keeps_completed_details_and_marks_an_oversized_timeline_as_truncated() {
        let store = Arc::new(Store::memory().unwrap());
        store
            .with_connection(|db| {
                db.execute_batch(
                    "CREATE TABLE provider_turns (
                request_id TEXT PRIMARY KEY, turn_id TEXT NOT NULL UNIQUE,
                chat_id TEXT NOT NULL, provider TEXT NOT NULL, prompt_id INTEGER NOT NULL,
                state TEXT NOT NULL, active INTEGER NOT NULL, native_session TEXT,
                UNIQUE(chat_id,prompt_id)
             );",
                )
            })
            .unwrap();
        let host = open(&store);
        let (_, mut request) = request(&host);
        let mut first = request.new_turn().unwrap();
        begin(&store, &host, &request, &first).unwrap();
        first.history.thinking("initial");
        first.history.thinking(" details");
        first.activity(json!({"kind":"diff","path":"src/lib.rs","text":"diff".repeat(3000)}));
        first.activities.clear();
        first
            .history
            .record(json!({"type":"tool","tool":{"id":"x","name":"edit","status":"pending"}}));
        first
            .history
            .record(json!({"type":"tool","tool":{"id":"x","name":"edit","status":"completed"}}));
        first.history.thinking(&"x".repeat(220 * 1024));
        first.status = TurnStatus::Completed;
        finish(&store, &host, &request.id, &first, "answer".into()).unwrap();
        request.request_id = "next".into();
        request.text = "next".into();
        let mut second = request.new_turn().unwrap();
        begin(&store, &host, &request, &second).unwrap();
        second.status = TurnStatus::Failed;
        second.error = Some("provider_disconnected".into());
        finish(&store, &host, &request.id, &second, String::new()).unwrap();
        drop(host);

        let reopened = open(&store);
        assert_eq!(
            reopened.snapshot().plugins["providers"]["turns"][&request.id]["id"],
            second.id
        );
        let details = reopened
            .dispatch(Action {
                plugin: "providers".into(),
                action: "details".into(),
                payload: json!({"id":request.id,"turnId":first.id}),
            })
            .unwrap();
        assert_eq!(details["status"], "completed");
        assert_eq!(details["thinking"], "initial details");
        assert_eq!(
            details["tools"],
            json!([{"id":"x","name":"edit","status":"completed"}])
        );
        assert_eq!(details["events"].as_array().unwrap().len(), 4);
        assert_eq!(details["activityRevision"], 1);
        assert_eq!(details["activities"][0]["path"], "lib.rs");
        assert_eq!(
            details["activities"][0]["text"].as_str().unwrap().len(),
            12000
        );
        assert_eq!(details["truncated"], true);
    }

    #[test]
    fn rejected_journal_write_rolls_back_the_message_receipt_and_counter_together() {
        for operation in ["INSERT", "UPDATE"] {
            let store = Arc::new(Store::memory().unwrap());
            let host = open(&store);
            let (_, request) = request(&host);
            let mut turn = request.new_turn().unwrap();
            let receipt = if operation == "UPDATE" {
                Some(begin(&store, &host, &request, &turn).unwrap().0)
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
                    begin(&store, &host, &request, &turn).map(|result| result.0),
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
