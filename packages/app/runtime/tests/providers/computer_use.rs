use super::*;
use futures_util::{SinkExt, StreamExt};
use inf_codes_sync::Outcome;
use ring::hmac;
use tokio::net::TcpStream;
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream, connect_async,
    tungstenite::{Message, client::IntoClientRequest},
};

const ID: &str = "computer-use";

// A direct app server restores its saved tool on every resume. Only a fresh
// grant in this specific Inf chat can turn such a request into an action.
const CODEX: &str = r#"
read -r _ || exit 1
echo '{"id":1,"result":{}}'
read -r _ && read -r open || exit 2
case "$open" in
    *thread/start*) case "$open" in *'"name":"inf_tab_read"'*) ;; *) exit 3 ;; esac ;;
    *thread/resume*) ;;
    *) exit 4 ;;
esac
echo '{"id":2,"result":{"thread":{"id":"native"}}}'
read -r start || exit 5
echo '{"id":3,"result":{"turn":{"id":"active"}}}'
echo '{"id":10,"method":"item/tool/call","params":{"threadId":"native","turnId":"active","callId":"saved","tool":"inf_tab_read","arguments":{}}}'
read -r answer || exit 6
case "$start" in
    *granted*) case "$answer" in *'"success":true'*) ;; *) exit 7 ;; esac ;;
    *) case "$answer" in *'"success":false'*) ;; *) exit 8 ;; esac ;;
esac
echo '{"method":"item/agentMessage/delta","params":{"threadId":"native","turnId":"active","delta":"done"}}'
echo '{"method":"turn/completed","params":{"threadId":"native","turn":{"id":"active","status":"completed"}}}'
"#;

// A fixed protocol-v2 adapter. The fixture never interprets input as a command.
// On resume it tries a previously saved tool even when Inf did not list it.
const BRIDGE: &str = r#"
complete() {
    echo '{"method":"thread/delta","params":{"deltas":[{"kind":"item.textDelta","channel":"agentMessage","text":"done"},{"kind":"turn.boundary","status":"completed"}]}}'
    exit 0
}
read -r _ || exit 1
echo '{"id":1,"result":{"protocolVersion":2,"capabilities":{"grammarVersions":[3,3]}}}'
read -r thread || exit 2
case "$thread" in
  *'"name":"inf_tab_read"'*) listed=yes ;;
  *) listed=no ;;
esac
case "$thread" in
  *'"name":"inf_window_'*|*'"name":"inf_tab_fill"'*|*'"name":"inf_tab_click"'*) exit 3 ;;
esac
echo '{"id":2,"result":{"providerThreadId":"native"}}'
read -r _ || exit 4
echo '{"method":"thread/delta","params":{"deltas":[{"kind":"turn.open","providerTurnId":"active"}]}}'
call_fixture_tool() {
    echo '{"id":'"$1"',"method":"item/tool/call","params":{"threadId":"'"$INF_CODES_AGENT_CHAT"'","providerThreadId":"'"$2"'","turnId":"active","callId":"call-'"$1"'","tool":"inf_tab_read","arguments":'"$3"'}}'
}
reject() {
    read -r answer || exit 5
    case "$answer" in *'"success":false'*) ;; *) exit 6 ;; esac
}
call_fixture_tool 80 other '{}'
reject
call_fixture_tool 81 native '{"owner":"other","chatId":"unrelated"}'
reject
call_fixture_tool 82 native '{}'
if [ "$listed" = no ]; then reject; complete; fi
if [ '%FLOW%' = withdraw ]; then
    echo '{"method":"notifications/cancelled","params":{"requestId":82}}'
    complete
fi
read -r reply || exit 7
if [ '%FLOW%' = allow ]; then
    case "$reply" in *'"success":true'*) ;; *) exit 8 ;; esac
    case "$reply" in *FixtureButton*) ;; *) exit 9 ;; esac
    case "$reply" in *secret-field*|*example.invalid*|*proof*) exit 10 ;; esac
else
    case "$reply" in *'"success":false'*) ;; *) exit 11 ;; esac
fi
complete
"#;

