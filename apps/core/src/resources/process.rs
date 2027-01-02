use super::{Binary, Cwd, Mode, Operation, Session, Source, denied, protected_file};
use crate::{
    Core, Error, Result,
    database::{emit, id, private_directory},
};
use inf_plugin_host::StreamBudget;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs::File,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};

const MAX_LINE: usize = 4 * 1024 * 1024;
const MAX_STREAM: usize = 16 * 1024 * 1024;

mod attachments;
mod companion;
mod discovery;
mod idle;
mod images;
mod install;
pub(crate) use idle::IdleProcesses;
pub(crate) use install::Install;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Grant {
    plugin: String,
    version: String,
    binary: String,
    operation: String,
    source: Source,
    path: PathBuf,
    sha256: String,
    policy: Operation,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Launch {
    binary: String,
    operation: String,
    #[serde(default, rename = "captureImages")]
    capture_images: bool,
    #[serde(default)]
    reusable: bool,
}

impl Launch {
    // The operation opts in to these two flags. Their values only come from the
    // running turn, never from the process.spawn payload or a previous stream.
    fn turn_args(
        &self,
        db: &Connection,
        turn: Option<&str>,
        provider: &str,
    ) -> Result<Vec<String>> {
        if self.reusable {
            return Err(denied());
        }
        let turn = turn.ok_or_else(denied)?;
        let (model, effort): (Option<String>, Option<String>) = db
            .query_row(
                "SELECT json_extract(options, '$.model'), json_extract(options, '$.effort')
                 FROM turns WHERE id=? AND provider_id=? AND status='running'",
                [turn, provider],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?
            .ok_or_else(|| Error::new("turn_closed", "Turn no longer active"))?;
        let mut args = Vec::new();
        if let Some(model) = model {
            if model.len() > 192
                || !model
                    .as_bytes()
                    .first()
                    .is_some_and(u8::is_ascii_alphanumeric)
                || !model
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b".:/_+@-".contains(&b))
            {
                return Err(Error::invalid("Invalid model for provider command"));
            }
            args.extend(["--model".into(), model]);
        }
        if let Some(effort) = effort {
            if !matches!(
                effort.as_str(),
                "none" | "low" | "medium" | "high" | "xhigh" | "max" | "persistent"
            ) {
                return Err(Error::invalid("Invalid effort for provider command"));
            }
            args.extend(["--effort".into(), effort]);
        }
        Ok(args)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Handle {
    id: String,
    message: Option<Value>,
    #[serde(default)]
    attachments: Vec<attachments::Binding>,
    #[serde(rename = "keepAlive")]
    keep_alive: Option<String>,
    #[serde(rename = "timeoutMs")]
    timeout_ms: Option<u64>,
}

fn untrusted() -> Error {
    Error::new(
        "binary_untrusted",
        "No matching owner-approved binary and operation on this node",
    )
}

fn owner_grants(profile: &Path) -> Result<Vec<Grant>> {
    let path = profile.join("trusted-binaries.json");
    if path
        .symlink_metadata()
        .is_err_and(|e| e.kind() == io::ErrorKind::NotFound)
    {
        return Ok(Vec::new());
    }
    let file = protected_file(&path).map_err(|_| untrusted())?;
    if file.metadata()?.len() > 1024 * 1024 {
        return Err(untrusted());
    }
    serde_json::from_reader(file).map_err(|_| untrusted())
}

struct Binding {
    version: String,
    path: PathBuf,
    sha256: String,
    operations: String,
}

impl Binding {
    fn prepare(version: &str, path: PathBuf, tool: &Binary) -> Result<Self> {
        Ok(Self {
            version: version.to_owned(),
            sha256: program_hash(&path)?,
            operations: serde_json::to_string(&tool.operations)?,
            path,
        })
    }

    fn store(&self, db: &Connection, plugin: &str, binary: &str) -> Result<i64> {
        db.execute(
            "INSERT INTO native_bindings(plugin,binary,version,path,sha256,operations)
             VALUES(?,?,?,?,?,?)
             ON CONFLICT(plugin,binary) DO UPDATE SET
               version=excluded.version, path=excluded.path,
               sha256=excluded.sha256, operations=excluded.operations",
            params![
                plugin,
                binary,
                self.version,
                self.path.to_str().ok_or_else(denied)?,
                self.sha256,
                self.operations
            ],
        )?;
        binding_changed(db, "binary.bound", plugin, binary)
    }

    fn read(db: &Connection, plugin: &str, binary: &str) -> Result<Option<Self>> {
        Ok(db
            .prepare_cached(
                "SELECT version,path,sha256,operations FROM native_bindings
                 WHERE plugin=? AND binary=?",
            )?
            .query_row([plugin, binary], |row| {
                Ok(Self {
                    version: row.get(0)?,
                    path: PathBuf::from(row.get::<_, String>(1)?),
                    sha256: row.get(2)?,
                    operations: row.get(3)?,
                })
            })
            .optional()?)
    }

    fn configured(&self, version: &str, tool: &Binary) -> bool {
        self.version == version
            && serde_json::to_string(&tool.operations).is_ok_and(|ops| ops == self.operations)
            && self.path.is_file()
    }
}

// Called in the same write transaction as the binding change. The events
// table uses its sequence as the rowid. Even a rebind with identical values
// gets a fresh sequence, without putting the path or digest into the event.
fn binding_changed(db: &Connection, kind: &str, plugin: &str, binary: &str) -> Result<i64> {
    emit(db, kind, json!({"plugin": plugin, "binary": binary}))?;
    let revision = db.last_insert_rowid();
    db.execute(
        "INSERT INTO native_binding_revisions(plugin,revision) VALUES(?,?)
         ON CONFLICT(plugin) DO UPDATE SET revision=excluded.revision",
        params![plugin, revision],
    )?;
    Ok(revision)
}

fn discover(name: &str) -> Option<PathBuf> {
    #[cfg(windows)]
    let name = if name.to_ascii_lowercase().ends_with(".exe") {
        name.to_owned()
    } else {
        format!("{name}.exe")
    };
    #[cfg(windows)]
    let name = name.as_str();
    let mut dirs = vec![];
    if let Some(home) = std::env::var_os("HOME") {
        let home = PathBuf::from(home);
        dirs.push(home.join(".local/bin"));
        dirs.push(home.join(".bun/bin"));
    }
    if let Some(paths) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&paths));
    }
    dirs.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map(PathBuf::from));
    dirs.into_iter()
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(name))
        .find(|path| path.is_file())
}

