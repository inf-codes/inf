use super::*;
use base64::prelude::{BASE64_URL_SAFE_NO_PAD, Engine as _};
use inf_codes_sync::{Network, View};
use tokio::sync::watch;
use url::Url;

const EXAMPLE: &str = include_str!("../../../../../plugins/settings/instructions.md");

fn example() -> &'static str {
    EXAMPLE.lines().find(|line| line.starts_with('{')).unwrap()
}

fn with_overrides() -> Value {
    let mut theme: Value = serde_json::from_str(example()).unwrap();
    theme["colors"]["control"] = json!("#cebbaa");
    theme["colors"]["separator"] = json!("#eedddd");
    theme["colors"]["focus"] = json!("#931100");
    theme
}

// The first session predates the tool. A resumed Codex turn must receive
// the fresh definition even with the secrets plugin disabled.
const CODEX: &str = r##"
read -r _ || exit 1
echo '{"jsonrpc":"2.0","id":1,"result":{}}'
read -r _ && read -r open || exit 2
echo '{"jsonrpc":"2.0","id":2,"result":{"thread":{"id":"native"}}}'
read -r _ || exit 3
echo '{"jsonrpc":"2.0","id":3,"result":{"turn":{"id":"active"}}}'
finish() {
  echo '{"method":"turn/completed","params":{"threadId":"native","turn":{"id":"active","status":"completed"}}}'
  exit 0
}
case "$open" in
  *'"name":"request_secrets"'*) exit 4 ;;
  *thread/start*) case "$open" in *create_theme*) exit 5 ;; *) finish ;; esac ;;
  *thread/resume*) ;;
  *) exit 6 ;;
esac
for field in '"name":"create_theme"' '"inputSchema"' '"selection"' '"control"' '"separator"' '"focus"' 'inf-theme'; do
  case "$open" in *"$field"*) ;; *) exit 7 ;; esac
done
call() {
  printf '%s\n' '{"id":'"$1"',"method":"item/tool/call","params":{"threadId":"native","turnId":"active","callId":"'"$2"'","tool":"create_theme","arguments":'"$3"'}}'
  read -r reply || exit 8
  case "$reply" in *'"success":'"$4"*) ;; *) exit 9 ;; esac
}
call 10 foreign '{"target":"other","operation":"delete"}' false
call 11 save '%THEME%' true
case "$reply" in *Clay*) ;; *) exit 10 ;; esac
call 12 save '%REPLAY%' false
call 13 duplicate '%THEME%' false
case "$reply" in *'name is taken'*) ;; *) exit 11 ;; esac
finish
"##;

async fn library(
    rx: &mut watch::Receiver<View>,
    node: &str,
    check: impl Fn(&Value) -> bool,
) -> Value {
    let v = timeout(
        Duration::from_secs(8),
        rx.wait_for(|v| {
            let n = &v.nodes[node];
            n.online
                && n.snapshot
                    .as_ref()
                    .is_some_and(|s| check(&s.plugins["settings"]["themes"]))
        }),
    )
    .await
    .unwrap()
    .unwrap();
    v.nodes[node].snapshot.as_ref().unwrap().plugins["settings"]["themes"].clone()
}

