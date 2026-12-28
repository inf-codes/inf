//! Branch badges are a bounded, owner-local read. The sidebar asks only
//! about visible projects. Reuse an observation until Git replaces HEAD or
//! redirects the worktree, regardless of the number of chats or token updates.
use super::{
    Access, ActionError, Arc, BTreeMap, Host, ID, Mutex, Store, Value, git, json, parse, resolve,
};
use serde::Deserialize;
use std::{
    path::{Path, PathBuf},
    time::{Instant, SystemTime},
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    address: Access,
    projects: Vec<String>,
}

type Stamp = (SystemTime, u64);

fn stamp(path: &Path) -> Option<Stamp> {
    let meta = path.symlink_metadata().ok()?;
    (!meta.is_symlink()).then_some((meta.modified().ok()?, meta.len()))
}

struct Observation {
    folder: PathBuf,
    marker: Option<Stamp>,
    head: Option<(PathBuf, Stamp)>,
    value: Value,
    read_at: Instant,
}

impl Observation {
    fn fresh(&self, folder: &Path) -> bool {
        self.folder == folder
            && self.marker == stamp(&folder.join(".git"))
            && self
                .head
                .as_ref()
                .is_none_or(|(path, old)| stamp(path) == Some(*old))
            && self.read_at.elapsed().as_secs() < if self.head.is_some() { 300 } else { 15 }
    }

    fn read(folder: PathBuf) -> Self {
        let marker = stamp(&folder.join(".git"));
        let mut entry = Self {
            folder,
            marker,
            head: None,
            value: Value::Null,
            read_at: Instant::now(),
        };
        if marker.is_some() {
            entry.value = entry
                .git_status()
                .unwrap_or_else(|| json!({"missing":true}));
        }
        entry
    }

    fn git_status(&mut self) -> Option<Value> {
        let folder = &self.folder;
        let name = folder.file_name()?.to_str()?;
        let root = git::read(
            folder,
            &["rev-parse", "--show-toplevel", "--absolute-git-dir"],
        )
        .ok()?;
        let mut parts = root.lines();
        if Path::new(parts.next()?).canonicalize().ok()? != *folder {
            return None;
        }
        let head = Path::new(parts.next()?).join("HEAD");
        if !head.is_absolute() || parts.next().is_some() {
            return None;
        }
        let before = stamp(&head)?;
        let (attached, raw) = git::git(folder, &["symbolic-ref", "--quiet", "HEAD"]).ok()?;
        let value = if attached {
            let raw = std::str::from_utf8(&raw).ok()?.trim_end();
            let branch = raw.strip_prefix("refs/heads/")?;
            if branch.is_empty() || branch.len() > 1024 || branch.chars().any(char::is_control) {
                return None;
            }
            json!({"name":name, "branch":branch})
        } else {
            let commit = git::read(folder, &["rev-parse", "--verify", "HEAD"]).ok()?;
            let commit = commit.trim_end();
            if !matches!(commit.len(), 40 | 64) || !commit.bytes().all(|c| c.is_ascii_hexdigit()) {
                return None;
            }
            json!({"name":name, "head":commit})
        };
        if stamp(&head) != Some(before) {
            return None;
        }
        self.head = Some((head, before));
        Some(value)
    }
}

#[derive(Default)]
struct Cache {
    address: Option<Access>,
    records: BTreeMap<String, Arc<Mutex<Option<Observation>>>>,
}

impl Cache {
    fn record(&mut self, address: &Access, id: &str) -> Arc<Mutex<Option<Observation>>> {
        if self.address.as_ref() != Some(address) || self.records.len() >= 512 {
            self.address = Some(address.clone());
            self.records.clear();
        }
        self.records.entry(id.to_owned()).or_default().clone()
    }
}

pub(super) fn register(host: &mut Host, store: Arc<Store>) -> anyhow::Result<()> {
    let cache = Mutex::new(Cache::default());
    host.register_query(ID, "status", move |host, payload| {
        let req: Request = parse(payload)?;
        req.address.check(host)?;
        if req.projects.len() > 64
            || req
                .projects
                .iter()
                .any(|id| id.is_empty() || id.len() > 128)
        {
            return Err(ActionError::InvalidPayload);
        }
        let mut rows = BTreeMap::new();
        for project in &req.projects {
            if rows.contains_key(project) {
                continue;
            }
            req.address.check(host)?;
            let Ok(path) = resolve(&store, project) else {
                rows.insert(project, json!({"missing":true}));
                continue;
            };
            let entry = cache
                .lock()
                .map_err(|_| ActionError::Failed)?
                .record(&req.address, project);
            let mut last = entry.lock().map_err(|_| ActionError::Failed)?;
            if last.as_ref().is_none_or(|o| !o.fresh(&path)) {
                *last = Some(Observation::read(path));
            }
            rows.insert(
                project,
                last.as_ref().ok_or(ActionError::Failed)?.value.clone(),
            );
        }
        req.address.check(host)?;
        Ok(json!({"address":req.address, "rows":rows}))
    })
}
