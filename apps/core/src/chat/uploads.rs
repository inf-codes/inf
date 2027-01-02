//! Staged, immutable inputs for turns that would exceed an RPC frame.
//! The caller can replay a chunk, but cannot splice a different draft, device,
//! or plugin's bytes into a turn. Only turn-scoped reads expose committed bytes.
use super::{IMAGE_CHUNK, valid_image, validate_name};
use crate::{Core, Error, Result, database::id};
use base64::{Engine, engine::general_purpose::STANDARD};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

pub(crate) const MAX_BYTES: usize = 35 * 1024 * 1024;
pub(crate) const PART_BYTES: usize = IMAGE_CHUNK / 4 * 3;
const MAX_PENDING: i64 = 2 * 1024 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Part<'a> {
    chat_id: &'a str,
    operation_id: &'a str,
    index: usize,
    name: &'a str,
    mime: &'a str,
    size: usize,
    offset: usize,
    data: &'a str,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Reference<'a> {
    name: &'a str,
    mime: &'a str,
    upload_id: &'a str,
}

fn invalid() -> Error {
    Error::invalid("Invalid attachment chunk")
}

fn conflict() -> Error {
    Error::new("operation_conflict", "Attachment or operation changed")
}

// A Unicode scalar can straddle two chunks. Hold back at most three bytes;
// never decode a malformed sequence using replacement characters.
pub(crate) fn utf8_prefix(bytes: &[u8], more: bool) -> Result<&str> {
    match std::str::from_utf8(bytes) {
        Ok(text) => Ok(text),
        Err(error) if more && error.error_len().is_none() => {
            std::str::from_utf8(&bytes[..error.valid_up_to()]).map_err(|_| invalid())
        }
        Err(_) => Err(Error::invalid("Invalid UTF-8 attachment")),
    }
}

impl Core {
    pub(crate) fn stage_attachment(&self, params: &Value, initiator: &str) -> Result<Value> {
        let p = Part::deserialize(params)?;
        validate_name(p.name)?;
        if p.index >= 16
            || p.size == 0
            || p.size > MAX_BYTES
            || p.operation_id.trim().is_empty()
            || p.operation_id.len() > 256
            || p.chat_id.is_empty()
            || p.chat_id.len() > 256
            || p.offset >= MAX_BYTES.div_ceil(3) * 4
            || !p.offset.is_multiple_of(IMAGE_CHUNK)
            || p.data.len() > IMAGE_CHUNK
        {
            return Err(invalid());
        }
        let position = p.offset / 4 * 3;
        let bytes = STANDARD.decode(p.data).map_err(|_| invalid())?;
        if position >= p.size || bytes.len() != (p.size - position).min(PART_BYTES) {
            return Err(invalid());
        }
        self.0
            .db
            .write(|db| store_part(db, &p, initiator, position, &bytes))
    }
}

fn begin(db: &Connection, p: &Part<'_>, initiator: &str) -> Result<String> {
    if !db
        .prepare_cached("SELECT 1 FROM chats WHERE id=? AND deleted=0 AND archived=0")?
        .exists([p.chat_id])?
    {
        return Err(invalid());
    }
    // Reserve capacity for the entire input once. Discard abandoned imports
    // on the next new transfer, without affecting committed or queued turns.
    db.execute(
        "DELETE FROM turn_uploads WHERE turn_id IS NULL AND touched < unixepoch()-86400",
        [],
    )?;
    let full: bool = db.query_row(
        "SELECT count(*)>=2048 OR coalesce(sum(size),0)+?1>?2
         FROM turn_uploads WHERE turn_id IS NULL",
        params![p.size as i64, MAX_PENDING],
        |r| r.get(0),
    )?;
    if full {
        return Err(Error::new("upload_limit", "Too many pending uploads"));
    }
    let upload = id();
    db.execute(
        "INSERT INTO turn_uploads(id,chat_id,initiator,operation_id,slot,name,mime,size)
         VALUES(?,?,?,?,?,?,?,?)",
        params![
            upload,
            p.chat_id,
            initiator,
            p.operation_id,
            p.index as i64,
            p.name,
            p.mime,
            p.size as i64
        ],
    )?;
    Ok(upload)
}

