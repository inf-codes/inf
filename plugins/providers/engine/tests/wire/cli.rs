use super::{read, receive, reply, rpc, write};
use serde_json::{Value, json};
use std::env;

pub fn interrupted() {
    let port = env::var("MOCK_CANCEL_PORT").unwrap();
    let socket = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    socket
        .send_to(b"cancel", format!("127.0.0.1:{port}"))
        .unwrap();
}

fn codex_skills() {
    let list = receive("skills/list");
    let cwd = env::current_dir().unwrap();
    assert_eq!(list["params"], json!({"cwds":[cwd],"forceReload":true}));
    reply(
        &list,
        json!({"data":[
            {"cwd":"/unrelated","skills":[{"enabled":true,"name":"wrong"}]},
            {"cwd":cwd,"skills":[
                {"enabled":false,"name":"disabled"},
                {"name":"unspecified","path":"/configured/SKILL.md"},
                {"enabled":true,"name":"without-path"},
                {"name":"team:check","enabled":true,"path":"/configured/SKILL.md",
                 "interface":{"shortDescription":"Review code"},"dependencies":{"private":"value"}},
                {"name":"team:check","enabled":true,"path":"/other/SKILL.md"},
                {"enabled":true,"name":"not a name"}
            ]}
        ]}),
    );
}

