use super::*;

// No real CLI. The mock reports the mode received by both the session and
// the turn, and can fail a first attempt so retry exercises thread/resume.
pub(super) const MODES: &str = r#"
policy() {
    case "$1" in
        *'"permissionMode":"full"'*) echo full ;;
        *'"permissionMode":"accept-edits"'*) echo accept-edits ;;
        *'"permissionMode":"auto"'*) echo auto ;;
        *) exit 8 ;;
    esac
}
read -r _ || exit 1
echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":2,"capabilities":{"grammarVersions":[3,3],"fork":"tip"}}}'
read -r session || exit 2
case "$session" in
    *thread/fork*) echo '{"jsonrpc":"2.0","id":2,"result":{"providerThreadId":"child"}}'; exit ;;
    *thread/start*) kind=first; native=origin ;;
    *thread/resume*child*) kind=resume; native=child ;;
    *thread/resume*origin*) kind=resume; native=origin ;;
    *) exit 3 ;;
esac
selected=$(policy "$session") || exit 4
echo '{"jsonrpc":"2.0","id":2,"result":{"providerThreadId":"'"$native"'"}}'
read -r turn || exit 5
[ "$selected" = "$(policy "$turn")" ] || exit 6
case "$kind/$turn" in
    first/*computer-events*)
       echo '{"jsonrpc":"2.0","method":"thread/delta","params":{"deltas":[{"kind":"item.open","key":{"providerItemId":"ui"},"item":{"type":"mcpToolCall","tool":"computer_use"}},{"kind":"item.progress","key":{"providerItemId":"ui"},"message":"Inspecting a synthetic window","item":{"type":"mcpToolCall","tool":"computer_use"}}]}}'
       echo '{"jsonrpc":"2.0","method":"thread/delta","params":{"deltas":[{"kind":"item.close","key":{"providerItemId":"ui"},"item":{"type":"mcpToolCall","tool":"computer_use","result":"Synthetic window contents"}}]}}' ;;
    first/*fail-first*)
       echo '{"jsonrpc":"2.0","method":"thread/delta","params":{"deltas":[{"kind":"turn.boundary","status":"failed"}]}}'; exit ;;
esac
echo '{"jsonrpc":"2.0","method":"thread/delta","params":{"deltas":[{"kind":"item.textDelta","channel":"agentMessage","text":"'"$kind-$selected"'"},{"kind":"turn.boundary","status":"completed"}]}}'
"#;

fn bridge(kind: Kind) -> Server {
    let engine = Engine::with_bridge(ProviderConfig {
        builtins: false,
        providers: vec![Agent {
            id: "test".into(),
            name: "Policy probe".into(),
            kind,
            command: "/bin/sh".into(),
            args: vec!["-c".into(), MODES.into()],
            ..Default::default()
        }],
        ..Default::default()
    })
    .unwrap();
    Server::in_memory_with_providers(Config::local(), engine).unwrap()
}

fn run(id: &str, key: &str, text: &str, mode: Option<&str>) -> Action {
    let mut request = providers(
        "send",
        json!({"id":id, "requestId":key, "provider":"test", "text":text}),
    );
    if let Some(mode) = mode {
        request.payload["permissionMode"] = json!(mode);
    }
    request
}

fn reply(host: &Host, id: &str) -> String {
    host.dispatch(action("chats", "messages", json!({"id":id})))
        .unwrap()["messages"]
        .as_array()
        .unwrap()
        .last()
        .unwrap()["text"]
        .as_str()
        .unwrap()
        .to_owned()
}

#[tokio::test]
async fn unsupported_and_malformed_grants_never_record_a_message_or_reserve_its_request_id() {
    for (owner, modes, unsupported) in [
        (server(), json!([]), "full"),
        (bridge(Kind::Pi), json!([]), "accept-edits"),
        (bridge(Kind::Acp), json!(["accept-edits", "full"]), "auto"),
        (
            bridge(Kind::Codex),
            json!(["accept-edits", "auto", "full"]),
            "unsupported",
        ),
    ] {
        let host = &owner.host;
        let id = chat(host);
        let list = host.dispatch(providers("list", Value::Null)).unwrap();
        assert_eq!(list[0]["permissionModes"], modes);
        assert_eq!(host.snapshot().plugins["providers"]["items"], list);
        let file = "d22b92f4-5c0d-405e-b42b-b43d155f3967";
        host.dispatch(action(
            "chats",
            "upload",
            json!({
                "id":id, "uploadId":file, "name":"notes.txt",
                "mimeType":"text/plain", "offset":0, "size":2, "data":"aGk="
            }),
        ))
        .unwrap();
        let prepared = || {
            let mut action = run(&id, "invalid", "sample", None);
            action.payload["attachments"] = json!([file]);
            action
        };
        let before = host.snapshot();
        for mode in [
            json!(unsupported),
            json!("Full"),
            json!(true),
            json!({"permissionMode":"full"}),
        ] {
            let mut request = prepared();
            request.payload["permissionMode"] = mode;
            assert_eq!(host.dispatch(request), Err(ActionError::InvalidPayload));
        }
        for field in [
            "permissionMode",
            "permissionScope",
            "approvalReviewer",
            "permissionEscalation",
        ] {
            let mut request = prepared();
            request.payload["sessionOptions"] = json!({(field):"full"});
            assert_eq!(host.dispatch(request), Err(ActionError::InvalidPayload));
        }
        assert_eq!(host.snapshot(), before);
        assert_eq!(host.snapshot().plugins["chats"][0]["messageCount"], 0);
        if list[0]["kind"] == "pi" {
            let accepted = host.dispatch(prepared()).unwrap();
            assert_eq!(accepted["id"], 1);
            assert_eq!(accepted["attachments"][0]["id"], file);
            wait(host, &id, "completed").await;
        }
    }
}

#[tokio::test]
async fn two_clients_see_the_selected_mode_and_subsequent_prompts_and_forks_are_unprivileged() {
    let owner = bridge(Kind::Claude);
    let host = &owner.host;
    let id = chat(host);
    let (_tasks, first, second) = phones(&owner).await;
    timeout(Duration::from_secs(8), async {
        let modes = json!(["accept-edits", "auto", "full"]);
        let list = first
            .dispatch(providers("list", Value::Null))
            .await
            .unwrap();
        assert_eq!(list[0]["permissionModes"], modes);
        let first_run = run(&id, "initial", "hello", Some("full"));
        let receipt = first.dispatch(first_run.clone()).await.unwrap();
        let turn = remote_turn(&second, &id, "completed").await;
        assert_eq!(turn["permissionMode"], "full");
        assert_eq!(reply(host, &id), "first-full");
        assert_eq!(second.dispatch(first_run).await.unwrap(), receipt);
        for mode in [None, Some("auto"), Some("accept-edits")] {
            assert_eq!(
                second.dispatch(run(&id, "initial", "hello", mode)).await,
                Err(ActionError::InvalidPayload)
            );
        }
        let fork = providers(
            "fork",
            json!({"id":id, "turnId":turn["id"], "requestId":"branch", "title":"Branch"}),
        );
        let branch = first.dispatch(fork).await.unwrap();
        let child = branch["id"].as_str().unwrap();
        let forked = wait(host, child, "completed").await;
        assert!(forked.get("permissionMode").is_none());
        for (chat, key) in [(&id[..], "resume"), (child, "branch-resume")] {
            second.dispatch(run(chat, key, "next", None)).await.unwrap();
            let next = wait(host, chat, "completed").await;
            assert!(next.get("permissionMode").is_none());
            assert_eq!(reply(host, chat), "resume-accept-edits");
        }
        let details = first
            .dispatch(providers("details", json!({"id":id,"turnId":turn["id"]})))
            .await
            .unwrap();
        assert_eq!(details["permissionMode"], "full");
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn retry_uses_only_a_new_explicit_grant_even_when_resuming_a_full_access_session() {
    let owner = bridge(Kind::Claude);
    let host = &owner.host;
    for (n, mode) in [None, Some("auto"), Some("accept-edits"), Some("full")]
        .into_iter()
        .enumerate()
    {
        let id = chat(host);
        let first = run(&id, &format!("first-{n}"), "fail-first", Some("full"));
        host.dispatch(first).unwrap();
        let failed = wait(host, &id, "failed").await;
        assert_eq!(failed["permissionMode"], "full");
        let retry = |value: Option<&str>| {
            let mut request = providers(
                "retry",
                json!({"id":id,"turnId":failed["id"],"requestId":format!("retry-{n}")}),
            );
            if let Some(value) = value {
                request.payload["permissionMode"] = json!(value);
            }
            host.dispatch(request)
        };
        let before = host.snapshot();
        assert_eq!(retry(Some("unsupported")), Err(ActionError::InvalidPayload));
        assert_eq!(host.snapshot(), before);
        let receipt = retry(mode).unwrap();
        let current = wait(host, &id, "completed").await;
        assert_eq!(current["permissionMode"], json!(mode));
        assert_eq!(current["retryOf"], failed["id"]);
        assert_eq!(
            reply(host, &id),
            format!("resume-{}", mode.unwrap_or("accept-edits"))
        );
        assert_eq!(retry(mode).unwrap(), receipt);
        let other = if mode.is_some() { None } else { Some("full") };
        assert_eq!(retry(other), Err(ActionError::InvalidPayload));
    }
}
