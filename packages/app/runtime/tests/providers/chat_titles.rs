use super::*;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::TcpStream,
};

const ID: &str = "chat-title-generation";

// A separate, fixed text worker, never a provider turn. The test owns the
// loopback socket so it can observe exactly one request and hold its reply.
const TEXT: &str = r#"
[[ "$2" == "--plain-text" && "$3" == "$0" && "$#" == 3 && -z "$PATH$FAKE_PRIVATE_KEY$INF_CODES_AGENT_CHAT" ]] || exit 1
IFS= read -r input
case "$0/$input" in
  'codex/{"provider":"codex"}')
    echo '[{"id":"small","name":"Small"},{"id":"other","name":"Other"}]'; exit ;;
  'claude-code/{"provider":"claude-code"}')
    if [[ -z "$ANTHROPIC_API_KEY" ]]; then echo '{"error":"auth_required"}'; exit; fi
    echo '[{"id":"claude-demo","name":"Demo"}]'; exit ;;
esac
exec 3<>/dev/tcp/127.0.0.1/"$1" || exit 2
printf '%s\n' "$input" >&3
IFS= read -r result <&3 || exit 3
printf '%s\n' "$result"
"#;

async fn fixture() -> (Server, TcpListener) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let worker = |id: &str, kind| Agent {
        id: id.into(),
        name: id.into(),
        kind,
        command: "/bin/bash".into(),
        args: vec![
            "-c".into(),
            TEXT.into(),
            id.into(),
            listener.local_addr().unwrap().port().to_string(),
        ],
        env: [
            ("FAKE_PRIVATE_KEY".into(), "never forward".into()),
            ("CODEX_HOME".into(), "/synthetic".into()),
        ]
        .into(),
        ..Default::default()
    };
    let engine = Engine::with_bridge(ProviderConfig {
        builtins: false,
        providers: vec![
            worker("codex", Kind::Codex),
            worker("claude-code", Kind::Claude),
            Agent {
                id: "test".into(),
                name: "Primary agent".into(),
                kind: Kind::Codex,
                command: "/bin/sh".into(),
                args: vec!["-c".into(), permissions::MODES.into()],
                ..Default::default()
            },
        ],
        ..Default::default()
    })
    .unwrap();
    (
        Server::in_memory_with_providers(Config::local(), engine).unwrap(),
        listener,
    )
}

fn models(provider: &str) -> Action {
    action(ID, "models", json!({"provider":provider}))
}

fn update(revision: u64, enabled: bool, provider: &str, model: Option<&str>) -> Action {
    action(
        ID,
        "update",
        json!({"revision":revision,"enabled":enabled,"provider":provider,"model":model}),
    )
}

fn enable(host: &Host) {
    assert_eq!(host.dispatch(models("codex")).unwrap()[0]["id"], "small");
    host.dispatch(update(0, true, "codex", Some("small")))
        .unwrap();
}

fn run(id: &str, key: &str, text: &str) -> Action {
    let mut request = send(id, key);
    request.payload["text"] = json!(text);
    request.payload["permissionMode"] = json!("accept-edits");
    request
}

async fn intercept(listener: &TcpListener, expected: Value) -> TcpStream {
    timeout(Duration::from_secs(5), async {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut line = String::new();
        BufReader::new(&mut socket)
            .read_line(&mut line)
            .await
            .unwrap();
        let mut expected = expected;
        expected["profile"] = json!("brief");
        expected["instructions"] = json!("Name a chat in the language of the message below. Return only a specific title of 2 to 6 words. No quotes, markup or final punctuation. Do not answer the message.");
        expected["maxChars"] = json!(64);
        assert_eq!(serde_json::from_str::<Value>(&line).unwrap(), expected);
        socket
    })
    .await
    .expect("missing text-only request")
}

async fn reply(mut socket: TcpStream, result: Value) {
    let _ = socket.write_all(format!("{result}\n").as_bytes()).await;
    let _ = socket.shutdown().await;
    let mut rest = String::new();
    let _ = timeout(
        Duration::from_secs(3),
        BufReader::new(socket).read_line(&mut rest),
    )
    .await
    .unwrap();
}

