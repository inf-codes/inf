use super::{parse, timestamp};
use crate::storage::Store;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use inf_codes_providers::{
    Attachment, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, validate_attachments,
};
use inf_codes_sync::{ActionError, Host, Outcome};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    sync::{Arc, OnceLock},
    time::Duration,
};

#[cfg(test)]
#[path = "attachments_tests.rs"]
mod tests;

pub(crate) const CHUNK: usize = 384 * 1024;
const TTL_MS: i64 = 15 * 60 * 1000;
const MAX_PENDING: usize = 8 * MAX_ATTACHMENTS;
const MAX_RESERVED: usize = 8 * MAX_ATTACHMENT_BYTES;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Upload {
    id: String,
    upload_id: String,
    name: String,
    mime_type: String,
    size: usize,
    offset: usize,
    data: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Download {
    id: String,
    message_id: i64,
    attachment_id: String,
    offset: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Metadata {
    pub id: String,
    name: String,
    mime_type: String,
    size: i64,
}

fn uuid(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            14 => b == b'4',
            19 => matches!(b, b'8' | b'9' | b'a' | b'b'),
            _ => b.is_ascii_digit() || matches!(b, b'a'..=b'f'),
        })
}

pub(crate) fn valid_ids(ids: &[String]) -> bool {
    ids.len() <= MAX_ATTACHMENTS
        && ids
            .iter()
            .enumerate()
            .all(|(i, id)| uuid(id) && !ids[..i].contains(id))
}

fn expire(db: &Connection, now: i64) -> rusqlite::Result<()> {
    db.execute("DELETE FROM temp.chat_uploads WHERE expires<=?1", [now])?;
    Ok(())
}

// The store can be embedded in a synchronous host without a runtime. Expiry is
// always enforced on read and write, even if background collection cannot run.
fn collector(store: &Arc<Store>, started: &OnceLock<()>) {
    if let Ok(handle) = tokio::runtime::Handle::try_current() {
        started.get_or_init(|| {
            let weak = Arc::downgrade(store);
            handle.spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_secs(60)).await;
                    let Some(store) = weak.upgrade() else { break };
                    let _ = tokio::task::spawn_blocking(move || {
                        if let Ok(now) = timestamp() {
                            let _ = store.with_connection(|db| expire(db, now));
                        }
                    })
                    .await;
                }
            });
        });
    }
}

