use super::*;

#[test]
fn source_excerpts_keep_only_matching_display_hints() {
    let rows = project(&json!({"kind":"item.close","item":{"type":"mcpToolCall",
        "args":{"language":"javascript"},
        "arguments":{"code":"print(42)","language":"python","path":"tools/demo.py","other":"private"}
    }}));
    assert_eq!(
        rows,
        [json!({"kind":"code","text":"print(42)","language":"python","path":"tools/demo.py"})]
    );
    let patch = "--- /dev/null\n+++ b/maze.ts\n@@ -0,0 +1 @@\n+const width = 24;\n";
    assert_eq!(
        project(&json!({"kind":"turn.diff","diff":patch})),
        [json!({"kind":"diff","text":patch})]
    );
    assert_eq!(
        project(&json!({"kind":"turn.diff","diff":"+old","language":"ts","path":"new name.ts"})),
        [json!({"kind":"diff","text":"+old","language":"ts","path":"new name.ts"})]
    );
    assert_eq!(
        project(
            &json!({"kind":"turn.diff","diff":"+old","language":"../ts","path":"../private.ts"})
        ),
        [json!({"kind":"diff","text":"+old"})]
    );
    let files = project(
        &json!({"kind":"item.close","item":{"type":"fileChange","changes":[
            {"diff":"+fn main() {}","language":"rust","path":"lib.rs","output":"private"},
            {"diff":"+other","language":"x".repeat(33)}
        ]}}),
    );
    assert_eq!(
        files,
        [
            json!({"kind":"diff","text":"+fn main() {}","language":"rust","path":"lib.rs"}),
            json!({"kind":"diff","text":"+other"})
        ]
    );
}

#[test]
fn distinguishes_repeated_output_from_a_replacement_snapshot() {
    for (kind, snapshot) in [
        ("item.outputDelta", false),
        ("command.outputSnapshot", true),
    ] {
        assert_eq!(
            project(&json!({"kind":kind,"text":"same"}))[0],
            json!({"kind":"output","text":"same","snapshot":snapshot})
        );
    }
    let rows =
        project(&json!({"kind":"item.close","item":{"type":"command","aggregatedOutput":"same"}}));
    assert_eq!(
        rows[0],
        json!({"kind":"output","text":"same","snapshot":true})
    );
}

#[test]
fn projects_only_display_fields_from_tool_events() {
    let event = json!({"kind":"item.close","key":{"providerItemId":"call"},"status":"completed",
      "item":{"type":"tool","tool":"test","args":{"code":"print(42)","language":"python","env":"private"},
             "result":{"content":[{"type":"text","text":"ok"},{"type":"raw","text":"private"}]}}});
    let rows = project(&event);
    assert_eq!(rows.len(), 2);
    assert_eq!(
        rows[0],
        json!({"id":"call","kind":"result","status":"completed","text":"ok"})
    );
    assert_eq!(
        rows[1],
        json!({"id":"call","kind":"code","status":"completed","text":"print(42)","language":"python"})
    );
    assert!(!format!("{rows:?}").contains("private"));
    assert!(project(&json!({"kind":"provider.raw","text":"ignored"})).is_empty());
}

#[test]
fn redacts_credentials_and_limits_payloads_at_utf8_boundaries() {
    let output = project(
        &json!({"kind":"item.outputDelta","text":"ok\nAuthorization: Bearer private\nBB_TOKEN=private\nnext\nhttps://user:private@example.net/"}),
    );
    assert_eq!(
        output[0]["text"],
        "ok\n[redacted]\n[redacted]\nnext\n[redacted]"
    );
    assert_eq!(redact("aиеб", 4), "aи");
    assert_eq!(redact("+🍏\n+more\n", 2), "+");
    assert_eq!(
        redact(
            "-----BEGIN PRIVATE KEY-----\nprivate\n-----END PRIVATE KEY-----",
            4096
        ),
        "[redacted]"
    );
    let diff = project(
        &json!({"kind":"item.close","item":{"type":"fileChange","changes":[{"path":"../private","diff":"-x\n+y"},{"path":"src/lib.rs","diff":"+ok"}]}}),
    );
    assert_eq!(diff[0], json!({"kind":"diff","text":"-x\n+y"}));
    assert_eq!(diff[1]["path"], "src/lib.rs");
    assert!(excerpt(&"пример".repeat(4096)).len() <= 8192);
}

#[test]
fn strips_query_and_fragment_from_safe_citations_and_rejects_non_web_targets() {
    let url = safe::link("https://example.net/docs?token=redacted#section");
    assert_eq!(url.as_deref(), Some("https://example.net/docs"));
    for input in [
        "https://user:pass@example.net",
        "file:///tmp/example",
        "javascript:alert(1)",
        "http://127.0.0.1/",
        "http://host.local",
        "data:image/png;base64,abc",
    ] {
        assert_eq!(safe::link(input), None);
    }
}

#[test]
fn maps_steps_and_context_without_forwarding_session_metadata() {
    let steps = project(
        &json!({"kind":"item.close","item":{"type":"planSteps","steps":[{"step":"check","status":"pending"}]}}),
    );
    assert_eq!(
        steps[0],
        json!({"kind":"plan","steps":[{"text":"check","status":"pending"}]})
    );
    let context = project(
        &json!({"kind":"contextWindow","snapshot":{"usedTokens":55,"contextWindowTokens":500,"providerSessionId":"private"}}),
    );
    assert_eq!(context[0], json!({"kind":"context","used":55,"limit":500}));
}
