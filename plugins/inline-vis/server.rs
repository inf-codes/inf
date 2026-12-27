//! Read-only previews. A client identifies a chat, never a host path or project.
use crate::{chats, plugins, projects, storage::Store};
use anyhow::Result;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use inf_codes_sync::{ActionError, Host, Outcome};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    sync::Arc,
};

#[cfg(test)]
#[path = "tests.rs"]
mod tests;

const MAX_DOCUMENT: usize = 5 * 1024 * 1024;
const CHUNK: usize = chats::attachments::CHUNK;

#[derive(Default, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Source {
    #[default]
    Workspace,
    ThreadStorage,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    id: String,
    #[serde(default)]
    source: Source,
    file: String,
    asset: Option<String>,
    #[serde(default)]
    offset: usize,
}

fn extension(name: &str) -> Result<String, ActionError> {
    if name.len() > 4096
        || name.trim() != name
        || name.starts_with('~')
        || name.contains(['\\', ':'])
        || name.chars().any(char::is_control)
        || name.split('/').any(|part| {
            part.is_empty() || part.ends_with(['.', ' ']) || part.eq_ignore_ascii_case(".git")
        })
    {
        return Err(ActionError::InvalidPayload);
    }
    Path::new(name)
        .extension()
        .and_then(|ext| ext.to_str())
        .map(str::to_ascii_lowercase)
        .ok_or(ActionError::InvalidPayload)
}

// The SQLite directory is private to this group and node. Keep the two
// components below it relative, so open_file checks them for links too.
fn thread_storage(store: &Store, chat: &str) -> Option<(PathBuf, String)> {
    if chat.is_empty() || !chat.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        return None;
    }
    let base = store
        .with_connection(|db| {
            Ok(db
                .path()
                .and_then(|p| Path::new(p).parent())
                .map(Path::to_owned))
        })
        .ok()?
        .filter(|path| path.is_absolute())?;
    Some((base, format!("threads/{chat}/")))
}

pub(crate) fn instructions(
    host: &Host,
    store: &Store,
    chat: &str,
) -> (Option<String>, Option<PathBuf>) {
    if plugins::enabled(host, "inline-vis").is_err() {
        return (None, None);
    }
    let mut text = include_str!("instructions.md").trim().to_owned();
    let storage = thread_storage(store, chat).map(|(root, folder)| root.join(folder));
    if storage.is_some() {
        text.push_str("\nFor reports outside the project, write under the INF_CODES_THREAD_STORAGE environment directory (create it if needed) and use `::inline-vis{source=\"thread-storage\" file=\"report.md\"}`.");
    }
    (Some(text), storage)
}

// Walk by directory descriptor, rejecting symlinks at every step. An ordinary
// canonicalize-then-open would race concurrent changes made by the agent.
#[cfg(unix)]
fn open_file(root: &Path, relative: &str) -> std::io::Result<File> {
    use rustix::fs::{Mode, OFlags, open, openat};
    let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::NONBLOCK;
    let mut fd = open(root, flags | OFlags::DIRECTORY, Mode::empty())?;
    let mut parts = relative.split('/').peekable();
    while let Some(part) = parts.next() {
        let options = if parts.peek().is_some() {
            flags | OFlags::DIRECTORY
        } else {
            flags
        };
        fd = openat(&fd, part, options, Mode::empty())?;
    }
    Ok(fd.into())
}

#[cfg(windows)]
fn open_file(root: &Path, relative: &str) -> std::io::Result<File> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    let mut path = root.to_path_buf();
    for part in relative.split('/') {
        path.push(part);
        if path.symlink_metadata()?.file_attributes() & 0x400 != 0
            || !path.canonicalize()?.starts_with(root)
        {
            return Err(std::io::ErrorKind::PermissionDenied.into());
        }
    }
    File::options()
        .read(true)
        .custom_flags(0x00200000)
        .open(path)
}

fn document(root: &Path, path: &str) -> Result<(File, usize), ActionError> {
    let file = open_file(root, path).map_err(|_| ActionError::Unavailable)?;
    let meta = file.metadata().map_err(|_| ActionError::Unavailable)?;
    if !meta.is_file() || meta.len() > MAX_DOCUMENT as u64 {
        return Err(ActionError::InvalidPayload);
    }
    Ok((file, meta.len() as usize))
}

fn read(file: impl Read, size: usize, text: bool) -> Result<Vec<u8>, ActionError> {
    let mut bytes = Vec::with_capacity(size);
    file.take(MAX_DOCUMENT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| ActionError::Failed)?;
    if bytes.len() > MAX_DOCUMENT
        || (text && (bytes.contains(&0) || std::str::from_utf8(&bytes).is_err()))
    {
        return Err(ActionError::InvalidPayload);
    }
    Ok(bytes)
}

fn preview(store: &Store, workspace: Option<&Path>, request: Request) -> Outcome {
    let Request {
        id,
        file,
        source,
        asset,
        offset,
    } = request;
    if !matches!(
        extension(&file)?.as_str(),
        "html" | "htm" | "md" | "markdown"
    ) || !offset.is_multiple_of(CHUNK)
        || offset > MAX_DOCUMENT
    {
        return Err(ActionError::InvalidPayload);
    }
    let text = match asset.as_deref().map(extension).transpose()?.as_deref() {
        None | Some("css" | "js" | "mjs" | "svg") => true,
        Some(
            "png" | "jpg" | "jpeg" | "webp" | "gif" | "avif" | "woff" | "woff2" | "ttf" | "mp3"
            | "mp4" | "ogg" | "webm" | "wav",
        ) => false,
        _ => return Err(ActionError::InvalidPayload),
    };
    let project = chats::project_id(store, &id)?;
    let (root, prefix) = match source {
        Source::Workspace => {
            let root = match project {
                Some(project) => projects::resolve_folder(store, &project, true)?,
                None => workspace
                    .filter(|root| root.canonicalize().as_deref().ok() == Some(root))
                    .ok_or(ActionError::Unavailable)?
                    .to_owned(),
            };
            (root, String::new())
        }
        Source::ThreadStorage => thread_storage(store, &id).ok_or(ActionError::Unavailable)?,
    };
    let main = document(&root, &format!("{prefix}{file}"))?;
    let (input, size) = match asset {
        Some(asset) => document(&root, &format!("{prefix}{asset}"))?,
        None => main,
    };
    let data = read(input, size, text)?;
    if offset != 0 && offset >= data.len() {
        return Err(ActionError::InvalidPayload);
    }
    let end = (offset + CHUNK).min(data.len());
    Ok(json!({
        "size": data.len(),
        "sha256": hex::encode(Sha256::digest(&data)),
        "data": STANDARD.encode(&data[offset..end])
    }))
}

pub(crate) fn install(host: &mut Host, store: Arc<Store>, workspace: &Path) -> Result<()> {
    let workspace = workspace
        .is_absolute()
        .then(|| workspace.canonicalize().ok())
        .flatten();
    host.register_query("inline-vis", "preview", move |host, payload: Value| {
        let revision = plugins::enabled(host, "inline-vis")?;
        if !payload.is_object() {
            return Err(ActionError::InvalidPayload);
        }
        let request = serde_json::from_value(payload).map_err(|_| ActionError::InvalidPayload)?;
        let result = preview(&store, workspace.as_deref(), request)?;
        if plugins::enabled(host, "inline-vis")? != revision {
            return Err(ActionError::Unavailable);
        }
        Ok(result)
    })
}
