use super::{
    Connection, Core, Error, OptionalExtension, Result, Submission, Value, emit, json, message,
    params, turn,
};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::sync::MutexGuard;

// Bound the entire metadata snapshot below the worker frame budget, even
// when a custom policy imposes no per-chat limit. IDs are host-generated.
const MAX_SNAPSHOT_ROWS: i64 = 8192;
const READY: &str = "SELECT id,chat_id FROM pending_turns p
    WHERE paused=0 AND NOT EXISTS (
        SELECT 1 FROM turns WHERE chat_id=p.chat_id AND status IN ('running','waiting_for_input')
    )";

pub(super) fn busy(db: &Connection, chat: &str) -> Result<bool> {
    Ok(db
        .prepare_cached(
            "SELECT 1 FROM turns WHERE chat_id=?1 AND status IN ('running','waiting_for_input')
         UNION ALL SELECT 1 FROM pending_turns WHERE chat_id=?1 AND paused=0",
        )?
        .exists([chat])?)
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
enum Placement {
    Start {},
    Enqueue {},
    Busy {},
    Full {},
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Selection {
    #[serde(deserialize_with = "Deserialize::deserialize")]
    id: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub(super) enum Settlement {
    Pause {},
    Resume {},
    Keep {},
}

impl Settlement {
    pub(super) fn apply(self, db: &Connection, key: &str) -> Result<()> {
        let paused = match self {
            Self::Pause {} => true,
            Self::Resume {} => false,
            Self::Keep {} => return Ok(()),
        };
        db.execute(
            "UPDATE pending_turns SET paused=?1 WHERE chat_id=(SELECT chat_id FROM turns WHERE id=?2)",
            params![paused, key],
        )?;
        Ok(())
    }
}

fn counts(db: &Connection, chat: &str) -> Result<(i64, i64)> {
    Ok(db.query_row(
        "SELECT count(*), count(*) FILTER (WHERE paused=0) FROM pending_turns WHERE chat_id=?",
        [chat],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?)
}

impl Core {
    // Every writer of pending rows and active slots holds this gate. No DB
    // lock is held across a plugin invocation, including during cancellation.
    pub(super) fn should_enqueue(
        &self,
        gate: &MutexGuard<'_, ()>,
        chat: &str,
        enqueue: bool,
    ) -> Result<bool> {
        let (active, pending, unpaused, ready) = {
            let db = self.0.db.read()?;
            let active = db.prepare_cached("SELECT 1 FROM turns WHERE chat_id=? AND status IN ('running','waiting_for_input')")?.exists([chat])?;
            let (pending, unpaused) = counts(&db, chat)?;
            let ready = db.prepare_cached(READY)?.exists([])?;
            (active, pending, unpaused, ready)
        };
        let capacity = !active && self.admits_turn(gate)?;
        // A minimal host without a scheduler only exposes immediate starts.
        if !self.has_scheduler() {
            if active {
                return Err(Error::new("chat_busy", "A turn is active"));
            }
            if capacity && !ready && pending == 0 {
                return Ok(false);
            }
            return Err(Error::new("queue_unavailable", "No queue policy installed"));
        }
        let decision = self.queue_decision(gate,json!({"event":"submit","chatId":chat,"active":active,
            "pending":pending,"unpaused":unpaused,"ready":ready,"capacity":capacity,"enqueue":enqueue}))?;
        match decision {
            Placement::Start {} if capacity => Ok(false),
            Placement::Start {} => Err(Error::new("invalid_policy", "No available execution slot")),
            Placement::Busy {} => Err(Error::new(
                "chat_busy",
                "A turn is already active or queued",
            )),
            Placement::Full {} => Err(Error::new("queue_full", "Chat queue is full")),
            Placement::Enqueue {} => {
                let size: i64 =
                    self.0
                        .db
                        .read()?
                        .query_row("SELECT count(*) FROM pending_turns", [], |r| r.get(0))?;
                if size >= MAX_SNAPSHOT_ROWS {
                    return Err(Error::new(
                        "queue_full",
                        "Node queue resource limit reached",
                    ));
                }
                Ok(true)
            }
        }
    }

    pub(super) fn settlement(
        &self,
        gate: &MutexGuard<'_, ()>,
        key: &str,
        status: &str,
    ) -> Result<Settlement> {
        let (chat, pending, unpaused) = {
            let db = self.0.db.read()?;
            let Some(chat) = db.query_row("SELECT chat_id FROM turns WHERE id=? AND status IN ('running','waiting_for_input')",
                [key], |r|r.get::<_,String>(0)).optional()? else {return Ok(Settlement::Keep {})};
            let (pending, unpaused) = counts(&db, &chat)?;
            (chat, pending, unpaused)
        };
        if pending == 0 {
            return Ok(Settlement::Keep {});
        }
        // A broken hook must never prevent stopping the active turn or
        // authorize execution of its pending messages.
        Ok(self
            .queue_decision(
                gate,
                json!({"event":"settled","chatId":chat,"status":status,
            "pending":pending,"unpaused":unpaused}),
            )
            .unwrap_or_else(|_| {
                eprintln!("Invalid queue decision; holding pending turns");
                Settlement::Pause {}
            }))
    }
}

fn fingerprint(input: &str, options: &str) -> Vec<u8> {
    Sha256::new()
        .chain_update((input.len() as u64).to_le_bytes())
        .chain_update(input)
        .chain_update(options)
        .finalize()
        .to_vec()
}

impl Submission<'_> {
    // Generation pins are added after deduplication. Retrying an operation
    // must not bind it to a newer plugin or revive a cancelled request.
    pub(super) fn previous(&self, db: &Connection) -> Result<Option<Value>> {
        let previous = db.query_row(
            "SELECT id, chat_id=?1 AND input=?2 AND provider_id=?3 AND json_remove(options,'$.skillBindings')=?4
                     AND json_extract(report,'$.origin') IS NULL, NULL
             FROM turns WHERE initiator=?5 AND operation_id=?6
             UNION ALL SELECT id, chat_id=?1 AND input=?2 AND provider_id=?3 AND json_remove(options,'$.skillBindings')=?4, NULL
             FROM pending_turns WHERE initiator=?5 AND operation_id=?6
             UNION ALL SELECT id, chat_id=?1 AND provider_id=?3, fingerprint
             FROM cancelled_queue WHERE initiator=?5 AND operation_id=?6",
            params![self.chat, self.text, self.provider, self.options, self.initiator, self.operation],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?, r.get::<_, Option<Vec<u8>>>(2)?))
        ).optional()?;
        let Some((id, same, digest)) = previous else {
            return Ok(None);
        };
        if !same || digest.is_some_and(|v| v != fingerprint(self.text, self.options)) {
            return Err(Error::new(
                "operation_conflict",
                "Operation ID reused for different input",
            ));
        }
        receipt(db, &id).map(Some)
    }
}

// Pending work is queryable by ID, but doesn't enter conversation history,
// consume an active slot or expose option bytes before it starts.
pub(crate) fn receipt(db: &Connection, key: &str) -> Result<Value> {
    let result = db.query_row(
        "SELECT chat_id,provider_id,initiator,status,node_id,options FROM (
            SELECT chat_id,provider_id,initiator,'queued' AS status,options FROM pending_turns WHERE id=?1
            UNION ALL SELECT chat_id,provider_id,initiator,'cancelled','{}' FROM cancelled_queue WHERE id=?1
        ) JOIN identity WHERE chat_id IN (SELECT id FROM chats WHERE deleted=0)",
        [key], |r| Ok((json!({
            "id":key,"chatId":r.get::<_,String>(0)?,"providerId":r.get::<_,String>(1)?,
            "initiator":r.get::<_,String>(2)?,"status":r.get::<_,String>(3)?,
            "executionNodeId":r.get::<_,String>(4)?,"createdAt":null,"error":null,
            "question":null,"interactionId":null,"images":[],"attachments":[],
        }), r.get::<_,String>(5)?))
    ).optional()?;
    let Some((mut result, options)) = result else {
        return turn(db, key);
    };
    let options: Value = serde_json::from_str(&options)?;
    for key in [
        "model",
        "effort",
        "permission",
        "promptMode",
        "sessionOptions",
        "serviceTier",
        "retryOf",
    ] {
        if let Some(value) = options.get(key) {
            result[key] = value.clone();
        }
    }
    if let Some(files) = options["attachments"].as_array() {
        if files
            .first()
            .is_some_and(|file| file.get("uploadId").is_some())
        {
            result["attachmentsChunked"] = json!(true);
        }
        result["attachments"] = Value::Array(
            files
                .iter()
                .map(|file| json!({"name":file["name"],"mime":file["mime"]}))
                .collect(),
        );
    }
    Ok(result)
}

