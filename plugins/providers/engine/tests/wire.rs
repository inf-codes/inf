//! This test executable doubles as the child CLI. No SDK, shell, account or API key is needed.
#[path = "wire/bridge.rs"]
mod bridge;
#[path = "wire/cli.rs"]
mod cli;
#[path = "wire/tools.rs"]
mod tools;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use inf_codes_providers::{
    Attachment, Config, Engine, Event, Kind, PermissionMode, ProviderConfig, SkillMention, Turn,
};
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

const PNG: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

fn attachments(mode: &str) -> Vec<Attachment> {
    if !matches!(
        mode,
        "attachments" | "image-only" | "unsupported-image" | "skill"
    ) {
        return vec![];
    }
    let mut files = vec![Attachment {
        name: "shot.png".into(),
        mime_type: "image/png".into(),
        data: STANDARD.decode(PNG).unwrap(),
    }];
    if matches!(mode, "attachments" | "skill") {
        files.push(Attachment {
            name: "пример.txt".into(),
            mime_type: "text/plain".into(),
            data: "test\nтекст".as_bytes().to_vec(),
        });
    }
    files
}

fn assert_input(id: &str, mode: &str, input: &Value) {
    if mode == "skill" {
        match id {
            "claude-code" => {
                assert_eq!(input[0]["text"], "/team:check 🔍  here");
                assert!(input[1]["text"].as_str().unwrap().contains("Extra context"));
                assert_eq!(input[2]["type"], "image");
                assert!(input[3]["text"].as_str().unwrap().contains("пример.txt"));
            }
            "codex" => {
                assert_eq!(input[0]["text"], "🔍 $team:check here");
                assert_eq!(
                    input[3],
                    json!({"type":"skill","name":"team:check","path":"/configured/SKILL.md"})
                );
            }
            "bridge" => {
                assert_eq!(input[1]["type"], "image");
                assert!(input[2]["text"].as_str().unwrap().contains("пример.txt"));
                assert_eq!(input[0]["text"], "🔍 $team:check here");
                assert_eq!(
                    input[0]["mentions"],
                    json!([{"start":3,"end":14,"resource":{
                        "kind":"command","trigger":"$","source":"skill","origin":"user",
                        "name":"team:check","label":"team:check","argumentHint":null
                    }}])
                );
            }
            _ => panic!("unexpected skill provider"),
        }
        return;
    }
    if id == "claude-code" && !matches!(mode, "attachments" | "image-only") {
        assert_eq!(input, "--version\nпример");
        return;
    }
    let mut parts = input.as_array().unwrap().iter();
    if mode != "image-only" {
        assert_eq!(parts.next().unwrap()["text"], "--version\nпример");
    }
    if matches!(mode, "attachments" | "image-only" | "unsupported-image") {
        let expected = match id {
            "claude-code" => {
                json!({"type":"image","source":{"type":"base64","media_type":"image/png","data":PNG}})
            }
            "acp" => json!({"type":"image","mimeType":"image/png","data":PNG}),
            _ => json!({"type":"image","url":format!("data:image/png;base64,{PNG}")}),
        };
        assert_eq!(parts.next().unwrap(), &expected);
    }
    if mode == "attachments" {
        let file = parts.next().unwrap();
        assert_eq!(file["type"], "text");
        assert_eq!(
            file["text"],
            "[Attached text file: пример.txt]\ntest\nтекст"
        );
    }
    assert!(parts.next().is_none());
}