#[tokio::test]
async fn codex_creates_once_then_phone_edits_and_an_offline_delete_wins_on_reconnect() {
    let mut tasks = JoinSet::new();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let relay = format!("ws://{}/v1/state", listener.local_addr().unwrap());
    let keys = json!([
        {"left":"1".repeat(64),"right":"2".repeat(64)},
        {"left":"3".repeat(64),"right":"4".repeat(64)}
    ]);
    let router = Relay::new(&keys.to_string()).unwrap();
    tasks.spawn(async move { router.serve(listener).await.unwrap() });
    let config = |id: &str, peers: Value| {
        json!({"id":id,"kind":if id=="phone"{"phone"}else{"server"},
        "group":"a".repeat(32),"relay":relay,"peers":peers})
    };
    let peer = |id: &str, token: &str, key: &str| {
        json!({"id":id,"kind":if id=="phone"{"phone"}else{"server"},
        "token":token.repeat(64),"key":key.repeat(64)})
    };
    let script = CODEX
        .replace("%THEME%", &with_overrides().to_string())
        .replace("%REPLAY%", &example().replace("Clay", "Replay"));
    let first = Arc::new(server_on(
        serde_json::from_value(config("a", json!([peer("b", "1", "a")]))).unwrap(),
        Kind::Codex,
        &script,
    ));
    let second = Arc::new(
        Server::in_memory(
            serde_json::from_value(config(
                "b",
                json!([peer("a", "2", "a"), peer("phone", "3", "b")]),
            ))
            .unwrap(),
        )
        .unwrap(),
    );
    let mobile = config("phone", json!([peer("b", "4", "b")]));
    let url = Url::parse(&format!(
        "inf.codes://pair#{}",
        BASE64_URL_SAFE_NO_PAD.encode(mobile.to_string())
    ))
    .unwrap();
    let phone = Arc::new(Network::mobile(&url).unwrap());
    let mut rx = phone.subscribe();
    let mut owner = first.network.subscribe();
    let link = tasks.spawn(first.network.clone().run());
    let node = first.clone();
    tasks.spawn(async move { node.replicate().await });
    let host = &first.host;
    host.dispatch(action("plugins", "disable", json!({"id":"secrets"})))
        .unwrap();
    let catalog = host.snapshot().plugins["plugins"].clone();
    let mut legacy = catalog.clone();
    legacy.as_object_mut().unwrap().remove("settings");
    host.publish("plugins", legacy).unwrap();
    let chat = chat(host);
    host.dispatch(send(&chat, "legacy")).unwrap();
    wait(host, &chat, "completed").await;
    host.publish("plugins", catalog).unwrap();
    let mut request = send(&chat, "theme");
    request.payload["text"] =
        json!("Create an inf.codes theme with warm paper and terracotta colors.");
    host.dispatch(request).unwrap();
    wait(host, &chat, "completed").await;

    // The second server starts after creation. Its phone must see the
    // persisted copy even if the original writer has since gone offline.
    let created = host.snapshot().plugins["settings"]["themes"].clone();
    assert_eq!(created.as_object().unwrap().len(), 1);
    let mut peer = second.network.subscribe();
    let node = second.clone();
    tasks.spawn(async move { node.replicate().await });
    tasks.spawn(second.network.clone().run());
    library(&mut peer, "b", |v| v == &created).await;
    link.abort();
    timeout(
        Duration::from_secs(6),
        peer.wait_for(|v| !v.nodes["a"].online),
    )
    .await
    .unwrap()
    .unwrap();
    tasks.spawn(phone.clone().run());
    let themes = library(&mut rx, "b", |themes| {
        themes.as_object().unwrap().len() == 1
    })
    .await;
    let id = themes.as_object().unwrap().keys().next().unwrap();
    let mut theme = with_overrides();
    assert_eq!(themes[id]["theme"], theme);
    let scope = host.snapshot().plugins["settings"]["scope"].clone();
    let edit = |writer: &str, revision: u64, theme: &Value| {
        action(
            "settings",
            "theme",
            json!({
                "scope":scope, "operation":"edit","id":id,"revision":revision,"writer":writer,"theme":theme
            }),
        )
    };
    theme["name"] = json!("Ochre");
    theme["colors"]["primary"] = json!("#9f3410");
    let update = edit("a", 1, &theme);
    phone.dispatch("b", update.clone()).await.unwrap();
    assert_eq!(
        phone.dispatch("b", update).await,
        Err(ActionError::Unavailable)
    );
    let link = tasks.spawn(first.network.clone().run());
    library(&mut owner, "a", |v| v[id]["theme"] == theme).await;

    link.abort();
    timeout(
        Duration::from_secs(6),
        peer.wait_for(|v| !v.nodes["a"].online),
    )
    .await
    .unwrap()
    .unwrap();
    let delete = action(
        "settings",
        "theme",
        json!({"scope":scope,"operation":"delete","id":id,"writer":"b","revision":2}),
    );
    phone.dispatch("b", delete).await.unwrap();
    let mut mobile_theme = theme.clone();
    mobile_theme["name"] = json!("Mobile");
    phone
        .dispatch(
            "b",
            action(
                "settings",
                "theme",
                json!({"scope": scope, "operation": "create", "theme": mobile_theme}),
            ),
        )
        .await
        .unwrap();
    theme["name"] = json!("Offline");
    host.dispatch(edit("b", 2, &theme)).unwrap();
    host.dispatch(edit("a", 3, &theme)).unwrap();
    theme["name"] = json!("New");
    host.dispatch(action(
        "settings",
        "theme",
        json!({"scope":scope,"operation":"create","theme":theme}),
    ))
    .unwrap();
    tasks.spawn(first.network.clone().run());
    let both = library(&mut rx, "b", |v| {
        v.as_object().unwrap().len() == 3 && v[id]["theme"].is_null()
    })
    .await;
    library(&mut owner, "a", |v| v == &both).await;
    assert_eq!(both[id]["writer"], "b");
    for created in [mobile_theme, theme.clone()] {
        assert!(
            both.as_object()
                .unwrap()
                .values()
                .any(|entry| entry["theme"] == created)
        );
    }
    assert_eq!(
        host.dispatch(edit("b", 3, &theme)),
        Err(ActionError::Unavailable)
    );
}

