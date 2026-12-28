use super::*;

#[path = "codex_tests.rs"]
mod codex;

#[tokio::test]
async fn native_codex_skill_turn_offers_a_card_and_resumes_with_safe_launch_options() {
    let draft = plan("source", &["check now"]);
    let script = include_str!("fixtures/codex.sh").replace("%PLAN%", &draft.to_string());
    let agent = Engine::new(configured(Kind::Codex, script)).unwrap();
    let owner = Node::with_agent(Arc::new(Store::memory().unwrap()), agent);
    let chat = owner.chat(None);
    let turn = call(
        &owner.host,
        "providers",
        "send",
        json!({
            "requestId":new_id().unwrap(), "id":chat, "provider":"fixture",
            "text":"$review check later","skills":[{"name":"review","start":0}],
            "model":"fixture-model", "effort":"high", "serviceTier":"fast"
        }),
    )
    .unwrap()["turnId"]
        .clone();
    owner.wait(&chat, "status", "completed").await;
    let card = owner.action("proposal", json!({"source":chat,"turnId":turn}));
    assert_eq!(card["confirmed"], false);
    assert_eq!(card["body"], draft.to_string());
    let due = owner.action(
        "create",
        json!({
            "source":chat,"turnId":turn,"proposal":true,"plan":draft
        }),
    )["nextAt"]
        .as_i64()
        .unwrap();
    owner.tick(due);
    owner.wait(&chat, "status", "completed").await;
    owner.tick(due + 1);
    assert_eq!(owner.task()["recent"][0]["status"], "completed");
    owner.toggle("disable");
    let disabled = call(
        &owner.host,
        "providers",
        "send",
        json!({
            "requestId":new_id().unwrap(), "id":chat, "provider":"fixture","text":"disabled session"
        }),
    )
    .unwrap()["turnId"]
        .clone();
    owner.wait(&chat, "status", "completed").await;
    owner.toggle("enable");
    for turn_id in [turn, disabled] {
        assert_eq!(
            call(
                &owner.host,
                ID,
                "proposal",
                json!({"source":chat,"turnId":turn_id})
            ),
            Err(ActionError::Unavailable)
        );
    }
}

#[tokio::test]
async fn text_fallback_and_scheduled_resume_work_across_provider_transports() {
    let plan = plan("source", &["Review status"]);
    let reply = format!("```automations\n{plan}\n```");
    let script = include_str!("fixtures/text.sh").replace("%BLOCK%", &json!(reply).to_string());
    for (kind, bridge) in [
        (Kind::Claude, false),
        (Kind::Codex, true),
        (Kind::Claude, true),
        (Kind::Acp, true),
        (Kind::Pi, true),
    ] {
        let config = configured(kind, script.clone());
        let agent = if bridge {
            Engine::with_bridge(config)
        } else {
            Engine::new(config)
        }
        .unwrap();
        let owner = Node::with_agent(Arc::new(Store::memory().unwrap()), agent);
        let chat = owner.chat(None);
        let mut request = json!({
            "requestId":new_id().unwrap(), "id":chat, "provider":"fixture",
            "model":"fixture-model", "text":"Check this in an hour"
        });
        if bridge {
            request["promptMode"] = json!("plan");
            request["sessionOptions"] = json!({"verbosity":"low"});
        }
        let turn = call(&owner.host, "providers", "send", request).unwrap()["turnId"].clone();
        owner.wait(&chat, "status", "completed").await;
        let card = owner.action("proposal", json!({"source":chat,"turnId":turn}));
        assert_eq!(card["body"], plan.to_string(), "{kind:?}");
        assert_eq!(owner.action("list", Value::Null), json!([]));
        let due = owner.action(
            "create",
            json!({
                "source":chat,"turnId":turn,"proposal":true,"plan":plan
            }),
        )["nextAt"]
            .as_i64()
            .unwrap();
        owner.tick(due);
        owner.wait(&chat, "status", "completed").await;
        owner.tick(due + 1);
        assert_eq!(owner.messages(&chat)[3]["text"], "Checked", "{kind:?}");
    }
}

#[tokio::test]
async fn acp_fallback_only_recognizes_original_replies_and_cannot_recurse() {
    let draft = plan("source", &["check once", "truncated answer", "never start"]);
    let block = format!("```automations\n{draft}\n```");
    let script = include_str!("fixtures/acp.sh")
        .replace("%BLOCK%", &json!(block).to_string())
        .replace("%QUOTE%", &json!(format!("A quote:\n{block}")).to_string());
    let agent = Engine::new(configured(Kind::Acp, script)).unwrap();
    let owner = Node::with_agent(Arc::new(Store::memory().unwrap()), agent);
    let chat = owner.chat(None);
    let send = |text: &str| {
        let payload = json!({
            "requestId":new_id().unwrap(), "id":chat, "provider":"fixture",
            "model":"fixture-model", "text":text
        });
        call(&owner.host, "providers", "send", payload).unwrap()["turnId"].clone()
    };
    let card = |id: &Value| {
        call(
            &owner.host,
            ID,
            "proposal",
            json!({"source":chat,"turnId":id}),
        )
    };
    for prompt in ["a quote".to_owned(), format!("copied user\n{block}")] {
        let turn = send(&prompt);
        owner.wait(&chat, "status", "completed").await;
        assert_eq!(card(&turn), Err(ActionError::Unavailable));
    }
    assert_eq!(owner.messages(&chat)[3]["text"], block);
    let turn = send("check this in an hour");
    owner.wait(&chat, "status", "completed").await;
    assert_eq!(card(&turn).unwrap()["body"], draft.to_string());
    assert_eq!(owner.action("list", Value::Null), json!([]));
    let due = owner.action(
        "create",
        json!({
            "source":chat,"turnId":turn,"proposal":true,"plan":draft
        }),
    )["nextAt"]
        .as_i64()
        .unwrap();
    owner.tick(due);
    owner.wait(&chat, "status", "completed").await;
    let transcript = owner.messages(&chat);
    assert_eq!(transcript[7]["text"], block);
    assert_eq!(
        card(&transcript[7]["turnId"]),
        Err(ActionError::Unavailable)
    );
    owner.tick(due + 1);
    owner.wait(&chat, "status", "failed").await;
    owner.tick(due + 2);
    assert_eq!(owner.task()["recent"][0]["step"], 1);
    assert_eq!(owner.task()["paused"], true);
    assert!(
        !owner
            .messages(&chat)
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m["text"] == "never start")
    );
    owner.toggle("disable");
    let disabled = send("disabled session");
    owner.wait(&chat, "status", "completed").await;
    owner.toggle("enable");
    assert_eq!(card(&disabled), Err(ActionError::Unavailable));
}