fn upload(store: &Store, input: Upload) -> Outcome {
    if !uuid(&input.upload_id)
        || input.id.len() > 128
        || input.size > MAX_ATTACHMENT_BYTES
        || input.offset > input.size
        || input.data.len() > CHUNK / 3 * 4
        || !matches!(
            input.mime_type.as_str(),
            "text/plain" | "image/jpeg" | "image/png" | "image/webp"
        )
        || input.name.len() > 255
        || matches!(input.name.trim(), "" | "." | "..")
        || input.name.contains(['/', '\\', ':'])
        || input.name.chars().any(|c| {
            c.is_control()
                || matches!(c, '\u{061c}' | '\u{200e}' | '\u{200f}' |
                '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
    {
        return Err(ActionError::InvalidPayload);
    }
    let bytes = STANDARD
        .decode(&input.data)
        .map_err(|_| ActionError::InvalidPayload)?;
    if bytes.len() > input.size - input.offset || (bytes.is_empty() && input.size != 0) {
        return Err(ActionError::InvalidPayload);
    }
    let now = timestamp()?;
    // One connection lock serializes validation, quota reservation and append
    // with chat deletion. A stale snapshot cannot reopen a deleted chat.
    store
        .with_connection(|db| stage(db, input, bytes, now))
        .map_err(|_| ActionError::Failed)?
}

fn stage(db: &Connection, input: Upload, bytes: Vec<u8>, now: i64) -> rusqlite::Result<Outcome> {
    expire(db, now)?;
    let archived = db
        .query_row(
            "SELECT coalesce(json_extract(c.value,'$.archived'),0)
             FROM state s, json_each(s.value) c WHERE s.plugin='chats'
               AND json_extract(c.value,'$.id')=?1",
            [&input.id],
            |row| row.get::<_, bool>(0),
        )
        .optional()?;
    match archived {
        None => return Ok(Err(ActionError::Unavailable)),
        Some(true) => return Ok(Err(ActionError::Forbidden)),
        Some(false) => {}
    }
    let existing = db
        .query_row(
            "SELECT chat_id=?2, name=?3 AND mime_type=?4 AND size=?5, data
             FROM temp.chat_uploads WHERE id=?1",
            params![
                input.upload_id,
                input.id,
                input.name,
                input.mime_type,
                input.size as i64
            ],
            |row| {
                Ok((
                    row.get::<_, bool>(0)?,
                    row.get::<_, bool>(1)?,
                    row.get::<_, Vec<u8>>(2)?,
                ))
            },
        )
        .optional()?;
    let data = match existing {
        Some((false, _, _)) => return Ok(Err(ActionError::Unavailable)),
        Some((true, false, _)) => return Ok(Err(ActionError::InvalidPayload)),
        Some((true, true, mut data)) => {
            // A lost acknowledgement permits an exact replay, never a rewrite.
            if input.offset < data.len() || input.size == 0 {
                if data.get(input.offset..input.offset + bytes.len()) == Some(bytes.as_slice()) {
                    return Ok(Ok(json!({"offset":data.len()})));
                }
                return Ok(Err(ActionError::InvalidPayload));
            }
            if input.offset != data.len() {
                return Ok(Err(ActionError::InvalidPayload));
            }
            data.extend_from_slice(&bytes);
            data
        }
        None => {
            if input.offset != 0
                || db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM chat_attachments WHERE id=?1)",
                    [&input.upload_id],
                    |row| row.get::<_, bool>(0),
                )?
            {
                return Ok(Err(ActionError::Unavailable));
            }
            let full = db.query_row(
                "SELECT count(*)>=?1 OR coalesce(sum(size),0)+?2>?3 FROM temp.chat_uploads",
                params![MAX_PENDING as i64, input.size as i64, MAX_RESERVED as i64],
                |row| row.get::<_, bool>(0),
            )?;
            if full {
                return Ok(Err(ActionError::Busy));
            }
            bytes
        }
    };
    let file = Attachment {
        name: input.name,
        mime_type: input.mime_type,
        data,
    };
    let offset = file.data.len();
    if offset == input.size && validate_attachments(std::slice::from_ref(&file)).is_err() {
        return Ok(Err(ActionError::InvalidPayload));
    }
    db.execute(
        "INSERT INTO temp.chat_uploads(id,chat_id,name,mime_type,size,data,expires)
         VALUES (?1,?2,?3,?4,?5,?6,?7)
         ON CONFLICT(id) DO UPDATE SET data=excluded.data,expires=excluded.expires",
        params![
            input.upload_id,
            input.id,
            file.name,
            file.mime_type,
            input.size as i64,
            file.data,
            now + TTL_MS
        ],
    )?;
    Ok(Ok(json!({"offset":offset})))
}

fn download(store: &Store, req: Download) -> Outcome {
    if !uuid(&req.attachment_id) || req.message_id < 1 || req.offset > MAX_ATTACHMENT_BYTES {
        return Err(ActionError::InvalidPayload);
    }
    let (size, data) = store
        .with_connection(|db| {
            db.query_row(
                "SELECT length(a.data), coalesce(substr(a.data,?4+1,?5),x'')
                 FROM chat_attachments a
                 JOIN chat_messages m ON m.chat_id=a.chat_id AND m.id=a.message_id
                 WHERE a.chat_id=?1 AND a.message_id=?2 AND a.id=?3 AND m.role='user'",
                params![
                    req.id,
                    req.message_id,
                    req.attachment_id,
                    req.offset as i64,
                    CHUNK as i64
                ],
                |row| Ok((row.get::<_, i64>(0)?, row.get::<_, Vec<u8>>(1)?)),
            )
            .optional()
        })
        .map_err(|_| ActionError::Failed)?
        .ok_or(ActionError::Unavailable)?;
    if req.offset > 0 && req.offset as i64 >= size {
        return Err(ActionError::InvalidPayload);
    }
    Ok(json!({"data":STANDARD.encode(data)}))
}

pub(crate) fn list(db: &Connection, chat: &str, message: i64) -> rusqlite::Result<Vec<Metadata>> {
    db.prepare_cached(
        "SELECT id,name,mime_type,length(data) FROM chat_attachments
         WHERE chat_id=?1 AND message_id=?2 ORDER BY ordinal",
    )?
    .query_map(params![chat, message], |row| {
        Ok(Metadata {
            id: row.get(0)?,
            name: row.get(1)?,
            mime_type: row.get(2)?,
            size: row.get(3)?,
        })
    })?
    .collect()
}

// The retry source is set only by the provider runtime. A normal send can
// consume only uncommitted uploads owned by the exact target chat.
pub(super) fn commit(
    tx: &Transaction<'_>,
    chat: &str,
    message: i64,
    ids: &[String],
    retry_of: Option<&str>,
) -> Result<Vec<Attachment>, ActionError> {
    if !valid_ids(ids) {
        return Err(ActionError::InvalidPayload);
    }
    let now = timestamp()?;
    let mut budget = MAX_ATTACHMENT_BYTES;
    let mut files = Vec::with_capacity(ids.len());
    for (ordinal, id) in ids.iter().enumerate() {
        let read = |row: &rusqlite::Row<'_>| {
            Ok(Attachment {
                name: row.get(0)?,
                mime_type: row.get(1)?,
                data: row.get(2)?,
            })
        };
        let file = match retry_of {
            Some(turn) => tx.query_row(
                "SELECT a.name,a.mime_type,a.data FROM chat_attachments a
                 JOIN chat_messages m ON m.chat_id=a.chat_id AND m.id=a.message_id
                 WHERE a.chat_id=?1 AND a.id=?2 AND m.turn_id=?3 AND m.role='user' AND a.ordinal=?4",
                params![chat, id, turn, ordinal as i64],
                read,
            ),
            None => tx.query_row(
                "SELECT name,mime_type,data FROM temp.chat_uploads
                 WHERE chat_id=?1 AND id=?2 AND size=length(data) AND expires>?3",
                params![chat, id, now],
                read,
            ),
        }
        .optional()
        .map_err(|_| ActionError::Failed)?
        .ok_or(ActionError::Unavailable)?;
        budget = budget
            .checked_sub(file.data.len())
            .ok_or(ActionError::InvalidPayload)?;
        tx.execute(
            "INSERT INTO chat_attachments(chat_id,message_id,ordinal,id,name,mime_type,data)
             VALUES(?1,?2,?3,?4,?5,?6,?7)",
            params![
                chat,
                message,
                ordinal as i64,
                id,
                file.name,
                file.mime_type,
                file.data
            ],
        )
        .map_err(|_| ActionError::Failed)?;
        if retry_of.is_none() {
            tx.execute(
                "DELETE FROM temp.chat_uploads WHERE chat_id=?1 AND id=?2",
                params![chat, id],
            )
            .map_err(|_| ActionError::Failed)?;
        }
        files.push(file);
    }
    validate_attachments(&files).map_err(|_| ActionError::InvalidPayload)?;
    Ok(files)
}