impl Core {
    pub(crate) fn binding_revision(db: &Connection, id: &str) -> Result<i64> {
        Ok(db
            .prepare_cached("SELECT revision FROM native_binding_revisions WHERE plugin=?")?
            .query_row([id], |row| row.get(0))
            .optional()?
            .unwrap_or(0))
    }

    // Called with the snapshot lock already held. Keep paths, digests and
    // launch arguments on the host.
    pub(crate) fn provider_configured(
        &self,
        c: &Connection,
        id: &str,
        plugin: &crate::plugins::Plugin,
    ) -> Result<bool> {
        let Some(tools) = plugin.installed_tools() else {
            return Ok(true);
        };
        if !plugin.configured_by_plugin()? {
            return Ok(false);
        }
        for (name, tool) in tools {
            if tool.source != Source::Installed {
                continue;
            }
            if !Binding::read(c, id, name)?
                .is_some_and(|binding| binding.configured(plugin.version(), tool))
            {
                return Ok(false);
            }
        }
        Ok(true)
    }

    fn bound(
        &self,
        plugin: &str,
        binary: &str,
        installable: bool,
    ) -> Result<Option<(Binding, i64)>> {
        let db = self.0.db.read()?;
        let revision = Self::binding_revision(&db, plugin)?;
        let binding = Binding::read(&db, plugin, binary)?;
        // Disconnecting a managed tool must not silently restore a legacy grant.
        if installable && revision != 0 && binding.is_none() {
            return Err(untrusted());
        }
        Ok(binding.map(|b| (b, revision)))
    }

