use super::*;

// Emulate a protocol-v2 provider. It fails the turn if it receives field
// values or if an untrusted tool can choose a different chat.
const AGENT: &str = r#"
read -r _ || exit 1
echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":2,"capabilities":{"grammarVersions":[3,3]}}}'
read -r init || exit 2
echo '{"jsonrpc":"2.0","id":2,"result":{"providerThreadId":"session"}}'
read -r _ || exit 3
case "$init" in
  *'"name":"request_secrets"'*) ;;
  *'secret request'*) exit 4 ;;
  *) echo '{"jsonrpc":"2.0","method":"thread/delta","params":{"deltas":[{"kind":"item.textDelta","channel":"agentMessage","text":"absent"},{"kind":"turn.boundary","status":"completed"}]}}'; exit ;;
esac
test -n "$INF_CODES_AGENT_CHAT" && test -n "$INF_CODES_AGENT_TURN" || exit 5
echo '{"jsonrpc":"2.0","method":"thread/delta","params":{"deltas":[{"kind":"turn.open","providerTurnId":"turn"}]}}'
echo '{"jsonrpc":"2.0","id":10,"method":"item/tool/call","params":{"threadId":"'"$INF_CODES_AGENT_CHAT"'","providerThreadId":"session","turnId":"turn","tool":"request_secrets","callId":"first","arguments":{"chatId":"other","names":["KEY"],"writeEnv":".env"}}}'
read -r denied || exit 6
case "$denied" in *'"success":false'*) ;; *) exit 7 ;; esac
echo '{"jsonrpc":"2.0","id":11,"method":"item/tool/call","params":{"threadId":"'"$INF_CODES_AGENT_CHAT"'","providerThreadId":"session","turnId":"turn","tool":"request_secrets","callId":"second","arguments":{"names":["KEY"],"writeEnv":".env.local","purpose":"Fixture purpose"}}}'
read -r receipt || exit 8
case "$receipt" in
  *sample-user-input*|*'"values"'*) exit 9 ;;
  *'"success":false'*) result=cancelled ;;
  *'"success":true'*) case "$receipt" in *KEY*.env.local*|*.env.local*KEY*) result=saved ;; *) exit 10 ;; esac ;;
  *) exit 11 ;;
esac
echo '{"jsonrpc":"2.0","method":"thread/delta","params":{"deltas":[{"kind":"item.textDelta","channel":"agentMessage","text":"'"$result"'"},{"kind":"turn.boundary","status":"completed"}]}}'
"#;

fn owner() -> (Server, std::path::PathBuf) {
    let dir = tempfile::Builder::new()
        .prefix("inf-codes-provider-")
        .tempdir()
        .unwrap()
        .keep()
        .canonicalize()
        .unwrap();
    let engine = Engine::with_bridge(ProviderConfig {
        builtins: false,
        cwd: Some(dir.clone()),
        providers: vec![Agent {
            id: "test".into(),
            name: "Secrets probe".into(),
            kind: Kind::Pi,
            command: "/bin/sh".into(),
            args: vec!["-c".into(), AGENT.into()],
            ..Default::default()
        }],
    })
    .unwrap();
    (
        Server::in_memory_with_providers(Config::local(), engine).unwrap(),
        dir,
    )
}

#[tokio::test]
async fn phone_can_submit_the_tool_form_once_without_exposing_values_to_the_provider_or_history() {
    let (owner, dir) = owner();
    let host = &owner.host;
    let project_root = dir.join("project");
    std::fs::create_dir(&project_root).unwrap();
    let project = host
        .dispatch(action("projects", "create", json!({"path":project_root})))
        .unwrap();
    let created = host
        .dispatch(action(
            "chats",
            "create",
            json!({"title":"Test","projectId":project["id"]}),
        ))
        .unwrap();
    let id = created["id"].as_str().unwrap();
    let (_tasks, first, second) = phones(&owner).await;
    timeout(Duration::from_secs(8), async {
        first.dispatch(send(id, "remote")).await.unwrap();
        remote_turn(&second, id, "waiting").await;
        let snapshot = host.snapshot();
        assert!(
            !serde_json::to_string(&snapshot)
                .unwrap()
                .contains("Fixture purpose")
        );
        let key = json!({"chatId":id,"requestId":snapshot.plugins["secrets"][id]});
        let form = second
            .dispatch(action("secrets", "details", key.clone()))
            .await
            .unwrap();
        assert_eq!(form["path"], json!(project_root.join(".env.local")));
        assert_eq!(form["purpose"], "Fixture purpose");
        let mut input = key.clone();
        input["values"] = json!({"KEY":"sample-user-input"});
        let save = action("secrets", "submit", input);
        let (a, b) = tokio::join!(first.dispatch(save.clone()), second.dispatch(save));
        assert!(matches!(
            (&a, &b),
            (Ok(_), Err(ActionError::Unavailable)) | (Err(ActionError::Unavailable), Ok(_))
        ));
        let receipt = a.or(b).unwrap();
        assert_eq!(receipt["status"], "written");
        assert!(!receipt.to_string().contains("sample-user-input"));
        remote_turn(&second, id, "completed").await;
        let page = first
            .dispatch(action("chats", "messages", json!({"id":id})))
            .await
            .unwrap();
        assert_eq!(page["messages"][1]["text"], "saved");
        for text in [
            page.to_string(),
            serde_json::to_string(&host.snapshot()).unwrap(),
        ] {
            assert!(!text.contains("sample-user-input") && !text.contains("Fixture purpose"));
        }
        assert!(!dir.join(".env.local").exists());
        assert_eq!(
            std::fs::read_to_string(project_root.join(".env.local")).unwrap(),
            "KEY='sample-user-input'\n"
        );
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn stopping_the_turn_rejects_late_answers_even_while_cancellation_is_in_flight() {
    let (owner, dir) = owner();
    let host = &owner.host;
    let id = chat(host);
    host.dispatch(send(&id, "stop")).unwrap();
    let turn = wait(host, &id, "waiting").await;
    let request = host.snapshot().plugins["secrets"][&id].clone();
    host.dispatch(providers("cancel", json!({"id":id,"turnId":turn["id"]})))
        .unwrap();
    let late = action(
        "secrets",
        "submit",
        json!({
            "chatId":id, "requestId":request, "values":{"KEY":"late"}
        }),
    );
    assert_eq!(host.dispatch(late.clone()), Err(ActionError::Unavailable));
    wait(host, &id, "cancelled").await;
    assert_eq!(host.dispatch(late), Err(ActionError::Unavailable));
    assert!(!dir.join(".env.local").exists());
}

#[tokio::test]
async fn disabling_revokes_an_inflight_tool_and_omits_it_from_the_next_turn() {
    let (owner, dir) = owner();
    let host = &owner.host;
    let id = chat(host);
    host.dispatch(send(&id, "first")).unwrap();
    wait(host, &id, "waiting").await;
    host.dispatch(action("plugins", "disable", json!({"id":"secrets"})))
        .unwrap();
    wait(host, &id, "completed").await;
    let page = host
        .dispatch(action("chats", "messages", json!({"id":id})))
        .unwrap();
    assert_eq!(page["messages"][1]["text"], "cancelled");
    assert_eq!(host.snapshot().plugins["secrets"], json!({}));
    let next = chat(host);
    host.dispatch(send(&next, "second")).unwrap();
    wait(host, &next, "completed").await;
    let page = host
        .dispatch(action("chats", "messages", json!({"id":next})))
        .unwrap();
    assert_eq!(page["messages"][1]["text"], "absent");
    assert!(!dir.join(".env.local").exists());
}
