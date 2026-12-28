#![cfg(unix)]

use inf_codes_providers::{Config as ProviderConfig, Engine, Kind, ProviderConfig as Agent};
use inf_codes_relay::Relay;
use inf_codes_runtime::Server;
use inf_codes_sync::{Action, ActionError, Config, Endpoint, Host, Remote};
use serde_json::{Value, json};
use std::{
    sync::{Arc, Barrier},
    time::Duration,
};
use tokio::{net::TcpListener, task::JoinSet, time::timeout};

#[path = "providers/ask_user_question.rs"]
mod ask_user_question;
#[path = "providers/attachments.rs"]
mod attachments;
#[path = "providers/chat_titles.rs"]
mod chat_titles;
#[path = "providers/computer_use.rs"]
mod computer_use;
#[path = "providers/concurrency_limit.rs"]
mod concurrency_limit;
#[path = "providers/environment.rs"]
mod environment;
#[path = "providers/images.rs"]
mod images;
#[path = "providers/permissions.rs"]
mod permissions;
#[path = "providers/projects.rs"]
mod projects;
#[path = "providers/secrets.rs"]
mod secrets;
#[path = "providers/themes.rs"]
mod themes;

// Fixed local test process. No input is executed. A permission request keeps
// the turn open while the test exercises other RPC and replicated state.
const AGENT: &str = r#"
read -r _ || exit 1
echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentCapabilities":{"loadSession":true}}}'
read -r method || exit 2
case "$method" in
  *session/load*private-native-id*|*private-native-id*session/load*)
    echo '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"private-native-id","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"old replay"}}}}'
    prefix=resumed
    ;;
  *session/new*) prefix=fresh ;;
  *) exit 3 ;;
esac
echo '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"private-native-id","models":{"currentModelId":"demo","availableModels":[{"modelId":"demo","name":"Demo"}]}}}'
read -r turn || exit 0
case "$turn" in
  *session/prompt*disconnect*) exit 4 ;;
  *session/prompt*) ;;
  *) exit 5 ;;
esac
echo '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"private-native-id","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"'"$prefix"'"}}}}'
echo '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"private-native-id","update":{"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"working"}}}}'
echo '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"private-native-id","update":{"sessionUpdate":"tool_call","toolCallId":"t","title":"Read","status":"pending"}}}'
echo '{"jsonrpc":"2.0","id":99,"method":"session/request_permission","params":{"sessionId":"private-native-id","toolCall":{"kind":"read","title":"Read sample"},"options":[{"optionId":"accept","kind":"allow_once"},{"optionId":"deny","kind":"reject_once"}]}}'
read -r answer || exit 0
case "$answer" in
  *accept*) suffix=allowed ;;
  *deny*) suffix=denied ;;
  *) exit 0 ;;
esac
echo '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"private-native-id","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":" '"$suffix"'"}}}}'
echo '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn","usage":{"inputTokens":12,"outputTokens":9}}}'
"#;

const BRIDGE: &str = r#"
read -r _ || exit 1
echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":2,"capabilities":{"grammarVersions":[3,3],"commands":{"list":true},"steerMode":"inject","fork":"tip"}}}'
read -r method || exit 2
case "$method" in
    *commands/list*) echo '{"jsonrpc":"2.0","id":2,"result":{"commands":[{"name":"plan","description":"Draft plan"}]}}'; exit ;;
    *provider/health*) echo '{"jsonrpc":"2.0","id":2,"result":{"supported":true,"health":{"status":"ready","accountEmail":"secret","loginCommand":"private"}}}'; exit ;;
    *provider/usage*) echo '{"jsonrpc":"2.0","id":2,"result":{"supported":true,"usage":{"status":"ok","accountEmail":"secret","windows":[{"label":"Day","usedPercent":28}]}}}'; exit ;;
    *thread/fork*root-native*) echo '{"jsonrpc":"2.0","id":2,"result":{"providerThreadId":"child-native"}}'; exit ;;
    *thread/start*) echo '{"jsonrpc":"2.0","id":2,"result":{"providerThreadId":"root-native"}}' ;;
    *thread/resume*child-native*)
        echo '{"jsonrpc":"2.0","id":2,"result":{"providerThreadId":"child-native"}}'
        read -r _ || exit 3
        echo '{"jsonrpc":"2.0","method":"thread/delta","params":{"deltas":[{"kind":"item.textDelta","channel":"agentMessage","text":"branch"},{"kind":"turn.boundary","status":"completed"}]}}'
        exit ;;
    *) exit 4 ;;