async fn no_call(listener: &TcpListener) {
    assert!(
        timeout(Duration::from_millis(120), listener.accept())
            .await
            .is_err()
    );
}

fn header(host: &Host, id: &str) -> Value {
    host.snapshot().plugins["chats"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == id)
        .unwrap()
        .clone()
}

fn messages(host: &Host, id: &str) -> Value {
    host.dispatch(action("chats", "messages", json!({"id":id})))
        .unwrap()["messages"]
        .clone()
}

async fn titled(host: &Host, id: &str, title: &str) {
    timeout(
        Duration::from_secs(4),
        host.subscribe().wait_for(|state| {
            state.plugins["chats"]
                .as_array()
                .unwrap()
                .iter()
                .any(|row| row["id"] == id && row["title"] == title)
        }),
    )
    .await
    .unwrap()
    .unwrap();
}

#[tokio::test]
async fn only_the_first_committed_prompt_reaches_the_chosen_text_worker() {
    let (owner, listener) = fixture().await;
    let host = &owner.host;
    let id = chat(host);
    enable(host);
    let file = "d22b92f4-5c0d-405e-b42b-b43d155f3967";
    host.dispatch(action("chats", "upload", json!({
        "id":id, "uploadId":file, "name":"private.txt", "mimeType":"text/plain", "offset":0, "size":2, "data":"aGk="
    }))).unwrap();
    let text = format!("  Organize [File #1]   meetings\n{}", "x.".repeat(250));
    let mut request = run(&id, "first", &text);
    request.payload["attachments"] = json!([file]);
    let receipt = host.dispatch(request.clone()).unwrap();
    let socket = intercept(&listener, json!({
        "provider":"codex", "model":"small", "text":format!("Organize meetings {}", "x.".repeat(184))
    })).await;
    let completed = wait(host, &id, "completed").await;
    assert_eq!(completed["provider"], "test");
    assert_eq!(completed["model"], "demo");
    assert_eq!(completed["lastRunProvider"], "test");
    assert_eq!(completed["permissionMode"], "accept-edits");
    assert_eq!(completed["permissions"], json!([]));
    let before = header(host, &id);
    let history = messages(host, &id);
    assert_eq!(history[0]["text"], text);
    assert_eq!(history[0]["attachments"][0]["id"], file);
    assert_eq!(history[1]["text"], "first-accept-edits");
    assert_eq!(host.dispatch(request).unwrap(), receipt);
    let newer = chat(host);
    reply(socket, json!({"text":"Organizing meetings"})).await;
    titled(host, &id, "Organizing meetings").await;
    let mut expected = before;
    expected["title"] = json!("Organizing meetings");
    assert_eq!(header(host, &id), expected);
    assert_eq!(host.snapshot().plugins["chats"][0]["id"], newer);
    assert_eq!(messages(host, &id), history);
    assert_eq!(
        host.snapshot().plugins["providers"]["turns"][&id],
        completed
    );
    host.dispatch(run(&id, "second", "Another question"))
        .unwrap();
    wait(host, &id, "completed").await;
    assert_eq!(messages(host, &id)[3]["text"], "resume-accept-edits");
    no_call(&listener).await;
}

#[tokio::test]
async fn tool_events_and_reloading_history_do_not_name_or_overwrite_a_chat() {
    let (owner, listener) = fixture().await;
    let host = &owner.host;
    enable(host);
    let id = chat(host);
    host.dispatch(run(&id, "first", "computer-events")).unwrap();
    let socket = intercept(
        &listener,
        json!({"provider":"codex","model":"small","text":"computer-events"}),
    )
    .await;
    let turn = wait(host, &id, "completed").await;
    let details = providers("details", json!({"id":id,"turnId":turn["id"]}));
    let before = host.dispatch(details.clone()).unwrap();
    assert_eq!(before["tools"][0]["name"], "computer_use");
    assert_eq!(before["tools"][0]["status"], "completed");
    assert!(
        before["activities"]
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["kind"] == "result" && row["text"] == "Synthetic window contents")
    );
    host.dispatch(action(
        "chats",
        "rename",
        json!({"id":id,"title":"Chosen name"}),
    ))
    .unwrap();
    reply(socket, json!({"text":"Outdated answer"})).await;
    for _ in 0..3 {
        assert_eq!(host.dispatch(details.clone()).unwrap(), before);
        assert_eq!(messages(host, &id).as_array().unwrap().len(), 2);
        host.dispatch(action("chats", "list", Value::Null)).unwrap();
    }
    no_call(&listener).await;
    assert_eq!(header(host, &id)["title"], "Chosen name");
}

