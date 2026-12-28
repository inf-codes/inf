//! Only the owning node resolves the folder. Search returns names, never file data.
use super::{Store, resolve_folder};
use crate::chats::{attachments::CHUNK, project_id};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use inf_codes_providers::{
    Attachment, MAX_ATTACHMENT_BYTES, raster_mime, validate_attachments, workspace::Folder,
};
use inf_codes_sync::{ActionError, Outcome};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{collections::BinaryHeap, fs::File, io::Read, path::PathBuf};

const ENTRIES: usize = 20_000;
const RESULTS: usize = 50;
const DEPTH: usize = 16;
const PATH_BYTES: usize = 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Search {
    chat_id: Option<String>,
    project_id: Option<String>,
    query: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Selection {
    chat_id: Option<String>,
    project_id: Option<String>,
    path: String,
    offset: usize,
}

fn root(store: &Store, chat: Option<&str>, project: Option<&str>) -> Result<PathBuf, ActionError> {
    match (chat, project) {
        (None, Some(id)) => resolve_folder(store, id, false),
        (Some(chat), None) => {
            let id = project_id(store, chat)?.ok_or(ActionError::Unavailable)?;
            resolve_folder(store, &id, true)
        }
        _ => Err(ActionError::InvalidPayload),
    }
}

// Apply the same exclusions to direct requests and to every directory visited.
// In particular, keep the Secrets plugin's dotenv files off the wire.
fn allowed(name: &str) -> bool {
    if name.is_empty()
        || name.len() > 255
        || name.starts_with(['.', '~'])
        || name.ends_with(['.', ' '])
        || name.contains(['/', '\\', ':'])
        || name.chars().any(|c| {
            c.is_control()
                || matches!(c, '\u{fffc}' | '\u{061c}' | '\u{200e}' | '\u{200f}' |
                '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
    {
        return false;
    }
    const SENSITIVE: &[&str] = &[
        "env",
        "credentials",
        "secrets",
        "service-account",
        "id_rsa",
        "id_dsa",
        "id_ed25519",
        "id_ecdsa",
        "pem",
        "key",
        "p12",
        "pfx",
        "jks",
        "keystore",
    ];
    const UNSUPPORTED: &[&str] = &[
        "pdf", "mov", "webm", "mp4", "mkv", "avi", "m4a", "mp3", "wav", "ogg", "flac", "aac",
        "gif", "heif", "heic", "svg", "bmp", "tiff", "avif", "ico",
    ];
    let lower = name.to_ascii_lowercase();
    !matches!(
        lower.as_str(),
        "node_modules" | "target" | "dist" | "auth.json" | "tokens.json" | "kubeconfig"
    ) && !lower.split('.').any(|part| SENSITIVE.contains(&part))
        && !lower
            .rsplit_once('.')
            .is_some_and(|(_, ext)| UNSUPPORTED.contains(&ext))
}

struct Matches {
    query: String,
    remaining: usize,
    truncated: bool,
    paths: BinaryHeap<(u8, String)>,
}

impl Matches {
    fn visit(&mut self, folder: &Folder, prefix: &str, depth: usize) -> std::io::Result<()> {
        // Count all entries, including ignored, unreadable and non-UTF-8 names.
        for entry in folder.entries()? {
            if self.remaining == 0 {
                self.truncated = true;
                break;
            }
            self.remaining -= 1;
            let Some((name, directory)) = entry else {
                continue;
            };
            if !allowed(&name) {
                continue;
            }
            let path = format!("{prefix}{name}");
            if path.len() > PATH_BYTES || (directory && depth == DEPTH) {
                self.truncated = true;
                continue;
            }
            if directory {
                if let Ok(child) = folder.child(&name) {
                    let _ = self.visit(&child, &format!("{path}/"), depth + 1);
                }
                continue;
            }
            let basename = name.to_lowercase();
            let rank = if basename == self.query {
                0
            } else if basename.starts_with(&self.query) {
                1
            } else if basename.contains(&self.query) {
                2
            } else if path.to_lowercase().contains(&self.query) {
                3
            } else {
                continue;
            };
            self.paths.push((rank, path));
            if self.paths.len() > RESULTS {
                self.paths.pop();
                self.truncated = true;
            }
        }
        Ok(())
    }
}

pub(super) fn search(store: &Store, input: Search) -> Outcome {
    if input.query.len() > PATH_BYTES || input.query.chars().any(char::is_control) {
        return Err(ActionError::InvalidPayload);
    }
    let resolve = || root(store, input.chat_id.as_deref(), input.project_id.as_deref());
    let path = resolve()?;
    let folder = Folder::open(&path).map_err(|_| ActionError::Unavailable)?;
    let mut found = Matches {
        query: input.query.replace('\\', "/").to_lowercase(),
        remaining: ENTRIES,
        truncated: false,
        paths: BinaryHeap::new(),
    };
    found
        .visit(&folder, "", 1)
        .map_err(|_| ActionError::Unavailable)?;
    // A project or its last bound chat may disappear during a long scan.
    if resolve()? != path {
        return Err(ActionError::Unavailable);
    }
    let paths: Vec<_> = found
        .paths
        .into_sorted_vec()
        .into_iter()
        .map(|(_, path)| path)
        .collect();
    Ok(json!({"paths": paths, "truncated": found.truncated}))
}

fn selected(folder: &Folder, path: &str) -> std::io::Result<File> {
    match path.split_once('/') {
        Some((name, rest)) => selected(&folder.child(name)?, rest),
        None => folder.file(path),
    }
}

pub(super) fn file(store: &Store, input: Selection) -> Outcome {
    let Selection {
        chat_id,
        project_id,
        path,
        offset,
    } = input;
    if path.len() > PATH_BYTES
        || !offset.is_multiple_of(CHUNK)
        || offset > MAX_ATTACHMENT_BYTES
        || path.split('/').count() > DEPTH
        || !path.split('/').all(allowed)
    {
        return Err(ActionError::InvalidPayload);
    }
    let resolve = || root(store, chat_id.as_deref(), project_id.as_deref());
    let directory = resolve()?;
    let file = Folder::open(&directory)
        .and_then(|folder| selected(&folder, &path))
        .map_err(|_| ActionError::Unavailable)?;
    let size = file.metadata().map_err(|_| ActionError::Unavailable)?.len();
    if size > MAX_ATTACHMENT_BYTES as u64 || (offset != 0 && offset >= size as usize) {
        return Err(ActionError::InvalidPayload);
    }
    // At most five chunks per file (9 MB of reads at the 1.8 MB limit).
    // Revalidate the whole file each time so even same-size edits are caught.
    let mut data = Vec::with_capacity(size as usize);
    file.take(MAX_ATTACHMENT_BYTES as u64 + 1)
        .read_to_end(&mut data)
        .map_err(|_| ActionError::Failed)?;
    if data.len() as u64 != size || resolve()? != directory {
        return Err(ActionError::Unavailable);
    }
    let name = path.rsplit('/').next().unwrap_or_default();
    let mime_type = raster_mime(&data).unwrap_or("text/plain");
    if data.starts_with(b"%PDF-")
        || data.split(|byte| *byte == b'\n').any(|line| {
            line.starts_with(b"-----BEGIN ")
                && line
                    .strip_suffix(b"\r")
                    .unwrap_or(line)
                    .ends_with(b"PRIVATE KEY-----")
        })
        || (mime_type == "text/plain"
            && matches!(
                name.to_ascii_lowercase().rsplit_once('.'),
                Some((_, "jpg" | "jpeg" | "webp" | "png"))
            ))
    {
        return Err(ActionError::InvalidPayload);
    }
    let attachment = Attachment {
        name: name.into(),
        mime_type: mime_type.into(),
        data,
    };
    validate_attachments(std::slice::from_ref(&attachment))
        .map_err(|_| ActionError::InvalidPayload)?;
    let end = (offset + CHUNK).min(attachment.data.len());
    Ok(json!({
        "size": size,
        "version": hex::encode(Sha256::digest(&attachment.data)),
        "data": STANDARD.encode(&attachment.data[offset..end])
    }))
}