esac
read -r start || exit 5
case "$start" in
    *turn/start*promptMode*plan*thinking*) ;;
    *) exit 6 ;;
esac
echo '{"jsonrpc":"2.0","method":"thread/delta","params":{"deltas":[{"kind":"turn.open","providerTurnId":"provider-turn"},{"kind":"item.textDelta","channel":"reasoningText","text":"first"},{"kind":"item.textDelta","channel":"reasoningText","text":" second"}]}}'
echo '{"jsonrpc":"2.0","method":"thread/delta","params":{"deltas":[{"kind":"contextWindow","used":123,"size":4096},{"kind":"turn.diff","diff":"+added"}]}}'
echo '{"jsonrpc":"2.0","method":"thread/delta","params":{"deltas":[{"kind":"item.open","key":{"providerItemId":"launch"},"item":{"type":"delegation","childRef":"private-child-id","label":"Review changes","background":false}},{"kind":"item.open","key":{"providerItemId":"background"},"item":{"type":"delegation","childRef":"private-background-id","label":"Inspect files","background":true}}]}}'
echo '{"jsonrpc":"2.0","method":"thread/delta","params":{"deltas":[{"kind":"item.open","key":{"providerItemId":"private-read-id","parentRef":"launch"},"item":{"type":"tool","tool":"Read","args":{"path":"private-read-path"}}},{"kind":"item.close","key":{"providerItemId":"private-read-id","parentRef":"launch"},"status":"completed","item":{"type":"tool","tool":"Read","result":"private-read-output"}}]}}'
echo '{"jsonrpc":"2.0","id":97,"method":"interaction/request","params":{"providerThreadId":"root-native","turnId":"provider-turn","payload":{"kind":"user_question","questions":[{"id":"q1","prompt":"Which?","required":true,"multiSelect":false,"allowFreeText":false,"options":[{"label":"One","value":"1"},{"label":"Two","value":"2"}]}]}}}'
read -r answer || exit 7
case "$answer" in
    *q1*selected*2*user_answer*) ;;
    *) exit 8 ;;
esac
read -r steer || exit 9
case "$steer" in
    *turn/steer*provider-turn*continue*) ;;
    *) exit 10 ;;
esac
echo '{"jsonrpc":"2.0","method":"thread/delta","params":{"deltas":[{"kind":"item.close","status":"completed","key":{"providerItemId":"launch"},"item":{"type":"delegation","childRef":"private-child-id","label":"Review changes","background":false,"summary":"Checks passed"}},{"kind":"item.textDelta","channel":"agentMessage","text":"done"},{"kind":"usage","last":{"inputTokens":7,"outputTokens":3}},{"kind":"turn.boundary","status":"completed"}]}}'
"#;

fn bridge_server() -> Server {
    let engine = Engine::with_bridge(ProviderConfig {
        builtins: false,
        providers: vec![Agent {
            id: "test".into(),
            name: "Fake bridge".into(),
            kind: Kind::Pi,
            command: "/bin/sh".into(),
            args: vec!["-c".into(), BRIDGE.into()],
            ..Default::default()
        }],
        ..Default::default()
    })
    .unwrap();
    Server::in_memory_with_providers(Config::local(), engine).unwrap()
}

fn server() -> Server {
    server_with(Kind::Acp, AGENT)
}

fn server_with(kind: Kind, script: &str) -> Server {
    server_on(Config::local(), kind, script)
}

fn server_on(config: Config, kind: Kind, script: &str) -> Server {
    let engine = Engine::new(ProviderConfig {
        builtins: false,
        providers: vec![Agent {
            id: "test".into(),
            name: "Test ACP".into(),
            kind,
            command: "/bin/sh".into(),
            args: vec!["-c".into(), script.into()],
            env: [("FAKE_PRIVATE_KEY".into(), "hidden".into())].into(),
            ..Default::default()
        }],
        ..Default::default()
    })
    .unwrap();
    Server::in_memory_with_providers(config, engine).unwrap()
}

fn action(plugin: &str, action: &str, payload: Value) -> Action {
    Action {
        plugin: plugin.into(),
        action: action.into(),
        payload,
    }
}

fn providers(method: &str, payload: Value) -> Action {
    action("providers", method, payload)
}

fn chat(host: &Host) -> String {
    host.dispatch(action("chats", "create", json!({"title":"Test"})))
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .into()
}

fn send(id: &str, key: &str) -> Action {
    providers(
        "send",
        json!({"id":id,"provider":"test","model":"demo","requestId":key,"text":"question"}),
    )
}