fn bridge(kind: Kind, flow: &str) -> Server {
    bridge_with(kind, BRIDGE.replace("%FLOW%", flow))
}

fn bridge_with(kind: Kind, script: String) -> Server {
    let dir = tempfile::Builder::new()
        .prefix("inf-use-provider-")
        .tempdir()
        .unwrap()
        .keep();
    let engine = Engine::with_bridge(ProviderConfig {
        builtins: false,
        providers: vec![Agent {
            id: "test".into(),
            name: "Local test provider".into(),
            kind,
            command: "/bin/sh".into(),
            args: vec!["-c".into(), script],
            ..Default::default()
        }],
        cwd: Some(dir),
    })
    .unwrap();
    Server::in_memory_with_providers(Config::local(), engine).unwrap()
}

fn command(host: &Host, method: &str, mut payload: Value) -> Action {
    let status = &host.snapshot().plugins[ID];
    payload["owner"] = status["owner"].clone();
    payload["scope"] = status["scope"].clone();
    action(ID, method, payload)
}

fn run(host: &Host, method: &str, payload: Value) -> Outcome {
    host.dispatch(command(host, method, payload))
}

fn connect(host: &Host, chat: &str) -> Outcome {
    run(
        host,
        "connect",
        json!({"chatId":chat,"provider":"test","route":"driver","mode":"tab","tools":["tabRead"]}),
    )
}

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

async fn receive(socket: &mut Socket) -> Value {
    let message = timeout(Duration::from_secs(5), socket.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    serde_json::from_str(message.to_text().unwrap()).unwrap()
}

async fn write(socket: &mut Socket, message: Value) {
    socket
        .send(Message::text(message.to_string()))
        .await
        .unwrap();
}

async fn state(host: &Host, matches: impl Fn(&Value) -> bool) -> Value {
    let mut changes = host.subscribe();
    timeout(
        Duration::from_secs(5),
        changes.wait_for(|snap| matches(&snap.plugins[ID]["session"])),
    )
    .await
    .unwrap_or_else(|_| panic!("missing session state: {}", host.snapshot().plugins[ID]))
    .unwrap()
    .plugins[ID]["session"]
        .clone()
}

async fn pair(host: &Host, chat: &str) -> (Socket, Value) {
    let reply = connect(host, chat).unwrap();
    let code = reply["code"].as_str().unwrap();
    let (port, secret) = code.split_once(':').unwrap();
    let url = format!("ws://127.0.0.1:{port}/inf");
    let mut request = url.into_client_request().unwrap();
    request
        .headers_mut()
        .insert("origin", "https://example.invalid".parse().unwrap());
    assert!(connect_async(request.clone()).await.is_err());
    request.headers_mut().insert(
        "origin",
        "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
            .parse()
            .unwrap(),
    );
    let (mut socket, _) = connect_async(request).await.unwrap();
    let hello = receive(&mut socket).await;
    let key = hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes());
    let nonce = hello["nonce"].as_str().unwrap();
    hmac::verify(
        &key,
        format!("Inf:host:{nonce}").as_bytes(),
        &hex::decode(hello["proof"].as_str().unwrap()).unwrap(),
    )
    .unwrap();
    let origin = "https://example.invalid";
    let proof =
        hex::encode(hmac::sign(&key, format!("Inf:tab:{nonce}:{origin}").as_bytes()).as_ref());
    write(&mut socket, json!({"origin":origin,"proof":proof})).await;
    assert_eq!(receive(&mut socket).await, json!({"connected":true}));
    let current = state(host, |s| s["status"] == "connected").await;
    assert_eq!(current["id"], reply["id"]);
    let view = host.snapshot().plugins[ID].to_string();
    assert!(!view.contains(secret) && !view.contains(origin));
    (socket, json!({"id":current["id"],"chatId":chat}))
}

