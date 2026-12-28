use super::{Event, Value, json, read, write};
use inf_codes_providers::DynamicTool;

pub(super) fn definitions(mode: &str) -> Vec<DynamicTool> {
    if mode != "resume" {
        return vec![];
    }
    vec![DynamicTool {
        name: "Choice",
        description: "Pick a color.",
        input_schema: json!({"type":"object"}),
        native_capability: "nativeChoice",
    }]
}

pub(super) fn exercise(open: &Value, bridge: bool) {
    let definition = &open["params"]["dynamicTools"][0];
    assert_eq!(definition["name"], "Choice");
    assert_eq!(definition["inputSchema"]["type"], "object");
    if bridge {
        assert_eq!(definition["alwaysListed"], true);
    } else {
        assert_eq!(definition["type"], "function");
        assert_eq!(definition["deferLoading"], false);
    }

    let thread = if bridge { "local" } else { "saved" };
    let turn = if bridge { "active" } else { "current" };
    let params = json!({
        "threadId":thread, "providerThreadId":"saved", "turnId":turn,
        "tool":"Choice", "callId":"first", "arguments":{"case":"withdraw"}
    });
    let call = |id, params: &Value| {
        write(json!({"jsonrpc":"2.0","id":id,"method":"item/tool/call","params":params}));
    };
    let reject = |id| {
        let response = read();
        assert_eq!(response["id"], id);
        assert!(response["result"]["success"] == false || response.get("error").is_some());
    };
    for key in ["threadId", "turnId", "tool", "namespace"] {
        let mut other = params.clone();
        other[key] = json!("foreign");
        call(41, &other);
        reject(41);
    }
    call(42, &params);
    let mut next = params.clone();
    next["callId"] = json!("second");
    next["arguments"]["case"] = json!("answer");
    call(43, &next);
    reject(43);
    write(json!({"method":"notifications/cancelled","params":{"requestId":42}}));
    call(44, &params);
    reject(44);
    call(45, &next);
    let response = read();
    assert_eq!(response["id"], 45);
    assert_eq!(
        response["result"],
        json!({
            "success":true,"contentItems":[{"type":"inputText","text":r#"{"choice":"red"}"#}]
        })
    );
    call(46, &next);
    reject(46);
}

pub(super) fn verify(events: &[Event]) {
    let calls = events
        .iter()
        .filter_map(|event| match event {
            Event::ToolCall { id, .. } => Some(id),
            _ => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(calls.len(), 2);
    assert_ne!(calls[0], calls[1]);
    assert!(events.contains(&Event::ToolWithdrawn {
        id: calls[0].clone()
    }));
}