fn answer(id: &str, turn: &Value, allow: bool) -> Action {
    providers(
        "respond",
        json!({"id":id,"turnId":turn["id"],"permissionId":turn["permissions"][0]["id"],"allow":allow}),
    )
}

async fn wait(host: &Host, id: &str, status: &str) -> Value {
    let mut rx = host.subscribe();
    timeout(
        Duration::from_secs(5),
        rx.wait_for(|snap| snap.plugins["providers"]["turns"][id]["status"] == status),
    )
    .await
    .unwrap_or_else(|_| {
        panic!(
            "missing {status}: {}",
            host.snapshot().plugins["providers"]["turns"][id]
        )
    })
    .unwrap()
    .plugins["providers"]["turns"][id]
        .clone()
}

#[tokio::test]
async fn metadata_and_models_cannot_expose_or_overwrite_local_launch_options() {
    let owner = server();
    let host = &owner.host;
    let list = host.dispatch(providers("list", Value::Null)).unwrap();
    assert_eq!(
        list,
        json!([{"id":"test", "kind":"acp", "name":"Test ACP", "available":true,
            "enabled":true, "bridge":false, "permissionModes":[]}])
    );
    assert_eq!(host.snapshot().plugins["providers"]["items"], list);
    let select = json!({"id":"test"});
    let models = host.dispatch(providers("models", select.clone())).unwrap();
    assert_eq!(models[0]["id"], "demo");
    assert_eq!(models[0]["default"], true);
    for (name, expected) in [
        ("commands", json!([])),
        ("health", json!({"supported":false})),
        ("usage", json!({"supported":false})),
    ] {
        assert_eq!(
            host.dispatch(providers(name, select.clone())).unwrap(),
            expected
        );
        assert_eq!(
            host.dispatch(providers(name, json!({"id":"test","cwd":"/"}))),
            Err(ActionError::InvalidPayload)
        );
    }
    let id = chat(host);
    let before = host.snapshot();
    for (field, value) in [
        ("command", "other"),
        ("cwd", "/"),
        ("args", "--version"),
        ("sessionId", "forced"),
        ("env", "value"),
        ("model", "--unsafe"),
        ("effort", "--arg"),
        ("text", "   "),
        ("requestId", ""),
        ("serviceTier", "ultrafast"),
        ("threadId", "remote-id"),
        ("retryOf", "unknown"),
        ("promptMode", "unsafe"),
        ("sessionOptions", "unsafe"),
    ] {
        let mut request = send(&id, "x");
        request.payload[field] = json!(value);
        assert_eq!(
            host.dispatch(request),
            Err(ActionError::InvalidPayload),
            "{field}"
        );
    }
    for options in [
        json!({"permissionMode":"full"}),
        json!({"cwd":"/"}),
        json!({"env":{"KEY":"value"}}),
        json!({"reasoning":"--flag"}),
        json!({"thinking":42}),
    ] {
        let mut request = send(&id, "unsafe");
        request.payload["sessionOptions"] = options;
        assert_eq!(host.dispatch(request), Err(ActionError::InvalidPayload));
    }
    assert_eq!(host.snapshot(), before);
    assert_eq!(
        host.dispatch(providers("disable", select.clone())).unwrap()["enabled"],
        false
    );
    assert_eq!(
        host.dispatch(providers("models", select.clone())),
        Err(ActionError::Forbidden)
    );
    assert_eq!(
        host.dispatch(send(&id, "denied")),
        Err(ActionError::Forbidden)
    );
    assert_eq!(
        host.dispatch(providers("enable", select)).unwrap()["enabled"],
        true
    );
    assert_eq!(host.snapshot().plugins["chats"][0]["messageCount"], 0);
}

#[test]
fn simultaneous_codex_model_menus_share_the_first_process_and_refresh_starts_a_new_one() {
    // The test process stamps its PID on its model list. Slow startup simulates
    // two overlapping mounts of the picker before the first result is ready.
    let owner = server_with(
        Kind::Codex,
        r#"
        read -r _ || exit 1
        echo '{"jsonrpc":"2.0","id":1,"result":{}}'
        read -r _ || exit 2
        read -r _ || exit 3
        sleep 0.2
        printf '{"jsonrpc":"2.0","id":2,"result":{"data":[{"model":"demo","displayName":"%s"}]}}\n' "$$"
    "#,
    );
    let start = Barrier::new(2);
    let models = || {
        owner
            .host
            .dispatch(providers("models", json!({"id":"test"})))
            .unwrap()
    };
    let first = std::thread::scope(|scope| {
        let mounted = scope.spawn(|| {
            start.wait();
            models()
        });
        start.wait();
        let remounted = models();
        assert_eq!(mounted.join().unwrap(), remounted);
        remounted
    });
    assert_eq!(first[0]["id"], "demo");
    assert_ne!(models()[0]["name"], first[0]["name"]);
}