pub fn codex(mode: &str) {
    assert_eq!(env::args().nth(4).as_deref(), Some("app-server"));
    rpc("initialize", json!({"userAgent":"fake"}));
    receive("initialized");
    if mode == "skills" {
        return codex_skills();
    }
    if mode == "models" {
        rpc(
            "model/list",
            json!({"data":[{"id":"hidden","hidden":true}],"nextCursor":"page2"}),
        );
        let next = receive("model/list");
        assert_eq!(next["params"]["cursor"], "page2");
        reply(
            &next,
            json!({"data":[{"model":"test","displayName":"Test","supportedReasoningEfforts":[{"reasoningEffort":"high"}],"serviceTiers":[{"id":"priority"}],"isDefault":true}]}),
        );
        return;
    }
    let open = receive(if mode == "resume" {
        "thread/resume"
    } else {
        "thread/start"
    });
    if mode == "resume" {
        assert_eq!(open["params"]["threadId"], "saved");
    }
    assert_eq!(open["params"]["sandbox"], "read-only");
    assert_eq!(open["params"]["approvalPolicy"], "on-request");
    reply(&open, json!({"thread":{"id":"saved"}}));
    if mode == "skill" {
        codex_skills();
    }
    let turn = receive("turn/start");
    let params = &turn["params"];
    assert_eq!(params["threadId"], "saved");
    assert_eq!(params["model"], "test");
    assert_eq!(params["effort"], "high");
    assert_eq!(params["serviceTier"], "fast");
    super::assert_input("codex", mode, &params["input"]);
    reply(&turn, json!({"turn":{"id":"current"}}));
    if mode == "resume" {
        super::tools::exercise(&open, false);
    }
    if mode == "disconnect" {
        return;
    }
    if mode == "bad-stream" {
        println!("untrusted raw provider diagnostic");
        return;
    }
    let note = |method: &str, mut params: Value| {
        params["threadId"] = json!("saved");
        params["turnId"] = json!("current");
        write(json!({"method":method,"params":params}));
    };
    if mode == "auth" {
        note(
            "error",
            json!({"willRetry":false,"error":{"codexErrorInfo":"unauthorized","message":"private details"}}),
        );
        return;
    }
    if mode == "cancel" {
        note(
            "item/agentMessage/delta",
            json!({"itemId":"1","delta":"cancel me"}),
        );
        let stop = receive("turn/interrupt");
        assert_eq!(stop["params"]["turnId"], "current");
        interrupted();
        return;
    }
    write(
        json!({"method":"item/agentMessage/delta","params":{"threadId":"unrelated","turnId":"current","itemId":"1","delta":"foreign"}}),
    );
    if mode == "subagents" {
        let mut item = json!({"type":"collabAgentToolCall","id":"spawn","tool":"spawnAgent","senderThreadId":"saved","status":"inProgress","receiverThreadIds":[],"prompt":"Check tests\nprivate details","model":null,"reasoningEffort":null,"agentsStates":{}});
        note("item/started", json!({"item":item}));
        item["receiverThreadIds"] = json!(["child"]);
        item["agentsStates"] = json!({"child":{"status":"running"}});
        item["status"] = json!("completed");
        note("item/completed", json!({"item":item}));
        for (method, status) in [
            ("item/started", "inProgress"),
            ("item/completed", "completed"),
        ] {
            write(
                json!({"method":method,"params":{"threadId":"child","turnId":"sub-turn","item":{
                    "type":"mcpToolCall","id":"private details","tool":"Read","status":status,
                    "arguments":{"path":"private details"},"result":{"text":"private details"}
                }}}),
            );
        }
        write(
            json!({"method":"item/agentMessage/delta","params":{"threadId":"child","turnId":"sub-turn","delta":"private details"}}),
        );
        for (thread, patch) in [
            ("unrelated", "+private details"),
            (
                "child",
                "--- /dev/null\n+++ b/maze.ts\n@@ -0,0 +1 @@\n+const width = 24;\n",
            ),
        ] {
            write(json!({"method":"turn/diff/updated","params":{
                "threadId":thread,"turnId":"sub-turn","diff":patch,"output":"private details"
            }}));
        }
        item["id"] = json!("wait");
        item["tool"] = json!("wait");
        item["prompt"] = Value::Null;
        item["agentsStates"] = json!({"child":{"status":"completed","message":"Passed","instructions":"private details"}});
        note("item/completed", json!({"item":item}));
    }
    note(
        "item/started",
        json!({"item":{"type":"commandExecution","id":"a","command":"test"}}),
    );
    write(
        json!({"id":"scope","method":"item/fileChange/requestApproval","params":{"threadId":"saved","turnId":"current","grantRoot":"persistent access"}}),
    );
    assert_eq!(read()["result"]["decision"], "decline");
    write(
        json!({"id":"approval","method":"item/commandExecution/requestApproval","params":{"threadId":"saved","turnId":"current","command":"test"}}),
    );
    if mode == "cancel-approval" {
        receive("turn/interrupt");
        interrupted();
        return;
    }
    if mode == "lost-approval" {
        return;
    }
    let result = read();
    assert_eq!(result["id"], "approval");
    assert_eq!(
        result["result"]["decision"],
        if mode == "deny" { "decline" } else { "accept" }
    );
    note(
        "item/agentMessage/delta",
        json!({"itemId":"1","delta":"he"}),
    );
    note(
        "item/agentMessage/delta",
        json!({"itemId":"1","delta":"llo"}),
    );
    note(
        "item/completed",
        json!({"item":{"type":"agentMessage","id":"1","text":"hello"}}),
    );
    note(
        "thread/tokenUsage/updated",
        json!({"tokenUsage":{"last":{"inputTokens":3,"outputTokens":2}}}),
    );
    note(
        "turn/completed",
        json!({"turn":{"id":"current","status":"completed"}}),
    );
}

