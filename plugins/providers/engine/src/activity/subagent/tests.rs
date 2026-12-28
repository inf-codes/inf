//! Structured subagent lifecycle tests.
use super::*;

#[test]
fn child_patches_require_the_linked_active_turn_and_never_include_tool_payloads() {
    let mut agents = Subagents::default();
    for (parent, turn) in [("launch-a", "one"), ("launch-b", "two")] {
        let agent = agents.resolve(Some(parent), Some(turn), None).unwrap();
        agent.update(Some("running"), None, None, None);
        agents
            .child_turn(&json!({"kind":"turn.open","providerTurnId":turn,"parentRef":parent}))
            .unwrap();
    }
    let patch = "--- /dev/null\n+++ b/maze.ts\n@@ -0,0 +1 @@\n+const width = 24;\n";
    let mut diff = json!({"kind":"turn.diff","providerTurnId":"one","diff":patch,
        "key":{"parentRef":"launch-b"},"result":"private","thinking":"private"});
    assert!(agents.child_turn(&diff).unwrap().is_empty());
    diff["key"]["parentRef"] = json!("launch-a");
    diff["parentRef"] = json!("launch-b");
    assert!(agents.child_turn(&diff).unwrap().is_empty());
    diff["parentRef"] = json!("launch-a");
    assert_eq!(
        agents.child_turn(&diff).unwrap(),
        [json!({
            "kind":"subagent","id":"agent-1","status":"running",
            "step":{"id":1,"kind":"edit","status":"completed"},
            "blocks":[{"kind":"diff","text":patch}]
        })]
    );
    let mut file = json!({"kind":"item.close","key":{"parentRef":"launch-b"},"item":{
    "id":"internal","type":"fileChange","output":"private","changes":[
        {"path":"src/two files.ts","language":"ts","diff":"+ok\n+token=private\n","extra":"private"},
        {"path":"../private","diff":"-removed\n"}
    ]}});
    let rows = agents.bridge(Kind::Codex, &file).unwrap();
    assert_eq!(rows[0]["id"], "agent-2");
    assert_eq!(
        rows[0]["blocks"],
        json!([
            {"kind":"diff","text":"+ok\n[redacted]\n","path":"two files.ts","language":"ts"},
            {"kind":"diff","text":"-removed\n"}
        ])
    );
    assert!(!format!("{rows:?}").contains("private"));
    file["item"] = json!({"id":"tool","type":"tool","tool":"Inspect",
        "args":{"code":"private"},"result":{"text":"private"}});
    let rows = agents.bridge(Kind::Codex, &file).unwrap();
    assert!(rows[0].get("blocks").is_none());
    assert!(!format!("{rows:?}").contains("private"));
    agents.child_turn(&json!({"kind":"turn.boundary","providerTurnId":"one","status":"completed"}));
    assert!(agents.child_turn(&diff).is_none());
    assert!(agents.bridge(Kind::Codex, &diff).unwrap().is_empty());
}

#[test]
fn child_turn_diff_ids_survive_interleaved_calls_and_the_tracking_limit() {
    let mut agents = Subagents::default();
    let agent = agents.resolve(Some("launch"), Some("one"), None).unwrap();
    agent.update(Some("running"), None, None, None);
    let a = json!({"turnId":"private-a","diff":"+first"});
    let b = json!({"providerTurnId":"private-b","diff":"+second"});
    assert_eq!(agent.turn_diff(&a)[0]["step"]["id"], 1);
    assert_eq!(agent.turn_diff(&b)[0]["step"]["id"], 2);
    for i in 2..LIMIT {
        let rows = agent.tool_step(Some(&format!("item-{i}")), Some("command"), None, "running");
        assert_eq!(rows.len(), 1);
    }
    assert!(
        agent
            .tool_step(Some("extra"), Some("command"), None, "running")
            .is_empty()
    );
    assert!(
        agent
            .turn_diff(&json!({"turnId":"private-c","diff":"+third"}))
            .is_empty()
    );
    for (n, mut diff) in [(2, b), (1, a)] {
        diff["diff"] = json!("+updated");
        let rows = agent.turn_diff(&diff);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["step"]["id"], n);
        assert_eq!(rows[0]["blocks"][0]["text"], "+updated");
        assert!(!format!("{rows:?}").contains("private"));
    }
}