async fn pending(host: &Host, session: &Value) -> Value {
    let current = state(host, |s| s["ticket"].is_string()).await;
    let mut request = session.clone();
    request["ticket"] = current["ticket"].clone();
    let review = run(host, "review", request.clone()).unwrap();
    assert_eq!(review["target"], "https://example.invalid");
    assert_eq!(review["tool"], "tabRead");
    assert!(
        !host.snapshot().plugins[ID]
            .to_string()
            .contains(review["proof"].as_str().unwrap())
    );
    request["allow"] = json!(true);
    assert_eq!(
        run(host, "decide", request.clone()),
        Err(ActionError::Forbidden)
    );
    request["proof"] = review["proof"].clone();
    request
}

#[tokio::test]
async fn title_and_context_requests_stay_text_only_during_a_live_tool_review() {
    const TITLE: &str = "chat-title-generation";
    const TEXT: &str = r#"
[ "$1" = "--plain-text" ] && [ "$2" = "$0" ] && [ "$#" = 2 ] || exit 1
[ -z "$PATH$INF_CODES_AGENT_CHAT$INF_CODES_AGENT_TURN" ] || exit 2
IFS= read -r request
case "$request" in
    *dynamicTools*|*inf_tab_*|*inf_window_*|*computer-use*|*sessionId*|*permissionMode*|*mcpServers*) exit 3 ;;
    '{"provider":"codex"}') echo '[{"id":"small","name":"Small"}]' ;;
    *'"profile":"brief"'*) echo '{"text":"Synthetic title"}' ;;
    *'"profile":"context"'*) echo '{"text":"Synthetic context"}' ;;
    *) exit 4 ;;
esac
"#;
    let text = |id: &str, kind| Agent {
        id: id.into(),
        name: id.into(),
        kind,
        command: "/bin/sh".into(),
        args: vec!["-c".into(), TEXT.into(), id.into()],
        env: [("CODEX_HOME".into(), "/synthetic".into())].into(),
        ..Default::default()
    };
    let engine = Engine::with_bridge(ProviderConfig {
        builtins: false,
        providers: vec![
            text("codex", Kind::Codex),
            text("claude-code", Kind::Claude),
            Agent {
                id: "test".into(),
                name: "Chat adapter".into(),
                kind: Kind::Codex,
                command: "/bin/sh".into(),
                args: vec!["-c".into(), BRIDGE.replace("%FLOW%", "deny")],
                ..Default::default()
            },
        ],
        ..Default::default()
    })
    .unwrap();
    let owner = Server::in_memory_with_providers(Config::local(), engine.clone()).unwrap();
    let host = &owner.host;
    let id = chat(host);
    host.dispatch(action(TITLE, "models", json!({"provider":"codex"})))
        .unwrap();
    host.dispatch(action(
        TITLE,
        "update",
        json!({"enabled":true,"provider":"codex","model":"small","revision":0}),
    ))
    .unwrap();
    let (mut tab, session) = pair(host, &id).await;
    host.dispatch(send(&id, "title-test")).unwrap();
    let mut decision = pending(host, &session).await;
    timeout(
        Duration::from_secs(5),
        host.subscribe().wait_for(|view| {
            view.plugins["chats"]
                .as_array()
                .unwrap()
                .iter()
                .any(|c| c["id"] == id && c["title"] == "Synthetic title")
        }),
    )
    .await
    .unwrap()
    .unwrap();
    for provider in ["codex", "claude-code"] {
        let worker = || engine.text_worker(provider).unwrap();
        assert_eq!(
            worker()
                .brief("small", "Name the chat.", "sample")
                .await
                .as_deref(),
            Some("Synthetic title")
        );
        assert_eq!(
            worker()
                .complete("small", "Suggest a reply.", "sample", 100)
                .await
                .as_deref(),
            Some("Synthetic context")
        );
    }
    assert!(
        timeout(Duration::from_millis(40), tab.next())
            .await
            .is_err()
    );
    decision["allow"] = json!(false);
    run(host, "decide", decision).unwrap();
    wait(host, &id, "completed").await;
}

