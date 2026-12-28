use crate::{Kind, Model, PermissionMode, Provider, Run, Turn, bridge, process, sidecar};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet},
    env, fs, io,
    path::{Path, PathBuf},
    sync::Arc,
};

#[derive(Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Config {
    pub builtins: bool,
    pub cwd: Option<PathBuf>,
    pub providers: Vec<ProviderConfig>,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            builtins: true,
            cwd: None,
            providers: Vec::new(),
        }
    }
}

#[derive(Clone, Default, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ProviderConfig {
    pub id: String,
    #[serde(alias = "displayName")]
    pub name: String,
    #[serde(default)]
    pub kind: Kind,
    pub command: PathBuf,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default)]
    pub models: Vec<Model>,
}

fn builtins() -> Vec<ProviderConfig> {
    [
        ("codex", "Codex", Kind::Codex, "codex", &[][..]),
        ("claude-code", "Claude Code", Kind::Claude, "claude", &[]),
        ("pi", "Pi", Kind::Pi, "pi", &[]),
        ("acp-opencode", "opencode", Kind::Acp, "opencode", &["acp"]),
        ("acp-omp", "omp", Kind::Acp, "omp", &["acp"]),
        (
            "acp-grok",
            "Grok Build",
            Kind::Acp,
            "grok",
            &["agent", "stdio"],
        ),
        (
            "acp-hermes-agent",
            "Hermes Agent",
            Kind::Acp,
            "hermes",
            &["acp"],
        ),
        ("acp-antigravity", "Antigravity", Kind::Acp, "agy", &["acp"]),
        ("acp-fx", "fx", Kind::Acp, "fx", &["acp"]),
    ]
    .into_iter()
    .map(|(id, name, kind, command, args)| ProviderConfig {
        id: id.into(),
        name: name.into(),
        kind,
        command: command.into(),
        args: args.iter().map(|s| s.to_string()).collect(),
        ..Default::default()
    })
    .collect()
}

type Environment = dyn Fn(&str) -> Result<BTreeMap<String, String>> + Send + Sync;

#[derive(Clone)]
pub struct Engine {
    environment: Option<Arc<Environment>>,
    providers: Arc<[ProviderConfig]>,
    manual: Arc<BTreeSet<String>>,
    direct_bridge: bool,
    agents: Option<PathBuf>,
    cwd: PathBuf,
}

#[derive(Deserialize)]
struct AgentFile {
    agents: Vec<ProviderConfig>,
}

fn valid_id(id: &str) -> bool {
    id.len() <= 64
        && id.starts_with(|c: char| c.is_ascii_lowercase())
        && id
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}

pub(crate) fn valid_option(value: &str, max: usize) -> bool {
    !value.is_empty()
        && value.len() <= max
        && !value.starts_with('-')
        && value.trim() == value
        && !value.chars().any(char::is_control)
}