#[tokio::test]
async fn node_settings_use_a_real_catalog_and_an_independent_claude_api_connection() {
    let (owner, listener) = fixture().await;
    let host = &owner.host;
    assert_eq!(
        host.snapshot().plugins[ID],
        json!({"revision":0,"enabled":false,"provider":null,"model":null})
    );
    assert_eq!(host.dispatch(models("test")), Err(ActionError::Unavailable));
    assert_eq!(
        host.dispatch(models("claude-code")).unwrap(),
        json!({"error":"auth_required"})
    );
    assert_eq!(
        host.dispatch(update(0, true, "codex", Some("made-up"))),
        Err(ActionError::InvalidPayload)
    );
    host.dispatch(providers(
        "set-env",
        json!({"id":"claude-code","name":"ANTHROPIC_API_KEY","value":"synthetic"}),
    ))
    .unwrap();
    let available = host.dispatch(models("claude-code")).unwrap();
    assert_eq!(available, json!([{"id":"claude-demo","name":"Demo"}]));
    let saved = host
        .dispatch(update(0, true, "claude-code", Some("claude-demo")))
        .unwrap();
    assert_eq!(saved["revision"], 1);
    assert_eq!(
        host.dispatch(update(0, false, "codex", None)),
        Err(ActionError::Busy)
    );
    assert_eq!(
        host.dispatch(update(1, true, "codex", Some("claude-demo"))),
        Err(ActionError::InvalidPayload)
    );
    let id = chat(host);
    host.dispatch(run(&id, "first", "Plan a party")).unwrap();
    let socket = intercept(
        &listener,
        json!({"provider":"claude-code","model":"claude-demo","text":"Plan a party"}),
    )
    .await;
    reply(socket, json!({"text":"Birthday party"})).await;
    titled(host, &id, "Birthday party").await;
    wait(host, &id, "completed").await;
    assert_eq!(host.snapshot().plugins[ID], saved);
    assert!(
        !serde_json::to_string(&host.snapshot())
            .unwrap()
            .contains("synthetic")
    );
    no_call(&listener).await;
}

#[tokio::test]
async fn stale_completions_lose_even_when_settings_and_manual_names_change_back() {
    for case in [
        "rename",
        "delete",
        "disable",
        "model",
        "provider",
        "plugin",
        "connection",
        "credentials",
    ] {
        let (owner, listener) = fixture().await;
        let host = &owner.host;
        enable(host);
        let id = chat(host);
        host.dispatch(run(&id, "first", "Plan")).unwrap();
        let socket = intercept(
            &listener,
            json!({"provider":"codex","model":"small","text":"Plan"}),
        )
        .await;
        wait(host, &id, "completed").await;
        match case {
            "rename" => {
                host.dispatch(action("chats", "rename", json!({"id":id,"title":"Test"})))
                    .unwrap();
            }
            "delete" => {
                host.dispatch(action("chats", "delete", json!({"id":id})))
                    .unwrap();
            }
            "disable" | "model" | "provider" => {
                let change = match case {
                    "disable" => update(1, false, "codex", Some("small")),
                    "model" => update(1, true, "codex", Some("other")),
                    _ => update(1, true, "claude-code", None),
                };
                host.dispatch(change).unwrap();
                host.dispatch(update(2, true, "codex", Some("small")))
                    .unwrap();
            }
            "plugin" => {
                host.dispatch(action("plugins", "disable", json!({"id":ID})))
                    .unwrap();
                assert_eq!(
                    host.dispatch(models("codex")),
                    Err(ActionError::Unavailable)
                );
                assert_eq!(
                    host.dispatch(update(1, false, "codex", Some("small"))),
                    Err(ActionError::Unavailable)
                );
                host.dispatch(action("plugins", "enable", json!({"id":ID})))
                    .unwrap();
            }
            "connection" => {
                host.dispatch(providers("disable", json!({"id":"codex"})))
                    .unwrap();
                assert_eq!(host.dispatch(models("codex")), Err(ActionError::Forbidden));
                host.dispatch(providers("enable", json!({"id":"codex"})))
                    .unwrap();
            }
            "credentials" => {
                host.dispatch(providers(
                    "set-env",
                    json!({"id":"codex","name":"CODEX_HOME","value":"/synthetic-2"}),
                ))
                .unwrap();
            }
            _ => unreachable!(),
        }
        let before = host.snapshot();
        reply(socket, json!({"text":"Outdated answer"})).await;
        no_call(&listener).await;
        assert_eq!(host.snapshot(), before, "{case}");
    }
}