#[tokio::test]
async fn two_paired_phones_can_approve_the_same_request_only_once() {
    let owner = bridge(Kind::Pi, "allow");
    let host = &owner.host;
    let id = chat(host);
    let (mut tab, mut session) = pair(host, &id).await;
    let (_tasks, first, second) = phones(&owner).await;
    timeout(Duration::from_secs(8), async {
        first.dispatch(send(&id,"from-phone")).await.unwrap();
        let current = second.subscribe().wait_for(|view| {
            view.as_ref().is_some_and(|s| s.plugins[ID]["session"]["ticket"].is_string())
        }).await.unwrap().as_ref().unwrap().plugins[ID].clone();
        assert!(!current.to_string().contains("example.invalid"));
        session["ticket"] = current["session"]["ticket"].clone();
        let review = second.dispatch(command(host, "review", session.clone())).await.unwrap();
        assert_eq!(review["target"], "https://example.invalid");
        session["allow"] = json!(true);
        session["proof"] = review["proof"].clone();
        let decision = command(host, "decide", session);
        let (left, right) = tokio::join!(first.dispatch(decision.clone()), second.dispatch(decision));
        assert!(matches!((left,right), (Ok(Value::Bool(true)), Err(_)) | (Err(_), Ok(Value::Bool(true)))));
        let message = receive(&mut tab).await;
        assert_eq!(message["tool"], "tabRead");
        write(&mut tab,json!({"id":message["id"],"ok":true,"controls":[{"role":"button","label":"FixtureButton"}]})).await;
        remote_turn(&first, &id, "completed").await;
        remote_turn(&second, &id, "completed").await;
        assert!(host.snapshot().plugins[ID]["session"].is_null());
    }).await.unwrap();
}

#[tokio::test]
async fn direct_codex_can_resume_the_saved_catalog_but_never_the_grant() {
    let owner = server_with(Kind::Codex, CODEX);
    let host = &owner.host;
    let id = chat(host);
    for (index, grant) in [true, false, true, false].into_iter().enumerate() {
        let session = if grant {
            Some(pair(host, &id).await)
        } else {
            None
        };
        if index == 3 {
            host.dispatch(action("plugins", "disable", json!({"id":ID})))
                .unwrap();
        }
        let mut turn = send(&id, &format!("direct-{index}"));
        turn.payload["text"] = json!(if grant { "granted" } else { "disconnected" });
        host.dispatch(turn).unwrap();
        if let Some((mut tab, session)) = session {
            let decision = pending(host, &session).await;
            run(host, "decide", decision).unwrap();
            let message = receive(&mut tab).await;
            assert_eq!(message["tool"], "tabRead");
            write(
                &mut tab,
                json!({"id":message["id"], "ok":true, "controls":[]}),
            )
            .await;
        }
        wait(host, &id, "completed").await;
        assert!(host.snapshot().plugins[ID]["session"].is_null());
    }
}

// These requests only exercise the draft tool. The test never confirms a
// proposal, creates a schedule or starts an automated turn.
#[tokio::test]
async fn codex_and_bridge_revoke_computer_access_and_draft_tools_independently() {
    const BOTH: &str = r#"
read -r _ || exit 1
if [ %TRANSPORT% = bridge ]; then
    echo '{"id":1,"result":{"protocolVersion":2,"capabilities":{"grammarVersions":[3,3]}}}'
    read -r open || exit 2
    echo '{"id":2,"result":{"providerThreadId":"native"}}'
    read -r _ || exit 3
    echo '{"method":"thread/delta","params":{"deltas":[{"kind":"turn.open","providerTurnId":"active"}]}}'
    identity='"threadId":"'"$INF_CODES_AGENT_CHAT"'","providerThreadId":"native"'
else
    echo '{"id":1,"result":{}}'
    read -r _ && read -r open || exit 4
    echo '{"id":2,"result":{"thread":{"id":"native"}}}'
    read -r _ || exit 5
    echo '{"id":3,"result":{"turn":{"id":"active"}}}'
    identity='"threadId":"native"'
fi
case "$open" in *'"name":"inf_tab_read"'*) ;; *) exit 6 ;; esac
case "%REVOKED%:$open" in
    disabled:*'"name":"propose_automation"'*) exit 7 ;;
    disabled:*|*'"name":"propose_automation"'*) ;;
    *) exit 7 ;;
