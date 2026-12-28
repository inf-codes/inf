use super::*;
use crate::{chats, storage::Store};
use inf_codes_sync::{Action, Config};

fn call(host: &Host, plugin: &str, action: &str, payload: Value) -> Outcome {
    host.dispatch(Action {
        plugin: plugin.into(),
        action: action.into(),
        payload,
    })
}

#[test]
fn the_catalog_switch_gates_every_handler_and_generation_starts_off() {
    let owner = crate::Server::in_memory(Config::local()).unwrap();
    let host = &owner.host;
    let defaults = &host.snapshot().plugins[ID];
    assert_eq!(defaults["enabled"], false);
    assert_eq!(defaults["contextCharacters"], 48_000);
    assert_eq!(
        call(host, ID, "show", json!({"id":"empty"})),
        Ok(json!({"status":"idle"}))
    );
    call(host, "plugins", "disable", json!({"id":ID})).unwrap();
    for method in [
        "configure",
        "models",
        "ensure",
        "show",
        "dismiss",
        "regenerate",
        "cancel",
    ] {
        assert_eq!(
            call(host, ID, method, Value::Null),
            Err(ActionError::Unavailable)
        );
    }
}

#[test]
fn context_is_bounded_by_events_and_characters_and_quotes_only_chat_messages() {
    let store = Arc::new(Store::memory().unwrap());
    chats::install(&mut Host::default(), store.clone()).unwrap();
    store
        .with_connection(|db| {
            let collect = |turn, budget| {
                context::history(db, "test", turn)
                    .unwrap()
                    .and_then(|history| history.input(budget))
            };
            let add = |chat: &str, id: i64, role: &str, text: &str| {
                db.execute(
                    "INSERT INTO chat_messages(chat_id,id,role,text,created_at,turn_id)
                     VALUES(?1,?2,?3,?4,0,'reply')",
                    params![chat, id, role, text],
                )
                .unwrap();
            };
            add("other", 1, "user", "other conversation");
            add("test", 1, "user", "old message");
            for id in 2..401 {
                add("test", id, "user", "Recent request");
            }
            add("test", 401, "assistant", "Here are two alternatives.");
            let history = collect("reply", 120_000).unwrap();
            assert_eq!(history.lines().count(), 400);
            assert!(!history.contains("other conversation"));
            assert!(!history.contains("old message"));
            assert!(collect("different", 120_000).is_none());
            for (i, (role, text)) in [
                ("tool", "raw output"),
                ("thinking", "reasoning"),
                ("user", "API_KEY = example"),
                ("assistant", "data:image/png;base64,abc"),
                ("user", "see /home/example/file"),
                ("assistant", "https://example.test/api?x=3"),
            ]
            .into_iter()
            .enumerate()
            {
                add("test", 402 + i as i64, role, text);
            }
            add("test", 408, "user", "Show another option");
            add("test", 409, "assistant", "Here are two alternatives.");
            let filtered = collect("reply", 48_000).unwrap();
            for forbidden in [
                "raw output",
                "reasoning",
                "API_KEY",
                "example",
                "base64",
                "/home/",
            ] {
                assert!(!filtered.contains(forbidden));
            }
            let mixed = "🦊\n\"\\界".repeat(9000);
            add("test", 410, "user", &mixed);
            add("test", 411, "assistant", &mixed);
            for budget in [4_000, 4_001, 48_000, 120_000] {
                let history = collect("reply", budget).unwrap();
                assert!(history.chars().count() <= budget);
                assert!(history.contains('🦊'));
                for line in history.lines() {
                    serde_json::from_str::<(String, String)>(line).unwrap();
                }
            }
            add("test", 412, "user", "a new request");
            assert!(collect("reply", 48_000).is_none());
            add("test", 413, "assistant", "password:\nprivate example");
            assert!(collect("reply", 48_000).is_none());
            add("test", 414, "user", "Give another example.");
            let long = format!("Opening {}Final question?", "Many words. ".repeat(2_000));
            add("test", 415, "assistant", &long);
            let clipped = collect("reply", 4_000).unwrap();
            assert!(clipped.contains("Opening"));
            assert!(clipped.contains("[content omitted]"));
            assert!(clipped.contains("Final question?"));
            assert!(clipped.contains("Give another example."));
            assert!(clipped.chars().count() <= 4_000);
            for (offset, fenced) in [
                "Use the following\n\ndraft.txt\n```\nconfidential example\n```",
                "~~~\nconfidential example\n~~~",
                "[File #1][Image #2]",
            ]
            .into_iter()
            .enumerate()
            {
                let id = 416 + offset as i64 * 2;
                add("test", id, "user", fenced);
                add(
                    "test",
                    id + 1,
                    "assistant",
                    "Would you like an alternative?",
                );
                assert!(collect("reply", 4_000).is_none());
            }
            add(
                "test",
                422,
                "user",
                "[File #1]Shorten the invitation.[Image #2]",
            );
            add(
                "test",
                423,
                "assistant",
                "Choose a version.\n```text\nraw command output\n```",
            );
            let safe = collect("reply", 48_000).unwrap();
            assert!(safe.contains("Shorten the invitation."));
            assert!(safe.contains("Choose a version."));
            for excluded in [
                "[File #",
                "[Image #",
                "draft.txt",
                "confidential example",
                "raw command output",
            ] {
                assert!(!safe.contains(excluded));
            }
            Ok(())
        })
        .unwrap();
}