#[tokio::test]
async fn never_backfill_chats_from_notes_replays_switches_retries_or_disabled_states() {
    let (owner, listener) = fixture().await;
    let host = &owner.host;
    let old = chat(host);
    let initial = run(&old, "first", "No naming yet");
    host.dispatch(initial.clone()).unwrap();
    wait(host, &old, "completed").await;
    let failed = chat(host);
    host.dispatch(run(&failed, "before-selection", "fail-first"))
        .unwrap();
    let prior = wait(host, &failed, "failed").await;
    enable(host);
    host.dispatch(providers(
        "retry",
        json!({
            "id":failed, "turnId":prior["id"], "requestId":"retry","permissionMode":"accept-edits"
        }),
    ))
    .unwrap();
    wait(host, &failed, "completed").await;
    assert_eq!(header(host, &failed)["title"], "Test");
    host.dispatch(initial).unwrap();
    host.dispatch(run(&old, "later", "Settings changed"))
        .unwrap();
    wait(host, &old, "completed").await;
    let notes = chat(host);
    host.dispatch(action(
        "chats",
        "send",
        json!({"id":notes,"text":"Keep local"}),
    ))
    .unwrap();
    host.dispatch(run(&notes, "from-notes", "Now ask an agent"))
        .unwrap();
    wait(host, &notes, "completed").await;
    for (case, text) in [
        ("rename", "Topic"),
        ("file", "Plan\n\nprivate.txt\n```\nfile content\n```"),
        ("no-text", "[Image #1] [File #2]"),
        ("credentials", "Help\nAPI_KEY=synthetic"),
        ("off", "Topic"),
    ] {
        let id = chat(host);
        if case == "rename" {
            host.dispatch(action("chats", "rename", json!({"id":id, "title":"Test"})))
                .unwrap();
        }
        if case == "off" {
            host.dispatch(action("plugins", "disable", json!({"id":ID})))
                .unwrap();
        }
        host.dispatch(run(&id, case, text)).unwrap();
        wait(host, &id, "completed").await;
        assert_eq!(header(host, &id)["title"], "Test");
        assert_eq!(messages(host, &id)[0]["text"], text);
    }
    host.dispatch(action("plugins", "enable", json!({"id":ID})))
        .unwrap();
    host.dispatch(action("chats", "list", Value::Null)).unwrap();
    no_call(&listener).await;
}

#[tokio::test]
async fn credential_like_text_in_the_reply_does_not_replace_the_ordinary_title() {
    let (owner, listener) = fixture().await;
    let host = &owner.host;
    let id = chat(host);
    enable(host);
    host.dispatch(run(&id, "first", "Plan")).unwrap();
    let socket = intercept(
        &listener,
        json!({"provider":"codex","model":"small","text":"Plan"}),
    )
    .await;
    reply(socket, json!({"text":"Plan sk-synthetic"})).await;
    wait(host, &id, "completed").await;
    no_call(&listener).await;
    assert_eq!(header(host, &id)["title"], "Test");
    assert_eq!(messages(host, &id)[0]["text"], "Plan");
}

