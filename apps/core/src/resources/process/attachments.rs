//! Write large turn attachments straight to a native process, without ever
//! putting the expanded JSON line in a plugin worker or a transport frame.
use super::{
    Core, Error, MAX_LINE, Result, Running, Value, denied, ensure_active, private_directory,
};
use crate::chat::uploads::{read_part, utf8_prefix};
use base64::{Engine, engine::general_purpose::STANDARD};
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use std::{
    fs::OpenOptions,
    io::{Read, Write},
    path::PathBuf,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Binding {
    path: String,
    index: usize,
    #[serde(default)]
    as_path: bool,
}

struct Field<'a> {
    target: &'a Value,
    upload: &'a str,
    text: bool,
    local_path: Option<PathBuf>,
}

fn invalid() -> Error {
    Error::invalid("Invalid native attachment binding")
}

// Keep the ordinary frame intact except for insertion points just before
// closing quotes. Only explicitly bound strings may receive bytes. In
// particular, prompt text can never be interpreted as a placeholder.
fn encode<'a>(
    value: &Value,
    fields: &[Field<'a>],
    frame: &mut Vec<u8>,
    positions: &mut Vec<(usize, &'a str, bool)>,
) -> Result<()> {
    match value {
        Value::Array(items) => {
            frame.push(b'[');
            for (i, item) in items.iter().enumerate() {
                if i != 0 {
                    frame.push(b',');
                }
                encode(item, fields, frame, positions)?;
            }
            frame.push(b']');
        }
        Value::Object(object) => {
            frame.push(b'{');
            for (i, (key, item)) in object.iter().enumerate() {
                if i != 0 {
                    frame.push(b',');
                }
                serde_json::to_writer(&mut *frame, key)?;
                frame.push(b':');
                encode(item, fields, frame, positions)?;
            }
            frame.push(b'}');
        }
        _ => {
            if let Some(field) = fields.iter().find(|f| std::ptr::eq(f.target, value)) {
                if let Some(path) = &field.local_path {
                    let prefix = value.as_str().ok_or_else(invalid)?;
                    let path = path.to_str().ok_or_else(invalid)?;
                    serde_json::to_writer(&mut *frame, &format!("{prefix}{path}"))?;
                } else {
                    serde_json::to_writer(&mut *frame, value)?;
                    positions.push((frame.len() - 1, field.upload, field.text));
                }
            } else {
                serde_json::to_writer(&mut *frame, value)?;
            }
        }
    }
    Ok(())
}

impl Running {
    // The database is authoritative. A native client that requires filenames
    // receives a private, read-only copy. Never use a caller-supplied filename,
    // accept a path from a worker, or overwrite an existing cache entry.
    fn attachment_path(
        &self,
        core: &Core,
        turn: &str,
        upload: &str,
        mime: &str,
    ) -> Result<PathBuf> {
        let key = uuid::Uuid::parse_str(upload).map_err(|_| invalid())?;
        let extension = match mime {
            "image/png" => "png",
            "image/jpeg" => "jpg",
            "image/webp" => "webp",
            "text/plain" => "txt",
            _ => return Err(invalid()),
        };
        let root = core.0.resources.workspace_root().join("attachment-cache");
        private_directory(&root)?;
        let mut path = root.join(format!("{key}.{extension}"));
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o400);
        }
        let (mut file, fresh) = match options.open(&path) {
            Ok(file) => (file, true),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                let mut reader = OpenOptions::new();
                reader.read(true);
                #[cfg(unix)]
                {
                    use std::os::unix::fs::OpenOptionsExt;
                    reader.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
                }
                let file = reader.open(&path)?;
                let meta = file.metadata()?;
                if !meta.is_file() || path.is_symlink() {
                    return Err(invalid());
                }
                #[cfg(unix)]
                {
                    use std::os::unix::fs::MetadataExt;
                    if meta.nlink() != 1 || meta.mode() & 0o7777 != 0o400 {
                        return Err(invalid());
                    }
                }
                // A cancelled or interrupted turn may have left an incomplete
                // copy. Retry with a fresh name, never truncate a cached file.
                let size: u32 = core.0.db.read()?.query_row(
                    "SELECT size FROM turn_uploads WHERE id=? AND turn_id IS NOT NULL",
                    [upload],
                    |row| row.get(0),
                )?;
                if meta.len() != u64::from(size) || !meta.permissions().readonly() {
                    path = root.join(format!("{key}-{}.{extension}", super::id()));
                    (options.open(&path)?, true)
                } else {
                    (file, false)
                }
            }
            Err(error) => return Err(error.into()),
        };
        let mut offset = 0;
        let mut existing = Vec::new();
        loop {
            ensure_active(core, Some(turn), self.deadline)?;
            let (part, more) = read_part(&*core.0.db.read()?, upload, offset)?;
            if fresh {
                file.write_all(&part)?;
            } else {
                existing.resize(part.len(), 0);
                file.read_exact(&mut existing)?;
                if existing != part {
                    return Err(invalid());
                }
            }
            offset += part.len();
            if !more {
                break;
            }
        }
        if fresh {
            #[cfg(not(unix))]
            {
                let mut permissions = file.metadata()?.permissions();
                permissions.set_readonly(true);
                file.set_permissions(permissions)?;
            }
            file.sync_all()?;
        }
        if file.metadata()?.len() != offset as u64 {
            return Err(invalid());
        }
        Ok(path)
    }

    pub(super) fn write_attachments(
        &mut self,
        core: &Core,
        provider: &str,
        turn: &str,
        message: &Value,
        bindings: &[Binding],
    ) -> Result<Value> {
        if bindings.len() > 16 {
            return Err(invalid());
        }
        let stored: String = core
            .0
            .db
            .read()?
            .query_row(
                "SELECT options FROM turns WHERE id=? AND provider_id=? AND status='running'",
                params![turn, provider],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(denied)?;
        let options: Value = serde_json::from_str(&stored)?;
        let mut fields = Vec::<Field>::new();
        for binding in bindings {
            let target = message
                .pointer(&binding.path)
                .filter(|v| v.is_string())
                .ok_or_else(invalid)?;
            let file = &options["attachments"][binding.index];
            let upload = file["uploadId"].as_str().ok_or_else(invalid)?;
            if fields
                .iter()
                .any(|f| std::ptr::eq(f.target, target) || f.upload == upload)
            {
                return Err(invalid());
            }
            let mime = file["mime"].as_str().ok_or_else(invalid)?;
            let local_path = if binding.as_path {
                Some(self.attachment_path(core, turn, upload, mime)?)
            } else {
                None
            };
            fields.push(Field {
                target,
                upload,
                text: mime == "text/plain",
                local_path,
            });
        }
        let mut frame = Vec::new();
        let mut positions = Vec::new();
        encode(message, &fields, &mut frame, &mut positions)?;
        if frame.len() > MAX_LINE
            || positions.len() != fields.iter().filter(|f| f.local_path.is_none()).count()
        {
            return Err(invalid());
        }
        frame.push(b'\n');
        let mut start = 0;
        for (end, upload, text) in positions {
            self.write_bytes(core, Some(turn), &frame[start..end])?;
            let mut offset = 0;
            let mut tail = Vec::new();
            loop {
                // Release the database lock before touching the pipe, even
                // when a slow consumer applies backpressure for a long time.
                let (part, more) = read_part(&*core.0.db.read()?, upload, offset)?;
                offset += part.len();
                if text {
                    tail.extend_from_slice(&part);
                    let prefix = utf8_prefix(&tail, more)?;
                    let escaped = serde_json::to_vec(prefix)?;
                    self.write_bytes(core, Some(turn), &escaped[1..escaped.len() - 1])?;
                    tail.drain(..prefix.len());
                } else {
                    // Every non-final part contains a multiple of three bytes.
                    self.write_bytes(core, Some(turn), STANDARD.encode(part).as_bytes())?;
                }
                if !more {
                    break;
                }
            }
            start = end;
        }
        self.write_bytes(core, Some(turn), &frame[start..])?;
        Ok(Value::Null)
    }
}