esac
printf '{"id":10,"method":"item/tool/call","params":{%s,"turnId":"active","callId":"first","tool":"inf_tab_read","arguments":{}}}\n' "$identity"
read -r first || exit 8
printf '{"id":11,"method":"item/tool/call","params":{%s,"turnId":"active","callId":"second","tool":"propose_automation","arguments":{"title":"Local preview","target":"source","timezone":"UTC","schedule":{"kind":"delay","minutes":60},"steps":["Synthetic step"]}}}\n' "$identity"
read -r second || exit 9
if [ %REVOKED% = computer-use ]; then
    case "$first" in *'"success":false'*) ;; *) exit 10 ;; esac
    case "$second" in *awaiting_user_confirmation*) ;; *) exit 11 ;; esac
else
    case "$first" in *'"success":true'*) ;; *) exit 12 ;; esac
    case "$second" in *'"success":false'*) ;; *) exit 13 ;; esac
fi
if [ %TRANSPORT% = bridge ]; then
    echo '{"method":"thread/delta","params":{"deltas":[{"kind":"item.textDelta","channel":"agentMessage","text":"done"},{"kind":"turn.boundary","status":"completed"}]}}'
else
    echo '{"method":"item/agentMessage/delta","params":{"threadId":"native","turnId":"active","delta":"done"}}'
    echo '{"method":"turn/completed","params":{"threadId":"native","turn":{"id":"active","status":"completed"}}}'
fi
"#;
    for transport in ["codex", "bridge"] {
        for revoked in [ID, "automations", "disabled"] {
            let script = BOTH
                .replace("%TRANSPORT%", transport)
                .replace("%REVOKED%", revoked);
            let owner = if transport == "codex" {
                server_with(Kind::Codex, &script)
            } else {
                bridge_with(Kind::Pi, script)
            };
            let host = &owner.host;
            let id = chat(host);
            let disabled = revoked == "disabled";
            if disabled {
                host.dispatch(action("plugins", "disable", json!({"id":"automations"})))
                    .unwrap();
            }
            let (mut tab, session) = pair(host, &id).await;
            let turn = host.dispatch(send(&id, "both")).unwrap();
            let decision = pending(host, &session).await;
            let proposal = json!({"source":id,"turnId":turn["turnId"]});
            assert!(run(host, "decide", proposal.clone()).is_err());
            assert!(
                host.dispatch(action("automations", "proposal", decision.clone()))
                    .is_err()
            );
            if !disabled {
                for change in ["disable", "enable"] {
                    host.dispatch(action("plugins", change, json!({"id":revoked})))
                        .unwrap();
                }
            }
            if revoked == ID {
                assert!(run(host, "decide", decision).is_err());
                let closed = timeout(Duration::from_secs(2), tab.next()).await.unwrap();
                assert!(!matches!(closed, Some(Ok(Message::Text(_)))));
            } else {
                run(host, "decide", decision).unwrap();
                let message = receive(&mut tab).await;
                assert_eq!(message["tool"], "tabRead");
                write(
                    &mut tab,
                    json!({"id":message["id"], "ok":true, "controls":[]}),
                )
                .await;
            }
            let turn = wait(host, &id, "completed").await;
            assert_eq!(turn["automationProposal"].is_array(), revoked == ID);
            if !disabled {
                assert_eq!(
                    host.dispatch(action("automations", "list", Value::Null))
                        .unwrap(),
                    json!([])
                );
            }
            let card = host.dispatch(action("automations", "proposal", proposal));
            if revoked == ID {
                assert_eq!(card.unwrap()["confirmed"], false);
            } else {
                assert!(card.is_err());
            }
            assert!(host.snapshot().plugins[ID]["session"].is_null());
        }
    }
}