#[test]
fn recognizable_credentials_are_omitted_from_history_and_rejected_in_drafts() {
    let store = Arc::new(Store::memory().unwrap());
    chats::install(&mut Host::default(), store.clone()).unwrap();
    store
        .with_connection(|db| {
            let rows = [
                "Authorization: Bearer synthetic",
                "Authorization: Basic synthetic",
                "PASSWORD=sample",
                "API_KEY = sample",
                "API\nKey\nsynthetic",
                "Private\tKey\nsynthetic",
                r#"{"key":"sample"}"#,
                "-----BEGIN PRIVATE KEY-----",
                "ssh-rsa synthetic",
                "user:sample@example.test",
                "https://example.test?access=sample",
                "sk-synthetic",
                "gho_sample",
                "ghp_sample",
                "github_pat_sample",
                "glpat-sample",
                "xoxb-sample",
                "AKIA_SAMPLE",
                "npm_sample",
                "hf_sample",
                "ya29.synthetic",
                "eyJsample.payload.signature",
                "session_id: synthetic",
                "0123456789abcdef0123456789abcdef",
                "data:image/png;base64,synthetic",
            ];
            let add = |id: usize, role: &str, text: &str| {
                db.execute(
                    "INSERT INTO chat_messages(chat_id,id,role,text,created_at,turn_id)
                 VALUES('private',?1,?2,?3,0,'reply')",
                    params![id as i64, role, text],
                )
                .unwrap();
            };
            for (i, marker) in rows.iter().enumerate() {
                let value = format!("Example {marker}");
                assert!(!context::usable(&value), "marker index {i}");
                add(i + 1, "user", &format!("Excluded\n{value}\nExcluded"));
            }
            add(100, "user", "Give two examples.");
            add(101, "assistant", "Here are two alternatives.");
            let text = context::history(db, "private", "reply")?
                .unwrap()
                .input(48_000)
                .unwrap();
            assert_eq!(
                text,
                "[\"user\",\"Give two examples.\"]\n[\"assistant\",\"Here are two alternatives.\"]"
            );
            add(102, "user", "First line\nBearer\nsynthetic value");
            add(103, "assistant", "Here are two alternatives.");
            assert!(
                context::history(db, "private", "reply")?
                    .unwrap()
                    .input(48_000)
                    .is_none()
            );
            Ok(())
        })
        .unwrap();
}

#[test]
fn predictions_are_one_plain_line_and_cannot_trigger_editor_commands() {
    assert!(context::usable(
        "Can you compare the second and third options?"
    ));
    assert!(context::usable(&"🦊".repeat(240)));
    for item in [
        "",
        " x",
        "two\nlines",
        "/model",
        "@file",
        "use $review",
        "NONE",
        "null",
        "{\"suggestion\":\"Hi\"}",
        "hello\u{fffc}",
        "a\u{202e}b",
        "token=example",
        "Review [File #1]",
        "Enter [redacted]",
        &"🦊".repeat(241),
    ] {
        assert!(!context::usable(item));
    }
}

#[cfg(unix)]
mod owner {
    use super::*;
    use crate::{Plugins, concurrency_limit, node, providers, settings};
    use inf_codes_providers::{Config as ProviderConfig, Engine, Kind, ProviderConfig as Provider};
    use inf_codes_sync::Network;
    use std::time::Duration;
    use tokio::{
        io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
        net::{TcpListener, TcpStream},
        time::timeout,
    };

    #[tokio::test]
    async fn optional_skill_uses_the_installed_skill_catalog_without_launching_an_agent() {
        let directory = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../plugins/composer-predictions")
            .canonicalize()
            .unwrap();
        let root = directory.to_str().unwrap();
        let engine = Engine::new(ProviderConfig {
            builtins: false,
            cwd: Some(directory.clone()),
            providers: vec![Provider {
                id: "claude-code".into(),
                kind: Kind::Claude,
                name: "Synthetic".into(),
                command: "/usr/bin/false".into(),
                env: [
                    ("HOME".into(), root.into()),
                    ("CLAUDE_CONFIG_DIR".into(), root.into()),
                ]
                .into(),
                ..Default::default()
            }],
        })
        .unwrap();
        let catalog = engine.skills("claude-code").await.unwrap();
        assert_eq!(catalog["localOnly"], true);
        assert_eq!(catalog["skills"][0]["name"], ID);
        assert!(!catalog.to_string().contains("bun run cli"));
    }

    // The test executable recognizes only the text protocol. It receives
    // synthetic stdin and has no access to the user's provider configuration.
    const WORKER: &str = r#"
[ "$#" = 3 ] && [ "$2" = --plain-text ] && [ "$3" = codex ] || exit 1
IFS= read -r input || :
case "$input" in
  '{"provider":"codex"}') printf '[{"id":"demo","name":"Demo"},{"id":"other","name":"Other"}]'; exit ;;
esac
if [ "$1" != 0 ]; then
  exec 3<>/dev/tcp/127.0.0.1/"$1" || exit 2
  printf '%s\n' "$input" >&3
  IFS= read -r result <&3 || exit 3
  printf '%s\n' "$result"
  exit
