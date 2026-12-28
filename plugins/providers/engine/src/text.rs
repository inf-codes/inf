//! Single-use text transport. It never inherits a chat's working directory,
//! command, agent context, arbitrary environment or permission settings.
use crate::{Kind, process::Launch};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    env,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    time::timeout,
};

pub struct Worker {
    command: Command,
    provider: String,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
enum Profile {
    Brief,
    Context,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Model {
    id: String,
    name: String,
}

impl Worker {
    pub(super) fn new(launch: Launch, embedded: bool) -> Option<Self> {
        // Only a packaged worker (or an explicitly embedded bridge) qualifies.
        // Never fall back to invoking the configured CLI with a prompt.
        let worker = launch.worker?;
        // Packaged workers receive a distinct first argument and no provider
        // data path. An older binary cannot mistake this for an agent launch.
        let mut command = if embedded {
            worker
        } else {
            Command::new(worker.as_std().get_program())
        };
        let directory = Path::new(command.as_std().get_program())
            .parent()?
            .to_owned();
        command
            .arg("--plain-text")
            .arg(&launch.entry.id)
            .current_dir(directory)
            .env_clear()
            .env("PATH", "")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(windows)]
        {
            command.creation_flags(0x08000000);
            command.env("SystemRoot", env::var_os("SystemRoot")?);
        }
        let entry = launch.entry;
        match (entry.id.as_str(), entry.kind) {
            ("codex", Kind::Codex) => {
                let home = entry
                    .env
                    .get("CODEX_HOME")
                    .map(PathBuf::from)
                    .or_else(|| env::var_os("CODEX_HOME").map(PathBuf::from))
                    .or_else(|| {
                        env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
                            .map(|dir| PathBuf::from(dir).join(".codex"))
                    })?;
                if !home.is_absolute() {
                    return None;
                }
                command.env("CODEX_HOME", home);
            }
            ("claude-code", Kind::Claude) => {
                // A Claude Code subscription is not an Anthropic API connection.
                if let Some(key) = entry.env.get("ANTHROPIC_API_KEY") {
                    command.env("ANTHROPIC_API_KEY", key);
                }
            }
            _ => return None,
        }
        Some(Self {
            command,
            provider: entry.id,
        })
    }

    async fn request(mut self, payload: Value, limit: u64, seconds: u64) -> Option<Value> {
        let body = serde_json::to_vec(&payload).ok()?;
        if body.len() > 1024 * 1024 {
            return None;
        }
        let mut child = self.command.spawn().ok()?;
        timeout(Duration::from_secs(seconds), async {
            let mut input = child.stdin.take()?;
            input.write_all(&body).await.ok()?;
            input.shutdown().await.ok()?;
            drop(input);
            let mut output = Vec::new();
            child
                .stdout
                .take()?
                .take(limit + 1)
                .read_to_end(&mut output)
                .await
                .ok()?;
            if output.len() as u64 > limit || !child.wait().await.ok()?.success() {
                return None;
            }
            serde_json::from_slice(&output).ok()
        })
        .await
        .ok()?
    }

    pub async fn models(self) -> Option<Value> {
        let input = json!({ "provider": self.provider });
        let result = self.request(input, 48 * 1024, 12).await?;
        if result["error"] == "auth_required" {
            return Some(json!({"error":"auth_required"}));
        }
        let models = serde_json::from_value::<Vec<Model>>(result).ok()?;
        if models.len() > 100
            || models.iter().any(|m| {
                !valid_model(&m.id)
                    || m.name.trim().is_empty()
                    || m.name.chars().count() > 96
                    || m.name.chars().any(char::is_control)
            })
        {
            return None;
        }
        Some(Value::Array(
            models
                .into_iter()
                .map(|m| json!({"id":m.id, "name":m.name}))
                .collect(),
        ))
    }

    /// A short label. Keep these limits independent of longer text features.
    pub async fn brief(
        self,
        model: &str,
        instructions: &'static str,
        text: &str,
    ) -> Option<String> {
        self.generate(Profile::Brief, model, instructions, text, 64)
            .await
    }

    /// A bounded context and a single-line reply. Only trusted host code can
    /// call this API. Each feature must separately enforce user consent.
    pub async fn complete(
        self,
        model: &str,
        instructions: &'static str,
        text: &str,
        max_chars: u16,
    ) -> Option<String> {
        self.generate(Profile::Context, model, instructions, text, max_chars)
            .await
    }

    async fn generate(
        self,
        profile: Profile,
        model: &str,
        instructions: &'static str,
        text: &str,
        max_chars: u16,
    ) -> Option<String> {
        let (max_instructions, max_text, max_reply, seconds) = match profile {
            Profile::Brief => (512, 400, 64, 12),
            Profile::Context => (8192, 120_000, 256, 25),
        };
        if !valid_model(model)
            || instructions.trim().is_empty()
            || instructions.len() > max_instructions
            || text.trim().is_empty()
            || text.chars().count() > max_text
            || !(1..=max_reply).contains(&max_chars)
        {
            return None;
        }
        let input = json!({
            "profile": profile, "provider": self.provider, "model": model,
            "instructions": instructions, "text": text, "maxChars": max_chars,
        });
        let result = self.request(input, 2048, seconds).await?;
        let text = result["text"].as_str()?.trim();
        if result.as_object()?.len() != 1
            || text.is_empty()
            || text.chars().count() > usize::from(max_chars)
            || text.chars().any(char::is_control)
        {
            return None;
        }
        Some(text.to_owned())
    }
}

pub fn valid_model(id: &str) -> bool {
    id.len() <= 128
        && id.starts_with(|c: char| c.is_ascii_alphanumeric())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_'))
}

/// A short label should never echo credentials or contain redaction markers.
/// Use the same conservative checks as the activity timeline.
pub fn safe_for_label(text: &str) -> bool {
    crate::activity::redact(text, text.len()) == text
}
