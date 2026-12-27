//! Private transport for the built-in Codex voice action. The sidecar reads
//! credentials locally. Only the audio request and its result cross stdio.

use crate::sidecar;
use serde_json::{Value, json};
use std::{env, path::Path, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    time::timeout,
};

pub async fn transcribe(home: &Path, audio: &str, mime_type: &str) -> Result<String, &'static str> {
    let mut command = sidecar::command("voice", home).ok_or("unavailable")?;
    for (name, _) in env::vars_os() {
        let key = name.to_string_lossy().to_ascii_uppercase();
        if key.starts_with("INF_CODES_")
            || key.starts_with("BB_")
            || matches!(
                key.as_str(),
                "NODE_OPTIONS" | "BUN_OPTIONS" | "BUN_RUNTIME_TRANSPILER_CACHE_PATH"
            )
        {
            command.env_remove(name);
        }
    }
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let mut child = command
        .current_dir(home)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| "unavailable")?;
    timeout(Duration::from_secs(25), async {
        let body = serde_json::to_vec(&json!({"audio":audio,"mimeType":mime_type}))
            .map_err(|_| "failed")?;
        let mut stdin = child.stdin.take().ok_or("failed")?;
        stdin.write_all(&body).await.map_err(|_| "failed")?;
        stdin.shutdown().await.map_err(|_| "failed")?;
        drop(stdin);
        let mut output = Vec::new();
        let limit = 256 * 1024;
        child
            .stdout
            .take()
            .ok_or("failed")?
            .take(limit + 1)
            .read_to_end(&mut output)
            .await
            .map_err(|_| "failed")?;
        if output.len() as u64 > limit || !child.wait().await.is_ok_and(|s| s.success()) {
            return Err("failed");
        }
        decode(&output)
    })
    .await
    .map_err(|_| "timeout")?
}

fn decode(output: &[u8]) -> Result<String, &'static str> {
    let value: Value = serde_json::from_slice(output).map_err(|_| "failed")?;
    if let Some(text) = value
        .get("text")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.chars().count() <= 32768)
    {
        return Ok(text.to_owned());
    }
    Err(match value["error"].as_str() {
        Some("auth_required") => "auth_required",
        Some("rate_limited") => "rate_limited",
        Some("unavailable") => "unavailable",
        Some("invalid_audio") => "invalid_audio",
        Some("timeout") => "timeout",
        _ => "failed",
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_transcript_or_an_explicit_failure_code_can_leave_the_host() {
        assert_eq!(decode(br#"{"text":" test "}"#).unwrap(), "test");
        assert_eq!(
            decode(br#"{"error":"auth_required","message":"private path"}"#),
            Err("auth_required")
        );
        assert_eq!(decode(br#"{"error":"internal detail"}"#), Err("failed"));
        assert_eq!(decode(br#"{"text":""}"#), Err("failed"));
        assert_eq!(decode(b"invalid"), Err("failed"));
    }
}