    // Local control plane only. The caller chooses a program, never its args
    // or environment. All operations in a provider release are bound together.
    pub(crate) fn bindings(&self, method: &str, request: Value) -> Result<Value> {
        use crate::entities::field;
        if method == "binaries.list" {
            let filter = request
                .get("plugin")
                .map(|_| field(&request, "plugin"))
                .transpose()?;
            let mut list = vec![];
            for (id, plugin) in &self.0.plugins.snapshot() {
                if filter.is_some_and(|filter| filter != id) {
                    continue;
                }
                for (name, tool) in plugin.bindable_tools() {
                    if tool.source != Source::Installed {
                        continue;
                    }
                    let (current, revision) = {
                        let db = self.0.db.read()?;
                        (
                            Binding::read(&db, id, name)?,
                            Self::binding_revision(&db, id)?,
                        )
                    };
                    let configured = current
                        .as_ref()
                        .is_some_and(|binding| binding.configured(plugin.version(), tool));
                    let path = current.as_ref().map(|b| b.path.clone());
                    let suggested = discover(name).filter(|candidate| {
                        candidate.canonicalize().ok().as_ref() != path.as_ref()
                    });
                    let mut row = json!({
                        "plugin": id, "version": plugin.version(), "binary": name,
                        "path": path, "configured": configured, "bindingRevision": revision,
                        "suggested": suggested, "operations": tool.operations,
                    });
                    if let Some(install) = &tool.install {
                        install.describe(
                            &mut row,
                            self,
                            id,
                            name,
                            current.as_ref(),
                            filter.is_some(),
                        );
                    }
                    list.push(row);
                }
            }
            return Ok(Value::Array(list));
        }
        let id = field(&request, "plugin")?;
        let name = field(&request, "binary")?;
        let plugin = self.0.plugins.get(id).ok_or_else(denied)?;
        let tool = plugin
            .bindable_tools()
            .find_map(|(key, tool)| (key == name).then_some(tool))
            .filter(|tool| tool.source == Source::Installed)
            .ok_or_else(denied)?;
        if tool.install.is_some() && request.get("expectedRevision").is_none() {
            return Err(Error::invalid("Missing program binding revision"));
        }
        if method == "binaries.unbind" {
            self.0.db.write(|db| {
                install::check_revision(db, id, &request)?;
                db.execute(
                    "DELETE FROM native_bindings WHERE plugin=? AND binary=?",
                    [id, name],
                )?;
                binding_changed(db, "binary.detached", id, name)?;
                if tool.install.is_some() {
                    plugin.revoke_session();
                }
                Ok(())
            })?;
            self.0.resources.idle.discard_plugin(id);
            return Ok(Value::Null);
        }
        let path = Path::new(field(&request, "path")?);
        if !path.is_absolute() {
            return Err(Error::invalid("Use the absolute path to the executable"));
        }
        let path = path
            .canonicalize()
            .map_err(|_| Error::new("not_found", "Executable not found"))?;
        let binding = Binding::prepare(plugin.version(), path, tool)?;
        if let Some(install) = &tool.install {
            install.verify_companions(self, id, name, &binding)?;
        }
        let revision = self.0.db.write(|db| {
            if tool.install.is_some() {
                self.require_enabled(db, id)?;
            }
            install::check_revision(db, id, &request)?;
            let revision = binding.store(db, id, name)?;
            if tool.install.is_some() {
                plugin.revoke_session();
            }
            Ok(revision)
        })?;
        self.0.resources.idle.discard_plugin(id);
        Ok(json!({
            "path": binding.path, "configured": true, "sha256": binding.sha256,
            "bindingRevision": revision,
        }))
    }
}
fn invalid_output() -> Error {
    Error::new(
        "process_output",
        "Process output was invalid or exceeded the allowed size",
    )
}
fn closed() -> Error {
    Error::new("process_closed", "Process closed its stream")
}

fn target() -> String {
    let platform = if cfg!(target_os = "macos") {
        "apple-darwin"
    } else if cfg!(all(target_os = "windows", target_env = "msvc")) {
        "pc-windows-msvc"
    } else if cfg!(target_os = "windows") {
        "pc-windows-gnu"
    } else if cfg!(all(target_os = "linux", target_env = "musl")) {
        "unknown-linux-musl"
    } else if cfg!(target_os = "linux") {
        "unknown-linux-gnu"
    } else {
        "unsupported"
    };
    format!("{}-{platform}", std::env::consts::ARCH)
}

