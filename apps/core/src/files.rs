//! Host primitives resolve every path from a registered local workspace. The
//! plugin receives text and opaque revisions, never a descriptor or a command.
use crate::{Core, Error, Result};
use serde_json::Value;

#[cfg(not(unix))]
impl Core {
    pub(crate) fn workspace_files(&self, _method: &str, _params: &Value) -> Result<Value> {
        Err(Error::new(
            "unsupported",
            "Descriptor-scoped workspace files require Unix",
        ))
    }
}

#[cfg(unix)]
mod unix {
    use super::*;
    use crate::{database::emit, entities::field};
    use rustix::fs::{AtFlags, Dir, FileType, Mode, OFlags, openat, statat};
    use serde_json::json;
    use sha2::{Digest, Sha256};
    use std::{
        fs::File,
        io::{Read, Seek, Write},
        os::unix::fs::MetadataExt,
        path::{Component, Path, PathBuf},
        process::{Command, Stdio},
        thread,
        time::{Duration, Instant},
    };

    const FILE_LIMIT: u64 = 128 * 1024;
    const GIT_LIMIT: u64 = 256 * 1024;
    const LIST_LIMIT: usize = 512;

    fn denied() -> Error {
        Error::new("permission_denied", "Unsafe workspace file or path")
    }
    fn limit() -> Error {
        Error::new("file_limit", "Workspace operation exceeds its size limit")
    }
    fn conflict() -> Error {
        Error::new("revision_conflict", "File changed or is being edited")
    }
    fn git_error() -> Error {
        Error::new(
            "git_unavailable",
            "Git operation unavailable in this workspace",
        )
    }

    fn allowed(name: &str) -> bool {
        let lower = name.to_ascii_lowercase();
        !name.is_empty()
            && !name.starts_with(['.', '-'])
            && !name.ends_with(['.', ' '])
            && !name.contains(['\\', '/', ':'])
            && !name.chars().any(char::is_control)
            && !matches!(
                lower.as_str(),
                "node_modules"
                    | "mesh.json"
                    | "profile.lock"
                    | "endpoint"
                    | "id_rsa"
                    | "id_ed25519"
                    | "id_ecdsa"
                    | "id_dsa"
                    | "netrc"
            )
            && ![
                ".key",
                ".pem",
                ".p12",
                ".pfx",
                ".jks",
                ".kdbx",
                ".sqlite",
                ".sqlite3",
                ".db",
                ".env",
                ".keystore",
                ".keychain",
                ".der",
                ".crt",
                ".cer",
                ".gpg",
            ]
            .iter()
            .any(|suffix| lower.ends_with(suffix))
            && ![
                "secret",
                "credential",
                "password",
                "passwd",
                "private-key",
                "private_key",
                "api_key",
                "api-key",
                "access_token",
                "auth_token",
            ]
            .iter()
            .any(|word| lower.contains(word))
            && !lower
                .split(['.', '-', '_'])
                .any(|s| matches!(s, "token" | "tokens" | "env"))
    }

    fn validate(path: &str) -> Result<()> {
        if path.len() > 1024 || path.split('/').count() > 48 || !path.split('/').all(allowed) {
            return Err(denied());
        }
        Ok(())
    }

    fn child(parent: &File, name: &str, flags: OFlags) -> Result<File> {
        open_child(parent, name, flags).map_err(|_| denied())
    }

    fn open_child(parent: &File, name: &str, flags: OFlags) -> rustix::io::Result<File> {
        openat(
            parent,
            name,
            flags | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK,
            Mode::empty(),
        )
        .map(File::from)
    }

    fn root(path: &Path) -> Result<File> {
        if !path.is_absolute() || path.parent().is_none() {
            return Err(denied());
        }
        let mut dir = File::open("/")?;
        for component in path.components() {
            match component {
                Component::RootDir => (),
                Component::Normal(name) => {
                    dir = child(
                        &dir,
                        name.to_str().ok_or_else(denied)?,
                        OFlags::RDONLY | OFlags::DIRECTORY,
                    )?;
                }
                _ => return Err(denied()),
            }
        }
        Ok(dir)
    }

