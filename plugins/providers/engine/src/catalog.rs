use crate::{Kind, Model, Provider, Run, Turn, process};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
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

#[derive(Clone)]
pub struct Engine {
    providers: Arc<[ProviderConfig]>,
    manual: Arc<BTreeSet<String>>,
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
    pub fn empty() -> Self {
        Self {
            providers: Arc::from([]),
            manual: Default::default(),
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
            .map(|p| Provider {
                id: p.id.clone(),
                name: p.name.clone(),
                kind: p.kind,
                available: resolve(&p.command).is_some(),
            })
            .collect()
    }

    fn launch(&self, id: &str) -> Result<ProviderConfig> {
        let mut entry = self
            .entries()
            .iter()
            .find(|p| p.id == id)
            .context("unknown provider")?
            .clone();
        entry.command = resolve(&entry.command).context("provider unavailable")?;
        Ok(entry)
    }

    pub async fn models(&self, id: &str) -> Result<Vec<Model>> {
        let entry = self.launch(id)?;
        if !entry.models.is_empty() {
            return Ok(entry.models);
        }
        process::models(entry, self.cwd.clone()).await
    }

    pub fn start(&self, turn: Turn) -> Result<Run> {
        let entry = self.launch(&turn.provider)?;
        ensure!(
            !turn.prompt.trim().is_empty() && turn.prompt.len() <= 1024 * 1024,
            "invalid prompt"
        );
        for (value, max) in [
            (&turn.model, 256),
            (&turn.effort, 64),
            (&turn.session_id, 256),
        ] {
            ensure!(
                value.as_ref().is_none_or(|s| valid_option(s, max)),
                "invalid provider option"
            );
        }
        if let Some(tier) = turn.service_tier.as_deref() {
            ensure!(
                matches!(tier, "default" | "fast")
                    || (tier == "ultrafast" && entry.kind == Kind::Codex),
                "unsupported service tier"
            );
        }
        process::start(entry, self.cwd.clone(), turn)
    }
}

#[cfg(test)]
#[path = "catalog_tests.rs"]
mod tests;
