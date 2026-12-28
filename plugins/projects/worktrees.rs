//! Git paths come exclusively from a listed project and Git's own worktree
//! registry. Only a trusted review can materialize a plan or register a folder.
use super::{Create, Store, create, directory, resolve};
use inf_codes_sync::{ActionError, Host};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{io::AsyncReadExt, process::Command, runtime::Builder, time::timeout};

type Result<T> = std::result::Result<T, ActionError>;
const INVALID: ActionError = ActionError::Unavailable;
const LIMIT: usize = 512 * 1024;
#[cfg(test)]
pub(crate) static INVOCATIONS: std::sync::atomic::AtomicUsize =
    std::sync::atomic::AtomicUsize::new(0);

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Plan {
    pub key: String,
    pub source: String,
    pub path: String,
    pub branch: String,
    pub base: String,
    pub create: bool,
    #[serde(default)]
    source_branch: String,
    common: String,
}

// Capture the branch of either endpoint when a task starts. Revalidate it at
// admission and launch, using bounded metadata reads only. An attached HEAD
// names a branch and can advance, while a detached HEAD pins one commit.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub(crate) struct Checkout {
    folder: PathBuf,
    git_dir: PathBuf,
    common: Option<PathBuf>,
    head: String,
}

impl Checkout {
    pub(crate) fn project(store: &Store, id: &str) -> Result<Option<Self>> {
        Self::read(resolve(store, id)?)
    }

    fn read(folder: PathBuf) -> Result<Option<Self>> {
        let marker = folder.join(".git");
        let meta = match marker.symlink_metadata() {
            Ok(meta) => meta,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(INVALID),
        };
        let git_dir = if meta.is_dir() {
            marker.clone()
        } else {
            let raw = git_line(&marker)?;
            let target = raw.strip_prefix("gitdir: ").ok_or(INVALID)?;
            folder.join(target).canonicalize().map_err(|_| INVALID)?
        };
        let parent = git_dir.join("commondir");
        let common = if parent.try_exists().map_err(|_| INVALID)? {
            let common = git_dir
                .join(git_line(&parent)?)
                .canonicalize()
                .map_err(|_| INVALID)?;
            let back = git_dir.join(git_line(&git_dir.join("gitdir"))?);
            if git_dir.parent() != Some(common.join("worktrees").as_path())
                || back.canonicalize().map_err(|_| INVALID)? != marker
            {
                return Err(INVALID);
            }
            Some(common)
        } else {
            None
        };
        let head = git_line(&git_dir.join("HEAD"))?;
        let attached = head
            .strip_prefix("ref: refs/heads/")
            .is_some_and(|name| !name.is_empty() && !name.chars().any(char::is_control));
        let detached = matches!(head.len(), 40 | 64) && head.bytes().all(|c| c.is_ascii_hexdigit());
        if !attached && !detached {
            return Err(INVALID);
        }
        Ok(Some(Self {
            folder,
            git_dir,
            common,
            head,
        }))
    }

    pub(crate) fn check(&self) -> Result<()> {
        let path = self.folder.to_str().ok_or(INVALID)?;
        if directory(path).as_deref() != Some(self.folder.as_path())
            || Self::read(self.folder.clone())?.as_ref() != Some(self)
        {
            return Err(INVALID);
        }
        Ok(())
    }
}

impl Plan {
    pub(super) fn check_checkout(&self) -> Result<()> {
        let folder = directory(&self.path)
            .filter(|path| path == Path::new(&self.path))
            .ok_or(INVALID)?;
        let checkout = Checkout::read(folder)?.ok_or(INVALID)?;
        let common = Path::new(&self.common);
        if checkout.common.as_ref().unwrap_or(&checkout.git_dir) != common {
            return Err(INVALID);
        }
        let expected = if self.branch == "HEAD" {
            self.base.clone()
        } else {
            format!("ref: refs/heads/{}", self.branch)
        };
        if checkout.head != expected {
            return Err(INVALID);
        }
        Ok(())
    }
}

fn git_line(path: &Path) -> Result<String> {
    let meta = path.symlink_metadata().map_err(|_| INVALID)?;
    if !meta.is_file() || meta.len() > 8192 {
        return Err(INVALID);
    }
    let mut line = String::new();
    File::open(path)
        .and_then(|file| file.take(8193).read_to_string(&mut line))
        .map_err(|_| INVALID)?;
    if line.len() > 8192 {
        return Err(INVALID);
    }
    Ok(line.trim_end_matches(['\r', '\n']).to_owned())
}