    fn directory(parent: &File, path: &str) -> Result<File> {
        find_directory(parent, path)?.ok_or_else(denied)
    }

    // A Git deletion can include the last file of a directory. Only a
    // genuinely absent component is a candidate for a deletion preview.
    fn find_directory(parent: &File, path: &str) -> Result<Option<File>> {
        let mut current = parent.try_clone()?;
        if path.is_empty() {
            return Ok(Some(current));
        }
        validate(path)?;
        for name in path.split('/') {
            current = match open_child(&current, name, OFlags::RDONLY | OFlags::DIRECTORY) {
                Ok(dir) => dir,
                Err(rustix::io::Errno::NOENT) => return Ok(None),
                Err(_) => return Err(denied()),
            };
            // Nested repositories are separate workspaces.
            if !matches!(
                statat(&current, ".git", AtFlags::SYMLINK_NOFOLLOW),
                Err(rustix::io::Errno::NOENT)
            ) {
                return Err(denied());
            }
        }
        Ok(Some(current))
    }

    fn text(file: &mut File) -> Result<String> {
        if file.metadata()?.len() > FILE_LIMIT {
            return Err(limit());
        }
        let mut bytes = Vec::new();
        file.take(FILE_LIMIT + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > FILE_LIMIT {
            return Err(limit());
        }
        if bytes.contains(&0) {
            return Err(denied());
        }
        String::from_utf8(bytes).map_err(|_| denied())
    }

    fn overwrite(file: &mut File, content: &str) -> std::io::Result<()> {
        file.rewind()?;
        file.write_all(content.as_bytes())?;
        file.set_len(content.len() as u64)?;
        file.sync_data()
    }

    fn digest(bytes: &str) -> String {
        format!("{:x}", Sha256::digest(bytes.as_bytes()))
    }

    struct Workspace {
        root: File,
        path: PathBuf,
        common: PathBuf,
    }

    impl Workspace {
        fn list(&self, path: &str) -> Result<Value> {
            let dir = directory(&self.root, path)?;
            let entries = Dir::read_from(&dir).map_err(|_| denied())?;
            let mut rows = Vec::new();
            for (index, entry) in entries.enumerate() {
                if index >= 4096 {
                    return Err(limit());
                }
                let entry = entry.map_err(|_| denied())?;
                let Ok(name) = entry.file_name().to_str() else {
                    continue;
                };
                if !allowed(name) {
                    continue;
                }
                let relative = if path.is_empty() {
                    name.to_owned()
                } else {
                    format!("{path}/{name}")
                };
                if validate(&relative).is_err() {
                    continue;
                }
                let Ok(meta) = statat(&dir, name, AtFlags::SYMLINK_NOFOLLOW) else {
                    continue;
                };
                let kind = match FileType::from_raw_mode(meta.st_mode) {
                    FileType::RegularFile if meta.st_nlink == 1 => "file",
                    FileType::Directory if directory(&dir, name).is_ok() => "directory",
                    _ => continue,
                };
                if rows.len() >= LIST_LIMIT {
                    return Err(limit());
                }
                rows.push(json!({"name":name,"path":relative,"kind":kind}));
            }
            Ok(Value::Array(rows))
        }

        fn file(&self, path: &str, write: bool) -> Result<File> {
            validate(path)?;
            let (parent, name) = path.rsplit_once('/').unwrap_or(("", path));
            let dir = directory(&self.root, parent)?;
            let entry = statat(&dir, name, AtFlags::SYMLINK_NOFOLLOW).map_err(|_| denied())?;
            if FileType::from_raw_mode(entry.st_mode) != FileType::RegularFile
                || entry.st_nlink != 1
            {
                return Err(denied());
            }
            let file = child(
                &dir,
                name,
                if write { OFlags::RDWR } else { OFlags::RDONLY },
            )?;
            let meta = file.metadata()?;
            if !meta.is_file() || meta.nlink() != 1 {
                return Err(denied());
            }
            Ok(file)
        }

        fn access(&self, path: &str, update: Option<&Value>) -> Result<Value> {
            let mut file = self.file(path, update.is_some())?;
            if update.is_some() {
                file.try_lock().map_err(|_| conflict())?;
            } else {
                file.try_lock_shared().map_err(|_| conflict())?;
            }
            let current = text(&mut file)?;
            let revision = digest(&current);
            let Some(input) = update else {
                return Ok(json!({"path":path,"content":current,"revision":revision}));
            };
            let replacement = input["content"]
                .as_str()
                .ok_or_else(|| Error::invalid("Expected text"))?;
            if replacement.len() as u64 > FILE_LIMIT {
                return Err(limit());
            }
            if replacement.contains('\0') {
                return Err(denied());
            }
            if field(input, "expectedRevision")? != revision {
                return Err(conflict());
            }
            // Check that the opened file still names this exact object and
            // that an outside editor has not replaced it while we took the lock.
            let before = file.metadata()?;
            let now = self.file(path, false)?.metadata()?;
            if (before.dev(), before.ino()) != (now.dev(), now.ino()) {
                return Err(conflict());
            }
            if let Err(e) = overwrite(&mut file, replacement) {
                overwrite(&mut file, &current)
                    .map_err(|_| Error::new("file_write_failed", "Write and restoration failed"))?;
                return Err(e.into());
            }
            Ok(json!({"path":path,"content":replacement,"revision":digest(replacement)}))
        }

        fn git_dir(&self) -> Result<PathBuf> {
            let metadata =
                statat(&self.root, ".git", AtFlags::SYMLINK_NOFOLLOW).map_err(|_| denied())?;
            match FileType::from_raw_mode(metadata.st_mode) {
                FileType::Directory if self.path.join(".git") == self.common => {
                    Ok(self.common.clone())
                }
                FileType::RegularFile if metadata.st_nlink == 1 => {
                    let pointer = text(&mut child(&self.root, ".git", OFlags::RDONLY)?)?;
                    let target = PathBuf::from(
                        pointer
                            .trim_end()
                            .strip_prefix("gitdir: ")
                            .ok_or_else(denied)?,
                    );
                    if target.parent() != Some(&self.common.join("worktrees")) {
                        return Err(denied());
                    }
                    let dir = root(&target)?;
                    if text(&mut child(&dir, "commondir", OFlags::RDONLY)?)?.trim() != "../.." {
                        return Err(denied());
                    }
                    Ok(target)
                }
                _ => Err(denied()),
            }
        }

        fn checked_git_dir(&self) -> Result<PathBuf> {
            let git_dir = self.git_dir()?;
            let common = root(&self.common)?;
            let config = child(&common, "config", OFlags::RDONLY)?.metadata()?;
            if !config.is_file() || config.nlink() != 1 || config.len() > FILE_LIMIT {
                return Err(denied());
            }
            // Configured filters can run commands even during a read-only
            // status. Reject them, includes, alternate worktrees and lazy fetches.
            let keys = git_command(
                &self.path,
                &git_dir,
                &[
                    "config",
                    "--local",
                    "--no-includes",
                    "--name-only",
                    "--null",
                    "--list",
                ],
            )?;
            for key in keys.split('\0') {
                let key = key.to_ascii_lowercase();
                if [
                    "filter.",
                    "include.",
                    "includeif.",
                    "extensions.worktreeconfig",
                    "extensions.partialclone",
                    "core.worktree",
                    "core.fsmonitor",
                    "core.attributesfile",
                ]
                .iter()
                .any(|prefix| key.starts_with(prefix))
                    || key.ends_with(".promisor")
                {
                    return Err(denied());
                }
            }
            Ok(git_dir)
        }

        fn branch(&self) -> Result<Value> {
            // HEAD belongs to the individual worktree, even before its first commit.
            let name = git_command(
                &self.path,
                &self.checked_git_dir()?,
                &["branch", "--show-current"],
            )?;
            let name = name.trim_end_matches('\n');
            Ok(json!({"branch": (!name.is_empty()).then_some(name)}))
        }

        fn review_file_exists(&self, path: &str) -> Result<bool> {
            validate(path)?;
            let (parent, name) = path.rsplit_once('/').unwrap_or(("", path));
            let Some(dir) = find_directory(&self.root, parent)? else {
                return Ok(false);
            };
            match statat(&dir, name, AtFlags::SYMLINK_NOFOLLOW) {
                Ok(meta)
                    if FileType::from_raw_mode(meta.st_mode) == FileType::RegularFile
                        && meta.st_nlink == 1 =>
                {
                    Ok(true)
                }
                Err(rustix::io::Errno::NOENT) => Ok(false),
                _ => Err(denied()),
            }
        }

        fn diff(&self, git_dir: &Path, path: &str) -> Result<Value> {
            let file = if self.review_file_exists(path)? {
                let mut file = self.file(path, false)?;
                text(&mut file).map_err(|error| {
                    if error.code == "permission_denied" {
                        Error::new(
                            "permission_denied",
                            "Diff previews require a UTF-8 text file.",
                        )
                    } else {
                        error
                    }
                })?;
                Some(file)
            } else {
                None
            };
            let patch = |base: &[&str]| {
                let mut args = vec![
                    "-c",
                    "core.quotePath=false",
                    "diff",
                    "--raw",
                    "-z",
                    "--patch",
                    "--no-color",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--no-renames",
                    "--ignore-submodules=all",
                ];
                args.extend_from_slice(base);
                args.extend(["--", path]);
                git_command(&self.path, git_dir, &args)
            };
            // Show the net edit including the index. Before the first commit
            // there is no HEAD. A working edit can also undo a staged change.
            let head = git_command(&self.path, git_dir, &["rev-parse", "--revs-only", "HEAD"])?;
            let mut output = if head.is_empty() {
                patch(&[])?
            } else {
                patch(&["HEAD"])?
            };
            if output.is_empty() {
                output = if head.is_empty() {
                    patch(&["--cached"])?
                } else {
                    patch(&[])?
                };
            }
            let diff = review_patch(&output, path, file.is_some())?;
            if let Some(file) = file {
                let check = self.file(path, false)?.metadata()?;
                let original = file.metadata()?;
                if (original.dev(), original.ino()) != (check.dev(), check.ino()) {
                    return Err(conflict());
                }
            } else if self.review_file_exists(path)? {
                return Err(conflict());
            }
            Ok(json!({"path":path,"diff":diff}))
        }

        fn git(&self, path: Option<&str>) -> Result<Value> {
            let git_dir = self.checked_git_dir()?;
            if let Some(path) = path {
                return self.diff(&git_dir, path);
            }
            let changes = git_command(
                &self.path,
                &git_dir,
                &[
                    "status",
                    "--porcelain=v1",
                    "-z",
                    "--untracked-files=all",
                    "--no-renames",
                    "--ignore-submodules=all",
                ],
            )?;
            let mut rows = Vec::new();
            for record in changes.split_terminator('\0') {
                let (Some(status), Some(path)) = (record.get(..2), record.get(3..)) else {
                    continue;
                };
                match self.review_file_exists(path) {
                    Ok(true) => (),
                    Ok(false) if status.contains('D') => (),
                    _ => continue,
                }
                if rows.len() >= LIST_LIMIT {
                    return Err(limit());
                }
                rows.push(json!({"path":path,"status":status}));
            }
            Ok(Value::Array(rows))
        }
    }

    // A literal pathspec can still refer to a whole deleted directory.
    // Require a single exact regular-file record before exposing data.
    fn review_patch<'a>(output: &'a str, path: &str, present: bool) -> Result<&'a str> {
        if output.is_empty() && present {
            return Ok("");
        }
        let (raw, body) = output.split_once("\0\0").ok_or_else(denied)?;
        let (meta, name) = raw.split_once('\0').ok_or_else(denied)?;
        let mut modes = meta.strip_prefix(':').ok_or_else(denied)?.split(' ');
        let regular = |mode: Option<&str>| matches!(mode, Some("100644" | "100755" | "000000"));
        if name != path
            || !regular(modes.next())
            || !regular(modes.next())
            || (!present && !meta.ends_with(" D"))
            || body.contains('\0')
        {
            return Err(denied());
        }
        // A missing file has no on-disk length to check before previewing it.
        if !present && body.len() as u64 > FILE_LIMIT {
            return Err(limit());
        }
        Ok(body)
    }

    // Only fixed Git operations and a read-only configuration check
    // are used. No caller-supplied flags, revision, executable, shell or env.
    fn git_command(root: &Path, git_dir: &Path, args: &[&str]) -> Result<String> {
        let mut process = Command::new("/usr/bin/git")
            .current_dir(root)
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .env("LC_ALL", "C")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_NO_LAZY_FETCH", "1")
            .env("GIT_ALLOW_PROTOCOL", "")
            .env("GIT_DIR", git_dir)
            .env("GIT_WORK_TREE", root)
            .args([
                "--no-pager",
                "--literal-pathspecs",
                "-c",
                "core.fsmonitor=false",
                "-c",
                "core.hooksPath=/dev/null",
            ])
            .args(args)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|_| git_error())?;
        let stdout = process.stdout.take().ok_or_else(git_error)?;
        let reader = thread::spawn(move || {
            let mut out = Vec::new();
            stdout.take(GIT_LIMIT + 1).read_to_end(&mut out)?;
            Ok::<_, std::io::Error>(out)
        });
        let start = Instant::now();
        let exit = loop {
            if let Some(exit) = process.try_wait()? {
                break exit;
            }
            if start.elapsed() > Duration::from_secs(1) {
                let _ = process.kill();
                let _ = process.wait();
                return Err(git_error());
            }
            thread::sleep(Duration::from_millis(5));
        };
        let bytes = reader.join().map_err(|_| git_error())??;
        if bytes.len() as u64 > GIT_LIMIT {
            return Err(limit());
        }
        if !exit.success() {
            return Err(git_error());
        }
        String::from_utf8(bytes).map_err(|_| git_error())
    }

    impl Core {
        pub(crate) fn workspace_files(&self, method: &str, p: &Value) -> Result<Value> {
            let workspace_id = field(p, "workspaceId")?;
            let (path, common): (PathBuf, PathBuf) = self.0.db.read()?.query_row(
                "SELECT w.path,p.git_dir FROM workspaces w JOIN projects p ON p.id=w.project_id
                 WHERE w.id=? AND w.node_id=(SELECT node_id FROM identity)",
                [workspace_id],
                |r| Ok((r.get::<_, String>(0)?.into(), r.get::<_, String>(1)?.into())),
            )?;
            let workspace = Workspace {
                root: root(&path)?,
                path,
                common,
            };
            if method.starts_with("files.") {
                workspace.git_dir()?;
            }
            match method {
                "files.list" => workspace.list(match p.get("path") {
                    Some(v) => v.as_str().ok_or_else(denied)?,
                    None => "",
                }),
                "files.read" => workspace.access(field(p, "path")?, None),
                "files.write" => {
                    let path = field(p, "path")?;
                    let saved = workspace.access(path, Some(p))?;
                    self.0.db.write(|db| {
                        emit(
                            db,
                            "workspace.file.changed",
                            json!({
                                "workspaceId":workspace_id,"path":path,"revision":saved["revision"]
                            }),
                        )
                    })?;
                    Ok(saved)
                }
                "git.branch" => workspace.branch(),
                "git.status" => workspace.git(None),
                "git.diff" => workspace.git(Some(field(p, "path")?)),
                _ => Err(denied()),
            }
        }
    }
}
