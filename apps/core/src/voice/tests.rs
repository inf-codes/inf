use super::*;
use std::path::PathBuf;

fn fresh() -> PathBuf {
    std::env::temp_dir().join(format!("inf-voice-test-{}", crate::database::id()))
}

#[test]
fn catalog_accepts_only_pinned_ids_and_keeps_paths_private() {
    let dir = fresh();
    let service = Voice::new(&dir);
    let list = service.call("voice.models", json!({})).unwrap();
    let entries = list["models"].as_array().unwrap();
    assert_eq!(entries.len(), catalog::MODELS.len());
    for (entry, model) in entries.iter().zip(catalog::MODELS) {
        assert_eq!(
            entry,
            &json!({
                "id":model.id, "name":model.name, "licence":model.licence,
                "bytes":model.weights.bytes, "received":0, "status":"available"
            })
        );
        assert!(!model.id.contains("..") && !model.id.contains(['/', '\\']));
        assert!(model.weights.url.starts_with("https://huggingface.co/"));
        assert!(
            model
                .weights
                .url
                .split("/resolve/")
                .nth(1)
                .unwrap()
                .split('/')
                .next()
                .is_some_and(|revision| revision.len() == 40
                    && revision.bytes().all(|b| b.is_ascii_hexdigit()))
        );
        assert_eq!(model.weights.digest.len(), 64);
        assert!(model.weights.digest.bytes().all(|b| b.is_ascii_hexdigit()));
    }
    assert!(
        service
            .call("voice.models", json!({"path":"local"}))
            .is_err()
    );
    for bad in [
        Value::Null,
        json!({"model":"../other"}),
        json!({"model":"unknown"}),
        json!({"model":"whisper-tiny","url":"https://example.org"}),
        json!({"model":"whisper-tiny","path":"other.gguf"}),
    ] {
        assert_eq!(
            service.call("voice.download", bad).unwrap_err().code,
            "invalid_params"
        );
    }
    assert!(!dir.exists());
}

#[test]
fn missing_models_never_fall_back_to_installation_or_cloud() {
    let dir = fresh();
    let service = Voice::new(&dir);
    let request = json!({
        "mimeType":"audio/ogg", "audio":BASE64_STANDARD.encode(include_bytes!("fixtures/tone.ogg")),
        "model":"whisper-tiny", "language":"ru"
    });
    assert_eq!(
        service
            .call("voice.transcribeLocal", request.clone())
            .unwrap(),
        json!({"error":"model_missing"})
    );
    assert!(validate_recording(request.clone()).is_err());
    for (key, value) in [
        ("model", "../model"),
        ("model", catalog::MODELS[0].id),
        ("language", "auto"),
        ("language", "other"),
        ("url", "https://example.org"),
        ("path", "model.gguf"),
    ] {
        let mut bad = request.clone();
        bad[key] = json!(value);
        assert_eq!(
            service.call("voice.transcribeLocal", bad).unwrap_err().code,
            "invalid_params"
        );
    }
    assert!(!dir.exists());
}

#[test]
fn incomplete_models_are_not_selected_or_overwritten() {
    let dir = fresh();
    let folder = dir.join("speech-models");
    crate::database::private_directory(&folder).unwrap();
    let path = folder.join("whisper-tiny.gguf");
    std::fs::write(&path, b"incomplete").unwrap();
    let service = Voice::new(&dir);
    let entry = |id: &str| {
        let list = service.call("voice.models", json!({})).unwrap();
        list["models"]
            .as_array()
            .unwrap()
            .iter()
            .find(|m| m["id"] == id)
            .unwrap()
            .clone()
    };
    assert_eq!(entry("whisper-tiny")["status"], "invalid");
    assert_eq!(
        service
            .call("voice.download", json!({"model":"whisper-tiny"}))
            .unwrap(),
        json!({"error":"model_invalid"})
    );
    assert_eq!(std::fs::read(path).unwrap(), b"incomplete");
}

#[test]
fn only_bounded_media_recorder_data_is_accepted() {
    for (mime, bytes) in [
        ("audio/mp4", include_bytes!("fixtures/tone.mp4").as_slice()),
        ("audio/ogg", include_bytes!("fixtures/tone.ogg").as_slice()),
        (
            "audio/webm",
            include_bytes!("fixtures/tone.webm").as_slice(),
        ),
    ] {
        let audio = BASE64_STANDARD.encode(bytes);
        assert_eq!(
            validate_recording(json!({"audio":audio,"mimeType":mime})).unwrap(),
            (audio.clone(), mime.into())
        );
        assert!(
            validate_recording(json!({"audio":audio,"mimeType":mime,"model":"other"})).is_err()
        );
        assert!(validate_recording(json!({"audio":audio,"mimeType":"image/png"})).is_err());
        assert!(
            validate_recording(json!({"audio":"https://example.org","mimeType":mime})).is_err()
        );
        assert!(
            validate_recording(json!({"audio":BASE64_STANDARD.encode([1;20]),"mimeType":mime}))
                .is_err()
        );
    }
    let mut oversized = vec![0; MAX_AUDIO + 1];
    oversized[..4].copy_from_slice(b"OggS");
    assert!(
        validate_recording(
            json!({"mimeType":"audio/ogg","audio":BASE64_STANDARD.encode(&oversized)})
        )
        .is_err()
    );
}

#[test]
#[ignore = "requires a test profile with pinned Parakeet TDT v3 weights and synthetic speech samples"]
fn offline_dictation() {
    let dir = PathBuf::from(std::env::var_os("INF_VOICE_TEST_DIR").unwrap());
    assert!(dir.is_absolute());
    let service = Voice::new(&dir);
    let model = "parakeet-tdt-0.6b-v3-int8";
    let before = service.call("voice.models", json!({})).unwrap();
    assert!(
        before["models"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["id"] == model && entry["status"] == "ready")
    );
    // An already installed model must not trigger a network transfer.
    assert_eq!(
        service
            .call("voice.download", json!({"model":model}))
            .unwrap(),
        json!({"ok":true})
    );
    for ext in ["webm", "ogg", "mp4"] {
        let bytes = std::fs::read(dir.join(format!("sample.{ext}"))).unwrap();
        let reply = service.call("voice.transcribeLocal",json!({
            "model":model,"mimeType":format!("audio/{ext}"),"audio":BASE64_STANDARD.encode(bytes)
        })).unwrap();
        let text = reply["text"]
            .as_str()
            .unwrap_or_else(|| panic!("transcription error: {}", reply["error"]))
            .to_lowercase();
        assert!(
            text.contains("bicycle") && text.contains("window"),
            "{ext}: {text}"
        );
    }
    assert_eq!(service.call("voice.models", json!({})).unwrap(), before);
}