// Resolve Git before setting the working directory. Do not inherit provider
// variables, prompt for credentials, run hooks, or lazily fetch missing objects.
fn git_path(project: &Path) -> Result<PathBuf> {
    let binary = format!("git{}", std::env::consts::EXE_SUFFIX);
    let paths = std::env::var_os("PATH").unwrap_or_default();
    [
        PathBuf::from("/usr/bin"),
        PathBuf::from("/opt/homebrew/bin"),
    ]
    .into_iter()
    .chain(std::env::split_paths(&paths))
    .filter(|p| p.is_absolute())
    .map(|p| p.join(&binary))
    .filter_map(|p| p.canonicalize().ok())
    .find(|p| p.is_file() && !p.starts_with(project))
    .ok_or(INVALID)
}

pub(super) fn git(path: &Path, args: &[&str]) -> Result<(bool, Vec<u8>)> {
    let exe = git_path(path)?;
    std::thread::scope(|scope| {
        std::thread::Builder::new()
            .name("inf-worktree".into())
            .spawn_scoped(scope, || {
                let rt = Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .map_err(|_| INVALID)?;
                rt.block_on(async {
                    timeout(Duration::from_secs(30), async {
                        let mut cmd = Command::new(&exe);
                        let null = if cfg!(windows) { "NUL" } else { "/dev/null" };
                        cmd.current_dir(path)
                            .env_clear()
                            .env("GIT_CONFIG_GLOBAL", null)
                            .env("GIT_CONFIG_NOSYSTEM", "1")
                            .env("GIT_ATTR_NOSYSTEM", "1")
                            .env("GIT_NO_LAZY_FETCH", "1")
                            .env("GIT_TERMINAL_PROMPT", "0")
                            .env("GIT_OPTIONAL_LOCKS", "0")
                            .env("LC_ALL", "C")
                            .args([
                                "--no-pager",
                                "-c",
                                &format!("core.hooksPath={null}"),
                                "-c",
                                "core.fsmonitor=false",
                                "-c",
                                "protocol.allow=never",
                                "-c",
                                "submodule.recurse=false",
                                "-c",
                                "gc.auto=0",
                                "-c",
                                "maintenance.auto=false",
                            ])
                            .args(args)
                            .stdin(Stdio::null())
                            .stdout(Stdio::piped())
                            .stderr(Stdio::null())
                            .kill_on_drop(true);
                        #[cfg(windows)]
                        {
                            cmd.creation_flags(0x0800_0000);
                            if let Some(root) = std::env::var_os("SystemRoot") {
                                cmd.env("SystemRoot", root);
                            }
                        }
                        #[cfg(test)]
                        INVOCATIONS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        let mut child = cmd.spawn().map_err(|_| INVALID)?;
                        let mut bytes = Vec::new();
                        child
                            .stdout
                            .take()
                            .ok_or(INVALID)?
                            .take((LIMIT + 1) as u64)
                            .read_to_end(&mut bytes)
                            .await
                            .map_err(|_| INVALID)?;
                        if bytes.len() > LIMIT {
                            return Err(INVALID);
                        }
                        let status = child.wait().await.map_err(|_| INVALID)?;
                        match status.code() {
                            Some(0) => Ok((true, bytes)),
                            Some(1) => Ok((false, bytes)),
                            _ => Err(INVALID),
                        }
                    })
                    .await
                    .map_err(|_| ActionError::OutcomeUnknown)?
                })
            })
            .map_err(|_| ActionError::Busy)?
            .join()
            .map_err(|_| ActionError::Failed)?
    })
}

pub(super) fn read(path: &Path, args: &[&str]) -> Result<String> {
    let (ok, raw) = git(path, args)?;
    if !ok {
        return Err(INVALID);
    }
    String::from_utf8(raw).map_err(|_| INVALID)
}

fn root(path: &Path) -> Result<String> {
    let top = read(path, &["rev-parse", "--show-toplevel"])?;
    if directory(top.trim_end()).as_deref() != Some(path) {
        return Err(INVALID);
    }
    let common = read(
        path,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )?;
    directory(common.trim_end())
        .and_then(|p| p.to_str().map(String::from))
        .ok_or(INVALID)
}

// Git for Windows displays slash-separated paths. Project records use the
// canonical system path, including any extended-length path prefix.
fn checkout_path(raw: &str) -> Option<String> {
    let path = Path::new(raw);
    if path.symlink_metadata().ok()?.is_symlink() {
        return None;
    }
    let canonical = directory(raw)?;
    #[cfg(not(windows))]
    if canonical != path {
        return None;
    }
    canonical.into_os_string().into_string().ok()
}