fn workspace(core: &Core, turn: &str) -> Result<PathBuf> {
    let path:Option<String>=core.0.db.read()?.query_row(
        "SELECT w.path FROM turns t JOIN chats c ON c.id=t.chat_id JOIN workspaces w ON w.id=c.workspace_id
         WHERE t.id=? AND t.status='running'", [turn], |row|row.get(0)).optional()?;
    path.map(PathBuf::from)
        .ok_or_else(|| Error::new("turn_closed", "Turn no longer active"))
}

impl Session<'_> {
    pub(crate) fn expand_image(&mut self, args: &mut Value) -> Result<()> {
        let data = self
            .process
            .as_mut()
            .and_then(|process| process.images.as_mut())
            .and_then(|images| images.take(args["data"]["imageRef"].as_str()?))
            .ok_or_else(denied)?;
        args["data"] = Value::String(data);
        Ok(())
    }

    fn authorize(&self, launch: &Launch, mode: Mode) -> Result<(PathBuf, &Operation, Option<i64>)> {
        let binary = self.binaries.get(&launch.binary).ok_or_else(denied)?;
        let op = binary
            .operations
            .get(&launch.operation)
            .ok_or_else(denied)?;
        if mode != op.mode
            || (launch.capture_images
                && (mode != Mode::Stdio
                    || self.turn_id.is_none()
                    || !self.permissions.iter().any(|p| p == "provider.run")))
            || !self.permissions.contains(&format!(
                "process.run:{}/{}",
                launch.binary, launch.operation
            ))
        {
            return Err(denied());
        }
        if binary.source == Source::Installed
            && let Some((binding, revision)) =
                self.core
                    .bound(self.plugin, &launch.binary, binary.install.is_some())?
        {
            // A new operation needs a new binding. Existing, byte-equivalent
            // policies can keep working while the owner reviews the addition.
            let trusted: BTreeMap<String, Operation> = serde_json::from_str(&binding.operations)?;
            if binding.version != self.version || trusted.get(&launch.operation) != Some(op) {
                return Err(untrusted());
            }
            // Hashing a large CLI must not hold SQLite. A disconnect or
            // rebind during that work invalidates this launch as well.
            if verify(&binding.path, &binding.sha256).is_err()
                || binary.install.as_ref().is_some_and(|install| {
                    install
                        .verify_companions(self.core, self.plugin, &launch.binary, &binding)
                        .is_err()
                })
                || Core::binding_revision(&*self.core.0.db.read()?, self.plugin)? != revision
            {
                self.resources.idle.discard_plugin(self.plugin);
                return Err(untrusted());
            }
            return Ok((binding.path, op, Some(revision)));
        }
        let grant = owner_grants(&self.resources.profile)?
            .into_iter()
            .find(|g| {
                g.plugin == self.plugin
                    && g.version == self.version
                    && g.binary == launch.binary
                    && g.operation == launch.operation
                    && g.policy == *op
                    && g.source == binary.source
            })
            .ok_or_else(untrusted)?;
        let program = match grant.source {
            Source::Installed => grant.path,
            Source::Bundled => {
                let target = target();
                let path = binary.targets.get(&target).ok_or_else(|| {
                    Error::new("unsupported_target", "No bundled binary for this node")
                })?;
                if binary.hashes.get(&target) != Some(&grant.sha256) {
                    return Err(untrusted());
                }
                grant.path.join(path)
            }
        };
        verify(&program, &grant.sha256)?;
        Ok((program, op, None))
    }

    fn launch(&self, request: Launch, mode: Mode) -> Result<(Running, PathBuf)> {
        let (program, op, revision) = self.authorize(&request, mode)?;
        let turn_args = if op.turn_args {
            request.turn_args(&*self.core.0.db.read()?, self.turn_id, self.plugin)?
        } else {
            Vec::new()
        };
        let cwd = match op.cwd {
            Cwd::Workspace => {
                let root = workspace(self.core, self.turn_id.ok_or_else(denied)?)?;
                if root.canonicalize()? != root {
                    return Err(denied());
                }
                root
            }
            Cwd::Private => {
                let base = self.resources.profile.join("native");
                private_directory(&base)?;
                let dir = base.join(self.plugin);
                private_directory(&dir)?;
                dir
            }
        };
        let stdio = op.mode == Mode::Stdio;
        // Even a warm stream must pass the full binary, permission, workspace
        // and live turn checks. Owner grants and private operations are one-shot.
        let scope = self.process_scope(&request, op, revision, &cwd)?;
        if let Some((scope, previous)) = &scope
            && let Some(mut child) = self.resources.idle.take(scope, previous.as_deref())
        {
            // This turn has its own authorization and worker watchdog. Never
            // charge it for time spent on a prior turn or waiting in the pool.
            child.deadline = ProcessDeadline::new(Instant::now(), self.deadline, op.timeout());
            ensure_active(self.core, self.turn_id, child.deadline)?;
            return Ok((child, cwd));
        }
        let mut command = Command::new(program);
        // A secret-bearing operation has an exit status only. Removing output
        // pipes entirely also handles split, escaped and transformed secrets.
        let capture = op.secret_env.is_empty();
        command
            .current_dir(&cwd)
            .env_clear()
            .args(turn_args)
            .args(&op.args)
            .stdin(if stdio { Stdio::piped() } else { Stdio::null() })
            .stdout(if capture {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stderr(Stdio::null());
        // A provider connected through local Settings uses the desktop user's
        // CLI profile. Never inherit API keys or the host's whole environment.
        if revision.is_some() {
            for name in [
                "HOME",
                "USER",
                "PATH",
                "LANG",
                "TMPDIR",
                "XDG_CONFIG_HOME",
                "XDG_DATA_HOME",
            ] {
                if let Some(value) = std::env::var_os(name) {
                    command.env(name, value);
                }
            }
        }
        if op.desktop_session {
            // Ask desktop helpers that honor the common opt-out to skip
            // telemetry without changing any system or user preference.
            command.env("DO_NOT_TRACK", "1");
            #[cfg(target_os = "linux")]
            let vars = &[
                "DISPLAY",
                "WAYLAND_DISPLAY",
                "XAUTHORITY",
                "XDG_RUNTIME_DIR",
                "XDG_SESSION_TYPE",
                "XDG_SESSION_DESKTOP",
                "XDG_CURRENT_DESKTOP",
                "DBUS_SESSION_BUS_ADDRESS",
                "SWAYSOCK",
                "NIRI_SOCKET",
                "HYPRLAND_INSTANCE_SIGNATURE",
                "KDE_FULL_SESSION",
            ][..];
            #[cfg(windows)]
            let vars = &[
                "SystemRoot",
                "WINDIR",
                "USERPROFILE",
                "APPDATA",
                "LOCALAPPDATA",
                "TEMP",
                "TMP",
            ][..];
            #[cfg(not(any(target_os = "linux", windows)))]
            let vars: &[&str] = &[];
            for name in vars {
                if let Some(value) = std::env::var_os(name) {
                    command.env(name, value);
                }
            }
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                command.creation_flags(0x08000000); // CREATE_NO_WINDOW
            }
        }
        for (env, binding) in &op.secret_env {
            let value = self.resources.secret(binding)?;
            command.env(env, value.as_str());
        }
        let running = self.start_process(
            command,
            op.timeout(),
            scope.map(|(scope, _)| scope),
            request.capture_images,
            stdio,
        )?;
        Ok((running, cwd))
    }

    fn start_process(
        &self,
        mut command: Command,
        timeout: Duration,
        scope: Option<idle::Scope>,
        capture_images: bool,
        stdio: bool,
    ) -> Result<Running> {
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        let deadline = ProcessDeadline::new(Instant::now(), self.deadline, timeout);
        ensure_active(self.core, self.turn_id, deadline)?;
        let child = command
            .spawn()
            .map_err(|_| Error::new("process_start", "Unable to start approved program"))?;
        let running = Running {
            id: id(),
            scope,
            keep_alive: None,
            child,
            deadline,
            buffer: Vec::new(),
            output: StreamBudget::new(
                if capture_images {
                    images::MAX_STREAM
                } else {
                    MAX_STREAM
                },
                stdio && self.turn_id.is_some() && deadline.limit > inf_plugin_host::STREAM_WINDOW,
            ),
            images: capture_images.then(images::Images::default),
            cancellation: None,
        };
        #[cfg(unix)]
        {
            if let Some(input) = running.child.stdin.as_ref() {
                nonblocking(input)?
            }
            if let Some(output) = running.child.stdout.as_ref() {
                nonblocking(output)?
            }
        }
        Ok(running)
    }

    pub(super) fn process_call(&mut self, method: &str, params: Value) -> Result<Value> {
        match method {
            "process.run" | "process.spawn" => {
                if self.process.is_some() {
                    return Err(Error::new("process_busy", "Stop the active process first"));
                }
                let launch: Launch = serde_json::from_value(params)?;
                if method == "process.run" {
                    let (mut child, _) = self.launch(launch, Mode::Run)?;
                    return child.finish(self.core, self.turn_id);
                }
                let (mut child, cwd) = self.launch(launch, Mode::Stdio)?;
                let mut response = json!({"id":child.id,"cwd":cwd});
                if child.scope.is_some() {
                    response["canKeepAlive"] = Value::Bool(true);
                    if let Some(key) = child.keep_alive.take() {
                        response["reused"] = Value::String(key);
                    }
                }
                self.process = Some(child);
                Ok(response)
            }
            "process.write" | "process.readEvent" | "process.read" | "process.stop"
            | "process.cancelWith" | "process.closeInput" => {
                let handle: Handle = serde_json::from_value(params)?;
                if method != "process.write" && !handle.attachments.is_empty() {
                    return Err(denied());
                }
                if self.process.is_none() && method == "process.stop" {
                    return Ok(Value::Null);
                }
                let child = self
                    .process
                    .as_mut()
                    .filter(|p| p.id == handle.id && p.keep_alive.is_none())
                    .ok_or_else(denied)?;
                if method == "process.stop" {
                    if let Some(key) = handle.keep_alive
                        && child.scope.is_some()
                        && !key.is_empty()
                        && key.len() <= 4096
                        && child.child.stdin.is_some()
                    {
                        // Only a successful provider result can release this to
                        // another turn. It is already closed to this invocation.
                        child.keep_alive = Some(key);
                    } else {
                        self.process = None;
                    }
                    return Ok(Value::Null);
                }
                if method == "process.closeInput" {
                    child.child.stdin = None;
                    return Ok(Value::Null);
                }
                let outcome = if method == "process.write" || method == "process.cancelWith" {
                    let message = handle
                        .message
                        .filter(Value::is_object)
                        .ok_or_else(|| Error::invalid("Expected JSON object"))?;
                    if method == "process.cancelWith" {
                        let mut bytes = serde_json::to_vec(&message)?;
                        if bytes.len() > 4096 {
                            return Err(Error::invalid("Cancellation frame too large"));
                        }
                        bytes.push(b'\n');
                        child.cancellation = Some(bytes);
                        return Ok(Value::Null);
                    }
                    if handle.attachments.is_empty() {
                        child.write(self.core, self.turn_id, message)
                    } else {
                        child.write_attachments(
                            self.core,
                            self.plugin,
                            self.turn_id.ok_or_else(denied)?,
                            &message,
                            &handle.attachments,
                        )
                    }
                } else {
                    child.read(
                        self.core,
                        self.turn_id,
                        method == "process.readEvent",
                        handle.timeout_ms,
                    )
                };
                if let Err(error) = &outcome {
                    if error.code == "turn_closed" || error.code == "process_timeout" {
                        child.cancel();
                    }
                    self.process = None;
                }
                outcome
            }
            _ => Err(denied()),
        }
    }
}

fn verify(program: &Path, expected: &str) -> Result<()> {
    if program_hash(program)? != expected {
        return Err(untrusted());
    }
    Ok(())
}

#[cfg(unix)]
fn trusted_install_dir(path: &Path, mode: u32, gid: u32) -> bool {
    // macOS Homebrew links programs from its admin-managed Cellar. These
    // exact directories can be admin-group writable. Never extend that to
    // a package subdirectory, executable, arbitrary group or world writes.
    cfg!(target_os = "macos")
        && gid == 80
        && mode & 0o002 == 0
        && matches!(
            path.to_str(),
            Some(
                "/opt/homebrew/bin"
                    | "/opt/homebrew/Cellar"
                    | "/usr/local/bin"
                    | "/usr/local/Cellar"
            )
        )
}

#[cfg(unix)]
fn trusted_ancestors(program: &Path) -> Result<()> {
    use std::os::unix::fs::MetadataExt;
    // SAFETY: geteuid has no preconditions and returns the effective user ID.
    let uid = unsafe { libc::geteuid() };
    for path in program.ancestors() {
        let m = path.symlink_metadata()?;
        if m.is_symlink()
            || (m.uid() != uid && m.uid() != 0)
            || (m.mode() & 0o022 != 0
                && (!m.is_dir()
                    || (m.mode() & libc::S_ISVTX as u32 == 0
                        && !trusted_install_dir(path, m.mode(), m.gid()))))
        {
            return Err(untrusted());
        }
    }
    Ok(())
}

fn program_hash(program: &Path) -> Result<String> {
    if !program.is_absolute() || program.canonicalize().map_err(|_| untrusted())? != program {
        return Err(untrusted());
    }
    let meta = program.symlink_metadata()?;
    if !meta.is_file() || meta.len() > 512 * 1024 * 1024 {
        return Err(untrusted());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        trusted_ancestors(program)?;
        if meta.mode() & 0o111 == 0 || meta.mode() & 0o6000 != 0 {
            return Err(untrusted());
        }
    }
    let mut file = File::open(program)?;
    let mut digest = ring::digest::Context::new(&ring::digest::SHA256);
    let mut buffer = vec![0; 128 * 1024];
    loop {
        let n = file.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        digest.update(&buffer[..n]);
    }
    use std::fmt::Write as _;
    Ok(digest
        .finish()
        .as_ref()
        .iter()
        .fold(String::with_capacity(64), |mut s, byte| {
            write!(&mut s, "{byte:02x}").expect("write to string");
            s
        }))
}

#[cfg(unix)]
fn nonblocking(pipe: &impl std::os::fd::AsRawFd) -> Result<()> {
    let fd = pipe.as_raw_fd();
    // SAFETY: the child owns the pipe for this entire call. F_GETFL takes no
    // extra argument and F_SETFL takes the integer flags read immediately before.
    unsafe {
        let flags = libc::fcntl(fd, libc::F_GETFL);
        if flags < 0 || libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) < 0 {
            return Err(io::Error::last_os_error().into());
        }
    }
    Ok(())
}

