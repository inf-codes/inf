#[path = "audio.rs"]
mod audio;
#[path = "catalog.rs"]
mod catalog;
#[path = "download.rs"]
mod download;
#[path = "local.rs"]
mod local;
#[path = "models.rs"]
mod models;
#[path = "tinyasr.rs"]
mod tinyasr;

use anyhow::Result;
use base64::prelude::{BASE64_STANDARD, Engine as _};
use inf_codes_sync::{ActionError, Host, Outcome};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex, mpsc},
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
    fn parse(value: Value) -> Result<(Self, Vec<u8>), ActionError> {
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
        Ok((recording, bytes))
    }
}

fn transcribe_local(host: &Host, models: &Arc<models::Models>, mut payload: Value) -> Outcome {
    let input = payload.as_object_mut().ok_or(ActionError::InvalidPayload)?;
    let id = input.remove("model").ok_or(ActionError::InvalidPayload)?;
    let model = catalog::find(id.as_str().ok_or(ActionError::InvalidPayload)?)?;
    let language = match input.remove("language") {
        None => None,
        Some(Value::String(lang)) if model.accepts_language(&lang) => Some(lang),
        _ => return Err(ActionError::InvalidPayload),
    };
    let (_, bytes) = Recording::parse(payload)?;
    let path = models.path(model);
    if !path.exists() {
        models.refresh(host);
        return Ok(json!({"error": "model_missing"}));
    }
    let lease = download::lease(&path).map_err(|_| ActionError::Busy)?;
    let (sender, receiver) = mpsc::channel();
    let cancel = CancelToken::new();
    let token = cancel.clone();
    let worker = models.clone();
    std::thread::Builder::new()
        .name("voice-local".into())
        .spawn(move || {
            let result = match worker.loaded.try_lock() {
                Ok(mut cache) => {
                    local::transcribe(&mut cache, model, &path, bytes, language.as_deref(), &token)
                }
                Err(_) => Err("busy"),
            };
            drop(lease);
            let _ = sender.send(result);
        })
        .map_err(|_| ActionError::Failed)?;
    // Leave room for the remote call's 30 second deadline.
    Ok(match receiver.recv_timeout(Duration::from_secs(25)) {
        Ok(Ok(text)) => json!({"text": text}),
        Ok(Err(code)) => {
            if code == "model_invalid" {
                models.invalidate(host, model);
            }
            json!({"error": code})
        }
        Err(mpsc::RecvTimeoutError::Timeout) => {
            cancel.cancel();
            json!({"error":"timeout"})
        }
        Err(_) => json!({"error":"failed"}),
    })
}

