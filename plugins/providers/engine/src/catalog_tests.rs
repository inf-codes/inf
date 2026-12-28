use super::*;
use serde_json::json;

fn local() -> ProviderConfig {
    ProviderConfig {
        id: "acp-custom".into(),
        name: "Local".into(),
        command: env::current_exe().unwrap(),
        ..Default::default()
    }
}

fn custom(providers: Vec<ProviderConfig>) -> Result<Engine> {
    Engine::new(Config {
        providers,
        builtins: false,
        ..Default::default()
    })
}

#[test]
fn ordinary_cli_and_custom_bridges_never_become_text_workers_by_name() {
    let mut entry = local();
    entry.id = "codex".into();
    entry.kind = Kind::Codex;
    let cli = custom(vec![entry.clone()]).unwrap();
    assert!(cli.list()[0].available && !cli.list()[0].bridge);
    assert!(cli.text_worker("codex").is_none());
    entry.kind = Kind::Acp;
    let acp = Engine::with_bridge(Config {
        providers: vec![entry],
        builtins: false,
        ..Default::default()
    })
    .unwrap();
    assert!(acp.has_bridge("codex"));
    assert!(acp.text_worker("codex").is_none());
}

#[cfg(unix)]
#[tokio::test]
async fn large_text_uses_bounded_stdin_and_never_appears_in_arguments() {
    let engine = Engine::with_bridge(Config {
        builtins: false,
        providers: vec![ProviderConfig {
            id: "codex".into(),
            kind: Kind::Codex,
            command: "/bin/sh".into(),
            args: vec![
                "-c".into(),
                r#"
                [ "$#" = 2 ] && [ "$1" = --plain-text ] && [ "$2" = codex ] || exit 1
                size=$(/usr/bin/wc -c)
                if [ "$size" -lt 4096 ]; then printf '{"text":"brief"}'; exit; fi
                [ "$size" -gt 120000 ] && [ "$size" -lt 1048576 ] || exit 2
                printf '{"text":"received"}'
            "#
                .into(),
                "fixture".into(),
            ],
            env: [("CODEX_HOME".into(), "/synthetic".into())].into(),
            ..local()
        }],
        ..Default::default()
    })
    .unwrap();
    let worker = || engine.text_worker("codex").unwrap();
    assert_eq!(
        worker()
            .brief("demo", "Title", &"🟣".repeat(400))
            .await
            .as_deref(),
        Some("brief")
    );
    assert!(
        worker()
            .brief("demo", "Title", &"🟣".repeat(401))
            .await
            .is_none()
    );
    for symbol in ["🟣", "\0"] {
        let text = symbol.repeat(120_000);
        assert_eq!(
            worker()
                .complete("demo", "Summarize", &text, 240)
                .await
                .as_deref(),
            Some("received"),
        );
        assert!(
            worker()
                .complete("demo", "Summarize", &(text + "x"), 240)
                .await
                .is_none()
        );
    }
}