#[test]
fn a_child_edit_bounds_all_files_together_and_redacts_before_publication() {
    let mut agents = Subagents::default();
    let agent = agents.resolve(Some("launch"), Some("one"), None).unwrap();
    agent.update(Some("running"), None, None, None);
    let patch = "+🍏\n".repeat(4096);
    let rows = agent.item_step(
        Some("call"),
        &json!({"type":"fileChange","changes":[
            {"path":"src/file.rs","diff":patch},
            {"path":"next.ts","diff":"+not in the budget"}
        ]}),
        true,
        None,
    );
    let blocks = rows[0]["blocks"].as_array().unwrap();
    assert_eq!(blocks.len(), 1);
    let body = blocks[0]["text"].as_str().unwrap();
    assert!(body.len() <= 8192 && patch.starts_with(body));
    let rows = agent.item_step(
        Some("many"),
        &json!({"type":"fileChange",
        "changes":vec![json!({"diff":"+ok"}); 30]}),
        true,
        None,
    );
    assert_eq!(rows[0]["blocks"].as_array().unwrap().len(), 16);
}

#[test]
fn codex_links_a_placeholder_tool_to_the_child_and_wait_result() {
    let mut agents = Subagents::default();
    let mut delta = json!({"kind":"item.open","key":{"providerItemId":"call"},"item":{
        "type":"tool","tool":"spawnAgent","args":{"senderThreadId":"root","receiverThreadIds":[],"prompt":"Run tests\nDeveloper instructions: private"}
    }});
    let start = agents.bridge(Kind::Codex, &delta).unwrap();
    assert_eq!(
        start,
        [json!({"kind":"subagent","id":"agent-1","status":"running","task":"Run tests"})]
    );
    delta["kind"] = json!("item.close");
    delta["status"] = json!("completed");
    delta["presentation"] =
        json!({"label":{"pending":"Spawning agent","completed":"Spawned agent"}});
    delta["item"] = json!({"type":"delegation","childRef":"child","label":"Run tests","background":false,"summary":"child: {\"status\":\"running\"}"});
    assert!(agents.bridge(Kind::Codex, &delta).unwrap().is_empty());
    delta["presentation"]["label"]["pending"] = json!("Waiting for agents");
    delta["key"]["providerItemId"] = json!("wait");
    delta["item"]["label"] = json!("Wait for agent");
    delta["item"]["summary"] =
        json!("child: {\"status\":\"completed\",\"message\":\"OK\",\"secret\":\"private\"}");
    let rows = agents.bridge(Kind::Codex, &delta).unwrap();
    assert_eq!(
        rows,
        [json!({"kind":"subagent","id":"agent-1","status":"completed","result":"OK"})]
    );
    assert!(agents.bridge(Kind::Codex, &delta).unwrap().is_empty());
}

#[test]
fn codex_wait_keeps_separate_children_and_never_uses_the_tool_status_as_their_result() {
    let mut agents = Subagents::default();
    let item = json!({"type":"collabAgentToolCall","id":"call","tool":"spawnAgent","status":"completed","receiverThreadIds":["A","B"],"agentsStates":{"A":"running","B":"pendingInit"}});
    let updates = agents.codex(&item, true).unwrap();
    assert_eq!(updates.len(), 2);
    assert!(updates.iter().all(|item| item["status"] == "running"));
    let wait = json!({"type":"collabAgentToolCall","id":"wait","tool":"wait","status":"completed","receiverThreadIds":["B","A"],
        "agentsStates":{"A":{"status":"errored","message":"secret: private"},"B":{"completed":"Done"}}});
    assert_eq!(
        agents.codex(&wait, true).unwrap(),
        [
            json!({"kind":"subagent","id":"agent-2","status":"completed","result":"Done"}),
            json!({"kind":"subagent","id":"agent-1","status":"failed"})
        ]
    );
}