pub(super) struct Running {
    id: String,
    scope: Option<idle::Scope>,
    keep_alive: Option<String>,
    child: Child,
    deadline: ProcessDeadline,
    buffer: Vec<u8>,
    output: StreamBudget,
    images: Option<images::Images>,
    cancellation: Option<Vec<u8>>,
}

#[derive(Clone, Copy)]
struct ProcessDeadline {
    at: Instant,
    limit: Duration,
}

impl ProcessDeadline {
    fn new(now: Instant, session_end: Instant, timeout: Duration) -> Self {
        let limit = timeout.min(session_end.saturating_duration_since(now));
        Self {
            at: now + limit,
            limit,
        }
    }

    fn check(self, now: Instant) -> Result<()> {
        if now < self.at {
            return Ok(());
        }
        Err(Error::new(
            "process_timeout",
            format!(
                "Native operation exceeded its deadline (timeoutMs={})",
                self.limit.as_millis()
            ),
        ))
    }
}

fn ensure_active(core: &Core, turn: Option<&str>, deadline: ProcessDeadline) -> Result<()> {
    deadline.check(Instant::now())?;
    if let Some(id) = turn {
        workspace(core, id)?;
    }
    Ok(())
}

impl Running {
    fn line_limit(&self) -> usize {
        if self.images.is_some() {
            images::MAX_LINE
        } else {
            MAX_LINE
        }
    }