#[tokio::test]
async fn tool_positions_survive_stream_trimming_reverse_completion_and_history_reload() {
    let script = r#"
read -r _ || exit 1
echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}'
read -r _ || exit 2
echo '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"demo","models":{"currentModelId":"demo"}}}'
read -r _ || exit 3
update() {
    printf '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"demo","update":%s}}\n' "$1"
}
update '{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"PREFIX"}}'
update '{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Раз🔎"}}'
update '{"sessionUpdate":"tool_call","toolCallId":"a","title":"Shell","rawInput":{"command":"pwd"}}'
update '{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Два"}}'
update '{"sessionUpdate":"tool_call","toolCallId":"b","title":"Read"}'
update '{"sessionUpdate":"tool_call","toolCallId":"c","title":"Shell","rawInput":{"command":"pwd"}}'
update '{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Три"}}'
update '{"sessionUpdate":"tool_call_update","toolCallId":"c","status":"completed","rawOutput":"last"}'
update '{"sessionUpdate":"tool_call_update","toolCallId":"b","status":"completed","rawOutput":"file"}'
update '{"sessionUpdate":"tool_call_update","toolCallId":"a","status":"completed","rawOutput":"first"}'
echo '{"jsonrpc":"2.0","id":99,"method":"session/request_permission","params":{"sessionId":"demo","toolCall":{"title":"Continue"},"options":[{"optionId":"accept","kind":"allow_once"},{"optionId":"deny","kind":"reject_once"}]}}'
read -r _ || exit 4
echo '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}'
"#;
    let prefix = "ю".repeat(8192);
    let owner = server_with(Kind::Acp, &script.replace("PREFIX", &prefix));
    let host = &owner.host;
    let id = chat(host);
    host.dispatch(send(&id, "timeline")).unwrap();
    let live = wait(host, &id, "waiting").await;
    let full = format!("{prefix}Раз🔎ДваТри");
    // Both shell calls completed via a separate tool status.
    assert!(live.get("runningCommands").is_none());
    let tail = live["text"].as_str().unwrap();
    assert!(full.ends_with(tail));
    assert_eq!(tail.len(), 16 * 1024);
    assert_eq!(
        live["textStart"],
        full.encode_utf16().count() - tail.encode_utf16().count()
    );
    let tools = &live["tools"];
    assert_eq!(tools[0]["position"]["offset"], 8192 + 5);
    assert_eq!(tools[1]["position"]["offset"], 8192 + 8);
    assert_eq!(tools[2]["position"]["offset"], 8192 + 8);
    assert!(tools[1]["position"]["order"].as_u64() < tools[2]["position"]["order"].as_u64());
    for (row, tool) in [0, 2, 2, 1, 0].into_iter().enumerate() {
        assert_eq!(live["activities"][row]["position"], tools[tool]["position"]);
    }

    host.dispatch(answer(&id, &live, false)).unwrap();
    let settled = wait(host, &id, "completed").await;
    assert!(settled.get("textStart").is_none());
    let page = host
        .dispatch(action("chats", "messages", json!({"id":id})))
        .unwrap();
    assert_eq!(page["messages"][1]["text"], full);
    let saved = host
        .dispatch(providers("details", json!({"id":id,"turnId":live["id"]})))
        .unwrap();
    assert_eq!(saved["tools"], *tools);
    assert_eq!(saved["activities"], live["activities"]);
    assert!(!saved.to_string().contains("Раз🔎"));
}

#[tokio::test]
async fn live_commands_are_scoped_to_the_owner_and_stop_with_the_turn() {
    let script = r#"
read -r _ || exit 1
echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}'
read -r _ || exit 2
echo '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"demo","models":{"currentModelId":"demo"}}}'
read -r _ || exit 3
echo '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"demo","update":{"sessionUpdate":"tool_call","toolCallId":"a","title":"Shell","rawInput":{"command":"bun test"}}}}'
echo '{"jsonrpc":"2.0","id":99,"method":"session/request_permission","params":{"sessionId":"demo","toolCall":{"title":"Continue"},"options":[{"optionId":"accept","kind":"allow_once"},{"optionId":"deny","kind":"reject_once"}]}}'
read -r _ || exit 4
echo '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}'
"#;
    let owner = server_with(Kind::Acp, script);
    let host = &owner.host;
    let id = chat(host);
    let other = chat(host);
    host.dispatch(send(&id, "active")).unwrap();
    let live = wait(host, &id, "waiting").await;
    let command = &live["runningCommands"][0];
    assert_eq!(command["text"], "bun test");
    assert_eq!(command["id"], live["tools"][0]["id"]);
    assert_eq!(command["position"], live["activities"][0]["position"]);
    assert!(command["startedAt"].as_u64().unwrap() > 0);
    assert!(
        host.snapshot().plugins["providers"]["turns"]
            .get(&other)
            .is_none()
    );
    host.dispatch(answer(&id, &live, false)).unwrap();
    let settled = wait(host, &id, "completed").await;
    assert!(settled.get("runningCommands").is_none());
    let details = host
        .dispatch(providers("details", json!({"id":id,"turnId":live["id"]})))
        .unwrap();
    assert!(details.get("runningCommands").is_none());
    assert_eq!(details["activities"][0]["text"], "bun test");
}

