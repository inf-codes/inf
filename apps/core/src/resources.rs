//! Native operations are opted into by the local node owner. The JS worker can
//! select only a declared operation, never an executable, argv or environment.
use crate::{Core, Error, Result};
use inf_plugin_host::PROVIDER_TIMEOUT;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs::{File, OpenOptions},
    path::{Component, Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};
use zeroize::Zeroizing;

mod http;
mod process;
mod vault;
pub(crate) use http::{Endpoints, validate_http};

// The signed Bun helper retains its original distribution filename. Paths
// and subcommands never come from the plugin or the active workspace.
pub(crate) fn bundled_helper() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let path = exe
        .parent()?
        .join(format!("inf-voice{}", std::env::consts::EXE_SUFFIX));
    let file = path.symlink_metadata().ok()?;
    if !file.is_file() {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let owner = exe.metadata().ok()?.uid();
        let directory = path.parent()?.metadata().ok()?;
        if file.mode() & 0o111 == 0
            || file.mode() & 0o6000 != 0
            || [file, directory].iter().any(|entry| {
                (entry.uid() != owner && entry.uid() != 0) || entry.mode() & 0o022 != 0
            })
        {
            return None;
        }
    }
    Some(path)
}

const DEFAULT_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_OPERATION_TIMEOUT: Duration = Duration::from_secs(5 * 60);

pub(crate) struct Resources {
    profile: PathBuf,
    vault: Mutex<Option<vault::Vault>>,
    pub(crate) idle: process::IdleProcesses,
}

pub(crate) type Binaries = BTreeMap<String, Binary>;

#[derive(Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Binary {
    source: Source,
    #[serde(default)]
    pub(crate) install: Option<process::Install>,
    #[serde(default, rename = "autoDiscover")]
    pub(crate) auto_discover: bool,
    #[serde(default)]
    targets: BTreeMap<String, PathBuf>,
    #[serde(default)]
    hashes: BTreeMap<String, String>,
    operations: BTreeMap<String, Operation>,
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Source {
    Installed,
    Bundled,
}

#[derive(Deserialize, serde::Serialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
enum Mode {
    #[default]
    Run,
    Stdio,
}

#[derive(Deserialize, serde::Serialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
enum Cwd {
    #[default]
    Private,
    Workspace,
}

#[derive(Deserialize, serde::Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Operation {
    args: Vec<String>,
    // Keep existing serialized owner bindings byte-for-byte identical.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    turn_args: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    desktop_session: bool,
    #[serde(default)]
    mode: Mode,
    #[serde(default)]
    cwd: Cwd,
    #[serde(default)]
    timeout_ms: Option<u64>,
    #[serde(default)]
    secret_env: BTreeMap<String, Secret>,
}

impl Operation {
    fn timeout(&self) -> Duration {
        self.timeout_ms
            .map(Duration::from_millis)
            .unwrap_or(DEFAULT_TIMEOUT)
    }
}

#[derive(Deserialize, serde::Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Secret {
    set: String,
    key: String,
}

pub(crate) fn name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 96
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'.' | b'-'))
        && !matches!(s, "." | "..")
}

fn denied() -> Error {
    Error::new("permission_denied", "Undeclared resource operation")
}

pub(crate) fn valid_permission(s: &str) -> bool {
    if let Some(endpoint) = s.strip_prefix("http.request:") {
        return name(endpoint);
    }
    s.strip_prefix("process.run:")
        .or_else(|| s.strip_prefix("companion.store:"))
        .or_else(|| s.strip_prefix("secrets.use:"))
        .and_then(|v| v.split_once('/'))
        .is_some_and(|(a, b)| name(a) && name(b))
}

