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
    let mut ids = std::collections::HashSet::new();
    for (entry, model) in entries.iter().zip(catalog::MODELS.iter()) {
        assert_eq!(
            entry,
            &json!({
                "id":model.id, "name":model.name, "licence":model.licence,
                "bytes":model.bytes(), "received":0, "status":"available",
                "preview":model.preview(), "languages":model.languages,
            })
        );
        assert!(ids.insert(model.id));
        assert!(!model.id.contains("..") && !model.id.contains(['/', '\\']));
        match model.format {
            catalog::Format::Gguf => {
                assert_eq!(model.files.len(), 1);
                assert_eq!(model.name_on_disk(), format!("{}.gguf", model.id));
            }
            catalog::Format::Tzf => {
                assert_eq!(model.files.len(), 3);
                assert!(model.files[0].name.ends_with(".tzf"));
                assert!(!model.languages.is_empty());
                assert_eq!(model.preview(), Some("stream"));
            }
        }
        for file in &model.files {
            assert!(!file.name.contains("..") && !file.name.contains(['/', '\\']));
            assert!(file.url.starts_with("https://huggingface.co/"));
            assert!(
                file.url
                    .split("/resolve/")
                    .nth(1)
                    .unwrap()
                    .split('/')
                    .next()
                    .is_some_and(|revision| revision.len() == 40
                        && revision.bytes().all(|b| b.is_ascii_hexdigit()))
            );
            assert!(file.bytes > 0 && file.installed().bytes > 0);
            for digest in [file.digest, file.installed().digest] {
                assert_eq!(digest.len(), 64);
                assert!(digest.bytes().all(|b| b.is_ascii_hexdigit()));
            }
        }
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
    let pack = catalog::find("tinyasr-en-ru-uk").unwrap();
    let dir = folder.join(pack.name_on_disk());
    std::fs::create_dir(&dir).unwrap();
    assert_eq!(entry(pack.id)["status"], "invalid");
    assert_eq!(service.models.installed(pack), Err("model_invalid"));
    #[cfg(unix)]
    {
        let file = pack.files[0];
        let original = folder.join("external");
        std::fs::File::create_new(&original)
            .unwrap()
            .set_len(file.installed().bytes)
            .unwrap();
        std::os::unix::fs::symlink(original, dir.join(file.name)).unwrap();
        for file in &pack.files[1..] {
            std::fs::File::create_new(dir.join(file.name))
                .unwrap()
                .set_len(file.installed().bytes)
                .unwrap();
        }
        assert_eq!(entry(pack.id)["status"], "invalid");
    }
}