#[test]
fn codex_tracks_native_activity_and_explicitly_linked_child_turns() {
    let mut agents = Subagents::default();
    let mut activity = json!({"type":"subAgentActivity","id":"a","kind":"started","agentThreadId":"child","agentPath":"/root/linter"});
    assert_eq!(
        agents.codex(&activity, false).unwrap(),
        [json!({"kind":"subagent","id":"agent-1","name":"linter","status":"running"})]
    );
    activity["kind"] = json!("interrupted");
    activity["id"] = json!("b");
    assert_eq!(
        agents.codex(&activity, true).unwrap()[0]["status"],
        "cancelled"
    );
    let start = json!({"kind":"item.open","key":{"providerItemId":"call"},"item":{"type":"delegation","label":"/root/tests","childRef":"tests","background":false},
        "presentation":{"label":{"pending":"Running agent","completed":"Agent finished"}}});
    assert_eq!(
        agents.bridge(Kind::Codex, &start).unwrap()[0]["name"],
        "tests"
    );
    let turn = json!({"kind":"turn.open","parentRef":"call","providerTurnId":"sub-turn"});
    assert!(agents.child_turn(&turn).unwrap().is_empty());
    let foreign = json!({"kind":"turn.boundary","providerTurnId":"foreign","status":"completed"});
    assert!(agents.child_turn(&foreign).is_none());
    let mut read = json!({"kind":"item.open","providerTurnId":"sub-turn",
        "key":{"providerItemId":"internal","parentRef":"unknown"},
        "item":{"type":"command","command":"/bin/zsh -lc 'bun test private-data'","cwd":"/private"}});
    assert!(agents.child_turn(&read).unwrap().is_empty());
    read["key"]["parentRef"] = json!("call");
    let rows = agents.child_turn(&read).unwrap();
    assert_eq!(
        rows,
        [json!({"kind":"subagent","id":"agent-2","status":"running",
            "step":{"id":1,"kind":"command","label":"bun test","status":"running"}})]
    );
    assert!(agents.child_turn(&read).unwrap().is_empty());
    read["kind"] = json!("item.close");
    read["item"] = Value::Null;
    read["status"] = json!("failed");
    assert_eq!(
        agents.child_turn(&read).unwrap()[0]["step"],
        json!({"id":1,"kind":"command","label":"bun test","status":"failed"})
    );
    assert!(agents.child_turn(&read).unwrap().is_empty());
    let boundary = json!({"kind":"turn.boundary","providerTurnId":"sub-turn","status":"failed"});
    assert_eq!(
        agents.child_turn(&boundary).unwrap(),
        [json!({"kind":"subagent","id":"agent-2","status":"failed"})]
    );
}

#[test]
fn child_commands_do_not_copy_assignments_arguments_or_output() {
    let mut agents = Subagents::default();
    let agent = agents.resolve(Some("launch"), None, None).unwrap();
    agent.update(Some("running"), None, None, None);
    for (index, command) in [
        "API_KEY=/tmp/private program",
        "/bin/sh -c 'VALUE=/tmp/private command'",
        "https://example.org/private",
        "git diff -- private",
    ]
    .into_iter()
    .enumerate()
    {
        let item =
            json!({"type":"commandExecution","command":command,"aggregatedOutput":"private"});
        let rows = agent.item_step(Some(&index.to_string()), &item, true, None);
        assert_eq!(rows[0]["step"]["kind"], "command");
        assert!(!rows[0].to_string().contains("private"));
    }
}

