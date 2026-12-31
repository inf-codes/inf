//! Profile-local speech models. Recordings are never written to disk.
mod audio;
mod catalog;
mod download;
mod local;
mod models;
#[cfg(test)]
mod tests;

use crate::{Error, Result};
use base64::prelude::{BASE64_STANDARD, Engine as _};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    path::Path,
    sync::{Arc, mpsc},
    time::Duration,
};
use transcribe_cpp::CancelToken;

const MAX_AUDIO: usize = 680_000;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Recording {
    audio: String,
    mime_type: String,
}

impl Recording {
    fn parse(value: Value) -> Result<(Self, Vec<u8>)> {
        let invalid = || Error::invalid("Invalid audio recording");
        let recording: Self = serde_json::from_value(value).map_err(|_| invalid())?;
        if recording.audio.len() > MAX_AUDIO.div_ceil(3) * 4 {
            return Err(invalid());
        }
        let bytes = BASE64_STANDARD
            .decode(&recording.audio)
            .map_err(|_| invalid())?;
        if !(12..=MAX_AUDIO).contains(&bytes.len())
            || !match recording.mime_type.as_str() {
                "audio/webm" => bytes.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]),
                "audio/ogg" => bytes.starts_with(b"OggS"),
                "audio/mp4" => &bytes[4..8] == b"ftyp",
                _ => false,
            }
        {
            return Err(invalid());
        }
        Ok((recording, bytes))
    }
}

pub(crate) fn validate_recording(params: Value) -> Result<(String, String)> {
    let (recording, _) = Recording::parse(params)?;
    Ok((recording.audio, recording.mime_type))
}

pub(crate) struct Voice(Arc<models::Models>);

impl Voice {
    pub(crate) fn new(profile: &Path) -> Self {
        Self(Arc::new(models::Models::new(profile)))
    }

    pub(crate) fn call(&self, method: &str, params: Value) -> Result<Value> {
        match method {
            "voice.models" => {
                if params != json!({}) {
                    return Err(Error::invalid("Unexpected speech catalog parameters"));
                }
                Ok(self.0.list())
            }
            "voice.download" => {
                #[derive(Deserialize)]
                #[serde(deny_unknown_fields)]
                struct Selection {
                    model: String,
                }
                let selection: Selection = serde_json::from_value(params)?;
                Ok(self.0.start(catalog::find(&selection.model)?))
            }
            "voice.transcribeLocal" => self.transcribe(params),
            _ => Err(Error::new("method_not_found", "Unknown speech operation")),
        }
    }

    fn transcribe(&self, mut params: Value) -> Result<Value> {
        let input = params
            .as_object_mut()
            .ok_or_else(|| Error::invalid("Expected recording"))?;
        let id = input
            .remove("model")
            .ok_or_else(|| Error::invalid("Expected model"))?;
        let model = catalog::find(
            id.as_str()
                .ok_or_else(|| Error::invalid("Expected model ID"))?,
        )?;
        let language = match input.remove("language") {
            None => None,
            Some(Value::String(lang)) if model.accepts_language(&lang) => Some(lang),
            _ => return Err(Error::invalid("Unsupported speech model language")),
        };
        let (_, bytes) = Recording::parse(params)?;
        let path = match self.0.installed(model) {
            Ok(path) => path,
            Err(code) => return Ok(json!({"error":code})),
        };
        let Ok(lease) = download::lease(&path) else {
            return Ok(json!({"error":"busy"}));
        };
        let (sender, receiver) = mpsc::channel();
        let cancel = CancelToken::new();
        let token = cancel.clone();
        let models = self.0.clone();
        std::thread::Builder::new()
            .name("voice-local".into())
            .spawn(move || {
                let result = match models.loaded.try_lock() {
                    Ok(mut cache) => local::transcribe(
                        &mut cache,
                        model,
                        &path,
                        bytes,
                        language.as_deref(),
                        &token,
                    ),
                    Err(_) => Err("busy"),
                };
                if matches!(result, Err("model_invalid")) {
                    models.invalidate(model);
                }
                drop(lease);
                let _ = sender.send(result);
            })?;

        // Leave room for the remote call's 30 second deadline.
        Ok(match receiver.recv_timeout(Duration::from_secs(25)) {
            Ok(Ok(text)) => json!({"text": text}),
            Ok(Err(code)) => json!({"error": code}),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                cancel.cancel();
                json!({"error":"timeout"})
            }
            Err(_) => json!({"error":"failed"}),
        })
    }
}