#[tokio::test]
async fn an_in_flight_result_cannot_survive_revocation_or_be_replayed() {
    for flow in ["pause", "disconnect", "disable"] {
        let owner = bridge(Kind::Pi, flow);
        let host = &owner.host;
        let id = chat(host);
        let (mut tab, session) = pair(host, &id).await;
        host.dispatch(send(&id, "active")).unwrap();
        let decision = pending(host, &session).await;
        run(host, "decide", decision.clone()).unwrap();
        let message = receive(&mut tab).await;
        assert_eq!(
            host.snapshot().plugins[ID]["session"]["status"],
            "executing"
        );
        if flow == "disable" {
            host.dispatch(action("plugins", "disable", json!({"id":ID})))
                .unwrap();
            host.dispatch(action("plugins", "enable", json!({"id":ID})))
                .unwrap();
        } else {
            run(host, flow, session).unwrap();
        }
        let late =
            json!({"id":message["id"],"ok":true,"controls":[{"role":"button","label":"late"}]});
        let _ = tab.send(Message::text(late.to_string())).await;
        wait(host, &id, "completed").await;
        assert!(run(host, "decide", decision).is_err());
        assert!(host.snapshot().plugins[ID]["session"].is_null());
        let messages = host
            .dispatch(action("chats", "messages", json!({"id":id})))
            .unwrap();
        assert!(!messages.to_string().contains("\"late\""));
    }
}

#[tokio::test]
async fn each_bridge_routes_one_reviewed_call_then_rejects_stale_tools_on_resume() {
    for kind in [Kind::Codex, Kind::Claude, Kind::Acp, Kind::Pi] {
        let owner = bridge(kind, "allow");
        let host = &owner.host;
        let id = chat(host);
        let other = chat(host);
        let (mut tab, session) = pair(host, &id).await;
        host.dispatch(send(&other, "unrelated")).unwrap();
        wait(host, &other, "completed").await;
        assert_eq!(host.snapshot().plugins[ID]["session"]["id"], session["id"]);
        host.dispatch(send(&id, "first")).unwrap();
        let decision = pending(host, &session).await;
        assert!(
            timeout(Duration::from_millis(40), tab.next())
                .await
                .is_err()
        );
        let mut wrong = decision.clone();
        wrong["chatId"] = json!(other);
        assert!(run(host, "decide", wrong).is_err());
        let mut wrong = command(host, "decide", decision.clone());
        wrong.payload["owner"] = json!("foreign");
        assert_eq!(host.dispatch(wrong), Err(ActionError::Forbidden));
        run(host, "decide", decision.clone()).unwrap();
        assert!(run(host, "decide", decision).is_err());
        let command = receive(&mut tab).await;
        assert_eq!(command["tool"], "tabRead");
        write(&mut tab,json!({"id":command["id"],"ok":true,"controls":[{"role":"button","label":"FixtureButton","value":"secret-field"}]})).await;
        wait(host, &id, "completed").await;
        assert!(host.snapshot().plugins[ID]["session"].is_null());
        if kind == Kind::Codex {
            let route = run(host, "route", json!({"chatId":id,"provider":"test"})).unwrap();
            assert_eq!(route["catalog"], json!(["tabRead"]));
            let wider = json!({"chatId":id,"provider":"test","route":"driver","mode":"tab","tools":["tabRead","tabFill"]});
            assert!(run(host, "connect", wider).is_err());
        }
        host.dispatch(send(&id, "resumed-without-access")).unwrap();
        wait(host, &id, "completed").await;
        let messages = host
            .dispatch(action("chats", "messages", json!({"id":id})))
            .unwrap();
        assert!(!messages.to_string().contains("FixtureButton"));
        assert!(!messages.to_string().contains("secret-field"));
    }
}