fn store_part(
    db: &Connection,
    p: &Part<'_>,
    initiator: &str,
    position: usize,
    bytes: &[u8],
) -> Result<Value> {
    let existing = db
        .query_row(
            "SELECT id, received, utf8_tail, chat_id=?4 AND name=?5 AND mime=?6 AND size=?7
         FROM turn_uploads WHERE initiator=?1 AND operation_id=?2 AND slot=?3",
            params![
                initiator,
                p.operation_id,
                p.index as i64,
                p.chat_id,
                p.name,
                p.mime,
                p.size as i64
            ],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, u32>(1)? as usize,
                    r.get::<_, Vec<u8>>(2)?,
                    r.get::<_, bool>(3)?,
                ))
            },
        )
        .optional()?;
    let (upload, mut tail) =
        match existing {
            Some((_, received, _, same)) if !same || position > received => return Err(conflict()),
            Some((upload, received, _, _)) if position < received => {
                let identical = db.prepare_cached(
                "SELECT 1 FROM turn_upload_parts WHERE upload_id=? AND position=? AND data=?",
            )?.exists(params![upload,position as i64,bytes])?;
                if !identical {
                    return Err(conflict());
                }
                return Ok(json!({"uploadId":upload}));
            }
            Some((upload, _, tail, _)) => (upload, tail),
            None if position == 0 => (begin(db, p, initiator)?, Vec::new()),
            None => return Err(invalid()),
        };
    let next = position + bytes.len();
    if p.mime == "text/plain" {
        if bytes.contains(&0) {
            return Err(invalid());
        }
        tail.extend_from_slice(bytes);
        let valid = utf8_prefix(&tail, next < p.size)?.len();
        tail.drain(..valid);
    } else if position == 0 && !valid_image(p.mime, bytes) {
        return Err(Error::invalid("Invalid attachment type or contents"));
    }
    db.execute(
        "INSERT INTO turn_upload_parts(upload_id,position,data) VALUES(?,?,?)",
        params![upload, position as i64, bytes],
    )?;
    db.execute(
        "UPDATE turn_uploads SET received=?, utf8_tail=?, touched=unixepoch() WHERE id=?",
        params![next as i64, tail, upload],
    )?;
    Ok(json!({"uploadId":upload}))
}

// Claim every file in the same transaction that creates its turn or queue
// entry. Retry inherits the original immutable references from Core itself.
pub(crate) fn claim(db: &Connection, input: &Value, initiator: &str, turn: &str) -> Result<()> {
    for (slot, file) in input["attachments"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
    {
        if file.get("uploadId").is_none() {
            continue;
        }
        let item = Reference::deserialize(file)?;
        if db.execute(
            "UPDATE turn_uploads SET turn_id=?1
             WHERE id=?2 AND initiator=?3 AND chat_id=?4 AND operation_id=?5 AND slot=?6
             AND name=?7 AND mime=?8 AND received=size AND turn_id IS NULL",
            params![
                turn,
                item.upload_id,
                initiator,
                input["chatId"].as_str(),
                input["operationId"].as_str(),
                slot as i64,
                item.name,
                item.mime
            ],
        )? != 1
        {
            return Err(Error::invalid(
                "Attachment is incomplete or belongs to another request",
            ));
        }
    }
    Ok(())
}

pub(crate) fn read_part(db: &Connection, upload: &str, position: usize) -> Result<(Vec<u8>, bool)> {
    let (bytes, size) = db
        .query_row(
            "SELECT data,size FROM turn_upload_parts JOIN turn_uploads ON id=upload_id
         WHERE upload_id=? AND position=? AND turn_id IS NOT NULL",
            params![upload, position as i64],
            |r| Ok((r.get::<_, Vec<u8>>(0)?, r.get::<_, u32>(1)? as usize)),
        )
        .optional()?
        .ok_or_else(invalid)?;
    if bytes.is_empty() || bytes.len() != size.saturating_sub(position).min(PART_BYTES) {
        return Err(invalid());
    }
    let more = position + bytes.len() < size;
    Ok((bytes, more))
}

pub(super) fn input_chunk(db: &Connection, key: &str, index: u64, offset: u64) -> Result<Value> {
    if index >= 16
        || offset >= (MAX_BYTES.div_ceil(3) * 4) as u64
        || !offset.is_multiple_of(IMAGE_CHUNK as u64)
    {
        return Err(invalid());
    }
    let file: Option<String> = db.query_row(
        "SELECT options->?2 FROM turns
         WHERE id=?1 AND chat_id IN (SELECT id FROM chats WHERE deleted=0)",
        params![key, format!("$.attachments[{index}]")],
        |r| r.get(0),
    )?;
    let value: Value = serde_json::from_str(file.as_deref().ok_or_else(invalid)?)?;
    let item = Reference::deserialize(&value)?;
    let (part, more) = read_part(db, item.upload_id, offset as usize / 4 * 3)?;
    Ok(json!([{"name":item.name,"mime":item.mime,"data":STANDARD.encode(part),"more":more}]))
}
