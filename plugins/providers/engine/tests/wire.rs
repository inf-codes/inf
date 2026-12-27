//! This test executable doubles as the child CLI. No SDK, shell, account or API key is needed.
#[path = "wire/bridge.rs"]
mod bridge;
#[path = "wire/cli.rs"]
mod cli;
use inf_codes_providers::{Config, Engine, Event, Kind, ProviderConfig, Turn};
use serde_json::{Value, json};
use std::{
    env,
    io::{self, Write},
    time::Duration,
};

fn read() -> Value {
    let mut line = String::new();
    assert!(io::stdin().read_line(&mut line).unwrap() > 0);
    serde_json::from_str(&line).unwrap()
}

fn write(value: Value) {
    println!("{value}");
    io::stdout().flush().unwrap();
}

fn receive(method: &str) -> Value {
    let msg = read();
    assert_eq!(msg["method"], method);
    msg
}

fn reply(request: &Value, result: Value) {
    write(json!({"jsonrpc":"2.0","id":request["id"],"result":result}));
}

fn rpc(method: &str, result: Value) {
    reply(&receive(method), result)
}

fn fake_acp(mode: &str) {
    rpc(
        "initialize",
        json!({"protocolVersion":1,"agentCapabilities":{"loadSession":true,"sessionCapabilities":{"options":{}}}}),
    );
    let options = json!([
        {"category":"model","id":"models","currentValue":"initial","options":[{"group":"local","options":[{"value":"initial","name":"First"},{"value":"test","name":"Test"}]}]},
        {"category":"thought_level","id":"reasoning","currentValue":"low","options":[{"value":"high"}]},
        {"category":"speed","id":"speed","type":"boolean","currentValue":false}
    ]);
    if mode == "models" {
        rpc("session/options", json!({"configOptions":options}));
        return;
    }
    let open = if mode == "resume" {
        "session/load"
    } else {
        "session/new"
    };
    let start = receive(open);
    assert_eq!(
        start["params"]["cwd"],
        env::current_dir().unwrap().to_str().unwrap()
    );
    if mode == "resume" {
        assert_eq!(start["params"]["sessionId"], "saved");
        update(
            json!({"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"old transcript"}}),
        );
    }
    reply(&start, json!({"sessionId":"saved","configOptions":options}));
    for (name, value) in [
        ("models", json!("test")),
        ("reasoning", json!("high")),
        ("speed", json!(true)),
    ] {
        let change = receive("session/set_config_option");
        assert_eq!(change["params"]["configId"], name);
        assert_eq!(change["params"]["value"], value);
        reply(&change, json!({}));
    }
    let prompt = receive("session/prompt");
    assert_eq!(prompt["params"]["prompt"][0]["text"], "--version\nпример");
    if mode == "auth" {
        write(json!({"id":prompt["id"],"error":{"code":-32000,"message":"private details"}}));
        return;
    }
    if mode == "disconnect" {
        return;
    }
    if mode == "bad-stream" {
        println!("untrusted raw provider diagnostic");
        return;
    }
    if mode == "cancel" {
        update(
            json!({"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"cancel me"}}),
        );
        let stop = receive("session/cancel");
        assert_eq!(stop["params"]["sessionId"], "saved");
        cli::interrupted();
        return;
    }
    if mode == "subagents" {
        assert!(start["params"]["sessionId"].is_null());
        update(
            json!({"sessionUpdate":"subagent_update","sessionId":"private details","title":"QA","description":"Check tests","state":{"state":"running"}}),
        );
        update(
            json!({"sessionUpdate":"subagent_update","sessionId":"private details","state":{"state":"requires_action"}}),
        );
        update(
            json!({"sessionUpdate":"subagent_update","sessionId":"private details","state":{"state":"idle","stopReason":"end_turn"}}),
        );
    }
    update(
        json!({"sessionUpdate":"tool_call","toolCallId":"tool","title":"Read","status":"pending"}),
    );
    write(
        json!({"jsonrpc":"2.0","id":98,"method":"session/request_permission","params":{"sessionId":"saved","toolCall":{"kind":"write","title":"Persistent access"},"options":[{"kind":"allow_always","optionId":"forever"}]}}),
    );
    assert_eq!(read()["result"]["outcome"]["outcome"], "cancelled");
    write(
        json!({"jsonrpc":"2.0","id":99,"method":"session/request_permission","params":{"sessionId":"saved","toolCall":{"kind":"read","title":"Read file"},"options":[
            {"kind":"allow_always","optionId":"forever"},{"kind":"reject_once","optionId":"no"},{"kind":"allow_once","optionId":"yes"}
        ]}}),
    );
    if mode == "cancel-approval" {
        receive("session/cancel");
        cli::interrupted();
        return;
    }
    if mode == "lost-approval" {
        return;
    }
    assert_eq!(
        read()["result"]["outcome"]["optionId"],
        if mode == "deny" { "no" } else { "yes" }
    );
    update(json!({"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"hello"}}));
    reply(
        &prompt,
        json!({"stopReason":"end_turn","usage":{"inputTokens":3,"outputTokens":2}}),
    );
}

fn update(event: Value) {
    write(
        json!({"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"saved","update":event}}),
    );
}

fn engine(id: &str, kind: Kind, mode: &str, port: u16) -> Engine {
    let entry = ProviderConfig {
        id: id.into(),
        kind,
        name: "Test".into(),
        command: env::current_exe().unwrap(),
        args: vec!["mock".into(), id.into(), mode.into()],
        env: [
            ("BB_THREAD_TOKEN".into(), "must-not-pass".into()),
            ("INF_CODES_HOME".into(), "must-not-pass".into()),
            ("MOCK_CANCEL_PORT".into(), port.to_string()),
        ]
        .into(),
        ..Default::default()
    };
    let make = if id == "bridge" {
        Engine::with_bridge
    } else {
        Engine::new
    };
    make(Config {
        providers: vec![entry],
        builtins: false,
        ..Default::default()
    })
    .unwrap()
}

async fn check(id: &str, kind: Kind, mode: &str) {
    let ack = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let engine = engine(id, kind, mode, ack.local_addr().unwrap().port());
    assert!(engine.list()[0].available);
    if mode == "models" {
        let list = engine.models(id).await.unwrap();
        if id == "bridge" {
            assert_eq!(
                list[0].session_options,
                vec![json!({"id":"thinking","name":"Thinking","currentValue":true})]
            );
        }
        assert!(list.iter().any(|m| m.id == "test"));
        assert!(
            list.iter()
                .any(|m| m.service_tiers.iter().any(|tier| tier == "fast"))
        );
        assert!(list.iter().any(|m| m.efforts.contains(&"high".to_string())));
        return;
    }
    let mut run = engine
        .start(Turn {
            provider: id.into(),
            prompt: "--version\nпример".into(),
            session_id: (mode == "resume").then(|| "saved".into()),
            model: Some("test".into()),
            effort: Some("high".into()),
            service_tier: Some("fast".into()),
            thread_id: Some("local".into()),
            prompt_mode: (id == "bridge").then(|| "plan".into()),
            session_options: (id == "bridge").then(|| json!({"thinking":true})),
        })
        .unwrap();
    let mut transcript = String::new();
    let mut permission = false;
    let mut resolved = false;
    let mut used = false;
    let mut events = vec![];
    while let Some(event) = run.events.recv().await {
        match &event {
            Event::Text { delta } if mode == "cancel" => {
                assert_eq!(delta, "cancel me");
                run.control.cancel();
            }
            Event::Text { delta } => transcript.push_str(delta),
            Event::Permission { id, .. } if mode == "cancel-approval" => {
                run.control.cancel();
                assert!(!run.control.respond(id, true));
            }
            Event::Permission { .. } if mode == "lost-approval" => permission = true,
            Event::Permission { id, .. } => {
                assert!(!permission, "unexpected duplicate or persistent grant");
                permission = true;
                assert!(!run.control.respond("wrong-id", true));
                assert!(run.control.respond(id, mode != "deny"));
                assert!(!run.control.respond(id, true));
            }
            Event::PermissionResolved { .. } => resolved = true,
            Event::Usage {
                input: 3,
                output: 2,
            } => used = true,
            _ => {}
        }
        events.push(event);
    }
    match mode {
        "cancel" | "cancel-approval" => {
            assert_eq!(events.last(), Some(&Event::Cancelled));
            let mut buf = [0; 32];
            let size = ack.recv(&mut buf).await.unwrap();
            assert_eq!(&buf[..size], b"cancel");
        }
        "auth" => {
            assert_eq!(
                events.last(),
                Some(&Event::Failed {
                    message: "auth_required".into()
                })
            );
            assert!(!format!("{events:?}").contains("private details"));
        }
        "lost-approval" => {
            assert!(permission && resolved);
            assert_eq!(
                events.last(),
                Some(&Event::Failed {
                    message: "provider_disconnected".into()
                })
            );
        }
        "disconnect" | "bad-stream" => {
            assert!(matches!(events.last(), Some(Event::Failed { .. })));
            assert!(!format!("{events:?}").contains("untrusted raw"));
        }
        _ => {
            assert_eq!(
                events.first(),
                Some(&Event::Session { id: "saved".into() }),
                "{events:?}"
            );
            assert_eq!(events.last(), Some(&Event::Done), "{events:?}");
            assert_eq!(transcript, "hello");
            assert!(permission && resolved && used);
            if id == "bridge" {
                assert!(events.iter().any(|e|matches!(e,Event::Activity{activity} if activity["kind"]=="command" && activity["id"]=="call")));
            }
            assert!(events.iter().any(|item| matches!(item, Event::Tool { .. })));
            if mode == "subagents" {
                let agents: Vec<_> = events
                    .iter()
                    .filter_map(|event| match event {
                        Event::Activity { activity } if activity["kind"] == "subagent" => {
                            Some(activity)
                        }
                        _ => None,
                    })
                    .collect();
                assert_eq!(
                    agents.len(),
                    if id == "acp" || id == "claude-code" {
                        3
                    } else {
                        2
                    },
                    "{events:?}"
                );
                assert!(agents.iter().all(|item| item["id"] == "agent-1"));
                assert_eq!(agents[0]["status"], "running");
                assert_eq!(agents[0]["task"], "Check tests");
                if agents.len() == 3 {
                    assert_eq!(agents[1]["status"], "waiting");
                }
                let last = agents.last().unwrap();
                assert_eq!(last["status"], "completed");
                if id != "acp" {
                    assert_eq!(last["result"], "Passed");
                }
                assert!(!format!("{events:?}").contains("private details"));
                assert!(
                    !events
                        .iter()
                        .any(|event| matches!(event,Event::Tool{id,..} if id=="spawn"||id=="wait"))
                );
            }
        }
    }
}

fn main() {
    let args: Vec<_> = env::args().collect();
    if args.get(1).is_some_and(|arg| arg == "mock") {
        assert!(env::var_os("BB_THREAD_TOKEN").is_none());
        assert!(env::var_os("INF_CODES_HOME").is_none());
        let mode = &args[3];
        match &*args[2] {
            "acp" => fake_acp(mode),
            "codex" => cli::codex(mode),
            "claude-code" => cli::claude(mode),
            "bridge" => bridge::mock(mode),
            _ => panic!("unknown test provider"),
        }
        return;
    }
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    runtime.block_on(async {
        for (id, kind) in [
            ("acp", Kind::Acp),
            ("codex", Kind::Codex),
            ("claude-code", Kind::Claude),
            ("bridge", Kind::Pi),
        ] {
            for mode in [
                "models",
                "start",
                "resume",
                "subagents",
                "deny",
                "cancel",
                "cancel-approval",
                "lost-approval",
                "auth",
                "disconnect",
                "bad-stream",
            ] {
                println!("wire test {id} {mode}");
                tokio::time::timeout(Duration::from_secs(8), check(id, kind, mode))
                    .await
                    .unwrap();
            }
        }
    });
}