fn fake_acp(mode: &str) {
    rpc(
        "initialize",
        json!({"protocolVersion":1,"agentCapabilities":{"loadSession":true,"sessionCapabilities":{"options":{}},"promptCapabilities":{"image":mode!="unsupported-image"}}}),
    );
    if mode == "unsupported-image" {
        return;
    }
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
    assert_input("acp", mode, &prompt["params"]["prompt"]);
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
        for (kind, status) in [("tool_call", "pending"), ("tool_call_update", "completed")] {
            write(
                json!({"method":"session/update","params":{"sessionId":"private details","update":{
                    "sessionUpdate":kind,"toolCallId":"private details","kind":"read",
                    "title":"private details","rawOutput":"private details","status":status
                }}}),
            );
        }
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
            prompt: if mode == "skill" {
                "🔍 $team:check here".into()
            } else if mode == "image-only" {
                String::new()
            } else {
                "--version\nпример".into()
            },
            skills: if mode == "skill" {
                vec![SkillMention {
                    name: "team:check".into(),
                    start: 3,
                }]
            } else {
                vec![]
            },
            attachments: attachments(mode),
            session_id: matches!(mode, "resume" | "auto" | "full").then(|| "saved".into()),
            model: Some("test".into()),
            effort: Some("high".into()),
            service_tier: Some("fast".into()),
            thread_id: Some("local".into()),
            context: (mode == "skill")
                .then(|| engine.agent_context("test", "turn", "Extra context".into())),
            permission_mode: match mode {
                "accept-edits" => Some(PermissionMode::AcceptEdits),
                "auto" => Some(PermissionMode::Auto),
                "full" => Some(PermissionMode::Full),
                _ => None,
            },
            prompt_mode: (id == "bridge").then(|| "plan".into()),
            session_options: (id == "bridge").then(|| json!({"thinking":true})),
            dynamic_tools: tools::definitions(mode),
            turn_instructions: None,
            require_completion: false,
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
                assert!(!run.control.tool_result(id, Ok(json!(true))));
                assert!(!run.control.respond("wrong-id", true));
                assert!(
                    run.control
                        .respond(id, !matches!(mode, "deny" | "auto" | "full"))
                );
                assert!(!run.control.respond(id, true));
            }
            Event::ToolCall {
                id,
                name,
                arguments,
            } => {
                assert_eq!(name, "Choice");
                assert!(!run.control.respond(id, true));
                assert!(!run.control.answer(id, json!({})));
                assert!(!run.control.tool_result("wrong", Ok(json!(false))));
                if arguments["case"] == "answer" {
                    assert!(run.control.tool_result(id, Ok(json!({"choice":"red"}))));
                    assert!(!run.control.tool_result(id, Ok(json!(false))));
                } else {
                    assert_eq!(arguments["case"], "withdraw");
                }
            }
            Event::ToolWithdrawn { id } => {
                assert!(!run.control.tool_result(id, Ok(json!(false))));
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
        "unsupported-image" => {
            assert_eq!(
                events.last(),
                Some(&Event::Failed {
                    message: "image_input_unsupported".into()
                })
            );
            assert!(transcript.is_empty());
        }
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
            if mode == "resume" && matches!(id, "codex" | "bridge") {
                tools::verify(&events);
            }
            if id == "bridge" {
                assert!(events.iter().any(|e|matches!(e,Event::Activity{activity} if activity["kind"]=="command" && activity["id"]=="call")));
            }
            assert!(events.iter().any(|item| matches!(item, Event::Tool { .. })));
            if mode == "resume" && matches!(id, "claude-code" | "bridge") {
                let statuses = events
                    .iter()
                    .filter_map(|event| match event {
                        Event::Tool { id, status, .. } if id == "shell" => Some(status.as_str()),
                        _ => None,
                    })
                    .collect::<Vec<_>>();
                assert_eq!(statuses, ["in_progress", "failed"]);
                let commands = events
                    .iter()
                    .filter_map(|event| match event {
                        Event::Activity { activity }
                            if activity["kind"] == "command" && activity["id"] == "shell" =>
                        {
                            activity["text"].as_str()
                        }
                        _ => None,
                    })
                    .collect::<Vec<_>>();
                assert_eq!(commands, ["echo demo"]);
            }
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
                let steps = agents
                    .iter()
                    .filter_map(|row| row.get("step"))
                    .collect::<Vec<_>>();
                assert_eq!(steps.len(), if id == "codex" { 3 } else { 2 }, "{agents:?}");
                if id == "codex" {
                    let edit = agents
                        .iter()
                        .find(|row| row["step"]["kind"] == "edit")
                        .unwrap();
                    assert_eq!(
                        edit["blocks"],
                        json!([{"kind":"diff",
                        "text":"--- /dev/null\n+++ b/maze.ts\n@@ -0,0 +1 @@\n+const width = 24;\n"}])
                    );
                    assert!(!events.iter().any(|event| matches!(event,
                        Event::Activity { activity } if activity["kind"] == "diff")));
                }
                assert_eq!(steps[0]["id"], steps[1]["id"]);
                assert_eq!(steps[0]["status"], "running");
                assert_eq!(steps[1]["status"], "completed");
                assert_eq!(steps[1]["kind"], "read");
                assert!(steps[1].get("label").is_none());
                assert!(agents.iter().all(|item| item["id"] == "agent-1"));
                let agents: Vec<_> = agents
                    .into_iter()
                    .filter(|row| row.get("step").is_none())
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
            ("codex", Kind::Codex),
            ("claude-code", Kind::Claude),
            ("acp", Kind::Acp),
        ] {
            let engine = engine(id, kind, "skills", 0);
            let result = engine.skills(id).await.unwrap();
            if kind != Kind::Codex {
                assert_eq!(result, json!({"supported": false}));
            } else {
                assert_eq!(
                    result,
                    json!({"supported":true,"multiple":kind==Kind::Codex,
                    "skills":[{"name":"team:check","description":"Review code"}]})
                );
            }
            if kind != Kind::Acp {
                check(id, kind, "skill").await;
            }
        }
        for kind in [Kind::Codex, Kind::Claude, Kind::Pi] {
            check("bridge", kind, "skill").await;
        }
        for kind in [Kind::Codex, Kind::Claude, Kind::Acp] {
            // Resume the same provider thread without an explicit mode
            // immediately after full access. The next policy must be scoped.
            for mode in ["accept-edits", "auto", "full", "resume"] {
                if kind == Kind::Acp && mode == "auto" {
                    continue;
                }
                println!("wire test bridge {kind:?} {mode}");
                tokio::time::timeout(Duration::from_secs(8), check("bridge", kind, mode))
                    .await
                    .unwrap();
            }
        }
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
                "attachments",
                "image-only",
                "unsupported-image",
                "subagents",
                "deny",
                "cancel",
                "cancel-approval",
                "lost-approval",
                "auth",
                "disconnect",
                "bad-stream",
            ] {
                if mode == "unsupported-image" && !matches!(id, "acp" | "bridge") {
                    continue;
                }
                println!("wire test {id} {mode}");
                tokio::time::timeout(Duration::from_secs(8), check(id, kind, mode))
                    .await
                    .unwrap();
            }
        }
    });
}