pub(super) fn withdraw(db: &Connection, key: &str, chat: Option<&str>) -> Result<bool> {
    let pending = db
        .query_row(
            "SELECT chat_id,input,json_remove(options,'$.skillBindings') FROM pending_turns
         WHERE id=?1 AND (?2 IS NULL OR chat_id=?2)",
            params![key, chat],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )
        .optional()?;
    let Some((chat, input, options)) = pending else {
        return Ok(false);
    };
    db.execute(
        "INSERT INTO cancelled_queue(id,chat_id,provider_id,initiator,operation_id,fingerprint)
         SELECT id,chat_id,provider_id,initiator,operation_id,? FROM pending_turns WHERE id=?",
        params![fingerprint(&input, &options), key],
    )?;
    db.execute("DELETE FROM turn_uploads WHERE turn_id=?", [key])?;
    db.execute("DELETE FROM pending_turns WHERE id=?", [key])?;
    emit(db, "turn.dequeued", json!({"id":key,"chatId":chat}))?;
    Ok(true)
}

// A restart invalidates live sessions and grants. Preserve unsent messages
// for explicit retry without ever dispatching them under a new session.
pub(crate) fn interrupt_queue(db: &Connection) -> Result<()> {
    let keys = db
        .prepare("SELECT id FROM pending_turns ORDER BY rowid")?
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for key in keys {
        let (chat, text) = db.query_row(
            "INSERT INTO turns(id,chat_id,execution_node_id,provider_id,status,initiator,operation_id,input,options)
             SELECT id,chat_id,node_id,provider_id,'interrupted',initiator,operation_id,input,options
             FROM pending_turns,identity WHERE id=? RETURNING chat_id,input",
            [&key], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        )?;
        db.execute("DELETE FROM pending_turns WHERE id=?", [&key])?;
        message(db, &chat, &key, "user", &text)?;
        emit(db, "turn.interrupted", json!({"turnId":key}))?;
    }
    Ok(())
}

