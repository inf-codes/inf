use anyhow::Result;
use base64::prelude::{BASE64_STANDARD, Engine as _};
use inf_codes_sync::{ActionError, Host};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{path::PathBuf, sync::Mutex};

const MAX_AUDIO: usize = 680_000;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Recording {
    audio: String,
    mime_type: String,
}

impl Recording {
    fn parse(value: Value) -> Result<Self, ActionError> {
        let recording: Self =
            serde_json::from_value(value).map_err(|_| ActionError::InvalidPayload)?;
        if recording.audio.len() > MAX_AUDIO.div_ceil(3) * 4 {
            return Err(ActionError::InvalidPayload);
        }
        let bytes = BASE64_STANDARD
            .decode(&recording.audio)
            .map_err(|_| ActionError::InvalidPayload)?;
        if !(12..=MAX_AUDIO).contains(&bytes.len())
            || !match recording.mime_type.as_str() {
                "audio/webm" => bytes.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]),
                "audio/ogg" => bytes.starts_with(b"OggS"),
                "audio/mp4" => &bytes[4..8] == b"ftyp",
                _ => false,
            }
        {
            return Err(ActionError::InvalidPayload);
        }
        Ok(recording)
    }
}

pub fn install(host: &mut Host, home: Option<PathBuf>) -> Result<()> {
    // Voice is independent of chat routing. A slow transcription must not
    // prevent another device from cancelling or approving an in-flight turn.
    let active = Mutex::new(());
    host.register_query("voice", "transcribe", move |host, payload| {
        let recording = Recording::parse(payload)?;
        let home = home.as_deref().ok_or(ActionError::Unavailable)?;
        let _active = active.try_lock().map_err(|_| ActionError::Busy)?;
        let enabled = host
            .snapshot()
            .plugins
            .get("providers")
            .and_then(|state| state["items"].as_array())
            .is_some_and(|items| {
                items
                    .iter()
                    .any(|entry| entry["id"] == "codex" && entry["enabled"] == true)
            });
        if !enabled {
            return Ok(json!({"error":"unavailable"}));
        }
        std::thread::scope(|scope| {
            std::thread::Builder::new()
                .name("voice-transcription".into())
                .spawn_scoped(scope, || {
                    let runtime = tokio::runtime::Builder::new_current_thread()
                        .enable_all()
                        .build()
                        .map_err(|_| ActionError::Failed)?;
                    let result = runtime.block_on(inf_codes_providers::voice::transcribe(
                        home,
                        &recording.audio,
                        &recording.mime_type,
                    ));
                    Ok(match result {
                        Ok(text) => json!({"text":text}),
                        Err(code) => json!({"error":code}),
                    })
                })
                .map_err(|_| ActionError::Failed)?
                .join()
                .map_err(|_| ActionError::Failed)?
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use inf_codes_sync::Action;
    #[test]
    fn only_bounded_media_recorder_data_is_accepted() {
        for (mime, bytes) in [
            ("audio/mp4", b"1234ftyp1234" as &[u8]),
            ("audio/ogg", b"OggS12345678"),
            ("audio/webm", b"\x1a\x45\xdf\xa3abcdefgh"),
        ] {
            let audio = BASE64_STANDARD.encode(bytes);
            assert!(Recording::parse(json!({"audio":audio,"mimeType":mime})).is_ok());
            assert!(
                Recording::parse(json!({"audio":audio,"mimeType":mime,"model":"other"})).is_err()
            );
            assert!(Recording::parse(json!({"audio":audio,"mimeType":"image/png"})).is_err());
            assert!(
                Recording::parse(json!({"audio":"https://example.org","mimeType":mime})).is_err()
            );
        }
        let mut oversized = vec![0; MAX_AUDIO + 1];
        oversized[..4].copy_from_slice(b"OggS");
        assert!(
            Recording::parse(
                json!({"mimeType":"audio/ogg","audio":BASE64_STANDARD.encode(&oversized)})
            )
            .is_err()
        );
    }
    #[test]
    fn requests_are_ephemeral_and_cannot_trigger_a_disabled_provider() {
        let mut host = Host::default();
        install(&mut host, Some(PathBuf::from("isolated"))).unwrap();
        host.publish(
            "providers",
            json!({"items":[{"id":"codex","enabled":false}]}),
        )
        .unwrap();
        let before = host.snapshot();
        let response=host.dispatch(Action{plugin:"voice".into(),action:"transcribe".into(),payload:json!({"mimeType":"audio/ogg","audio":BASE64_STANDARD.encode(b"OggS12345678")})}).unwrap();
        assert_eq!(response, json!({"error":"unavailable"}));
        assert_eq!(before, host.snapshot());
    }
}