#[tokio::test]
async fn pause_denial_withdrawal_disconnect_and_disabling_close_pending_requests() {
    for flow in [
        "pause",
        "deny",
        "disconnect",
        "disable",
        "withdraw",
        "cancel",
    ] {
        let owner = bridge(Kind::Pi, flow);
        let host = &owner.host;
        let id = chat(host);
        let (mut tab, session) = pair(host, &id).await;
        let turn = host.dispatch(send(&id, "test")).unwrap();
        if flow != "withdraw" {
            let mut decision = pending(host, &session).await;
            match flow {
                "pause" | "disconnect" => {
                    run(host, flow, session.clone()).unwrap();
                }
                "disable" => {
                    host.dispatch(action("plugins", "disable", json!({"id":ID})))
                        .unwrap();
                    assert!(run(host, "status", json!({})).is_err());
                    host.dispatch(action("plugins", "enable", json!({"id":ID})))
                        .unwrap();
                }
                "cancel" => {
                    host.dispatch(providers(
                        "cancel",
                        json!({"id":id,"turnId":turn["turnId"]}),
                    ))
                    .unwrap();
                }
                _ => {
                    decision["allow"] = json!(false);
                    run(host, "decide", decision.clone()).unwrap();
                }
            }
            assert!(run(host, "decide", decision).is_err());
        }
        wait(
            host,
            &id,
            if flow == "cancel" {
                "cancelled"
            } else {
                "completed"
            },
        )
        .await;
        state(host, Value::is_null).await;
        let closed = timeout(Duration::from_secs(2), tab.next()).await.unwrap();
        assert!(!matches!(closed, Some(Ok(Message::Text(_)))));
    }
}

#[tokio::test]
async fn a_legacy_codex_session_requires_an_explicit_new_chat_and_keeps_history() {
    let owner = bridge(Kind::Codex, "legacy");
    let host = &owner.host;
    let id = chat(host);
    host.dispatch(send(&id, "legacy")).unwrap();
    wait(host, &id, "completed").await;
    let old = host
        .dispatch(action("chats", "messages", json!({"id":id})))
        .unwrap();
    let catalog = run(host, "route", json!({"chatId":id,"provider":"test"})).unwrap();
    assert_eq!(catalog["catalog"], json!([]));
    assert!(connect(host, &id).is_err());
    let fresh = run(host, "new-chat", json!({})).unwrap();
    assert_ne!(fresh["id"], id);
    assert_eq!(fresh["messageCount"], 0);
    assert_eq!(
        host.dispatch(action("chats", "messages", json!({"id":id})))
            .unwrap(),
        old
    );
    assert!(connect(host, fresh["id"].as_str().unwrap()).is_ok());
}