const BRIDGE: &str = r#"
read -r _ || exit 1
echo '{"id":1,"result":{"protocolVersion":2,"capabilities":{"grammarVersions":[3,3]}}}'
read -r open || exit 2
echo '{"id":2,"result":{"providerThreadId":"session"}}'
read -r turn || exit 3
case "$open$turn" in *inf-theme*) ;; *) exit 4 ;; esac
case "$open" in *'"name":"create_theme"'*) listed=yes ;; *) listed=no ;; esac
test "$listed" = "%LISTED%" || exit 5
printf '%s\n' '{"method":"thread/delta","params":{"deltas":[{"kind":"item.textDelta","channel":"agentMessage","text":%REPLY%},{"kind":"turn.boundary","status":"completed"}]}}'
"#;
const CLAUDE: &str = r#"
read -r _ || exit 1
echo '{"type":"control_response","response":{"request_id":"1","subtype":"success","response":{}}}'
read -r user || exit 2
case "$user" in *inf-theme*) ;; *) exit 3 ;; esac
printf '%s\n' '{"type":"result","subtype":"success","session_id":"session","result":%REPLY%}'
"#;
const ACP: &str = r#"
read -r _ || exit 1
echo '{"id":1,"result":{"protocolVersion":1,"agentCapabilities":{}}}'
read -r _ || exit 2
echo '{"id":2,"result":{"sessionId":"session","models":{"currentModelId":"demo","availableModels":[{"modelId":"demo","name":"Demo"}]}}}'
read -r user || exit 3
case "$user" in *inf-theme*) ;; *) exit 4 ;; esac
printf '%s\n' '{"method":"session/update","params":{"sessionId":"session","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":%REPLY%}}}}'
echo '{"id":3,"result":{"stopReason":"end_turn"}}'
"#;

#[tokio::test]
async fn text_only_agents_receive_the_example_and_replies_remain_inert_until_saved() {
    let reply = format!("```inf-theme\n{}\n```", with_overrides());
    for (kind, script) in [
        (Kind::Claude, CLAUDE),
        (Kind::Acp, ACP),
        (Kind::Codex, BRIDGE),
        (Kind::Claude, BRIDGE),
        (Kind::Acp, BRIDGE),
        (Kind::Pi, BRIDGE),
    ] {
        let model = script
            .replace("%REPLY%", &json!(reply).to_string())
            .replace("%LISTED%", if kind == Kind::Codex { "yes" } else { "no" });
        let server = if script == BRIDGE {
            let engine = Engine::with_bridge(ProviderConfig {
                builtins: false,
                providers: vec![Agent {
                    id: "test".into(),
                    name: "Theme fixture".into(),
                    kind,
                    command: "/bin/sh".into(),
                    args: vec!["-c".into(), model],
                    ..Default::default()
                }],
                ..Default::default()
            })
            .unwrap();
            Server::in_memory_with_providers(Config::local(), engine).unwrap()
        } else {
            server_with(kind, &model)
        };
        let host = &server.host;
        for id in ["secrets", "inline-vis", "memory"] {
            host.dispatch(action("plugins", "disable", json!({"id":id})))
                .unwrap();
        }
        let chat = chat(host);
        host.dispatch(send(&chat, "card")).unwrap();
        wait(host, &chat, "completed").await;
        let history = host
            .dispatch(action("chats", "messages", json!({"id":chat})))
            .unwrap();
        assert_eq!(history["messages"][1]["text"], reply, "{kind:?}");
        assert_eq!(host.snapshot().plugins["settings"]["themes"], json!({}));
    }
}