#[test]
fn catalog_priorities_and_camel_case() {
    let mut engine = Engine::new(Config {
        providers: vec![local()],
        ..Default::default()
    })
    .unwrap();
    let builtin = engine.list();
    assert_eq!(builtin.len(), 10);
    assert_eq!(builtin[0].id, "codex");
    assert_eq!(builtin[1].id, "claude-code");
    engine.agents =
        Some(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/acp-agents.json"));
    let entries = engine.list();
    assert_eq!(entries.len(), builtin.len());
    let custom = entries.iter().find(|p| p.id == "acp-custom").unwrap();
    assert_eq!(
        serde_json::to_value(custom).unwrap(),
        json!({"id":"acp-custom","kind":"acp","name":"Local","available":true,"bridge":false,"permissionModes":[]})
    );
    let override_entry = entries.iter().find(|p| p.id == "acp-opencode").unwrap();
    assert_eq!(override_entry.name, "Registered OpenCode");
    assert!(engine.launch("acp-custom").is_ok());
    assert!(engine.launch("acp-unknown").is_err());
}

#[test]
fn permission_modes_are_explicit_and_checked_against_the_current_transport() {
    use PermissionMode::{AcceptEdits, Auto, Full};
    let modes = [AcceptEdits, Auto, Full];
    assert_eq!(
        serde_json::to_value(modes).unwrap(),
        json!(["accept-edits", "auto", "full"])
    );
    for invalid in [
        "acceptEdits",
        "accept_edits",
        "automatic",
        "bypassPermissions",
        "workspace-write",
        "FULL",
        "",
    ] {
        assert!(serde_json::from_value::<PermissionMode>(json!(invalid)).is_err());
    }

    for (kind, advertised) in [
        (Kind::Codex, modes.as_slice()),
        (Kind::Claude, &modes),
        (Kind::Acp, &[AcceptEdits, Full]),
        (Kind::Pi, &[]),
    ] {
        let config = Config {
            builtins: false,
            providers: vec![ProviderConfig { kind, ..local() }],
            ..Default::default()
        };
        for (engine, expected) in [
            (Engine::with_bridge(config.clone()).unwrap(), advertised),
            (Engine::new(config.clone()).unwrap(), &[]),
        ] {
            let provider = &engine.list()[0];
            assert_eq!(provider.permission_modes, expected);
            assert!(!engine.supports_permission_mode("unregistered", Full));
            for mode in modes {
                assert_eq!(
                    engine.supports_permission_mode(&provider.id, mode),
                    expected.contains(&mode)
                );
                if expected.contains(&mode) {
                    continue;
                }
                let result = engine.start(Turn {
                    provider: provider.id.clone(),
                    prompt: "test".into(),
                    permission_mode: Some(mode),
                    ..Default::default()
                });
                let error = result.err().unwrap().to_string();
                assert!(matches!(
                    error.as_str(),
                    "unsupported permission mode" | "Pi bridge unavailable"
                ));
            }
        }
    }
}

#[test]
fn bridge_policy_cannot_be_overridden_through_session_options() {
    let engine = Engine::with_bridge(Config {
        providers: vec![ProviderConfig {
            kind: Kind::Codex,
            ..local()
        }],
        builtins: false,
        ..Default::default()
    })
    .unwrap();
    for key in [
        "permissionMode",
        "permissionScope",
        "permissionEscalation",
        "approvalReviewer",
        "sandbox",
        "approvalPolicy",
    ] {
        let result = engine.start(Turn {
            provider: "acp-custom".into(),
            prompt: "test".into(),
            permission_mode: Some(PermissionMode::AcceptEdits),
            session_options: Some(json!({(key):"full"})),
            ..Default::default()
        });
        assert_eq!(
            result.err().unwrap().to_string(),
            "unsupported session option"
        );
    }
}

#[test]
fn broken_catalog_cannot_launch_a_shadowed_builtin() {
    let mut engine = Engine::new(Config {
        providers: vec![local()],
        ..Default::default()
    })
    .unwrap();
    engine.agents = Some(Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml"));
    assert_eq!(
        engine.list().into_iter().map(|p| p.id).collect::<Vec<_>>(),
        ["codex", "claude-code", "pi", "acp-custom"]
    );
    assert!(engine.launch("acp-opencode").is_err());
}

#[test]
fn rejects_ambiguous_or_invalid_local_settings() {
    assert!(custom(vec![local(), local()]).is_err());
    for id in [
        "",
        "-unsafe",
        "NotLowercase",
        "trailing ",
        "nested/id",
        "a.b",
    ] {
        assert!(
            custom(vec![ProviderConfig {
                id: id.into(),
                ..local()
            }])
            .is_err()
        );
    }
    for command in ["", "../bin/agent", "./agent", "tools/agent"] {
        assert!(
            custom(vec![ProviderConfig {
                command: command.into(),
                ..local()
            }])
            .is_err()
        );
    }
    assert!(
        Engine::new(Config {
            cwd: Some("./relative".into()),
            ..Default::default()
        })
        .is_err()
    );
    assert!(serde_json::from_value::<Config>(json!({"shell":true})).is_err());
    assert!(
        custom(vec![ProviderConfig {
            env: [("INVALID=KEY".into(), "value".into())].into(),
            ..local()
        }])
        .is_err()
    );
    assert!(
        custom(vec![ProviderConfig {
            args: vec!["bad\0flag".into()],
            ..local()
        }])
        .is_err()
    );
}

#[test]
fn unsafe_turn_options_are_rejected_before_process_start() {
    let engine = custom(vec![local()]).unwrap();
    for field in ["model", "effort", "session", "tier"] {
        for value in ["--other-option", "", " spaced", "line\nbreak", "bad\0input"] {
            let mut turn = Turn {
                provider: "acp-custom".into(),
                prompt: "--safe prompt".into(),
                ..Default::default()
            };
            let dst = match field {
                "model" => &mut turn.model,
                "effort" => &mut turn.effort,
                "session" => &mut turn.session_id,
                _ => &mut turn.service_tier,
            };
            *dst = Some(value.into());
            let error = engine.start(turn).err().unwrap().to_string();
            assert!(matches!(
                error.as_str(),
                "invalid provider option" | "unsupported service tier"
            ));
        }
    }
}

#[tokio::test]
async fn local_model_metadata_never_needs_a_process() {
    let local = local();
    let config:Config=serde_json::from_value(json!({
        "builtins":false,
        "providers":[{"id":"local","name":"Local catalog","kind":"codex","command":local.command,
          "models":[{"id":"test","name":"Test","default":true,"efforts":["high"],"serviceTiers":["fast"]}]}]
    })).unwrap();
    let engine = Engine::new(config).unwrap();
    let list = engine.models("local").await.unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].service_tiers, ["fast"]);
    assert!(list[0].default);
    assert!(engine.models("unknown").await.is_err());
}