#[tokio::test]
async fn stale_scopes_peer_nodes_and_unavailable_routes_cannot_expand_access() {
    let first = bridge(Kind::Pi, "unrelated");
    let second = bridge(Kind::Pi, "unrelated");
    let host = &first.host;
    let id = chat(host);
    let status = command(host, "status", json!({}));
    assert_eq!(second.host.dispatch(status), Err(ActionError::Forbidden));
    let payload =
        json!({"chatId":id,"provider":"test","route":"driver","mode":"tab","tools":["tabRead"]});
    for (field, value) in [
        ("route", json!("off")),
        ("tools", json!([])),
        ("tools", json!(["tabClick"])),
        ("tools", json!(["tabRead", "read"])),
        ("tools", json!(["tabRead", "tabRead"])),
        ("tools", json!(["shell"])),
        ("target", json!("other")),
        ("grant", json!(true)),
    ] {
        let mut invalid = payload.clone();
        invalid[field] = value;
        assert!(run(host, "connect", invalid).is_err());
    }
    let unsupported = server();
    let chat_id = chat(&unsupported.host);
    assert_eq!(
        connect(&unsupported.host, &chat_id),
        Err(ActionError::Forbidden)
    );
    let (_socket, session) = pair(host, &id).await;
    run(host, "pause", session.clone()).unwrap();
    assert_eq!(host.snapshot().plugins[ID]["session"]["status"], "paused");
    run(host, "resume", session.clone()).unwrap();
    run(host, "disconnect", session).unwrap();
    assert!(host.snapshot().plugins[ID]["session"].is_null());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires pinned Bun and a dedicated Chrome for Testing executable"]
async fn real_unpacked_extension_on_a_synthetic_document() {
    for event in ["navigate", "switch", "replace"] {
        exercise_document(event).await;
    }
}

async fn exercise_document(event: &str) {
    use std::{path::PathBuf, process::Stdio};
    use tokio::{
        io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
        process::Command,
    };

    let chrome = PathBuf::from(std::env::var_os("INF_COMPUTER_USE_TEST_CHROMIUM").unwrap());
    let bun = PathBuf::from(std::env::var_os("INF_COMPUTER_USE_TEST_BUN").unwrap());
    assert!(chrome.is_absolute() && bun.is_absolute());
    let root = tempfile::Builder::new()
        .prefix("inf-use-extension-")
        .tempdir()
        .unwrap()
        .keep();
    let fixture = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../apps/app-frontend/tests/fixtures/computer-use-extension.ts")
        .canonicalize()
        .unwrap();
    let engine = Engine::with_bridge(ProviderConfig {
        builtins: false,
        cwd: Some(root.clone()),
        providers: vec![Agent {
            id: "test".into(),
            name: "Local test provider".into(),
            kind: Kind::Pi,
            command: bun.clone(),
            args: vec![
                "--no-env-file".into(),
                fixture.to_string_lossy().into_owned(),
                "agent".into(),
                event.into(),
            ],
            ..Default::default()
        }],
    })
    .unwrap();
    let owner = Server::in_memory_with_providers(Config::local(), engine).unwrap();
    let host = &owner.host;
    let id = chat(host);
    let response = run(
        host,
        "connect",
        json!({
            "chatId":id,"provider":"test","route":"driver","mode":"tab",
            "tools":["tabRead","tabClick","tabFill","tabScroll"]
        }),
    )
    .unwrap();
    let mut child = Command::new(bun)
        .env_clear()
        .env("HOME", &root)
        .env("TMPDIR", &root)
        .env("PATH", "/usr/bin:/bin")
        .env("INF_COMPUTER_USE_TEST_CHROMIUM", chrome)
        .current_dir(&root)
        .arg("--no-env-file")
        .arg(fixture)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    let code = response["code"].as_str().unwrap();
    input
        .write_all(format!("{code}\n").as_bytes())
        .await
        .unwrap();
    state(host, |s| s["status"] == "connected").await;
    host.dispatch(send(&id, "document")).unwrap();
    let after_input = if event == "replace" {
        "tabRead"
    } else {
        "tabScroll"
    };
    for tool in ["tabRead", "tabClick", "tabRead", "tabFill", after_input] {
        let session = state(host, |s| s["ticket"].is_string()).await;
        let mut payload = json!({"id":session["id"], "chatId":id, "ticket":session["ticket"]});
        let review = run(host, "review", payload.clone()).unwrap();
        assert_eq!(review["target"], "https://fixture.invalid");
        assert_eq!(review["tool"], tool);
        if tool == "tabFill" {
            assert_eq!(review["label"], "Note");
            assert_eq!(review["parameter"], "reviewed");
            let public = host.snapshot().plugins[ID].to_string();
            assert!(!public.contains("Note") && !public.contains("reviewed"));
        }
        payload["allow"] = json!(event != "replace" || tool != "tabFill");
        payload["proof"] = review["proof"].clone();
        run(host, "decide", payload).unwrap();
    }
    let current = state(host, |s| s["ticket"].is_string()).await;
    let mut last = json!({"id":current["id"], "chatId":id, "ticket":current["ticket"]});
    let review = run(host, "review", last.clone()).unwrap();
    assert_eq!(
        review["tool"],
        if event == "replace" {
            "tabFill"
        } else {
            "tabRead"
        }
    );
    last["allow"] = json!(true);
    last["proof"] = review["proof"].clone();
    input
        .write_all(format!("{event}\n").as_bytes())
        .await
        .unwrap();
    if event == "replace" {
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        let line = timeout(Duration::from_secs(5), lines.next_line())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(line.as_deref(), Some("changed"));
        run(host, "decide", last.clone()).unwrap();
    }
    state(host, Value::is_null).await;
    assert_eq!(host.snapshot().plugins[ID]["error"], "tab");
    assert!(run(host, "decide", last).is_err());
    input.write_all(b"stop\n").await.unwrap();
    drop(input);
    wait(host, &id, "completed").await;
    assert!(
        timeout(Duration::from_secs(8), child.wait())
            .await
            .unwrap()
            .unwrap()
            .success()
    );
    assert!(host.snapshot().plugins[ID]["session"].is_null());
}