#[tokio::test]
async fn native_resume_preserves_history_exactly_once_and_cancellation_invalidates_permissions() {
    let owner = server();
    let host = &owner.host;
    let id = chat(host);
    let sent = host.dispatch(send(&id, "one")).unwrap();
    assert_eq!(sent["role"], "user");
    let turn = wait(host, &id, "waiting").await;
    assert_eq!(turn["id"], sent["turnId"]);
    assert_eq!(turn["text"], "fresh");
    assert_eq!(turn["thinking"], "working");
    assert_eq!(turn["tools"][0]["name"], "Read");
    assert!(
        !host.snapshot().plugins["providers"]
            .to_string()
            .contains("private-native-id")
    );
    assert_eq!(host.dispatch(send(&id, "one")).unwrap(), sent);
    let mut conflict = send(&id, "one");
    conflict.payload["text"] = json!("different");
    assert_eq!(host.dispatch(conflict), Err(ActionError::InvalidPayload));
    assert_eq!(host.dispatch(send(&id, "two")), Err(ActionError::Busy));
    assert_eq!(
        host.dispatch(action("chats", "send", json!({"id":id,"text":"note"}))),
        Err(ActionError::Busy)
    );
    assert_eq!(
        host.dispatch(providers("disable", json!({"id":"test"}))),
        Err(ActionError::Busy)
    );
    let mut wrong = answer(&id, &turn, true);
    wrong.payload["permissionId"] = json!("other");
    assert_eq!(host.dispatch(wrong), Err(ActionError::Unavailable));
    host.dispatch(answer(&id, &turn, false)).unwrap();
    assert_eq!(
        host.dispatch(answer(&id, &turn, true)),
        Err(ActionError::Unavailable)
    );
    let completed = wait(host, &id, "completed").await;
    assert_eq!(completed["text"], "");
    assert_eq!(completed["usage"], json!({"input":12,"output":9}));
    assert_eq!(host.dispatch(send(&id, "one")).unwrap(), sent);
    host.dispatch(send(&id, "two")).unwrap();
    let next = wait(host, &id, "waiting").await;
    assert_eq!(next["text"], "resumed");
    assert_ne!(next["id"], turn["id"]);
    let details = host
        .dispatch(providers("details", json!({"id":id,"turnId":turn["id"]})))
        .unwrap();
    assert_eq!(details["promptId"], sent["id"]);
    assert_eq!(details["status"], "completed");
    assert_eq!(details["provider"], "test");
    assert_eq!(details["model"], "demo");
    assert_eq!(details["thinking"], "working");
    assert_eq!(details["tools"][0]["name"], "Read");
    assert_eq!(details["usage"], json!({"input":12,"output":9}));
    assert_eq!(details["truncated"], false);
    assert!(
        details["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["type"] == "decision" && e["allow"] == false)
    );
    assert!(!details.to_string().contains("private-native-id"));
    let wrong = providers("details", json!({"id":chat(host),"turnId":turn["id"]}));
    assert_eq!(host.dispatch(wrong), Err(ActionError::Unavailable));
    let steer = providers(
        "steer",
        json!({"id":id,"turnId":next["id"],"requestId":"s1","text":"later"}),
    );
    assert_eq!(host.dispatch(steer), Err(ActionError::Busy));
    assert_eq!(
        host.dispatch(answer(&id, &turn, true)),
        Err(ActionError::Unavailable)
    );
    host.dispatch(answer(&id, &next, true)).unwrap();
    wait(host, &id, "completed").await;
    let page = host
        .dispatch(action("chats", "messages", json!({"id":id})))
        .unwrap();
    let messages = page["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 4);
    assert_eq!(messages[0], sent);
    assert_eq!(messages[1]["role"], "assistant");
    assert_eq!(messages[1]["turnId"], sent["turnId"]);
    assert_eq!(messages[1]["text"], "fresh denied");
    assert_eq!(messages[3]["text"], "resumed allowed");
    assert!(
        !host.snapshot().plugins["providers"]
            .to_string()
            .contains("question")
    );
    assert!(
        !host.snapshot().plugins["providers"]
            .to_string()
            .contains("resumed allowed")
    );
    host.dispatch(send(&id, "three")).unwrap();
    let cancel = wait(host, &id, "waiting").await;
    host.dispatch(providers("cancel", json!({"id":id,"turnId":cancel["id"]})))
        .unwrap();
    let final_state = wait(host, &id, "cancelled").await;
    assert_eq!(final_state["permissions"], json!([]));
    assert_eq!(
        host.dispatch(answer(&id, &cancel, true)),
        Err(ActionError::Unavailable)
    );
}

#[tokio::test]
async fn process_failure_does_not_repeat_the_request_or_invent_an_answer() {
    let owner = server();
    let host = &owner.host;
    let id = chat(host);
    let mut fail = send(&id, "lost");
    fail.payload["text"] = json!("disconnect");
    let receipt = host.dispatch(fail.clone()).unwrap();
    let turn = wait(host, &id, "failed").await;
    assert_eq!(turn["error"], "provider_disconnected");
    assert_eq!(host.dispatch(fail).unwrap(), receipt);
    assert_eq!(host.snapshot().plugins["chats"][0]["messageCount"], 1);
    let retry = providers(
        "retry",
        json!({"id":id,"turnId":turn["id"],"requestId":"manual"}),
    );
    let second = host.dispatch(retry.clone()).unwrap();
    assert_ne!(second["turnId"], receipt["turnId"]);
    assert_eq!(second["text"], "disconnect");
    let failed = wait(host, &id, "failed").await;
    assert_eq!(failed["retryOf"], turn["id"]);
    assert_eq!(host.dispatch(retry).unwrap(), second);
    let stale = providers(
        "retry",
        json!({"id":id,"turnId":turn["id"],"requestId":"stale"}),
    );
    assert_eq!(host.dispatch(stale), Err(ActionError::Unavailable));
    assert_eq!(host.snapshot().plugins["chats"][0]["messageCount"], 2);
    let original = host
        .dispatch(providers("details", json!({"id":id,"turnId":turn["id"]})))
        .unwrap();
    assert_eq!(original["error"], "provider_disconnected");
}

#[tokio::test]
async fn bridge_questions_steering_and_forks_are_scoped_to_the_current_native_turn() {
    let owner = bridge_server();
    let host = &owner.host;
    let id = chat(host);
    let provider = &host.snapshot().plugins["providers"]["items"][0];
    assert_eq!(provider["kind"], "pi");
    assert_eq!(provider["bridge"], true);
    let info = |method| {
        host.dispatch(providers(method, json!({"id":"test"})))
            .unwrap()
    };
    assert_eq!(info("commands")[0]["name"], "plan");
    let health = info("health");
    assert_eq!(health["health"]["status"], "ready");
    assert!(!health.to_string().contains("secret"));
    assert!(!health.to_string().contains("private"));
    let usage = info("usage");
    assert_eq!(usage["usage"]["windows"][0]["usedPercent"], 28.0);
    assert!(!usage.to_string().contains("secret"));

    let mut request = send(&id, "first");
    request.payload["promptMode"] = json!("plan");
    request.payload["sessionOptions"] = json!({"thinking":true});
    host.dispatch(request).unwrap();
    let waiting = wait(host, &id, "waiting").await;
    assert_eq!(waiting["permissions"], json!([]));
    assert_eq!(waiting["activityRevision"], 6);
    let step = json!({"id":1,"kind":"read","status":"completed"});
    let first = json!({"offset":0,"order":2});
    let second = json!({"offset":0,"order":3});
    assert_eq!(
        waiting["subagents"],
        json!([
            {"id":"agent-2","task":"Inspect files","status":"running","position":second},
            {"id":"agent-1","task":"Review changes","status":"running","step":step,"position":first}
        ])
    );
    assert!(!waiting.to_string().contains("private-child-id"));
    let active = host
        .dispatch(providers(
            "details",
            json!({"id":id,"turnId":waiting["id"]}),
        ))
        .unwrap();
    assert_eq!(active["subagents"], waiting["subagents"]);
    assert_eq!(active["activities"][2]["position"], first);
    assert_eq!(active["activities"][3]["position"], second);
    assert!(active["activities"][4].get("position").is_none());
    assert_eq!(active["activities"][4]["step"]["status"], "running");
    assert_eq!(active["activities"][5]["step"], step);
    assert_eq!(active["activities"][5]["id"], "agent-1");
    assert!(active["activities"][5]["at"].as_u64().unwrap() > 0);
    assert!(!active.to_string().contains("private-read"));
    assert_eq!(
        waiting["activities"][0],
        json!({"kind":"context","used":123,"limit":4096})
    );
    assert_eq!(waiting["activities"][1]["kind"], "diff");
    assert_eq!(waiting["question"]["questions"][0]["prompt"], "Which?");
    let answer = |selected| {
        providers(
            "answer",
            json!({
                "id":id,"turnId":waiting["id"],"questionId":waiting["question"]["id"],
                "answers":{"q1":{"selected":[selected]}}
            }),
        )
    };
    assert_eq!(host.dispatch(answer("3")), Err(ActionError::InvalidPayload));
    let mut stale = answer("2");
    stale.payload["turnId"] = json!("other");
    assert_eq!(host.dispatch(stale), Err(ActionError::Unavailable));
    assert_eq!(host.dispatch(answer("2")), Ok(json!(true)));
    assert_eq!(host.dispatch(answer("1")), Err(ActionError::Unavailable));
    let steer = providers(
        "steer",
        json!({
            "id":id,"turnId":waiting["id"],"requestId":"inject","text":"continue"
        }),
    );
    assert_eq!(host.dispatch(steer.clone()), Ok(json!(true)));
    let completed = wait(host, &id, "completed").await;
    assert_eq!(completed["activities"], json!([]));
    assert_eq!(completed["activityRevision"], 7);
    assert_eq!(
        completed["subagents"],
        json!([
            {"id":"agent-2","task":"Inspect files","status":"interrupted","position":second},
            {"id":"agent-1","task":"Review changes","status":"completed","result":"Checks passed","step":step,"position":first}
        ])
    );
    assert_eq!(host.dispatch(steer.clone()), Ok(json!(true)));
    let mut conflict = steer;
    conflict.payload["text"] = json!("another");
    assert_eq!(host.dispatch(conflict), Err(ActionError::InvalidPayload));
    let details = host
        .dispatch(providers(
            "details",
            json!({"id":id,"turnId":completed["id"]}),
        ))
        .unwrap();
    assert_eq!(details["thinking"], "first second");
    assert_eq!(
        &details["activities"].as_array().unwrap()[..2],
        waiting["activities"].as_array().unwrap()
    );
    assert_eq!(details["activities"][2]["kind"], "subagent");
    assert_eq!(details["activities"][3]["kind"], "subagent");
    assert_eq!(details["activities"][5]["step"], step);
    assert_eq!(details["activities"][6]["kind"], "subagent");
    assert_eq!(details["activities"][6]["status"], "completed");
    assert!(!details.to_string().contains("private-read"));
    assert_eq!(details["subagents"], completed["subagents"]);
    assert!(!details.to_string().contains("private-child-id"));
    assert!(!details.to_string().contains("private-background-id"));
    assert_eq!(details["promptMode"], "plan");
    assert_eq!(details["sessionOptions"], json!({"thinking":true}));
    assert_eq!(details["usage"], json!({"input":7,"output":3}));
    assert!(!details.to_string().contains("root-native"));
    let events = details["events"]
        .as_array()
        .unwrap()
        .iter()
        .map(|event| event["type"].as_str().unwrap())
        .filter(|kind| *kind != "activity")
        .collect::<Vec<_>>();
    assert_eq!(
        events,
        vec!["thinking", "question", "answered", "steer", "usage"]
    );

    let fork = providers(
        "fork",
        json!({"id":id,"turnId":completed["id"],"requestId":"branch","title":"Branch"}),
    );
    let branch = host.dispatch(fork.clone()).unwrap();
    let child = branch["id"].as_str().unwrap();
    assert_ne!(child, id);
    assert_eq!(branch["messageCount"], 2);
    assert_eq!(host.dispatch(fork).unwrap(), branch);
    let forked = wait(host, child, "completed").await;
    assert_eq!(forked["forkOf"], completed["id"]);
    assert_ne!(forked["id"], completed["id"]);
    assert_eq!(forked["subagents"], completed["subagents"]);
    host.dispatch(send(child, "new")).unwrap();
    let resumed = wait(host, child, "completed").await;
    assert!(resumed.get("subagents").is_none());
    let history = |id: &str| {
        host.dispatch(action("chats", "messages", json!({"id":id})))
            .unwrap()
    };
    let child_messages = history(child);
    assert_eq!(child_messages["messages"][0]["turnId"], forked["id"]);
    assert_eq!(child_messages["messages"][1]["text"], "done");
    assert_eq!(child_messages["messages"][3]["text"], "branch");
    let copied = host
        .dispatch(providers(
            "details",
            json!({"id":child,"turnId":forked["id"]}),
        ))
        .unwrap();
    assert_eq!(copied["thinking"], "first second");
    assert_eq!(history(&id)["messages"].as_array().unwrap().len(), 2);
}

async fn phones(owner: &Server) -> (JoinSet<()>, Arc<Remote>, Arc<Remote>) {
    let mut tasks = JoinSet::new();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("ws://{}/v1/state", listener.local_addr().unwrap());
    let pairs = json!([{"left":"1".repeat(64),"right":"2".repeat(64)},{"left":"3".repeat(64),"right":"4".repeat(64)}]);
    let relay = Relay::new(&pairs.to_string()).unwrap();
    tasks.spawn(async move { relay.serve(listener).await.unwrap() });
    let endpoint =
        |token: &str, key: &str| Endpoint::new(&url, &token.repeat(64), &key.repeat(64)).unwrap();
    let mut connect = |left: &str, right: &str, key: &str| {
        let phone = Arc::new(Remote::default());
        tasks.spawn(owner.host.clone().run(endpoint(left, key)));
        tasks.spawn(phone.clone().run(endpoint(right, key)));
        phone
    };
    let first = connect("1", "2", "a");
    let second = connect("3", "4", "b");
    timeout(Duration::from_secs(6), async {
        for phone in [&first, &second] {
            phone.subscribe().wait_for(Option::is_some).await.unwrap();
        }
    })
    .await
    .unwrap();
    (tasks, first, second)
}

async fn remote_turn(phone: &Remote, id: &str, status: &str) -> Value {
    phone
        .subscribe()
        .wait_for(|snapshot| {
            snapshot
                .as_ref()
                .is_some_and(|s| s.plugins["providers"]["turns"][id]["status"] == status)
        })
        .await
        .unwrap()
        .as_ref()
        .unwrap()
        .plugins["providers"]["turns"][id]
        .clone()
}

#[tokio::test]
async fn one_phone_can_start_a_turn_and_another_can_answer_a_live_permission() {
    let owner = server();
    let id = chat(&owner.host);
    let (_tasks, first, second) = phones(&owner).await;
    timeout(Duration::from_secs(6), async {
        let receipt = first.dispatch(send(&id, "phone")).await.unwrap();
        let turn = remote_turn(&second, &id, "waiting").await;
        assert_eq!(turn["id"], receipt["turnId"]);
        assert_eq!(
            second.dispatch(answer(&id, &turn, true)).await.unwrap(),
            true
        );
        remote_turn(&first, &id, "completed").await;
        let history = first
            .dispatch(action("chats", "messages", json!({"id":id})))
            .await
            .unwrap();
        assert_eq!(history["messages"][1]["text"], "fresh allowed");
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn paired_phones_share_subagent_status_and_turn_cancellation() {
    let owner = bridge_server();
    let id = chat(&owner.host);
    let (_tasks, first, second) = phones(&owner).await;
    timeout(Duration::from_secs(6), async {
        let mut request = send(&id, "phone");
        request.payload["promptMode"] = json!("plan");
        request.payload["sessionOptions"] = json!({"thinking":true});
        let receipt = first.dispatch(request).await.unwrap();
        let turn = remote_turn(&second, &id, "waiting").await;
        assert_eq!(turn["id"], receipt["turnId"]);
        assert_eq!(turn["subagents"][0]["status"], "running");
        assert_eq!(turn["subagents"][1]["task"], "Review changes");
        assert_eq!(turn["subagents"][1]["step"]["kind"], "read");
        assert!(turn["subagents"][0].get("step").is_none());
        assert!(!turn.to_string().contains("private-child-id"));
        let target = json!({"id":id,"turnId":turn["id"]});
        second
            .dispatch(providers("cancel", target.clone()))
            .await
            .unwrap();
        let stopped = remote_turn(&first, &id, "cancelled").await;
        let cards = stopped["subagents"].as_array().unwrap();
        assert_eq!(cards.len(), 2);
        assert!(cards.iter().all(|card| card["status"] == "cancelled"));
        let details = first.dispatch(providers("details", target)).await.unwrap();
        assert_eq!(details["subagents"], stopped["subagents"]);
        assert!(!details.to_string().contains("private-background-id"));
    })
    .await
    .unwrap();
}