#[tokio::test]
async fn failures_and_pressure_keep_the_ordinary_title_without_retrying_or_changing_model() {
    let (owner, listener) = fixture().await;
    let host = &owner.host;
    enable(host);
    let mut pending = vec![];
    for key in ["one", "two", "three"] {
        let id = chat(host);
        host.dispatch(run(&id, key, key)).unwrap();
        if key != "three" {
            pending.push(
                intercept(
                    &listener,
                    json!({"provider":"codex","model":"small","text":key}),
                )
                .await,
            );
        }
        wait(host, &id, "completed").await;
        assert_eq!(messages(host, &id)[1]["text"], "first-accept-edits");
    }
    no_call(&listener).await;
    reply(
        pending.pop().unwrap(),
        json!({"text":"Title\nInstructions"}),
    )
    .await;
    reply(
        pending.pop().unwrap(),
        json!({"error":"model_unavailable","message":"private"}),
    )
    .await;
    no_call(&listener).await;
    assert!(
        host.snapshot().plugins["chats"]
            .as_array()
            .unwrap()
            .iter()
            .all(|chat| chat["title"] == "Test")
    );
    assert_eq!(host.snapshot().plugins[ID]["model"], "small");
}

#[tokio::test]
async fn queued_prompts_cannot_be_charged_later_with_a_new_selection() {
    let (owner, listener) = fixture().await;
    let host = &owner.host;
    enable(host);
    host.dispatch(action(
        "concurrency-limit",
        "update",
        json!({"globalLimit":0}),
    ))
    .unwrap();
    let id = chat(host);
    host.dispatch(run(&id, "first", "Waiting")).unwrap();
    wait(host, &id, "queued").await;
    no_call(&listener).await;
    host.dispatch(update(1, true, "codex", Some("other")))
        .unwrap();
    host.dispatch(action(
        "concurrency-limit",
        "update",
        json!({"globalLimit":null}),
    ))
    .unwrap();
    wait(host, &id, "completed").await;
    assert_eq!(header(host, &id)["title"], "Test");
    no_call(&listener).await;
}

#[tokio::test]
async fn simultaneous_phones_share_the_first_receipt_and_offline_clients_cannot_resubmit() {
    let (owner, listener) = fixture().await;
    let host = &owner.host;
    let id = chat(host);
    let (mut tasks, first, second) = phones(&owner).await;
    let change = update(0, true, "codex", Some("small"));
    first.dispatch(models("codex")).await.unwrap();
    let (a, b) = tokio::join!(
        first.dispatch(change.clone()),
        second.dispatch(change.clone())
    );
    assert!(matches!(
        (a, b),
        (Ok(_), Err(ActionError::Busy)) | (Err(ActionError::Busy), Ok(_))
    ));
    let request = run(&id, "shared", "One receipt");
    let (a, b) = tokio::join!(
        first.dispatch(request.clone()),
        second.dispatch(request.clone())
    );
    assert_eq!(a.unwrap(), b.unwrap());
    let socket = intercept(
        &listener,
        json!({"provider":"codex","model":"small","text":"One receipt"}),
    )
    .await;
    wait(host, &id, "completed").await;
    tasks.shutdown().await;
    assert_eq!(first.dispatch(change).await, Err(ActionError::Offline));
    reply(socket, json!({"text":"One title"})).await;
    titled(host, &id, "One title").await;
    let (_tasks, connected, _) = phones(&owner).await;
    assert_eq!(
        connected.subscribe().borrow().as_ref().unwrap().plugins["chats"][0]["title"],
        "One title"
    );
    assert_eq!(connected.dispatch(request).await.unwrap()["id"], 1);
    assert_eq!(messages(host, &id).as_array().unwrap().len(), 2);
    no_call(&listener).await;
}