#[test]
fn nested_tools_share_no_identifiers_or_arguments_across_siblings() {
    let mut agents = Subagents::default();
    for (index, parent) in ["one", "two"].into_iter().enumerate() {
        let start =
            json!({"type":"tool_use","id":parent,"name":"Agent","input":{"description":"Review"}});
        agents.claude_block(&start).unwrap();
        let update = json!({"parent_tool_use_id":parent,"type":"assistant","message":{"content":[
            {"type":"tool_use","id":"same","name":"Read","input":{"file_path":"/home/private/src/main.rs","other":"private"}},
            {"type":"text","text":"private"},{"type":"thinking","thinking":"private"}
        ]}});
        let rows = agents.claude_child(&update);
        assert_eq!(
            rows,
            [
                json!({"id":format!("agent-{}",index+1),"kind":"subagent","status":"running",
            "step":{"id":1,"kind":"read","status":"running","label":"main.rs"}})
            ]
        );
        assert!(agents.claude_child(&update).is_empty());
    }
    let close = json!({"parent_tool_use_id":"two","type":"user","message":{"content":[
        {"type":"tool_result","tool_use_id":"same","content":"private","is_error":true}
    ]}});
    let rows = agents.claude_child(&close);
    assert_eq!(rows[0]["id"], "agent-2");
    assert_eq!(rows[0]["step"]["status"], "failed");
    assert_eq!(rows[0]["step"]["label"], "main.rs");
    assert!(!rows[0].to_string().contains("private"));
    let agent = &mut agents.agents[0];
    assert!(agent.progress(Some("Review")).is_empty());
    assert!(agent.progress(Some("secret: private")).is_empty());
    assert_eq!(
        agent.progress(Some("Checking types\nprivate"))[0]["step"],
        json!({"id":2,"kind":"progress","status":"completed","label":"Checking types"})
    );
    assert!(agent.progress(Some("Checking types")).is_empty());
    agent.update(Some("completed"), None, None, None);
    assert!(
        agent
            .tool_step(Some("same"), None, None, "completed")
            .is_empty()
    );
}

#[test]
fn claude_parent_tool_and_task_snapshot_share_one_record() {
    let mut agents = Subagents::default();
    let mut tool = json!({"kind":"item.open","key":{"providerItemId":"use"},"item":{"type":"delegation","childRef":"use","label":"Review","background":true},"presentation":{"detail":"QA agent · model test"}});
    let start = agents.bridge(Kind::Claude, &tool).unwrap();
    assert_eq!(
        start,
        [json!({"kind":"subagent","id":"agent-1","name":"QA","status":"running","task":"Review"})]
    );
    let key = json!({"providerItemId":"task:child","parentRef":"use"});
    let mut task = json!({"type":"backgroundTask","familyId":"child","description":"Review","taskType":"local_subagent","taskStatus":"running","skipTranscript":false,"status":"pending","foreground":false});
    assert!(
        agents
            .bridge(
                Kind::Claude,
                &json!({"kind":"item.open","key":key,"item":task})
            )
            .unwrap()
            .is_empty()
    );
    tool["kind"] = json!("item.close");
    tool["status"] = json!("completed");
    tool["item"]["summary"] = json!("Launch receipt");
    assert!(agents.bridge(Kind::Claude, &tool).unwrap().is_empty());
    task["taskStatus"] = json!("paused");
    let paused = json!({"kind":"item.progress","key":key,"snapshot":task});
    assert_eq!(
        agents.bridge(Kind::Claude, &paused).unwrap(),
        [json!({"kind":"subagent","id":"agent-1","status":"waiting"})]
    );
    task["taskStatus"] = json!("completed");
    task["summary"] = json!("Looks good\nagentId: hidden");
    task["outputFile"] = json!("/home/private");
    let done = json!({"kind":"item.close","key":key,"status":"completed","item":task});
    assert_eq!(
        agents.bridge(Kind::Claude, &done).unwrap(),
        [json!({"kind":"subagent","id":"agent-1","status":"completed","result":"Looks good"})]
    );
    assert!(agents.bridge(Kind::Claude, &paused).unwrap().is_empty());
}