fn executable(path: &Path) -> bool {
    let Ok(meta) = path.metadata() else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn resolve(command: &Path) -> Option<PathBuf> {
    if command.is_absolute() {
        return executable(command).then(|| command.to_owned());
    }
    let mut paths: Vec<_> = env::split_paths(&env::var_os("PATH").unwrap_or_default())
        .filter(|p| p.is_absolute())
        .collect();
    #[cfg(unix)]
    {
        paths.extend([
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
        ]);
        if let Some(home) = env::var_os("HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
        {
            paths.extend([".local/bin", ".bun/bin", ".cargo/bin"].map(|p| home.join(p)));
        }
    }
    paths
        .into_iter()
        .map(|dir| dir.join(command))
        .find_map(|file| {
            #[cfg(windows)]
            let file = if file.extension().is_none() {
                file.with_extension("exe")
            } else {
                file
            };
            executable(&file).then_some(file)
        })
}

impl Engine {
    pub fn agent_context(
        &self,
        node: &str,
        turn_id: &str,
        instructions: String,
    ) -> crate::AgentContext {
        let rpc_file = self
            .agents
            .as_deref()
            .and_then(Path::parent)
            .map(|home| home.join("run").join(format!("{node}.json")));
        let cli = if cfg!(windows) {
            "& $env:INF_CODES_CLI"
        } else {
            "\"$INF_CODES_CLI\""
        };
        crate::AgentContext {
            cli: true,
            thread_storage: None,
            instructions: format!(
                "Run inf.codes CLI commands with {cli} followed by the command. The CLI targets this chat automatically.\n\n{instructions}"
            ),
            turn_id: turn_id.into(),
            node: node.into(),
            rpc_file,
        }
    }

    /// The local working directory used for chats without a registered project.
    pub fn workspace(&self) -> &Path {
        &self.cwd
    }

    /// Scope a single launch or metadata query to a locally registered project.
    /// Never change the working directory of the host or other active chats.
    pub fn with_cwd(&self, cwd: &Path) -> Result<Self> {
        ensure!(
            cwd.is_absolute() && cwd.is_dir(),
            "invalid provider workspace"
        );
        Ok(Self {
            cwd: cwd.to_owned(),
            ..self.clone()
        })
    }

    /// Resolve node-local overrides for each new process, including project clones.
    pub fn with_environment(
        mut self,
        read: impl Fn(&str) -> Result<BTreeMap<String, String>> + Send + Sync + 'static,
    ) -> Self {
        self.environment = Some(Arc::new(read));
        self
    }

    pub fn empty() -> Self {
        Self {
            providers: Arc::from([]),
            manual: Default::default(),
            direct_bridge: false,
            environment: None,
            agents: None,
            cwd: PathBuf::new(),
        }
    }

    /// The caller supplies its private data directory, never a path from a relay request.
    pub fn load(home: &Path) -> Result<Self> {
        ensure!(home.is_absolute(), "invalid provider home");
        let mut config: Config = match fs::read(home.join("providers.json")) {
            Ok(raw) => {
                ensure!(raw.len() <= 1024 * 1024, "provider configuration too large");
                serde_json::from_slice(&raw)
                    .map_err(|_| anyhow::anyhow!("invalid provider configuration"))?
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => Config::default(),
            Err(_) => anyhow::bail!("cannot read provider configuration"),
        };
        if config.cwd.is_none() {
            let cwd = home.join("workspace");
            fs::create_dir_all(&cwd).context("cannot create provider workspace")?;
            config.cwd = Some(cwd);
        }
        let mut engine = Self::new(config)?;
        engine.agents = Some(home.join("acp-agents.json"));
        Ok(engine)
    }

    pub fn new(config: Config) -> Result<Self> {
        let cwd = match config.cwd {
            Some(path) => path,
            None => env::current_dir()?,
        };
        ensure!(
            cwd.is_absolute() && cwd.is_dir(),
            "invalid provider workspace"
        );
        let mut providers = if config.builtins {
            builtins()
        } else {
            Vec::new()
        };
        let mut seen = BTreeSet::new();
        for entry in config.providers {
            ensure!(
                valid_id(&entry.id) && seen.insert(entry.id.clone()),
                "invalid provider ID"
            );
            ensure!(
                !entry.name.trim().is_empty()
                    && entry.name.len() <= 128
                    && !entry.name.chars().any(char::is_control),
                "invalid provider name"
            );
            ensure!(
                !entry.command.as_os_str().is_empty()
                    && (entry.command.is_absolute()
                        || entry.command.file_name() == Some(entry.command.as_os_str())),
                "invalid provider executable"
            );
            ensure!(
                entry
                    .env
                    .iter()
                    .all(|(k, v)| !k.is_empty() && !k.contains(['=', '\0']) && !v.contains('\0'))
                    && !entry.args.iter().any(|a| a.contains('\0')),
                "invalid provider launch parameters"
            );
            ensure!(
                entry
                    .models
                    .iter()
                    .all(|model| valid_option(&model.id, 256)),
                "invalid provider model"
            );
            if let Some(previous) = providers.iter_mut().find(|p| p.id == entry.id) {
                *previous = entry;
            } else {
                providers.push(entry);
            }
        }
        Ok(Self {
            providers: providers.into(),
            manual: Arc::new(seen),
            direct_bridge: false,
            environment: None,
            agents: None,
            cwd,
        })
    }

    // The local CLI updates this separate file atomically. Never accept executable
    // metadata over the network, and do not replace a manually configured entry.
    fn read_catalog(&self) -> Result<Arc<[ProviderConfig]>> {
        let Some(path) = &self.agents else {
            return Ok(self.providers.clone());
        };
        let raw = match fs::read(path) {
            Ok(data) => data,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Ok(self.providers.clone());
            }
            Err(_) => anyhow::bail!("cannot read ACP catalog"),
        };
        ensure!(raw.len() <= 1024 * 1024, "ACP catalog too large");
        let mut file: AgentFile =
            serde_json::from_slice(&raw).map_err(|_| anyhow::anyhow!("invalid ACP catalog"))?;
        for agent in &mut file.agents {
            ensure!(
                agent.kind == Kind::Acp && valid_id(&agent.id) && agent.id.len() <= 60,
                "invalid ACP agent"
            );
            agent.id.insert_str(0, "acp-");
        }
        let custom = Self::new(Config {
            builtins: false,
            providers: file.agents,
            cwd: Some(self.cwd.clone()),
        })?;
        let mut entries: Vec<_> = self
            .providers
            .iter()
            .filter(|e| self.manual.contains(&e.id) || !custom.manual.contains(&e.id))
            .cloned()
            .collect();
        entries.extend(
            custom
                .providers
                .iter()
                .filter(|e| !self.manual.contains(&e.id))
                .cloned(),
        );
        Ok(entries.into())
    }

    fn entries(&self) -> Arc<[ProviderConfig]> {
        self.read_catalog().unwrap_or_else(|_| {
            // A malformed overlay cannot safely fall back to built-in commands
            // for the IDs it may have replaced. Keep independent providers usable.
            self.providers
                .iter()
                .filter(|p| p.kind != Kind::Acp || self.manual.contains(&p.id))
                .cloned()
                .collect()
        })
    }

    /// Discovery only checks the local filesystem. No CLI is started.
    pub fn list(&self) -> Vec<Provider> {
        self.entries()
            .iter()
            .map(|p| {
                let bridge = self.worker(p).is_some();
                let available = resolve(&p.command).is_some() && (p.kind != Kind::Pi || bridge);
                Provider {
                    id: p.id.clone(),
                    name: p.name.clone(),
                    kind: p.kind,
                    bridge,
                    available,
                    permission_modes: bridge::permission_modes(p.kind, bridge && available)
                        .to_vec(),
                }
            })
            .collect()
    }

    /// Embed an explicitly configured protocol-v2 host, for example in tests.
    /// This constructor is intentionally separate from the on-disk config.
    pub fn with_bridge(config: Config) -> Result<Self> {
        ensure!(!config.builtins, "explicit bridge commands only");
        let mut engine = Self::new(config)?;
        engine.direct_bridge = true;
        Ok(engine)
    }

    pub fn has_bridge(&self, id: &str) -> bool {
        self.launch(id).is_ok_and(|launch| launch.worker.is_some())
    }

    pub fn text_worker(&self, id: &str) -> Option<crate::text::Worker> {
        crate::text::Worker::new(self.launch(id).ok()?, self.direct_bridge)
    }

    /// Check the current local launch configuration before journaling a turn.
    /// The actual start validates again against the launch it will use.
    pub fn supports_permission_mode(&self, id: &str, mode: PermissionMode) -> bool {
        self.launch(id)
            .is_ok_and(|launch| launch.supports_permission_mode(mode))
    }

    fn worker(&self, entry: &ProviderConfig) -> Option<tokio::process::Command> {
        if self.direct_bridge {
            let mut worker = tokio::process::Command::new(resolve(&entry.command)?);
            worker.args(&entry.args);
            return Some(worker);
        }
        let home = self.agents.as_deref()?.parent()?;
        if self.manual.contains(&entry.id)
            || !self.providers.iter().any(|p| {
                p.id == entry.id
                    && p.command == entry.command
                    && p.args == entry.args
                    && p.env == entry.env
            })
        {
            return None;
        }
        sidecar::command(&entry.id, home)
    }

    fn launch(&self, id: &str) -> Result<process::Launch> {
        let mut entry = self
            .entries()
            .iter()
            .find(|p| p.id == id)
            .context("unknown provider")?
            .clone();
        let worker = self.worker(&entry);
        ensure!(
            entry.kind != Kind::Pi || worker.is_some(),
            "Pi bridge unavailable"
        );
        entry.command = resolve(&entry.command).context("provider unavailable")?;
        // Resolve the trusted binary and bridge before applying user variables.
        if let Some(read) = &self.environment {
            entry.env.extend(read(id)?);
        }
        Ok(process::Launch { entry, worker })
    }

    pub async fn models(&self, id: &str) -> Result<Vec<Model>> {
        let launch = self.launch(id)?;
        if !launch.entry.models.is_empty() {
            return Ok(launch.entry.models);
        }
        process::models(launch, self.cwd.clone()).await
    }

    pub async fn skills(&self, id: &str) -> Result<Value> {
        let launch = self.launch(id)?;
        if self.direct_bridge || launch.entry.kind == Kind::Acp {
            return Ok(serde_json::json!({"supported":false}));
        }
        crate::skills::list(launch.entry, &self.cwd).await
    }

    pub async fn commands(&self, id: &str) -> Result<Value> {
        process::query(self.launch(id)?, &self.cwd, bridge::Query::Commands).await
    }

    pub async fn health(&self, id: &str) -> Result<Value> {
        process::query(self.launch(id)?, &self.cwd, bridge::Query::Health).await
    }

    pub async fn usage(&self, id: &str) -> Result<Value> {
        process::query(self.launch(id)?, &self.cwd, bridge::Query::Usage).await
    }

    pub async fn fork(&self, id: &str, session: &str, target_chat_id: &str) -> Result<String> {
        ensure!(
            valid_option(session, 256) && valid_option(target_chat_id, 256),
            "invalid fork"
        );
        let output = process::query(
            self.launch(id)?,
            &self.cwd,
            bridge::Query::Fork {
                session,
                target_chat_id,
            },
        )
        .await?;
        output.as_str().map(String::from).context("missing fork ID")
    }

    pub fn start(&self, turn: Turn) -> Result<Run> {
        let launch = self.launch(&turn.provider)?;
        ensure!(
            crate::valid_skills(launch.entry.kind, &turn.prompt, &turn.skills),
            "invalid skill selection"
        );
        if let Some(mode) = turn.permission_mode {
            ensure!(
                launch.supports_permission_mode(mode),
                "unsupported permission mode"
            );
        }
        ensure!(
            (!turn.prompt.trim().is_empty() || !turn.attachments.is_empty())
                && turn.prompt.len() <= 1024 * 1024,
            "invalid prompt"
        );
        for (value, max) in [
            (&turn.model, 256),
            (&turn.effort, 64),
            (&turn.session_id, 256),
            (&turn.thread_id, 256),
        ] {
            ensure!(
                value.as_ref().is_none_or(|s| valid_option(s, max)),
                "invalid provider option"
            );
        }
        if let Some(tier) = turn.service_tier.as_deref() {
            ensure!(
                matches!(tier, "default" | "fast")
                    || (tier == "ultrafast" && launch.entry.kind == Kind::Codex),
                "unsupported service tier"
            );
        }
        if turn.prompt_mode.is_some() || turn.session_options.is_some() {
            ensure!(launch.worker.is_some(), "unsupported provider option");
            bridge::validate_options(&turn)?;
        }
        process::start(launch, self.cwd.clone(), turn)
    }
}

#[cfg(test)]
#[path = "catalog_tests.rs"]
mod tests;