pub(crate) fn validate(binaries: &Binaries, permissions: &[String]) -> Result<()> {
    let bad = || Error::new("invalid_manifest", "Invalid binary operation or target");
    let provider = permissions.iter().any(|p| p == "provider.run");
    for (binary, entry) in binaries {
        if !name(binary)
            || entry.operations.is_empty()
            || (entry.auto_discover && entry.source != Source::Installed)
            || entry.install.as_ref().is_some_and(|install| {
                entry.source != Source::Installed || entry.auto_discover || !install.valid()
            })
            || entry.targets.len() != entry.hashes.len()
            || (entry.source == Source::Installed) != entry.targets.is_empty()
        {
            return Err(bad());
        }
        for (target, path) in &entry.targets {
            if !name(target)
                || !path.starts_with("bin")
                || !path.components().all(|c| matches!(c, Component::Normal(_)))
                || !entry
                    .hashes
                    .get(target)
                    .is_some_and(|s| s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit()))
            {
                return Err(bad());
            }
        }
        for (method, op) in &entry.operations {
            let max_timeout = if provider && op.mode == Mode::Stdio {
                PROVIDER_TIMEOUT
            } else {
                MAX_OPERATION_TIMEOUT
            };
            if !name(method)
                || op.args.len() > 64
                || op.args.iter().any(|a| a.len() > 4096 || a.contains('\0'))
                || (op.turn_args
                    && (!provider || op.mode != Mode::Stdio || op.cwd != Cwd::Workspace))
                || (op.desktop_session && (op.mode != Mode::Stdio || op.cwd != Cwd::Private))
                || op.timeout().is_zero()
                || op.timeout() > max_timeout
                || (op.mode == Mode::Stdio && !op.secret_env.is_empty())
                || op.secret_env.len() > 16
            {
                return Err(bad());
            }
            if !permissions.contains(&format!("process.run:{binary}/{method}")) {
                return Err(denied());
            }
            for (env, binding) in &op.secret_env {
                if !name(env)
                    || !env
                        .bytes()
                        .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'_')
                    || [
                        "PATH",
                        "HOME",
                        "ENV",
                        "BASH_ENV",
                        "NODE_OPTIONS",
                        "RUSTFLAGS",
                    ]
                    .contains(&env.as_str())
                    || env.starts_with("LD_")
                    || env.starts_with("DYLD_")
                    || !name(&binding.set)
                    || !name(&binding.key)
                {
                    return Err(bad());
                }
                if !permissions.contains(&format!("secrets.use:{}/{}", binding.set, binding.key)) {
                    return Err(denied());
                }
            }
        }
    }
    Ok(())
}

pub(crate) struct Session<'a> {
    resources: &'a Resources,
    core: &'a Core,
    plugin: &'a str,
    version: &'a str,
    binaries: &'a Binaries,
    permissions: &'a [String],
    turn_id: Option<&'a str>,
    activation: &'a str,
    deadline: Instant,
    http_requests: u8,
    companion_requests: u8,
    process: Option<process::Running>,
}

impl Resources {
    pub(crate) fn workspace_root(&self) -> &Path {
        &self.profile
    }

    pub(crate) fn open(profile: &Path) -> Result<Self> {
        Ok(Self {
            profile: profile.canonicalize()?,
            vault: Mutex::new(None),
            idle: process::IdleProcesses::default(),
        })
    }

    pub(crate) fn session<'a>(
        &'a self,
        core: &'a Core,
        plugin: &'a str,
        version: &'a str,
        binaries: &'a Binaries,
        permissions: &'a [String],
        provider: Option<(&'a str, &'a str)>,
    ) -> Session<'a> {
        let (turn_id, activation) = provider.unzip();
        let duration = if turn_id.is_some() {
            PROVIDER_TIMEOUT
        } else {
            DEFAULT_TIMEOUT
        };
        Session {
            resources: self,
            core,
            plugin,
            version,
            binaries,
            permissions,
            turn_id,
            activation: activation.unwrap_or_default(),
            deadline: Instant::now() + duration,
            http_requests: 0,
            companion_requests: 0,
            process: None,
        }
    }

    fn with_vault<T>(&self, f: impl FnOnce(&mut vault::Vault) -> Result<T>) -> Result<T> {
        let mut guard = self
            .vault
            .lock()
            .map_err(|_| Error::new("vault_locked", "Secret store unavailable"))?;
        if guard.is_none() {
            *guard = Some(vault::Vault::open(&self.profile)?);
        }
        f(guard.as_mut().expect("vault opened"))
    }

    pub(crate) fn manage(&self, method: &str, params: Value) -> Result<Value> {
        self.with_vault(|vault| vault.manage(method, params))
    }

    // Only the authenticated node-to-node channel may use these two methods.
    pub(crate) fn export(&self, params: Value) -> Result<Value> {
        self.with_vault(|vault| vault.export(params))
    }

    pub(crate) fn install(&self, params: Value) -> Result<Value> {
        self.with_vault(|vault| vault.install(params))
    }

    fn secret(&self, binding: &Secret) -> Result<Zeroizing<String>> {
        self.with_vault(|vault| vault.secret(binding))
    }
}