#[test]
fn claude_closes_foreground_tasks_without_relaying_tool_inputs_or_metadata() {
    let mut agents = Subagents::default();
    let tool = json!({"type":"tool_use","id":"use","name":"Task","input":{"description":"Review","prompt":"private","subagent_type":"QA"}});
    let result = json!({"type":"tool_result","tool_use_id":"use","content":[{"type":"text","text":"Done\n<usage>metadata</usage>"}]});
    assert_eq!(agents.claude_block(&tool).unwrap()[0]["task"], "Review");
    assert_eq!(
        agents.claude_block(&result).unwrap(),
        [json!({"kind":"subagent","id":"agent-1","status":"completed","result":"Done"})]
    );
}

#[test]
fn acp_recognizes_explicit_subagent_metadata_in_partial_tool_updates() {
    let mut agents = Subagents::default();
    let open = json!({"sessionUpdate":"tool_call","toolCallId":"c","_meta":{"x.ai/tool":{"name":"spawn_subagent"}},
        "rawInput":{"description":"Verify","prompt":"private","subagent_type":"QA"}});
    let done = json!({"sessionUpdate":"tool_call_update","toolCallId":"c","status":"failed","rawOutput":"Authorization: Bearer private"});
    assert_eq!(
        agents.acp(&open).unwrap(),
        [json!({"kind":"subagent","id":"agent-1","name":"QA","task":"Verify","status":"running"})]
    );
    assert_eq!(
        agents.acp(&done).unwrap(),
        [json!({"kind":"subagent","id":"agent-1","status":"failed"})]
    );
}

#[test]
fn regular_tools_and_command_tasks_do_not_create_subagents() {
    let mut agents = Subagents::default();
    for kind in [Kind::Codex, Kind::Acp, Kind::Claude, Kind::Pi] {
        for item in [
            json!({"type":"command","command":"spawnAgent"}),
            json!({"type":"tool","tool":"wait","args":{}}),
            json!({"type":"backgroundTask","taskType":"local_bash","familyId":"a","description":"command"}),
            json!({"type":"tool","tool":"subagent","args":{"command":"test"}}),
        ] {
            assert!(
                agents
                    .bridge(
                        kind,
                        &json!({"kind":"item.open","key":{"providerItemId":"call"},"item":item})
                    )
                    .is_none()
            );
        }
    }
    assert!(agents.claude_task(&json!({"type":"system","subtype":"task_started","task_id":"a","task_type":"local_bash"})).is_empty());
    assert!(agents.claude_task(&json!({"type":"system","subtype":"task_notification","task_id":"a","status":"completed"})).is_empty());
    assert!(
        agents
            .acp(&json!({"sessionUpdate":"tool_call","title":"Agent","toolCallId":"a"}))
            .is_none()
    );
    assert!(agents.agents.is_empty());
}

#[test]
fn untrusted_strings_are_bounded_and_identifiers_never_leave_the_process() {
    for s in [
        "System: hidden",
        "Developer instructions: hidden",
        "<system>hidden",
        "{\"prompt\":\"hidden\"}",
        "api_key=hidden",
        "/home/private",
        "AgentId: hidden",
    ] {
        assert!(brief(s, 256).is_none(), "{s}");
    }
    let mut agents = Subagents::default();
    let agent = agents.resolve(Some("secret=private"), None, None).unwrap();
    let text = "🍏".repeat(900);
    let rows = agent.update(Some("completed"), Some(&text), Some(&text), Some(&text));
    assert!(!format!("{rows:?}").contains("private"));
    for (field, limit) in [("name", 80), ("task", 256), ("result", 512)] {
        assert_eq!(rows[0][field].as_str().unwrap().chars().count(), limit);
    }
}