pub(super) fn registered(path: &Path, project: &str) -> Result<Vec<Plan>> {
    let common = root(path)?;
    let source = path.to_str().ok_or(INVALID)?;
    let list = read(path, &["worktree", "list", "--porcelain", "-z"])?;
    let mut plans = Vec::new();
    for block in list.split("\0\0") {
        let field = |key: &str| block.split('\0').find_map(|s| s.strip_prefix(key));
        let (Some(folder), Some(base), Some(branch)) = (
            field("worktree "),
            field("HEAD "),
            field("branch refs/heads/").or_else(|| field("detached").map(|_| "HEAD")),
        ) else {
            continue;
        };
        if field("prunable").is_some()
            || field("locked").is_some()
            || !matches!(base.len(), 40 | 64)
            || !base.bytes().all(|c| c.is_ascii_hexdigit())
            || branch.len() > 240
            || branch.chars().any(|c| {
                c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
            })
            || base.bytes().all(|c| c == b'0')
        {
            continue;
        }
        let Some(folder) = checkout_path(folder) else {
            continue;
        };
        let key = hex::encode(Sha256::digest(format!(
            "{project}\0{common}\0{folder}\0{branch}\0{base}"
        )));
        plans.push(Plan {
            key: format!("tree/{key}"),
            source: source.into(),
            path: folder,
            branch: branch.into(),
            base: base.into(),
            common: common.clone(),
            create: false,
            source_branch: String::new(),
        });
    }
    let current = plans
        .iter()
        .find(|p| p.source == p.path)
        .ok_or(INVALID)?
        .branch
        .clone();
    for tree in &mut plans {
        tree.source_branch.clone_from(&current);
    }
    Ok(plans)
}

pub(crate) fn list(store: &Store, project: &str) -> Result<Vec<Value>> {
    let path = resolve(store, project)?;
    Ok(registered(&path, project)?
        .into_iter()
        .map(|plan| json!({
            "id":plan.key, "name":plan.branch, "commit":plan.base, "current":plan.path==plan.source,
            "detached":plan.branch=="HEAD"
        }))
        .collect())
}

pub(crate) fn plan(store: &Store, project: &str, key: &str) -> Result<Plan> {
    let path = resolve(store, project)?;
    let mut trees = registered(&path, project)?;
    if let Some(name) = key.strip_prefix("new:") {
        if !(1..=48).contains(&name.len())
            || !name.as_bytes()[0].is_ascii_alphanumeric()
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        {
            return Err(ActionError::InvalidPayload);
        }
        let mut tree = trees
            .drain(..)
            .find(|p| p.source == p.path)
            .ok_or(INVALID)?;
        let folder = path.file_name().and_then(|s| s.to_str()).ok_or(INVALID)?;
        let dest = path
            .parent()
            .ok_or(INVALID)?
            .join(format!("{folder}-inf-{name}"));
        let branch = format!("inf/{name}");
        if !matches!(dest.symlink_metadata(),Err(e) if e.kind()==std::io::ErrorKind::NotFound)
            || git(
                &path,
                &[
                    "show-ref",
                    "--verify",
                    "--quiet",
                    &format!("refs/heads/{branch}"),
                ],
            )?
            .0
        {
            return Err(ActionError::Busy);
        }
        // A checkout must not turn a repository-local smudge or process
        // filter into an executable selected by chat content.
        if git(
            &path,
            &[
                "config",
                "--name-only",
                "--get-regexp",
                r"^filter\..*\.(process|smudge|clean)$",
            ],
        )?
        .0
        {
            return Err(ActionError::Forbidden);
        }
        tree.key = key.to_owned();
        tree.create = true;
        tree.branch = branch;
        tree.path = dest
            .to_str()
            .filter(|s| s.len() <= 4096)
            .ok_or(INVALID)?
            .into();
        Ok(tree)
    } else {
        let tree = trees.into_iter().find(|p| p.key == key).ok_or(INVALID)?;
        if root(Path::new(&tree.path))? != tree.common {
            return Err(INVALID);
        }
        Ok(tree)
    }
}

pub(crate) fn materialize(
    store: &Store,
    host: &Host,
    project: &str,
    approved: &Plan,
    reserve: impl FnOnce() -> Result<()>,
    allowed: impl Fn() -> Result<()>,
) -> Result<String> {
    if plan(store, project, &approved.key)? != *approved {
        return Err(INVALID);
    }
    reserve()?;
    let source = Path::new(&approved.source);
    if approved.create {
        read(
            source,
            &[
                "worktree",
                "add",
                "--no-track",
                "-b",
                &approved.branch,
                "--",
                &approved.path,
                &approved.base,
            ],
        )?;
    }
    let folder = Path::new(&approved.path);
    if directory(&approved.path).as_deref() != Some(folder)
        || root(folder)? != approved.common
        || !registered(source, project)?.iter().any(|tree| {
            tree.path == approved.path
                && tree.base == approved.base
                && tree.branch == approved.branch
        })
    {
        return Err(INVALID);
    }
    allowed()?;
    let name = approved
        .branch
        .strip_prefix("inf/")
        .unwrap_or(&approved.branch)
        .replace(['/', '\\'], " · ");
    let result = create(
        store,
        host,
        Create {
            path: approved.path.clone(),
            name: Some(name),
        },
        Some(project),
    )?;
    result["id"].as_str().map(String::from).ok_or(INVALID)
}