    fn cancel(&mut self) {
        if let (Some(bytes), Some(pipe)) = (self.cancellation.take(), self.child.stdin.as_mut()) {
            // A best-effort protocol notification with a bounded grace period.
            // The pipe is nonblocking. Drop still terminates unresponsive agents.
            if pipe.write_all(&bytes).is_ok() {
                thread::sleep(Duration::from_millis(100));
            }
        }
    }

    fn write(&mut self, core: &Core, turn: Option<&str>, message: Value) -> Result<Value> {
        self.write_frame(core, turn, &mut serde_json::to_vec(&message)?)
    }

    fn write_frame(
        &mut self,
        core: &Core,
        turn: Option<&str>,
        bytes: &mut Vec<u8>,
    ) -> Result<Value> {
        if bytes.len() > MAX_LINE {
            return Err(Error::invalid("Process message too large"));
        }
        bytes.push(b'\n');
        self.write_bytes(core, turn, bytes)?;
        Ok(Value::Null)
    }

    fn write_bytes(&mut self, core: &Core, turn: Option<&str>, mut pending: &[u8]) -> Result<()> {
        let pipe = self.child.stdin.as_mut().ok_or_else(closed)?;
        while !pending.is_empty() {
            ensure_active(core, turn, self.deadline)?;
            match pipe.write(pending) {
                Ok(0) => return Err(closed()),
                Ok(written) => pending = &pending[written..],
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(1))
                }
                Err(_) => return Err(closed()),
            }
        }
        Ok(())
    }

    fn pump(&mut self) -> Result<bool> {
        let Some(pipe) = self.child.stdout.as_mut() else {
            return Ok(false);
        };
        let mut chunk = [0; 8192];
        match pipe.read(&mut chunk) {
            Ok(0) => return Ok(false),
            Ok(n) => {
                if !self.output.consume(n)
                    || self.buffer.len() + n > self.line_limit() + chunk.len()
                {
                    return Err(invalid_output());
                }
                self.buffer.extend_from_slice(&chunk[..n]);
            }
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(10))
            }
            Err(_) => return Err(closed()),
        }
        Ok(true)
    }

    fn read(
        &mut self,
        core: &Core,
        turn: Option<&str>,
        controls: bool,
        timeout_ms: Option<u64>,
    ) -> Result<Value> {
        let mut next_poll = std::time::Instant::now();
        let deadline = timeout_ms.map_or(self.deadline, |ms| {
            ProcessDeadline::new(next_poll, self.deadline.at, Duration::from_millis(ms))
        });
        let mut scanned = 0;
        loop {
            ensure_active(core, turn, deadline)?;
            if controls
                && let Some(key) = turn
                && next_poll.elapsed() > Duration::ZERO
            {
                if let Some(steer) = core.claim_steer(key)? {
                    return Ok(json!({"steer":steer}));
                }
                next_poll = std::time::Instant::now() + Duration::from_millis(75);
            }
            if let Some(pos) = self.buffer[scanned..].iter().position(|&b| b == b'\n') {
                let end = scanned + pos;
                if end > self.line_limit() {
                    return Err(invalid_output());
                }
                let frame = &self.buffer[..end];
                let message: Value = if let Some(images) = &mut self.images {
                    images.parse(frame)?
                } else {
                    serde_json::from_slice(frame).map_err(|_| invalid_output())?
                };
                if !message.is_object() {
                    return Err(invalid_output());
                }
                self.buffer.drain(..=end);
                return Ok(if controls {
                    json!({"frame":message})
                } else {
                    message
                });
            }
            scanned = self.buffer.len();
            if scanned > self.line_limit() {
                return Err(invalid_output());
            }
            if !self.pump()? {
                return Err(closed());
            }
        }
    }

    fn collect_output(
        &mut self,
        core: &Core,
        turn: Option<&str>,
        limit: usize,
    ) -> Result<std::process::ExitStatus> {
        loop {
            ensure_active(core, turn, self.deadline)?;
            if !self.pump()? {
                break;
            }
            if self.buffer.len() > limit {
                return Err(invalid_output());
            }
        }
        loop {
            ensure_active(core, turn, self.deadline)?;
            if let Some(status) = self.child.try_wait()? {
                return Ok(status);
            }
            thread::sleep(Duration::from_millis(10));
        }
    }

    fn finish(&mut self, core: &Core, turn: Option<&str>) -> Result<Value> {
        let status = self.collect_output(core, turn, MAX_LINE)?;
        let stdout = if self.child.stdout.is_some() {
            Some(std::str::from_utf8(&self.buffer).map_err(|_| invalid_output())?)
        } else {
            None
        };
        Ok(json!({"exitCode":status.code(),"stdout":stdout}))
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        #[cfg(unix)]
        {
            // SAFETY: the spawned process is the leader of its own group.
            // A negative pid targets that group, including child processes.
            unsafe {
                libc::kill(-(self.child.id() as i32), libc::SIGKILL);
            }
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn turn_args_are_scoped_to_the_live_provider_and_cannot_be_overridden() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE turns(id TEXT, provider_id TEXT, status TEXT, options TEXT);
             INSERT INTO turns VALUES('t','agent','running','{}'),('old','agent','completed','{}');",
        )
        .unwrap();
        let mut input = json!({"binary":"agent","operation":"session"});
        let mut launch: Launch = serde_json::from_value(input.clone()).unwrap();
        for key in ["args", "model", "effort", "turnArgs"] {
            input[key] = json!("override");
            assert!(serde_json::from_value::<Launch>(input.clone()).is_err());
            input.as_object_mut().unwrap().remove(key);
        }
        assert!(launch.turn_args(&db, None, "agent").is_err());
        assert!(launch.turn_args(&db, Some("old"), "agent").is_err());
        assert!(launch.turn_args(&db, Some("t"), "other").is_err());
        let args = |options: Value| {
            db.execute(
                "UPDATE turns SET options=? WHERE id='t'",
                [options.to_string()],
            )
            .unwrap();
            launch.turn_args(&db, Some("t"), "agent")
        };
        assert!(args(json!({"permission":"full"})).unwrap().is_empty());
        let slug = "9A-b/c.d:e_f+g@h";
        assert_eq!(
            args(json!({"model":slug,"effort":"xhigh"})).unwrap(),
            ["--model", slug, "--effort", "xhigh"]
        );
        assert_eq!(args(json!({"model":"a".repeat(192)})).unwrap().len(), 2);
        for effort in [
            "none",
            "low",
            "medium",
            "high",
            "xhigh",
            "max",
            "persistent",
        ] {
            assert_eq!(
                args(json!({"effort":effort})).unwrap(),
                ["--effort", effort]
            );
        }
        for invalid in [
            "", "--help", "../a", "/a", "m n", "n=v", "m\n", "á", "m;id", "m\0",
        ] {
            assert!(args(json!({"model":invalid})).is_err());
        }
        assert!(args(json!({"model":"a".repeat(193)})).is_err());
        assert!(args(json!({"effort":"ultra"})).is_err());
        assert!(args(json!({"effort":"--help"})).is_err());
        args(json!({})).unwrap();
        launch.reusable = true;
        assert!(launch.turn_args(&db, Some("t"), "agent").is_err());
    }

    #[test]
    fn provider_deadline_survives_five_minutes_and_expires_at_48_hours() {
        let now = Instant::now();
        let end = now + Duration::from_secs(48 * 60 * 60);
        let deadline = ProcessDeadline::new(now, end, inf_plugin_host::PROVIDER_TIMEOUT);
        assert!(deadline.check(now + Duration::from_secs(306)).is_ok());
        assert!(deadline.check(end - Duration::from_nanos(1)).is_ok());
        let error = deadline.check(end).unwrap_err();
        assert_eq!(error.code, "process_timeout");
        assert!(error.message.contains("timeoutMs=172800000"));

        let short = ProcessDeadline::new(now, end, Duration::from_secs(15));
        assert!(short.check(now + Duration::from_secs(15)).is_err());
        let resumed =
            ProcessDeadline::new(end - Duration::from_secs(2), end, Duration::from_secs(15));
        assert!(
            resumed
                .check(end)
                .unwrap_err()
                .message
                .contains("timeoutMs=2000")
        );
    }
}