pub(super) fn fork(tx: &Transaction<'_>, source: &str, target: &str) -> Result<(), ActionError> {
    tx.execute(
        "INSERT INTO chat_attachments(chat_id,message_id,ordinal,id,name,mime_type,data)
         SELECT ?2,message_id,ordinal,id,name,mime_type,data FROM chat_attachments WHERE chat_id=?1",
        params![source, target],
    )
    .map_err(|_| ActionError::Failed)?;
    Ok(())
}

pub(super) fn purge(tx: &Transaction<'_>, chat: &str) -> Result<(), ActionError> {
    tx.execute("DELETE FROM temp.chat_uploads WHERE chat_id=?1", [chat])
        .map_err(|_| ActionError::Failed)?;
    tx.execute("DELETE FROM chat_attachments WHERE chat_id=?1", [chat])
        .map_err(|_| ActionError::Failed)?;
    Ok(())
}

pub(super) fn install(host: &mut Host, store: Arc<Store>) -> anyhow::Result<()> {
    store.with_connection(|db| {
        db.execute_batch(
            "PRAGMA temp_store=MEMORY;
             CREATE TEMP TABLE IF NOT EXISTS chat_uploads (
                 id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, name TEXT NOT NULL,
                 mime_type TEXT NOT NULL, size INTEGER NOT NULL, data BLOB NOT NULL,
                 expires INTEGER NOT NULL
             ) WITHOUT ROWID;
             CREATE TABLE IF NOT EXISTS chat_attachments (
                 chat_id TEXT NOT NULL, message_id INTEGER NOT NULL, ordinal INTEGER NOT NULL,
                 id TEXT NOT NULL, name TEXT NOT NULL, mime_type TEXT NOT NULL, data BLOB NOT NULL,
                 PRIMARY KEY (chat_id,message_id,ordinal),
                 UNIQUE (chat_id,message_id,id),
                 FOREIGN KEY (chat_id,message_id) REFERENCES chat_messages(chat_id,id) ON DELETE CASCADE
             ) WITHOUT ROWID;
             CREATE INDEX IF NOT EXISTS attachment_lookup ON chat_attachments(id);",
        )
    })?;
    let uploads = store.clone();
    let started = OnceLock::new();
    host.register("chats", "upload", move |_, payload| {
        let result = upload(&uploads, parse(payload)?)?;
        collector(&uploads, &started);
        Ok(result)
    })?;
    host.register_query("chats", "attachment", move |_, payload| {
        download(&store, parse(payload)?)
    })?;
    Ok(())
}