#[test]
fn preview_requires_an_installed_capable_model_and_a_supported_language() {
    let dir = fresh();
    let service = Voice::new(&dir);
    let call = |params| service.call("voice.transcribeLocal", params);
    let session = uuid::Uuid::new_v4().simple().to_string();
    for bad in [
        json!({"preview":"open","session":session,"model":"tinyasr-en-ru-uk","language":"es"}),
        json!({"preview":"open","session":session,"model":"whisper-tiny"}),
        json!({"preview":"open","session":session,"model":"gigaam-v4-e2e-rnnt","url":"https://example.org"}),
        json!({"preview":"open","session":session,"model":"../other"}),
        json!({"preview":"open","session":"bad","model":"tinyasr-en-ru-uk"}),
        json!({"preview":"feed","sequence":-1,"pcm":"bad","session":"fake"}),
        json!({"preview":"close","model":"whisper-tiny","session":"fake"}),
    ] {
        assert_eq!(call(bad).unwrap_err().code, "invalid_params");
    }
    let open =
        json!({"preview":"open","session":session,"model":"tinyasr-en-ru-uk","language":"uk"});
    assert_eq!(
        call(open.clone()).unwrap(),
        json!({"error":"model_missing"})
    );
    assert!(validate_recording(open).is_err());
    assert!(!dir.exists());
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

// Samples start with speech, not a few seconds of pre-recorded silence. Each
// name is both a 16 kHz signed 16-bit mono .pcm and a MediaRecorder .webm.
#[test]
#[ignore = "requires an offline test profile with all preview weights and ru, en, fr samples"]
fn offline_live_dictation() {
    let dir = PathBuf::from(std::env::var_os("INF_VOICE_TEST_DIR").unwrap());
    assert!(dir.is_absolute());
    let service = Voice::new(&dir);
    let call = |params| {
        service
            .call_from("voice.transcribeLocal", params, Some("phone"))
            .unwrap()
    };
    let before = service.models.list();
    let mut count = 0;
    for model in catalog::MODELS.iter().filter(|m| m.stream.is_some()) {
        let (lang, marker) = match model.id {
            "tinyasr-fr-de" => ("fr", "bonjour"),
            "tinyasr-en-es-it-pt" | "parakeet-tdt-0.6b-v2-int8" | "parakeet-unified-en-0.6b" => {
                ("en", "bicycle")
            }
            _ => ("ru", "маркер"),
        };
        let mut pcm = std::fs::read(dir.join(format!("{lang}.pcm"))).unwrap();
        // A short word at the start of the next phrase can be lost when the
        // detector is carried across a pause. Test non-aligned frame edges.
        let repeated = model.id == "tinyasr-en-ru-uk";
        if repeated {
            pcm.resize(pcm.len() + 2 * audio::RATE * 3 / 10, 0);
            pcm = pcm.repeat(4);
        }
        let bytes = std::fs::read(dir.join(format!("{lang}.webm"))).unwrap();
        let mut selection = json!({"model":model.id});
        if model.accepts_language(lang) {
            selection["language"] = json!(lang);
        }
        let mut open = selection.clone();
        open["preview"] = json!("open");
        let session = uuid::Uuid::new_v4().simple().to_string();
        open["session"] = json!(session);
        assert_eq!(call(open), json!({"ok":true}), "{}", model.id);
        selection["previewSession"] = json!(session);
        let frame = if model.preview() == Some("stream") {
            5120
        } else {
            12800
        };
        let mut partial = String::new();
        for (sequence, chunk) in pcm.chunks_exact(2 * frame).enumerate() {
            let reply = call(
                json!({"preview":"feed","session":session,"sequence":sequence,"pcm":BASE64_STANDARD.encode(chunk)}),
            );
            partial = reply["partial"]
                .as_str()
                .unwrap_or_else(|| panic!("{}: {reply}", model.id))
                .to_lowercase();
        }
        // Streaming hypotheses can revise both the spelling and punctuation.
        // Check the leading syllable here and the complete first word below.
        let onset: String = marker.chars().take(3).collect();
        assert!(
            partial.starts_with(&onset),
            "{} partial: {partial}",
            model.id
        );
        if repeated {
            assert_eq!(partial.matches(marker).count(), 4, "{partial}");
        }
        let close = json!({"preview":"close","session":session});
        if count % 2 == 0 {
            call(close.clone());
        }
        selection["audio"] = json!(BASE64_STANDARD.encode(bytes));
        selection["mimeType"] = json!("audio/webm");
        let reply = call(selection);
        assert!(
            reply["text"]
                .as_str()
                .is_some_and(|s| s.to_lowercase().starts_with(marker)),
            "{} final: {reply}",
            model.id
        );
        call(close);
        if repeated {
            let path = service.models.installed(model).unwrap();
            let mut cache = service.models.loaded.lock().unwrap();
            let token = CancelToken::new();
            let local::Engine::Tzf(engine) = local::load(&mut cache, model, &path, &token).unwrap()
            else {
                panic!("Expected a TZF model")
            };
            let samples: Vec<_> = pcm
                .as_chunks::<2>()
                .0
                .iter()
                .map(|&s| f32::from(i16::from_le_bytes(s)) / 32768.0)
                .collect();
            let text = engine
                .transcribe(&samples, Some(lang), &token)
                .unwrap()
                .to_lowercase();
            assert_eq!(text.matches(marker).count(), 4, "{text}");
        }
        count += 1;
    }
    assert!(count >= 10);
    assert_eq!(service.models.list(), before);

    // Closing a window may tear down Core without a final RPC. The native
    // decoder and the model lease must not outlive the host.
    let model = catalog::find("gigaam-v4-e2e-rnnt").unwrap();
    let path = service.models.installed(model).unwrap();
    let session = uuid::Uuid::new_v4().simple().to_string();
    let pcm = std::fs::read(dir.join("ru.pcm")).unwrap();
    assert_eq!(
        call(json!({"preview":"open", "model": model.id, "session":session})),
        json!({"ok":true})
    );
    let reply = call(json!({"preview":"feed","session":session,"sequence":0,
        "pcm":BASE64_STANDARD.encode(&pcm[..2 * audio::RATE])}));
    assert!(reply["partial"].is_string(), "{reply}");
    assert!(download::lease(&path).is_err());
    drop(service);
    assert!(download::lease(&path).is_ok());
}