pub fn install(host: &mut Host, home: Option<PathBuf>) -> Result<()> {
    if let Some(home) = &home {
        let models = models::register(host, home)?;
        // A separate method makes accidental cloud fallback impossible, even
        // with an older computer that only implements voice.transcribe.
        host.register_query("voice", "transcribeLocal", move |host, payload| {
            transcribe_local(host, &models, payload)
        })?;
    }
    // Voice is independent of chat routing. A slow transcription must not
    // prevent another device from cancelling or approving an in-flight turn.
    let active = Mutex::new(());
    host.register_query("voice", "transcribe", move |host, payload| {
        let (recording, _) = Recording::parse(payload)?;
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

    fn call(host: &Host, method: &str, payload: Value) -> Outcome {
        host.dispatch(Action {
            plugin: "voice".into(),
            action: method.into(),
            payload,
        })
    }

    #[test]
    fn model_management_accepts_only_catalog_ids_and_never_exposes_paths() {
        let mut host = Host::default();
        install(&mut host, Some(PathBuf::from("isolated"))).unwrap();
        let before = host.snapshot();
        let catalog = call(&host, "models", Value::Null).unwrap();
        let entries = catalog["models"].as_array().unwrap();
        let supported: Vec<_> = catalog::MODELS
            .iter()
            .filter(|m| m.files().is_none() || tinyasr::available())
            .collect();
        assert_eq!(entries.len(), supported.len());
        for (entry, model) in entries.iter().zip(supported) {
            assert_eq!(
                entry,
                &json!({
                    "id":model.id, "name":model.name, "licence":model.licence,
                    "bytes":model.download_bytes(), "received":0, "status":"available",
                })
            );
            assert!(!model.id.contains("..") && !model.id.contains(['/', '\\']));
        }
        for model in catalog::MODELS {
            let check = |source: catalog::Download| {
                assert!(source.url.starts_with("https://huggingface.co/"));
                assert_eq!(hex::decode(source.digest).unwrap().len(), 32);
            };
            if let catalog::Weights::Gguf(file) = model.weights {
                check(file);
            } else {
                for file in model.files().unwrap() {
                    check(file.source);
                    assert_eq!(hex::decode(file.digest).unwrap().len(), 32);
                    assert!(!file.filename.contains(['/', '\\']));
                }
            }
        }
        assert_eq!(
            call(&host, "models", json!({})),
            Err(ActionError::InvalidPayload)
        );
        for action in ["installModel", "cancelDownload", "removeModel"] {
            for bad in [
                Value::Null,
                json!({"model":"../other"}),
                json!({"model":"unknown"}),
                json!({"model":"whisper-tiny","url":"https://example.org"}),
                json!({"model":"whisper-tiny","path":"other.gguf"}),
            ] {
                assert_eq!(call(&host, action, bad), Err(ActionError::InvalidPayload));
            }
        }
        assert_eq!(host.snapshot(), before);
    }

    #[test]
    fn local_requests_do_not_require_a_provider_or_try_to_install_a_missing_model() {
        let mut host = Host::default();
        install(&mut host, Some(PathBuf::from("isolated"))).unwrap();
        let before = host.snapshot();
        let recording = json!({
            "mimeType":"audio/ogg", "audio":BASE64_STANDARD.encode(b"OggS12345678"),
        });
        let mut local = recording.clone();
        local["model"] = json!("whisper-tiny");
        local["language"] = json!("ru");
        assert_eq!(
            call(&host, "transcribeLocal", local.clone()),
            Ok(json!({"error":"model_missing"}))
        );
        assert_eq!(
            call(&host, "transcribe", local.clone()),
            Err(ActionError::InvalidPayload)
        );
        assert_eq!(
            call(&host, "transcribeLocal", recording),
            Err(ActionError::InvalidPayload)
        );
        for (key, value) in [
            ("model", "../model"),
            ("model", catalog::MODELS[0].id),
            ("language", "auto"),
            ("language", "other"),
            ("url", "https://example.org"),
            ("path", "model.gguf"),
        ] {
            let mut bad = local.clone();
            bad[key] = json!(value);
            assert_eq!(
                call(&host, "transcribeLocal", bad),
                Err(ActionError::InvalidPayload)
            );
        }
        assert_eq!(host.snapshot(), before);
    }

    #[test]
    fn tinyasr_accepts_only_its_pack_languages_and_never_uses_gguf() {
        let mut host = Host::default();
        let models = models::register(&mut host, std::path::Path::new("isolated")).unwrap();
        let model = catalog::find("tinyasr-en-ru-uk").unwrap();
        assert_eq!(model.download_bytes(), 39_215_792);
        assert!(
            models
                .path(model)
                .ends_with("speech-models/tinyasr-en-ru-uk")
        );
        assert!(
            models
                .path(catalog::find("whisper-tiny").unwrap())
                .ends_with("speech-models/whisper-tiny.gguf")
        );
        for language in ["ru", "uk", "en", "de", "auto", "en,ru", ""] {
            let payload = json!({
                "model": model.id, "language": language,
                "mimeType":"audio/ogg", "audio":BASE64_STANDARD.encode(b"OggS12345678"),
            });
            let result = transcribe_local(&host, &models, payload);
            if matches!(language, "ru" | "en" | "uk") {
                assert_eq!(result, Ok(json!({"error":"model_missing"})));
            } else {
                assert_eq!(result, Err(ActionError::InvalidPayload));
            }
        }
        if !tinyasr::available() {
            assert_eq!(
                call(&host, "installModel", json!({"model":model.id})),
                Err(ActionError::Unavailable)
            );
            assert!(
                !call(&host, "models", Value::Null)
                    .unwrap()
                    .to_string()
                    .contains("tinyasr")
            );
        }
    }

    fn install_fixture(model: &str) -> (Host, PathBuf) {
        let dir = PathBuf::from(std::env::var_os("INF_VOICE_TEST_DIR").unwrap());
        assert!(dir.is_absolute());
        let mut host = Host::default();
        install(&mut host, Some(dir.clone())).unwrap();
        let selection = json!({"model": model});
        call(&host, "installModel", selection.clone()).unwrap();
        call(&host, "installModel", selection).unwrap();
        let start = std::time::Instant::now();
        loop {
            let list = call(&host, "models", Value::Null).unwrap();
            let status = &list["models"]
                .as_array()
                .unwrap()
                .iter()
                .find(|m| m["id"] == model)
                .unwrap()["status"];
            if status == "ready" {
                break;
            }
            assert_eq!(status, "downloading");
            assert!(start.elapsed() < Duration::from_secs(600));
            std::thread::sleep(Duration::from_millis(200));
        }
        assert!(
            host.snapshot().plugins["voice"]["installed"]
                .as_array()
                .unwrap()
                .contains(&json!(model))
        );
        let mut restarted = Host::default();
        install(&mut restarted, Some(dir.clone())).unwrap();
        assert_eq!(
            host.snapshot().plugins["voice"],
            restarted.snapshot().plugins["voice"]
        );
        (restarted, dir)
    }

    #[test]
    #[ignore = "downloads real model weights and needs synthetic speech fixtures"]
    fn offline_dictation() {
        let model =
            std::env::var("INF_VOICE_TEST_MODEL").unwrap_or_else(|_| "whisper-tiny".to_string());
        let (host, dir) = install_fixture(&model);
        let before = host.snapshot();
        for ext in ["webm", "ogg", "mp4"] {
            let audio = std::fs::read(dir.join(format!("sample.{ext}"))).unwrap();
            let mut input = json!({"model":model, "mimeType":format!("audio/{ext}"), "audio":BASE64_STANDARD.encode(audio)});
            if model.starts_with("whisper-") {
                input["language"] = json!("ru");
            }
            let began = std::time::Instant::now();
            let result = call(&host, "transcribeLocal", input).unwrap();
            let text = result["text"]
                .as_str()
                .unwrap_or_else(|| panic!("transcription error: {}", result["error"]));
            eprintln!(
                "{ext}: {} characters in {:?}",
                text.chars().count(),
                began.elapsed()
            );
            assert!(
                text.to_lowercase().contains("поиск") || text.to_lowercase().contains("проект")
            );
            assert_eq!(before, host.snapshot());
        }
    }

    #[test]
    #[ignore = "requires the packaged TinyASR executable and synthetic voice fixtures"]
    fn tinyasr_dictation() {
        let model = "tinyasr-en-ru-uk";
        assert!(tinyasr::available());
        let (host, dir) = install_fixture(model);
        let before = host.snapshot();
        for (file, language, prefix) in [
            ("phrase.webm", None, "маркер"),
            ("warmup.webm", None, "маркер"),
            ("phrase.ogg", Some("ru"), "маркер"),
            ("phrase.mp4", Some("ru"), "маркер"),
            ("quiet.webm", Some("ru"), "маркер"),
            ("command.webm", Some("ru"), "запусти поиск"),
            ("save.webm", Some("ru"), "сохрани"),
            ("english.webm", None, "pineapple"),
            ("ukrainian.webm", Some("uk"), "маяк"),
            ("french.webm", None, ""),
            ("silence.webm", None, ""),
            ("narrative.webm", None, "маркер"),
            ("long.webm", None, "маркер"),
        ] {
            let ext = file.rsplit_once('.').unwrap().1;
            let audio = std::fs::read(dir.join(file)).unwrap();
            let mut input = json!({"model":model, "mimeType":format!("audio/{ext}"), "audio":BASE64_STANDARD.encode(audio)});
            if let Some(code) = language {
                input["language"] = json!(code);
            }
            let began = std::time::Instant::now();
            let result = call(&host, "transcribeLocal", input).unwrap();
            eprintln!("{file}: {result} in {:?}", began.elapsed());
            if file == "french.webm" {
                assert_eq!(result, json!({"error":"language_mismatch"}));
            } else if prefix.is_empty() {
                assert_eq!(result, json!({"error":"invalid_audio"}));
            } else {
                let text = result["text"].as_str().unwrap().to_lowercase();
                assert!(text.starts_with(prefix));
                if file == "narrative.webm" {
                    for marker in ["маркер", "синий чемодан", "рыжая кошка", "маяк"]
                    {
                        assert_eq!(text.matches(marker).count(), 1);
                    }
                }
                if file == "long.webm" {
                    assert_eq!(text.matches("маркер").count(), 7);
                    assert_eq!(text.matches("голоса").count(), 7);
                }
            }
            assert_eq!(before, host.snapshot());
        }

        // A remote deadline must also stop the helper, not just its caller.
        let model = catalog::find(model).unwrap();
        let pack = dir.join("speech-models").join(model.id);
        let pcm = audio::decode(std::fs::read(dir.join("long.webm")).unwrap()).unwrap();
        let token = CancelToken::new();
        std::thread::scope(|scope| {
            scope.spawn(|| {
                std::thread::sleep(Duration::from_millis(100));
                token.cancel();
            });
            assert_eq!(
                tinyasr::transcribe(&pack, model.files().unwrap(), &pcm, Some("ru"), &token),
                Err("timeout")
            );
        });
    }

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
        let response = call(
            &host,
            "transcribe",
            json!({
                "mimeType": "audio/ogg",
                "audio": BASE64_STANDARD.encode(b"OggS12345678"),
            }),
        )
        .unwrap();
        assert_eq!(response, json!({"error":"unavailable"}));
        assert_eq!(before, host.snapshot());
    }
}