impl Core {
    // A provider outcome or settings write has already committed. An invalid
    // decision cannot roll it back or let a queued turn bypass the policy.
    pub(crate) fn wake_turns(&self) {
        if let Err(error) = self.drain_turns() {
            eprintln!("Cannot advance turn queue: {error}");
        }
    }

    fn drain_turns(&self) -> Result<()> {
        loop {
            let gate = self.admission_lock()?;
            let candidates = {
                let db = self.0.db.read()?;
                let mut stmt = db.prepare_cached(&format!("{READY} ORDER BY p.rowid"))?;
                stmt.query_map([], |r| {
                    Ok(json!({"id":r.get::<_,String>(0)?,
                    "chatId":r.get::<_,String>(1)?}))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?
            };
            if candidates.is_empty() || !self.admits_turn(&gate)? {
                return Ok(());
            }
            let Selection { id } =
                self.queue_decision(&gate, json!({"event":"select","candidates":candidates}))?;
            let Some(id) = id else { return Ok(()) };
            if !candidates.iter().any(|entry| entry["id"] == id) {
                return Err(Error::new(
                    "invalid_policy",
                    "Selected turn is not eligible",
                ));
            }
            self.0.db.write(|db| {
                let (chat, provider, initiator, operation, text, options): (String,String,String,String,String,String) =
                    db.query_row("DELETE FROM pending_turns WHERE id=? AND paused=0 RETURNING chat_id,provider_id,initiator,operation_id,input,options",
                        [&id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))?;
                Submission {chat:&chat,provider:&provider,initiator:&initiator,operation:&operation,text:&text,options:&options}
                    .insert(db,&id)?;
                Ok(())
            })?;
            drop(gate);
            self.launch(&id, "provider.run")?;
        }
    }
}