impl Session<'_> {
    pub(crate) fn deadline(&self) -> Instant {
        self.deadline
    }

    pub(crate) fn call(&mut self, method: &str, params: Value) -> Result<Value> {
        if method == "secrets.status" {
            let Secret { set, key } = serde_json::from_value(params)?;
            if !self
                .permissions
                .contains(&format!("secrets.use:{set}/{key}"))
            {
                return Err(denied());
            }
            return self.resources.manage(method, json!({"set":set, "key":key}));
        }
        self.process_call(method, params)
    }
}

#[cfg(unix)]
fn protected_file(path: &Path) -> Result<File> {
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let meta = file.metadata()?;
    // SAFETY: geteuid has no preconditions and returns the effective user ID.
    if !meta.is_file()
        || meta.uid() != unsafe { libc::geteuid() }
        || meta.nlink() != 1
        || meta.mode() & 0o7777 != 0o600
    {
        return Err(Error::new(
            "unsafe_file",
            "Expected an owner-only private file",
        ));
    }
    Ok(file)
}

#[cfg(not(unix))]
fn protected_file(_: &Path) -> Result<File> {
    Err(Error::new(
        "unsupported_target",
        "Private resource files require Unix",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn turn_args_only_apply_to_workspace_provider_streams() {
        let accepts = |mode: &str, cwd: &str, provider: bool| {
            let binaries: Binaries = serde_json::from_value(json!({
                "agent": {"source":"installed","operations":{
                    "session": {"args":["serve"], "turnArgs":true, "mode":mode, "cwd":cwd}
                }}
            }))
            .unwrap();
            let mut permissions = vec!["process.run:agent/session".into()];
            if provider {
                permissions.push("provider.run".into());
            }
            validate(&binaries, &permissions).is_ok()
        };
        assert!(accepts("stdio", "workspace", true));
        assert!(!accepts("stdio", "workspace", false));
        assert!(!accepts("run", "workspace", true));
        assert!(!accepts("stdio", "private", true));
    }

    #[test]
    fn turn_args_require_a_new_binding_only_when_enabled() {
        let old = r#"{"args":["serve"],"mode":"stdio","cwd":"workspace","timeoutMs":null,"secretEnv":{}}"#;
        let mut op: Operation = serde_json::from_str(old).unwrap();
        assert!(!op.turn_args);
        assert_eq!(serde_json::to_string(&op).unwrap(), old);
        op.turn_args = true;
        assert_eq!(serde_json::to_value(&op).unwrap()["turnArgs"], true);
        assert!(op != serde_json::from_str::<Operation>(old).unwrap());
    }

    #[test]
    fn long_native_timeouts_require_a_streaming_provider() {
        let accepts = |mode: &str, ms: u64, provider: bool| {
            let binaries: Binaries = serde_json::from_value(json!({
                "agent": {"source":"installed","operations":{
                    "session": {"args":[], "mode":mode, "timeoutMs":ms}
                }}
            }))
            .unwrap();
            let mut permissions = vec!["process.run:agent/session".into()];
            if provider {
                permissions.push("provider.run".into());
            }
            validate(&binaries, &permissions).is_ok()
        };
        assert!(accepts("stdio", 172_800_000, true));
        assert!(!accepts("stdio", 172_800_001, true));
        assert!(!accepts("stdio", 0, true));
        assert!(accepts("stdio", 300_000, false));
        assert!(!accepts("stdio", 300_001, false));
        assert!(!accepts("run", 300_001, true));
    }
}