pub fn claude(mode: &str) {
    let args: Vec<_> = env::args().collect();
    for flag in [
        "--print",
        "--include-partial-messages",
        "--permission-prompt-tool=stdio",
    ] {
        assert!(args.iter().any(|arg| arg == flag));
    }
    assert!(
        args.iter()
            .all(|arg| !arg.contains("пример") && !arg.contains("bypass"))
    );
    let req = read();
    assert_eq!(req["request"]["subtype"], "initialize");
    write(
        json!({"type":"control_response","response":{"request_id":req["request_id"],"subtype":"success","response":{"models":[{"value":"test","displayName":"Test","supportedEffortLevels":["high"],"supportsFastMode":true}]}}}),
    );
    if mode == "models" {
        return;
    }
    assert!(args.iter().any(|arg| arg == "--model=test"));
    assert!(args.iter().any(|arg| arg == "--effort=high"));
    assert!(args.iter().any(|arg| arg.contains("\"fastMode\":true")));
    assert_eq!(
        args.iter().any(|arg| arg == "--resume=saved"),
        mode == "resume"
    );
    let user = read();
    assert_eq!(user["type"], "user");
    super::assert_input("claude-code", mode, &user["message"]["content"]);
    write(json!({"type":"system","subtype":"init","session_id":"saved"}));
    if mode == "auth" {
        write(
            json!({"type":"assistant","error":"authentication_failed","message":{"content":[{"type":"text","text":"private details"}]}}),
        );
        return;
    }
    if mode == "disconnect" {
        return;
    }
    if mode == "bad-stream" {
        println!("untrusted raw provider diagnostic");
        return;
    }
    let stream =
        |event: Value| write(json!({"type":"stream_event","session_id":"saved","event":event}));
    let chunk = |text: &str| {
        stream(json!({"type":"content_block_delta","delta":{"type":"text_delta","text":text}}))
    };
    if mode == "cancel" {
        chunk("cancel me");
        let stop = read();
        assert_eq!(stop["request"]["subtype"], "interrupt");
        interrupted();
        return;
    }
    stream(
        json!({"type":"content_block_start","content_block":{"type":"tool_use","id":"1","name":"Read"}}),
    );
    if mode == "resume" {
        let mut call = json!({"type":"tool_use","id":"shell","name":"Bash","input":{}});
        stream(json!({"type":"content_block_start","content_block":call}));
        call["input"]["command"] = json!("echo demo");
        for _ in 0..2 {
            write(json!({"type":"assistant","message":{"content":[call]}}));
        }
        write(
            json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"shell","is_error":true}]}}),
        );
    }
    if mode == "subagents" {
        write(
            json!({"type":"assistant","message":{"content":[{"type":"tool_use","id":"spawn","name":"Agent","input":{"description":"Check tests","subagent_type":"QA","run_in_background":true,"prompt":"private details"}}]}}),
        );
        write(
            json!({"type":"system","subtype":"task_started","task_id":"task","tool_use_id":"spawn","description":"Check tests","task_type":"local_agent","is_backgrounded":true}),
        );
        write(
            json!({"type":"assistant","parent_tool_use_id":"spawn","message":{"content":[
                {"type":"tool_use","id":"private details","name":"Read","input":{"path":"private details"}},
                {"type":"text","text":"private details"}
            ]}}),
        );
        write(
            json!({"type":"user","parent_tool_use_id":"spawn","message":{"content":[
                {"type":"tool_result","tool_use_id":"private details","content":"private details"}
            ]}}),
        );
        write(
            json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"spawn","content":"private details"}]}}),
        );
        write(
            json!({"type":"system","subtype":"task_updated","task_id":"task","patch":{"status":"paused"}}),
        );
        write(
            json!({"type":"system","subtype":"task_notification","task_id":"task","status":"completed","summary":"Passed","output_file":"private details"}),
        );
    }
    write(
        json!({"type":"assistant","parent_tool_use_id":"1","message":{"content":[{"type":"text","text":"child result"}]}}),
    );
    write(
        json!({"type":"control_request","request_id":"unsafe","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"a".repeat(4097)}}}),
    );
    assert_eq!(read()["response"]["response"]["behavior"], "deny");
    write(
        json!({"type":"control_request","request_id":"r","request":{"subtype":"can_use_tool","tool_name":"Read","input":{"path":"example"}}}),
    );
    if mode == "cancel-approval" {
        assert_eq!(read()["request"]["subtype"], "interrupt");
        interrupted();
        return;
    }
    if mode == "lost-approval" {
        return;
    }
    let reply = read();
    assert_eq!(reply["response"]["request_id"], "r");
    assert_eq!(
        reply["response"]["response"]["behavior"],
        if mode == "deny" { "deny" } else { "allow" }
    );
    if mode != "deny" {
        assert_eq!(
            reply["response"]["response"]["updatedInput"]["path"],
            "example"
        );
    }
    write(json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"1"}]}}));
    stream(json!({"type":"message_start"}));
    chunk("he");
    chunk("llo");
    write(json!({"type":"assistant","message":{"content":[{"type":"text","text":"hello"}]}}));
    write(
        json!({"type":"result","subtype":"success","usage":{"input_tokens":3,"output_tokens":2},"result":"hello"}),
    );
}