fi
case "$input" in *not-for-prediction*) exit 2 ;; esac
case "$input" in *'"profile":"context"'*) ;; *) exit 3 ;; esac
case "$input" in *'"maxChars":240'*) ;; *) exit 4 ;; esac
case "$input" in
  *'"model":"slow"'*) exec /bin/sleep 3 ;;
  *'"model":"none"'*) printf '{"text":"NONE"}' ;;
  *'"model":"unsafe"'*) printf '{"text":"/run example"}' ;;
  *'"model":"sensitive"'*) printf '{"text":"Use npm_sample"}' ;;
  *'"model":"demo"'*) printf '{"text":"Make the second draft shorter."}' ;;
  *) exit 5 ;;
esac
"#;

    // Count actual text requests, independently of RPC calls and generations.
    // A held reply also lets us observe the worker closing its socket on cancel.
    struct Probe {
        listener: TcpListener,
        calls: usize,
    }

    impl Probe {
        async fn new() -> Self {
            Self {
                listener: TcpListener::bind("127.0.0.1:0").await.unwrap(),
                calls: 0,
            }
        }

        fn open(&self, store: Arc<Store>) -> Node {
            Node::with_port(store, self.listener.local_addr().unwrap().port())
        }

        async fn request(&mut self, model: &str, answer: &str) -> TcpStream {
            timeout(Duration::from_secs(5), async {
                let (mut socket, _) = self.listener.accept().await.unwrap();
                self.calls += 1;
                let mut line = String::new();
                BufReader::new(&mut socket)
                    .read_line(&mut line)
                    .await
                    .unwrap();
                let history = format!(
                    "{}\n{}",
                    json!(["user", "Give two examples."]),
                    json!(["assistant", answer]),
                );
                assert_eq!(
                    serde_json::from_str::<Value>(&line).unwrap(),
                    json!({
                        "profile":"context","provider":"codex","model":model,
                        "maxChars":240,"instructions":context::INSTRUCTIONS,"text":history
                    })
                );
                socket
            })
            .await
            .expect("missing prediction request")
        }

        async fn count(&self, expected: usize) {
            assert_eq!(self.calls, expected);
            assert!(
                timeout(Duration::from_millis(120), self.listener.accept())
                    .await
                    .is_err()
            );
        }
    }

    async fn respond(mut socket: TcpStream, answer: &str) {
        let line = format!("{}\n", json!({"text":answer}));
        socket.write_all(line.as_bytes()).await.unwrap();
    }

    async fn cancelled(mut socket: TcpStream) {
        let mut byte = [0];
        assert_eq!(
            timeout(Duration::from_secs(3), socket.read(&mut byte))
                .await
                .unwrap()
                .unwrap(),
            0,
        );
    }

    const ANSWER: &str = "Here are two alternatives.";

    struct Node {
        host: Arc<Host>,
        runtime: Arc<Runtime>,
        store: Arc<Store>,
    }

    impl Node {
        fn open(store: Arc<Store>) -> Self {
            Self::with_port(store, 0)
        }

        fn with_port(store: Arc<Store>, port: u16) -> Self {
            Self::with_worker(store, port, WORKER.into())
        }

        fn with_worker(store: Arc<Store>, port: u16, worker: String) -> Self {
            let config = Config::local();
            let mut host = node::identity(&config.id).unwrap();
            chats::install(&mut host, store.clone()).unwrap();
            settings::install(&mut host, store.clone(), &config).unwrap();
            let limits = concurrency_limit::install(&mut host, store.clone()).unwrap();
            let engine = Engine::with_bridge(ProviderConfig {
                builtins: false,
                providers: vec![Provider {
                    id: "codex".into(),
                    kind: Kind::Codex,
                    name: "Synthetic".into(),
                    command: "/bin/bash".into(),
                    args: vec!["-c".into(), worker, "fixture".into(), port.to_string()],
                    env: [("CODEX_HOME".into(), "/synthetic".into())].into(),
                    ..Default::default()
                }],
                ..Default::default()
            })
            .unwrap();
            let runtime =
                providers::install(&mut host, store.clone(), engine, limits.clone()).unwrap();
            Plugins::new(store.clone(), &config.id)
                .register(&mut host)
                .unwrap();
            let host = Arc::new(host);
            let network = Network::server(host.clone(), config).unwrap();
            limits.connect(&host, &network);
            Self {
                host,
                runtime,
                store,
            }
        }

        fn new() -> Self {
            Self::open(Arc::new(Store::memory().unwrap()))
        }

        fn host_limit(&self, limit: usize) {
            let id = self.host.snapshot().plugins["node"]["id"].clone();
            call(
                &self.host,
                "concurrency-limit",
                "update",
                json!({"hostId": id, "limit":limit}),
            )
            .unwrap();
        }

        fn chat(&self, model: &str) -> String {
            let chat = call(
                &self.host,
                "chats",
                "create",
                json!({"title":"Synthetic chat"}),
            )
            .unwrap()["id"]
                .as_str()
                .unwrap()
                .to_owned();
            let request: providers::Request = parse(json!({
                "id": chat, "provider": "codex", "model": model,
                "requestId": random_id().unwrap(), "text": "Give two examples."
            }))
            .unwrap();
            let mut turn = request.new_turn().unwrap();
            turn.status = TurnStatus::Completed;
            turn.thinking = "not-for-prediction".to_string();
            turn.text = "not-for-prediction".to_string();
            let prompt = chats::Author::Prompt {
                turn: &turn.id,
                automation: None,
                attachments: &[],
                retry_of: None,
                from_question: false,
            };
            chats::append(
                &self.store,
                &self.host,
                &chat,
                request.text.clone(),
                prompt,
                |tx, id| {
                    tx.execute(
                        "INSERT INTO provider_turns(
                            request_id,turn_id,chat_id,provider,prompt_id,state,active
                         ) VALUES(?1,?2,?3,'codex',?4,?5,0)",
                        params![
                            request.request_id,
                            turn.id,
                            chat,
                            id,
                            json!(turn).to_string()
                        ],
                    )
                    .unwrap();
                    Ok(())
                },
            )
            .unwrap();
            chats::append(
                &self.store,
                &self.host,
                &chat,
                ANSWER.into(),
                chats::Author::Assistant(&turn.id),
                |_, _| Ok(()),
            )
            .unwrap();
            let mut state = self.runtime.state.lock().unwrap();
            state.turns.insert(chat.clone(), turn);
            state.publish(&self.host).unwrap();
            chat
        }

        fn call(&self, method: &str, data: Value) -> Outcome {
            call(&self.host, ID, method, data)
        }
        fn config(&self, enabled: bool) -> Value {
            let view = self.host.snapshot();
            json!({
                "revision": view.plugins[ID]["revision"], "scope": view.plugins["settings"]["scope"],
                "enabled": enabled, "contextCharacters": 48_000, "selection": null
            })
        }
        fn request(&self, chat: &str, request: &str) -> Value {
            let snapshot = self.host.snapshot();
            json!({
                "id": chat, "requestId": request, "turnId": snapshot.plugins["providers"]["turns"][chat]["id"],
                "scope": snapshot.plugins["settings"]["scope"], "revision": snapshot.plugins[ID]["revision"]
            })
        }
        fn ensure(&self, chat: &str) -> Value {
            self.call("ensure", self.request(chat, &random_id().unwrap()))
                .unwrap()
        }
        fn show(&self, chat: &str) -> Value {
            self.call("show", json!({"id":chat})).unwrap()
        }
        async fn settled(&self, chat: &str) -> Value {
            let mut changes = self.host.subscribe();
            timeout(Duration::from_secs(2), async {
                loop {
                    let result = self.show(chat);
                    if result["status"] != "generating" {
                        return result;
                    }
                    changes.changed().await.unwrap();
                }
            })
            .await
            .unwrap()
        }
    }

    #[tokio::test]
    async fn catalog_limits_apply_before_the_owner_accepts_a_separate_model() {
        const LIMIT: usize = 48 * 1024;
        for (count, bytes, valid) in [
            (100, LIMIT, true),
            (101, LIMIT, false),
            (100, LIMIT + 1, false),
        ] {
            // Pad a valid ASCII catalog with JSON whitespace to isolate the
            // transport limit from the independent entry and name limits.
            let models = (1..=count)
                .map(|i| json!({"id":format!("option-{i}"), "name":"A".repeat(96)}))
                .collect::<Vec<_>>();
            let worker = format!(
                r#"IFS= read -r input || :
                   [ "$input" = '{{"provider":"codex"}}' ] || exit 1
                   printf '%-{bytes}s' '{}'"#,
                json!(models)
            );
            let node = Node::with_worker(Arc::new(Store::memory().unwrap()), 0, worker);
            let result = node.call("models", json!({"provider":"codex"}));
            if valid {
                assert_eq!(result.unwrap(), json!(models));
            } else {
                assert_eq!(result, Err(ActionError::Unavailable));
            }
            let mut config = node.config(true);
            config["selection"] = json!({"provider":"codex","model":"option-100"});
            assert_eq!(node.call("configure", config).is_ok(), valid);
        }
    }

    #[tokio::test]
    async fn two_clients_share_one_receipt_and_dismissal_survives_restart() {
        let mut probe = Probe::new().await;
        let node = probe.open(Arc::new(Store::memory().unwrap()));
        let chat = node.chat("demo");
        assert_eq!(node.ensure(&chat)["status"], "idle");
        probe.count(0).await;
        let config = node.config(true);
        node.call("configure", config.clone()).unwrap();
        assert_eq!(
            node.call("configure", config),
            Err(ActionError::Unavailable)
        );
        assert_eq!(node.show(&chat)["status"], "idle");
        let first = node.call("ensure", node.request(&chat, "desktop")).unwrap();
        let request = probe.request("demo", ANSWER).await;
        let second = node.call("ensure", node.request(&chat, "phone")).unwrap();
        assert_eq!(first, second);
        assert_eq!(first["status"], "generating");
        node.call(
            "cancel",
            json!({
                "id":chat, "scope":node.config(true)["scope"], "requestId":"desktop",
            }),
        )
        .unwrap();
        assert_eq!(node.show(&chat), second);
        respond(request, "Make the second draft shorter.").await;
        let ready = node.settled(&chat).await;
        assert_eq!(ready["status"], "ready");
        assert_eq!(ready["suggestion"], "Make the second draft shorter.");
        assert_eq!(node.ensure(&chat), ready);
        let snapshot = node.host.snapshot();
        assert_eq!(snapshot.plugins["chats"][0]["messageCount"], 2);
        assert!(!snapshot.plugins[ID].to_string().contains("shorter"));
        assert_eq!(
            node.store
                .with_connection(|db| db.query_row(
                    "SELECT COUNT(*) FROM provider_turns",
                    [],
                    |row| row.get::<_, i64>(0)
                ))
                .unwrap(),
            1
        );
        let store = node.store.clone();
        drop(node);
        let node = probe.open(store);
        assert_eq!(node.ensure(&chat), ready);
        node.store
            .with_connection(|db| {
                db.execute(
                    "UPDATE chat_messages SET text=text WHERE chat_id=?1",
                    [&chat],
                )
            })
            .unwrap();
        assert_eq!(node.ensure(&chat), ready);
        probe.count(1).await;
        let original = json!({"id":chat,"generation":ready["generation"]});
        let next = node.call("regenerate", original.clone()).unwrap();
        assert_ne!(next["generation"], ready["generation"]);
        assert_eq!(
            node.call("dismiss", original),
            Err(ActionError::Unavailable)
        );
        let request = probe.request("demo", ANSWER).await;
        respond(request, "Give the second draft a warmer tone.").await;
        let current = node.settled(&chat).await;
        assert_eq!(
            current["suggestion"],
            "Give the second draft a warmer tone."
        );
        let dismissed = node
            .call(
                "dismiss",
                json!({"id":chat,"generation":current["generation"]}),
            )
            .unwrap();
        assert_eq!(dismissed["status"], "dismissed");
        let store = node.store.clone();
        drop(node);
        let node = probe.open(store);
        assert_eq!(node.ensure(&chat), dismissed);
        probe.count(2).await;
        call(&node.host, "chats", "delete", json!({"id":chat})).unwrap();
        assert_eq!(
            node.store
                .with_connection(|db| db.query_row(
                    "SELECT COUNT(*) FROM composer_predictions",
                    [],
                    |row| row.get::<_, i64>(0)
                ))
                .unwrap(),
            0
        );
    }

    #[tokio::test]
    async fn changing_models_and_rapidly_reenabling_do_not_replay_cancelled_calls() {
        let mut probe = Probe::new().await;
        let node = probe.open(Arc::new(Store::memory().unwrap()));
        let chat = node.chat("chat-model");
        node.call("models", json!({"provider":"codex"})).unwrap();
        let select = |name, enabled| {
            let mut config = node.config(enabled);
            config["selection"] = json!({"provider":"codex", "model":name});
            node.call("configure", config).unwrap();
        };
        select("demo", true);
        let old = node.request(&chat, "first");
        node.call("ensure", old.clone()).unwrap();
        let first = probe.request("demo", ANSWER).await;
        select("other", true);
        cancelled(first).await;
        assert_eq!(node.call("ensure", old), Err(ActionError::Unavailable));
        let active = node.ensure(&chat);
        let second = probe.request("other", ANSWER).await;
        assert_eq!(node.ensure(&chat), active);
        select("other", false);
        assert_eq!(node.ensure(&chat)["status"], "idle");
        select("other", true);
        cancelled(second).await;
        let stopped = node.ensure(&chat);
        assert_eq!(stopped["status"], "cancelled");
        assert_eq!(stopped["generation"], active["generation"]);
        let store = node.store.clone();
        drop(node);
        let node = probe.open(store);
        assert_eq!(node.ensure(&chat), stopped);
        probe.count(2).await;
        node.call(
            "regenerate",
            json!({"id":chat, "generation":active["generation"]}),
        )
        .unwrap();
        let third = probe.request("other", ANSWER).await;
        call(&node.host, "plugins", "disable", json!({"id":ID})).unwrap();
        call(&node.host, "plugins", "enable", json!({"id":ID})).unwrap();
        cancelled(third).await;
        assert_eq!(node.ensure(&chat)["status"], "cancelled");
        probe.count(3).await;
    }

    #[tokio::test]
    async fn late_results_cannot_survive_an_edited_or_rolled_back_last_answer() {
        let mut probe = Probe::new().await;
        let node = probe.open(Arc::new(Store::memory().unwrap()));
        let chat = node.chat("demo");
        node.call("configure", node.config(true)).unwrap();
        let old = node.ensure(&chat);
        let first = probe.request("demo", ANSWER).await;
        let revised = "Here are two other drafts.";
        assert_eq!(revised.len(), ANSWER.len());
        node.store
            .with_connection(|db| {
                db.execute(
                    "UPDATE chat_messages SET text=?1 WHERE chat_id=?2 AND id=2",
                    params![revised, chat],
                )
            })
            .unwrap();
        assert_eq!(node.show(&chat)["status"], "idle");
        respond(first, "Discard this old answer.").await;
        // Wait for the worker to finish its compare-and-set, without sleeping.
        let available = || node.runtime.text_slots.clone().acquire_many_owned(2);
        drop(
            timeout(Duration::from_secs(3), available())
                .await
                .unwrap()
                .unwrap(),
        );
        assert_eq!(node.show(&chat)["status"], "idle");
        let fresh = node.ensure(&chat);
        assert_ne!(old["generation"], fresh["generation"]);
        let second = probe.request("demo", revised).await;
        node.store
            .with_connection(|db| {
                db.execute(
                    "DELETE FROM chat_messages WHERE chat_id=?1 AND id=2",
                    [&chat],
                )
            })
            .unwrap();
        respond(second, "Discard this rolled back answer.").await;
        drop(
            timeout(Duration::from_secs(3), available())
                .await
                .unwrap()
                .unwrap(),
        );
        assert_eq!(node.ensure(&chat)["status"], "idle");
        assert_eq!(
            node.call(
                "regenerate",
                json!({"id":chat,"generation":fresh["generation"]})
            ),
            Err(ActionError::Unavailable)
        );
        probe.count(2).await;
    }

    #[tokio::test]
    async fn unknown_owner_changed_backend_and_confirmation_cards_do_not_reach_a_worker() {
        let probe = Probe::new().await;
        let node = probe.open(Arc::new(Store::memory().unwrap()));
        let chat = node.chat("demo");
        let groups = node.host.snapshot().plugins["settings"].clone();
        node.call("configure", node.config(true)).unwrap();
        for invalid in [
            Value::Null,
            json!(""),
            json!("A".repeat(64)),
            json!("a".repeat(63)),
        ] {
            node.host
                .publish("settings", json!({"scope":invalid}))
                .unwrap();
            assert!(node.call("configure", node.config(true)).is_err());
            assert!(node.call("ensure", node.request(&chat, "unknown")).is_err());
            assert!(node.call("show", json!({"id":chat})).is_err());
        }
        node.host.publish("settings", groups).unwrap();
        for session in [
            json!({"chatId":chat,"status":"connected","ticket":"review"}),
            json!({"chatId":chat,"status":"executing"}),
        ] {
            node.host
                .publish("computer-use", json!({"session":session}))
                .unwrap();
            assert_eq!(node.ensure(&chat)["status"], "idle");
        }
        node.host.publish("computer-use", Value::Null).unwrap();
        {
            let mut state = node.runtime.state.lock().unwrap();
            state.turns.get_mut(&chat).unwrap().provider_kind = Some(Kind::Claude);
            state.publish(&node.host).unwrap();
        }
        assert_eq!(
            node.call("ensure", node.request(&chat, "mismatch")),
            Err(ActionError::Unavailable)
        );
        {
            let mut state = node.runtime.state.lock().unwrap();
            let turn = state.turns.get_mut(&chat).unwrap();
            turn.provider_kind = Some(Kind::Codex);
            turn.automation_proposal = Some((1, "proposal".into()));
            state.publish(&node.host).unwrap();
        }
        assert_eq!(node.ensure(&chat)["status"], "idle");
        let external = node.chat("demo");
        let data = json!({"display_automation":{"automation_id":"Automation_Synthetic"}});
        for marker in [
            format!("genui {data}"),
            format!("\u{e200}genui\u{e202}{data}\u{e201}"),
            "Bearer synthetic-example".to_owned(),
        ] {
            assert!(!context::usable(&marker));
            node.store
                .with_connection(|db| {
                    db.execute(
                        "UPDATE chat_messages SET text=?1 WHERE chat_id=?2 AND id=2",
                        params![format!("{ANSWER}\n{marker}"), external],
                    )
                })
                .unwrap();
            node.ensure(&external);
            assert_eq!(node.settled(&external).await["status"], "abstained");
        }
        probe.count(0).await;
    }

    #[tokio::test]
    async fn abstentions_failures_and_suspicious_output_are_not_retried() {
        let node = Node::new();
        node.call("configure", node.config(true)).unwrap();
        for (model, status) in [
            ("none", "abstained"),
            ("error", "error"),
            ("unsafe", "error"),
            ("sensitive", "error"),
        ] {
            let chat = node.chat(model);
            let first = node.ensure(&chat);
            let result = node.settled(&chat).await;
            assert_eq!(result["status"], status);
            assert_eq!(result["generation"], first["generation"]);
            assert!(result["suggestion"].is_null());
            assert_eq!(node.ensure(&chat), result);
        }
    }

    #[tokio::test]
    async fn clients_cancel_only_their_own_interest_and_concurrency_is_bounded() {
        let node = Node::new();
        // Spare agent capacity ensures this hits the shared text semaphore.
        node.host_limit(3);
        let a = node.chat("slow");
        let b = node.chat("slow");
        let c = node.chat("slow");
        node.call("configure", node.config(true)).unwrap();
        let request = node.request(&a, "phone");
        node.call(
            "cancel",
            json!({"id":a,"scope":request["scope"],"requestId":"gone"}),
        )
        .unwrap();
        assert_eq!(
            node.call("ensure", node.request(&a, "gone")).unwrap()["status"],
            "cancelled"
        );
        assert_eq!(node.show(&a)["status"], "idle");
        let first = node.call("ensure", request.clone()).unwrap();
        assert_eq!(
            node.call("ensure", node.request(&a, "desktop")).unwrap(),
            first
        );
        assert_eq!(node.runtime.text_slots.available_permits(), 1);
        node.ensure(&b);
        assert_eq!(node.runtime.text_slots.available_permits(), 0);
        assert_eq!(
            node.call("ensure", node.request(&c, "more")),
            Err(ActionError::Busy)
        );
        let cancel = |id: &str| {
            node.call(
                "cancel",
                json!({"id":a,"scope":request["scope"],"requestId":id}),
            )
            .unwrap()
        };
        cancel("phone");
        assert_eq!(node.show(&a)["status"], "generating");
        cancel("desktop");
        assert_eq!(node.ensure(&a)["status"], "cancelled");
        tokio::task::yield_now().await;
        node.ensure(&c);
        node.call("configure", node.config(false)).unwrap();
        assert_eq!(node.show(&c)["status"], "idle");
        node.call("configure", node.config(true)).unwrap();
        assert_eq!(node.ensure(&b)["status"], "cancelled");
        assert_eq!(node.ensure(&c)["status"], "cancelled");
    }

    #[tokio::test]
    async fn lowering_a_live_limit_releases_only_the_excess_worker() {
        let node = Node::new();
        node.host_limit(2);
        node.call("configure", node.config(true)).unwrap();
        let mut chats = [node.chat("slow"), node.chat("slow")];
        chats.sort();
        let [first, second] = chats;
        assert_eq!(node.ensure(&first)["status"], "generating");
        assert_eq!(node.ensure(&second)["status"], "generating");
        timeout(Duration::from_secs(2), async {
            loop {
                let prepared = node
                    .store
                    .with_connection(|db| {
                        db.query_row(
                            "SELECT COUNT(*) FROM composer_predictions WHERE fingerprint <> ''",
                            [],
                            |row| row.get::<_, i64>(0),
                        )
                    })
                    .unwrap();
                if prepared == 2 {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
        call(
            &node.host,
            "concurrency-limit",
            "update",
            json!({"globalLimit":1}),
        )
        .unwrap();
        let stopped = node.settled(&second).await;
        assert_eq!(stopped["status"], "cancelled");
        assert_eq!(node.show(&first)["status"], "generating");
        call(
            &node.host,
            "concurrency-limit",
            "update",
            json!({"globalLimit":0}),
        )
        .unwrap();
        assert_eq!(node.settled(&first).await["status"], "cancelled");
        assert_eq!(node.ensure(&second), stopped);
    }

    #[tokio::test]
    async fn message_edits_and_budget_changes_never_reuse_the_wrong_suggestion() {
        let node = Node::new();
        let chat = node.chat("demo");
        node.call("configure", node.config(true)).unwrap();
        let first = node.ensure(&chat);
        let ready = node.settled(&chat).await;
        assert_eq!(ready["status"], "ready");
        let mut smaller = node.config(true);
        smaller["contextCharacters"] = json!(4_000);
        node.call("configure", smaller).unwrap();
        assert_eq!(node.show(&chat)["status"], "idle");
        let next = node.ensure(&chat);
        assert_ne!(first["generation"], next["generation"]);
        assert_eq!(node.settled(&chat).await["contextCharacters"], 4_000);
        node.call("configure", node.config(true)).unwrap();
        assert_eq!(node.ensure(&chat), ready);

        node.store
            .with_connection(|db| {
                db.execute(
                    "UPDATE chat_messages SET text=text,turn_id=turn_id WHERE chat_id=?1",
                    [&chat],
                )
            })
            .unwrap();
        assert_eq!(node.ensure(&chat), ready);
        node.store
            .with_connection(|db| {
                db.execute(
                    "UPDATE chat_messages SET text='Revised answer' WHERE chat_id=?1 AND id=2",
                    [&chat],
                )
            })
            .unwrap();
        assert_eq!(node.show(&chat)["status"], "idle");
        assert_eq!(
            node.call(
                "regenerate",
                json!({"id":chat,"generation":ready["generation"]})
            ),
            Err(ActionError::Unavailable)
        );
        let replaced = node.ensure(&chat);
        assert_ne!(replaced["generation"], ready["generation"]);
        // The text changes again before the worker gets a chance to start.
        node.store
            .with_connection(|db| {
                db.execute(
                    "UPDATE chat_messages SET text='password: example' WHERE chat_id=?1 AND id=2",
                    [&chat],
                )
            })
            .unwrap();
        tokio::task::yield_now().await;
        let protected = node.ensure(&chat);
        assert_ne!(protected["generation"], replaced["generation"]);
        let abstained = node.settled(&chat).await;
        assert_eq!(abstained["status"], "abstained");
        assert_eq!(node.ensure(&chat), abstained);
        assert!(abstained["suggestion"].is_null());
    }

    #[tokio::test]
    async fn identical_chat_ids_cannot_share_results_or_actions_across_groups() {
        let node = Node::new();
        let chat = node.chat("demo");
        node.call("configure", node.config(true)).unwrap();
        let groups = node.host.snapshot().plugins["settings"].clone();
        let old_request = node.request(&chat, "old-client");
        node.ensure(&chat);
        let first = node.settled(&chat).await;
        assert_eq!(first["status"], "ready");

        node.host
            .publish("settings", json!({"scope": "b".repeat(64), "themes": {}}))
            .unwrap();
        assert_eq!(
            node.call("ensure", old_request),
            Err(ActionError::Unavailable)
        );
        assert_eq!(node.show(&chat)["status"], "idle");
        node.ensure(&chat);
        let second = node.settled(&chat).await;
        assert_eq!(second["status"], "ready");
        assert_ne!(first["generation"], second["generation"]);
        let stale = json!({"id": chat, "generation": second["generation"]});
        node.call("dismiss", stale.clone()).unwrap();

        node.host.publish("settings", groups).unwrap();
        assert_eq!(node.ensure(&chat), first);
        assert_eq!(
            node.call("regenerate", stale),
            Err(ActionError::Unavailable)
        );
        assert_eq!(node.show(&chat), first);
    }

    #[tokio::test]
    async fn a_provider_is_never_substituted_and_only_the_selected_model_can_run() {
        let node = Node::new();
        let chat = node.chat("none");
        node.call("configure", node.config(true)).unwrap();
        node.ensure(&chat);
        let original = node.settled(&chat).await;
        assert_eq!(original["status"], "abstained");
        assert_eq!(original["model"], "none");
        let mut separate = node.config(true);
        separate["selection"] = json!({"provider":"claude-code","model":"demo"});
        assert_eq!(
            node.call("configure", separate.clone()),
            Err(ActionError::Unavailable)
        );
        assert_eq!(node.ensure(&chat), original);
        node.call("models", json!({"provider":"codex"})).unwrap();
        separate["selection"] = json!({"provider":"codex","model":"demo"});
        node.call("configure", separate).unwrap();
        node.ensure(&chat);
        let fixed = node.settled(&chat).await;
        assert_eq!(fixed["model"], "demo");
        assert_eq!(fixed["status"], "ready");
        assert_ne!(fixed["generation"], original["generation"]);
        let store = node.store.clone();
        drop(node);
        let node = Node::open(store);
        assert_eq!(node.ensure(&chat), fixed);
        let mut adjusted = node.config(true);
        adjusted["selection"] = json!({"provider":"codex","model":"demo"});
        adjusted["contextCharacters"] = json!(4_000);
        assert_eq!(
            node.call("configure", adjusted.clone()),
            Err(ActionError::Unavailable)
        );
        node.call("models", json!({"provider":"codex"})).unwrap();
        node.call("configure", adjusted).unwrap();
        assert_eq!(node.show(&chat)["status"], "idle");
    }

    #[tokio::test]
    async fn a_pause_or_disabled_installation_stops_inflight_predictions() {
        let node = Node::new();
        node.call("configure", node.config(true)).unwrap();
        let a = node.chat("slow");
        let b = node.chat("slow");
        call(
            &node.host,
            "concurrency-limit",
            "update",
            json!({"globalLimit":1}),
        )
        .unwrap();
        let started = node.ensure(&a);
        assert_eq!(started["status"], "generating");
        assert_eq!(node.ensure(&b)["status"], "paused");
        tokio::task::yield_now().await;
        call(
            &node.host,
            "concurrency-limit",
            "update",
            json!({"globalLimit":0}),
        )
        .unwrap();
        let cancelled = node.settled(&a).await;
        assert_eq!(cancelled["generation"], started["generation"]);
        assert_eq!(cancelled["status"], "cancelled");
        call(
            &node.host,
            "concurrency-limit",
            "update",
            json!({"globalLimit":null}),
        )
        .unwrap();
        assert_eq!(node.ensure(&a), cancelled);
        node.ensure(&b);
        tokio::task::yield_now().await;
        call(&node.host, "plugins", "disable", json!({"id":ID})).unwrap();
        tokio::task::yield_now().await;
        assert_eq!(
            node.call("show", json!({"id":b})),
            Err(ActionError::Unavailable)
        );
        call(&node.host, "plugins", "enable", json!({"id":ID})).unwrap();
        assert_eq!(node.ensure(&b)["status"], "cancelled");

        let c = node.chat("slow");
        node.ensure(&c);
        tokio::task::yield_now().await;
        call(&node.host, "providers", "disable", json!({"id":"codex"})).unwrap();
        tokio::task::yield_now().await;
        assert!(node.call("show", json!({"id": c})).is_err());
        call(&node.host, "providers", "enable", json!({"id":"codex"})).unwrap();
        assert_eq!(node.ensure(&c)["status"], "cancelled");
    }

    #[tokio::test]
    async fn owner_enforces_scope_turn_budget_model_and_pause() {
        let node = Node::new();
        let chat = node.chat("demo");
        for limit in [3999, 120001] {
            let mut bad = node.config(true);
            bad["contextCharacters"] = json!(limit);
            assert_eq!(
                node.call("configure", bad),
                Err(ActionError::InvalidPayload)
            );
        }
        let mut bad = node.config(true);
        bad["selection"] = json!({"provider":"codex","model":"unlisted"});
        assert_eq!(node.call("configure", bad), Err(ActionError::Unavailable));
        let mut separate = node.config(true);
        separate["selection"] = json!({"provider":"codex","model":"demo"});
        assert_eq!(
            node.call("configure", separate.clone()),
            Err(ActionError::Unavailable)
        );
        node.call("models", json!({"provider":"codex"})).unwrap();
        node.call("configure", separate).unwrap();
        // Another built-in feature may be using the shared text workers.
        let reservations = node
            .runtime
            .text_slots
            .clone()
            .try_acquire_many_owned(2)
            .unwrap();
        assert_eq!(
            node.call("ensure", node.request(&chat, "busy")),
            Err(ActionError::Busy)
        );
        assert_eq!(node.show(&chat)["status"], "idle");
        drop(reservations);
        for (field, value) in [
            ("scope", json!("unrelated")),
            ("revision", json!(0)),
            ("turnId", json!("old")),
            ("text", json!("do not accept arbitrary input")),
        ] {
            let mut bad = node.request(&chat, "id");
            bad[field] = value;
            assert!(node.call("ensure", bad).is_err());
        }
        call(
            &node.host,
            "concurrency-limit",
            "update",
            json!({"globalLimit":0}),
        )
        .unwrap();
        assert_eq!(node.ensure(&chat)["status"], "paused");
        call(
            &node.host,
            "concurrency-limit",
            "update",
            json!({"globalLimit":null}),
        )
        .unwrap();
        call(
            &node.host,
            "chats",
            "archive",
            json!({"id":chat,"archived":true}),
        )
        .unwrap();
        assert_eq!(node.ensure(&chat)["status"], "idle");
        call(
            &node.host,
            "chats",
            "archive",
            json!({"id":chat,"archived":false}),
        )
        .unwrap();
        call(
            &node.host,
            "chats",
            "send",
            json!({"id":chat,"text":"Another message."}),
        )
        .unwrap();
        assert_eq!(node.ensure(&chat)["status"], "idle");
    }
}
