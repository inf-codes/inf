use super::{cli, read, receive, reply, write};
use serde_json::{Value, json};

fn delta(value: Value) {
    write(
        json!({"jsonrpc":"2.0","method":"thread/delta","params":{"threadId":"local","deltas":[value]}}),
    );
}

fn interrupted() {
    let stop = receive("thread/stop");
    assert_eq!(stop["params"]["threadId"], "local");
    assert_eq!(stop["params"]["providerThreadId"], "saved");
    assert_eq!(stop["params"]["activeTurnId"], "active");
    assert_eq!(stop["params"]["intent"], "interrupt");
    cli::interrupted();
}

fn approval(id: u64, session: &str, decisions: Value) {
    write(
        json!({"jsonrpc":"2.0","id":id,"method":"interaction/request","params":{
            "threadId":"local","providerThreadId":session,"turnId":"active",
            "payload":{"kind":"approval","subject":{"kind":"command","command":"example","cwd":null},
            "availableDecisions":decisions}
        }}),
    );
}

pub(super) fn mock(mode: &str) {
    let init = receive("initialize");
    assert_eq!(init["params"]["protocolVersion"], 2);
    assert_eq!(init["params"]["grammarVersions"], json!([3, 3]));
    reply(
        &init,
        json!({"protocolVersion":2,"capabilities":{"grammarVersions":[3,3],"fork":"tip","steerMode":"inject"}}),
    );
    if mode == "models" {
        let request = receive("model/list");
        approval(1, "saved", json!(["allow_once", "deny"]));
        assert_eq!(read()["result"]["decision"], "deny");
        reply(
            &request,
            json!({"models":[{
                "id":"test","model":"test","displayName":"Test","isDefault":true,
                "supportedReasoningEfforts":[{"reasoningEffort":"high"}],"supportedServiceTiers":[{"id":"fast"}],
                "sessionOptions":[{"id":"thinking","label":"Thinking","value":true},{"id":"permissionMode","value":"full"}]
            }]}),
        );
        return;
    }
    let resume = matches!(mode, "resume" | "auto" | "full");
    let open = receive(if resume {
        "thread/resume"
    } else {
        "thread/start"
    });
    if resume {
        assert_eq!(open["params"]["providerThreadId"], "saved");
        delta(json!({"kind":"item.textDelta","channel":"agentMessage","text":"old transcript"}));
    }
    assert_eq!(open["params"]["threadId"], "local");
    let options = &open["params"]["options"];
    let expected = match mode {
        "auto" => json!(["auto", "workspace", "ask", "automatic"]),
        "full" => json!(["full", "full", null, null]),
        _ => json!(["accept-edits", "workspace", "ask", "user"]),
    };
    for (index, key) in [
        "permissionMode",
        "permissionScope",
        "permissionEscalation",
        "approvalReviewer",
    ]
    .iter()
    .enumerate()
    {
        assert_eq!(options.get(key), Some(&expected[index]));
    }
    assert_eq!(options["model"], "test");
    assert_eq!(options["reasoningLevel"], "high");
    assert_eq!(options["serviceTier"], "fast");
    assert_eq!(options["promptMode"], "plan");
    assert_eq!(options["sessionOptions"], json!({"thinking":true}));
    reply(
        &open,
        json!({"providerThreadId":"saved","sessionRestorable":true}),
    );
    let start = receive("turn/start");
    let params = &start["params"];
    if mode == "skill" {
        assert!(
            options["instructions"]
                .as_str()
                .unwrap()
                .contains("Extra context")
        );
        assert!(params["options"].get("instructions").is_none());
    } else {
        assert_eq!(&params["options"], options);
    }
    assert_eq!(params["providerThreadId"], "saved");
    super::assert_input("bridge", mode, &params["input"]);
    let id = params["clientRequestId"].as_str().unwrap();
    assert!(
        id.starts_with("creq_")
            && id.len() == 15
            && id[5..]
                .chars()
                .all(|c| "23456789abcdefghijkmnpqrstuvwxyz".contains(c))
    );
    match mode {
        "unsupported-image" => {
            write(
                json!({"jsonrpc":"2.0","id":start["id"],"error":{"code":-32000,"message":"image_input_unsupported"}}),
            );
            return;
        }
        "disconnect" => return,
        "bad-stream" => {
            println!("untrusted raw provider diagnostic");
            return;
        }
        "auth" => {
            write(
                json!({"method":"provider/recovery","params":{"threadId":"local","kind":"authRequired","message":"private details"}}),
            );
            return;
        }
        _ => {}
    }
    delta(json!({"kind":"turn.open","providerTurnId":"active"}));
    if mode == "resume" {
        super::tools::exercise(&open, true);
    }
    if mode == "cancel" {
        delta(json!({"kind":"item.textDelta","channel":"agentMessage","text":"cancel me"}));
        interrupted();
        return;
    }
    // Real hosts can interleave these messages with the response to turn/start.
    if mode == "subagents" {
        let key = json!({"providerItemId":"spawn"});
        let item = json!({"type":"tool","tool":"subagent","args":{"agent":"QA","task":"Check tests","instructions":"private details"}});
        delta(json!({"kind":"item.open","key":key,"item":item}));
        delta(json!({"kind":"item.progress","key":key,"message":"private details"}));
        for (kind, status) in [("item.open", "in_progress"), ("item.close", "completed")] {
            delta(
                json!({"kind":kind,"key":{"providerItemId":"private details","parentRef":"spawn"},
                "status":status,"item":{"type":"tool","tool":"Read","args":{"path":"private details"},"result":"private details"}}),
            );
        }
        delta(
            json!({"kind":"item.outputDelta","key":{"providerItemId":"child","parentRef":"spawn"},"text":"private details"}),
        );
        delta(
            json!({"kind":"item.close","key":key,"status":"completed","item":item,"resultText":"Passed"}),
        );
    }
    delta(
        json!({"kind":"item.textDelta","channel":"agentMessage","providerTurnId":"other","text":"foreign"}),
    );
    delta(
        json!({"kind":"item.open","key":{"providerItemId":"call"},"item":{"type":"command","command":"example"}}),
    );
    if mode == "resume" {
        // Some bridges put the id and final status on the item itself.
        delta(
            json!({"kind":"item.open","item":{"id":"shell","type":"command","command":"echo demo"}}),
        );
        delta(
            json!({"kind":"item.close","item":{"id":"shell","type":"command","status":"failed"}}),
        );
    }
    approval(3, "other", json!(["allow_once", "deny"]));
    assert_eq!(read()["result"]["decision"], "deny");
    approval(4, "saved", json!(["allow_for_session", "deny"]));
    assert_eq!(read()["result"]["decision"], "deny");
    approval(
        5,
        "saved",
        json!(["allow_for_session", "allow_once", "deny"]),
    );
    if mode == "cancel-approval" {
        interrupted();
        return;
    }
    if mode == "lost-approval" {
        return;
    }
    let decision = read();
    assert_eq!(decision["id"], 5);
    assert_eq!(
        decision["result"]["decision"],
        if matches!(mode, "deny" | "auto" | "full") {
            "deny"
        } else {
            "allow_once"
        }
    );
    reply(&start, json!({"threadId":"local"}));
    delta(
        json!({"kind":"item.textDelta","key":{"providerItemId":"message"},"channel":"agentMessage","text":"hello"}),
    );
    delta(
        json!({"kind":"item.close","key":{"providerItemId":"message"},"item":{"type":"agentMessage","text":"hello"}}),
    );
    delta(json!({"kind":"usage","last":{"inputTokens":3,"outputTokens":2}}));
    delta(json!({"kind":"turn.boundary","providerTurnId":"active","status":"completed"}));
}
