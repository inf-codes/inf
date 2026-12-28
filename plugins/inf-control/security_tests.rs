use super::*;

impl Owner {
    pub(super) fn settings(&self, limit: impl Serialize) -> Value {
        let config = self.view(ID);
        json!({"limit":limit, "epoch":config["epoch"],"revision":config["revision"],
               "nodeId":self.view("node")["id"], "scope":self.view("settings")["scope"]})
    }

    pub(super) fn inbox(&self, chat: &str) -> Vec<Value> {
        let mut req = self.address(chat);
        req["includeUnlimited"] = json!(true);
        self.call(ID, "inbox", req).unwrap()["items"]
            .as_array()
            .unwrap()
            .clone()
    }

    pub(super) async fn settled(&self, chat: &str, count: usize) -> Vec<Value> {
        let mut changes = self.0.host.subscribe();
        tokio::time::timeout(Duration::from_secs(8), async {
            loop {
                changes.borrow_and_update();
                let rows = self.inbox(chat);
                if rows.len() == count && rows.iter().all(|row| row["status"] == "completed") {
                    return rows;
                }
                changes.changed().await.unwrap();
            }
        })
        .await
        .unwrap_or_else(|_| {
            panic!(
                "missing messages: {:?} {}",
                self.inbox(chat),
                self.view("providers")["turns"]
            )
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn full_link_cards_never_report_failure_after_creating_or_sending() {
    let owner = Owner::with("bridge");
    let chat = owner.chat("Origin", None);
    let mut commands = Vec::new();
    for i in 0..16 {
        let name = format!("Room {i}");
        owner.chat(&name, None);
        commands.push(json!({"action":"open","chat":name}));
    }
    commands.extend([
        commands.last().unwrap().clone(),
        json!({"action":"create","title":"Overflow"}),
        json!({"action":"start","title":"Overflow task","message":"workspace"}),
    ]);
    let result = owner.commands(&chat, "codex", json!(commands)).await;
    let replies = &result["replies"];
    assert_eq!(owner.view("chats").as_array().unwrap().len(), 17);
    assert!(owner.inbox(&chat).is_empty());
    assert_eq!(replies[15]["status"], "link_ready");
    assert_eq!(replies[16], replies[15]);
    for i in [17, 18] {
        assert_eq!(replies[i]["error"], "Too many links in one response.");
    }
    let turn = owner.view("providers")["turns"][&chat]["id"].clone();
    let card = owner.review(&chat, turn.as_str().unwrap());
    assert_eq!(card["links"].as_array().unwrap().len(), 16);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn an_active_delivery_precedes_both_history_pages_and_can_be_stopped() {
    let owner = Owner::with("bridge");
    let chat = owner.chat("Origin", None);
    owner.call(ID, "configure", owner.settings(16)).unwrap();
    let mut commands = vec![json!({"action":"start","title":"First","message":"wait"})];
    commands
        .extend((1..=12).map(
            |id| json!({"action":"start","title":format!("Work {id}"),"message":"workspace"}),
        ));
    let result = owner.commands(&chat, "codex", json!(commands)).await;
    let replies = result["replies"].as_array().unwrap();
    for row in replies {
        assert_eq!(row["status"], "accepted", "{row}");
    }
    let task = &replies[0]["taskId"];
    for row in &replies[1..] {
        let worker = row["chat"]["id"]
            .as_str()
            .unwrap()
            .rsplit('/')
            .next()
            .unwrap();
        owner.wait(worker, |t| t["status"] == "completed").await;
    }
    let first = owner.call(ID, "inbox", owner.address(&chat)).unwrap();
    assert_eq!(first["activeCount"], 1);
    assert_eq!(first["items"][0]["taskId"], *task);
    assert_eq!(first["items"][0]["status"], "admitted");
    assert_eq!(first["nextOffset"], 12);
    let mut req = owner.address(&chat);
    req["offset"] = json!(12);
    let second = owner.call(ID, "inbox", req).unwrap();
    assert_eq!(second["activeCount"], 1);
    assert_eq!(second["items"].as_array().unwrap().len(), 1);
    assert_eq!(second["items"][0]["taskId"], replies[1]["taskId"]);
    assert!(second["nextOffset"].is_null());
    let model = owner
        .commands(&chat, "codex", json!([{"action":"tasks"}]))
        .await;
    let model = &model["replies"][0];
    assert!(model.get("activeCount").is_none());
    assert!(!model.to_string().contains("workspace"));
    let mut stop = owner.address(&chat);
    stop["taskId"] = task.clone();
    let preview = owner.call(ID, "inbox", stop.clone()).unwrap();
    stop["proof"] = preview["stop"]["proof"].clone();
    owner.call(ID, "stop", stop).unwrap();
    let worker = first["items"][0]["targetId"].as_str().unwrap();
    owner.wait(worker, |t| t["status"] == "cancelled").await;
    assert_eq!(
        owner.call(ID, "inbox", owner.address(&chat)).unwrap()["activeCount"],
        0
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn strict_host_contract_and_private_projection() {
    let owner = Owner::with("bridge");
    let chat = owner.chat("Origin", None);
    let sibling = owner.chat("Same", None);
    owner.chat("Same", None);
    owner
        .call(
            "chats",
            "send",
            json!({"id":sibling,"text":"Hidden sibling transcript"}),
        )
        .unwrap();
    let result = owner
        .commands(
            &chat,
            "codex",
            json!([
                {"action":"rename","chat":"Same","title":"Wrong"},
                {"action":"rename","chat":sibling,"title":"Wrong"},
                {"action":"rename","chat":"chat/other/0000/id","title":"Wrong"},
                {"action":"create","title":"Wrong","project":"/tmp"},
                {"action":"create","title":"Wrong","provider":"missing"},
                {"action":"create","title":"Wrong","model":"unlisted"},
                {"action":"create","title":"Wrong","permissionMode":"full"},
                {"action":"send","chat":"current","message":"loop"},
                {"action":"confirm","proof":"untrusted"},
                {"action":"reply","message":"unrelated","task":"other"},
                {"action":"delete","chat":"current"},
                {"action":"pin","chat":"current","nodeId":"elsewhere"},
                {"action":"list"},{"action":"projects"},{"action":"models"},{"action":"providers"},
            ]),
        )
        .await;
    assert!(!result.to_string().contains("Hidden sibling transcript"));
    let replies = result["replies"].as_array().unwrap();
    assert_eq!(replies[0]["error"], contract::AMBIGUOUS);
    for row in &replies[..12] {
        assert!(row["error"].is_string(), "{row}");
    }
    assert_eq!(replies[12]["total"], 3);
    assert_eq!(replies[14]["total"], 2);
    assert_eq!(replies[15]["total"], BRIDGES.len());
    assert_eq!(owner.view("chats").as_array().unwrap().len(), 3);
    for extra in [
        json!({"control":{}}),
        json!({"automation":{}}),
        json!({"retryOf":"unknown"}),
        json!({"requestId":"inf-control:known"}),
    ] {
        let mut req = json!({"id":chat,"provider":"codex","requestId":"user","text":"Reserved"});
        req.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        assert_eq!(
            owner.call("providers", "send", req),
            Err(ActionError::InvalidPayload)
        );
    }
    for (field, bad) in [
        ("nodeId", "elsewhere"),
        ("scope", "another-group"),
        ("chatId", "missing"),
    ] {
        let mut address = owner.address(&chat);
        address[field] = json!(bad);
        assert!(owner.call(ID, "inbox", address).is_err());
    }
    assert_eq!(owner.inbox(&chat), Vec::<Value>::new());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn changing_target_installation_or_source_invalidates_reviews() {
    let owner = Owner::with("bridge");
    let chat = owner.chat("Origin", None);
    let sibling = owner.chat("Other", None);
    let command = json!({"fallback":{"action":"rename","chat":"Other","title":"Requested"}});
    for change in ["source", "sibling", "plugin"] {
        let turn = owner.scenario(&chat, "codex", command.clone()).await;
        let card = owner.review(&chat, &turn);
        let mut req = owner.address(&chat);
        req["turnId"] = json!(turn);
        req["proof"] = card["proposals"][0]["proof"].clone();
        assert!(req["proof"].is_string());
        assert!(
            !owner
                .messages(&chat)
                .last()
                .unwrap()
                .to_string()
                .contains(req["proof"].as_str().unwrap())
        );
        for (field, bad) in [
            ("chatId", sibling.as_str()),
            ("nodeId", "wrong"),
            ("scope", "wrong"),
            ("turnId", "wrong"),
        ] {
            let mut other = req.clone();
            other[field] = json!(bad);
            assert!(owner.call(ID, "confirm", other).is_err());
        }
        match change {
            "plugin" => {
                owner.call("plugins", "disable", json!({"id":ID})).unwrap();
                assert!(owner.call(ID, "confirm", req.clone()).is_err());
                assert!(owner.call(ID, "inbox", owner.address(&chat)).is_err());
                owner.call("plugins", "enable", json!({"id":ID})).unwrap();
            }
            "source" => {
                owner.scenario(&chat, "codex", json!({})).await;
            }
            _ => {
                owner
                    .call("chats", "send", json!({"id":sibling,"text":"Later"}))
                    .unwrap();
            }
        }
        assert!(owner.call(ID, "confirm", req).is_err());
    }
    assert!(!owner.view("chats").to_string().contains("Requested"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn early_codex_calls_wait_for_a_matching_root_turn_or_expire() {
    let owner = Owner::with("bridge");
    let chat = owner.chat("Origin", None);
    for early in [
        "mismatch", "nested", "input", "withdraw", "boundary", "expire", "match",
    ] {
        let title = format!("Attempt {early}");
        owner
            .scenario(
                &chat,
                "codex",
                json!({
                    "early":early,
                    "commands":[{"action":"rename","chat":"current","title":title}]
                }),
            )
            .await;
        assert_eq!(
            owner.view("chats")[0]["title"],
            if early == "match" { &title } else { "Origin" },
            "{early}"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn wrong_turn_thread_parent_and_disabled_tool_calls_have_no_effect() {
    let owner = Owner::with("bridge");
    let chat = owner.chat("Origin", None);
    let commands = json!([{"action":"rename","chat":"current","title":"Changed"}]);
    for overrides in [
        json!({"threadId":"other"}),
        json!({"turnId":"other"}),
        json!({"parentRef":"nested"}),
        json!({"namespace":"nested"}),
    ] {
        owner
            .scenario(
                &chat,
                "codex",
                json!({"commands":commands,"overrides":overrides}),
            )
            .await;
        assert_eq!(owner.view("chats")[0]["title"], "Origin");
    }
    let turn = owner.send(
        &chat,
        "codex",
        &format!("test:{}", json!({"commands":commands,"beforeCalls":300})),
    );
    owner.call("plugins", "disable", json!({"id":ID})).unwrap();
    owner
        .wait(&chat, |t| t["id"] == turn && t["status"] == "completed")
        .await;
    let result = owner.commands(&chat, "codex", commands).await;
    assert!(
        !result["tools"]
            .as_array()
            .unwrap()
            .contains(&json!("inf_control"))
    );
    assert_eq!(result["marker"], false);
    assert_eq!(owner.view("chats")[0]["title"], "Origin");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn manual_retry_cannot_renew_expired_work_or_promote_a_scheduled_prompt() {
    for mode in ["recent", "expired", "scheduled"] {
        let owner = Owner::with("bridge");
        let chat = owner.chat("Origin", None);
        let scenario = json!({
            "commands":[{"action":"start","title":"Worker","message":"Ready"}],
            "failFirst":true
        });
        let turn = owner.send(&chat, "codex", &format!("test:{scenario}"));
        owner
            .wait(&chat, |t| t["id"] == turn && t["status"] == "failed")
            .await;
        // Simulate an older prompt or an existing scheduled journal entry
        // in this isolated store, without waiting an hour or scheduling work.
        let storage = owner.0.plugins.storage_lease().upgrade().unwrap();
        storage
            .with_connection(|db| match mode {
                "expired" => db.execute(
                    "UPDATE chat_messages SET created_at=1 WHERE turn_id=?1 AND role='user'",
                    [&turn],
                ),
                "scheduled" => db.execute(
                    "UPDATE provider_turns SET request_id='automation:example' WHERE turn_id=?1",
                    [&turn],
                ),
                _ => Ok(0),
            })
            .unwrap();
        let retry = owner
            .call(
                "providers",
                "retry",
                json!({
                    "id":chat, "turnId":turn, "requestId":random_id().unwrap()
                }),
            )
            .unwrap();
        owner
            .wait(&chat, |t| {
                t["id"] == retry["turnId"] && t["status"] == "completed"
            })
            .await;
        let messages = owner.messages(&chat);
        let result: Value =
            serde_json::from_str(messages.last().unwrap()["text"].as_str().unwrap()).unwrap();
        if mode == "recent" {
            assert_eq!(owner.settled(&chat, 1).await[0]["title"], "Worker");
        } else {
            assert!(owner.inbox(&chat).is_empty());
            assert_eq!(owner.view("chats").as_array().unwrap().len(), 1);
            if mode == "expired" {
                assert_eq!(result["replies"][0]["error"], EXPIRED);
            } else {
                assert_eq!(result["marker"], false);
                assert!(
                    !result["tools"]
                        .as_array()
                        .unwrap()
                        .contains(&json!("inf_control"))
                );
            }
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn retry_after_a_policy_change_cannot_extend_the_original_chain() {
    let owner = Owner::with("bridge");
    let chat = owner.chat("Origin", None);
    let scenario = json!({
        "commands":[{"action":"start","title":"Worker","message":"Ready"}],
        "failAfter":true,
        "retryCommands":[{"action":"start","title":"Another","message":"Ready"}],
    });
    let turn = owner.send(&chat, "codex", &format!("test:{scenario}"));
    owner
        .wait(&chat, |t| t["id"] == turn && t["status"] == "failed")
        .await;
    owner.settled(&chat, 1).await;
    owner.call(ID, "configure", owner.settings(16)).unwrap();
    let retry = owner
        .call(
            "providers",
            "retry",
            json!({
                "id":chat, "turnId":turn, "requestId":random_id().unwrap()
            }),
        )
        .unwrap();
    owner
        .wait(&chat, |t| {
            t["id"] == retry["turnId"] && t["status"] == "completed"
        })
        .await;
    let messages = owner.messages(&chat);
    let result: Value =
        serde_json::from_str(messages.last().unwrap()["text"].as_str().unwrap()).unwrap();
    assert_eq!(result["replies"][0]["error"], EXPIRED);
    assert_eq!(owner.view("chats").as_array().unwrap().len(), 2);
    assert_eq!(owner.inbox(&chat).len(), 1);
    assert_eq!(owner.inbox(&chat)[0]["stopped"], true);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn retry_recovers_chat_links_without_replaying_work() {
    let owner = Owner::with("bridge");
    let chat = owner.chat("Origin", None);
    let actions = json!([
        {"action":"create","title":"Notes"},
        {"action":"start","title":"Worker","message":"Ready"}
    ]);
    let first = owner.send(
        &chat,
        "codex",
        &format!(
            "test:{}",
            json!({
                "commands":actions, "failAfter":true, "retryCommands":actions
            })
        ),
    );
    owner
        .wait(&chat, |t| t["id"] == first && t["status"] == "failed")
        .await;
    let original = owner.settled(&chat, 1).await;
    let retry = owner
        .call(
            "providers",
            "retry",
            json!({
                "id":chat, "turnId":first, "requestId":random_id().unwrap()
            }),
        )
        .unwrap();
    let turn = retry["turnId"].as_str().unwrap();
    owner
        .wait(&chat, |t| t["id"] == turn && t["status"] == "completed")
        .await;
    let card = owner.review(&chat, turn);
    let links = card["links"].as_array().unwrap();
    assert_eq!(links.len(), 2);
    assert_eq!(links[0]["title"], "Notes");
    assert_eq!(links[1]["id"], original[0]["targetId"]);
    assert_eq!(owner.inbox(&chat), original);
    assert_eq!(owner.view("chats").as_array().unwrap().len(), 3);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn retries_of_failed_turns_cannot_recreate_an_accepted_task() {
    let owner = Owner::with("bridge");
    let chat = owner.chat("Origin", None);
    let mut turn = owner.send(
        &chat,
        "codex",
        &format!(
            "test:{}",
            json!({
                "commands":[{"action":"start","title":"Worker","message":"Ready"}],"failAfter":true
            })
        ),
    );
    for _ in 0..2 {
        owner
            .wait(&chat, |t| t["id"] == turn && t["status"] == "failed")
            .await;
        turn = owner
            .call(
                "providers",
                "retry",
                json!({"id":chat,"turnId":turn,"requestId":random_id().unwrap()}),
            )
            .unwrap()["turnId"]
            .as_str()
            .unwrap()
            .into();
    }
    owner
        .wait(&chat, |t| t["id"] == turn && t["status"] == "failed")
        .await;
    let rows = owner.settled(&chat, 1).await;
    assert_eq!(rows[0]["used"], 1);
    assert_eq!(owner.view("chats").as_array().unwrap().len(), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn actor_cannot_make_subtasks_or_reset_budget_even_with_duplicate_calls() {
    let owner = Owner::with("bridge");
    let chat = owner.chat("Coordinator", None);
    let stale = owner.settings(0);
    owner.call(ID, "configure", owner.settings(4)).unwrap();
    assert!(owner.call(ID, "configure", stale).is_err());
    let rows = owner
        .commands(
            &chat,
            "codex",
            json!([
                {"action":"start","title":"Worker","message":"cycle 0"}
            ]),
        )
        .await;
    let task = &rows["replies"][0]["taskId"];
    assert!(task.is_string());
    let rows = owner.settled(&chat, 4).await;
    assert!(
        rows.iter()
            .all(|row| row["taskId"] == *task && row["used"] == 4)
    );
    assert_eq!(
        owner.messages(&chat).last().unwrap()["text"],
        "Limit reached"
    );
    let retry = owner
        .commands(
            &chat,
            "codex",
            json!([{"action":"reply","task":task,"message":"again"}]),
        )
        .await;
    assert_eq!(retry["replies"][0]["error"], EXPIRED);
    owner.call(ID, "configure", owner.settings(0)).unwrap();
    let result = owner
        .commands(
            &chat,
            "codex",
            json!([
                {"action":"start","title":"Hidden","message":"loop"},
                {"action":"send","chat":"Worker","message":"loop"},
                {"action":"create","title":"Empty"}
            ]),
        )
        .await;
    assert_eq!(result["replies"][0]["error"], EXPIRED);
    assert_eq!(result["replies"][1]["error"], EXPIRED);
    assert_eq!(result["replies"][2]["status"], "done");
    assert_eq!(owner.view("chats").as_array().unwrap().len(), 3);
    assert_eq!(owner.inbox(&chat).len(), 4);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn truncated_fallback_cannot_dispatch_even_when_the_json_is_complete() {
    for (protocol, provider, reason) in [
        ("claude", "claude-code", "max_tokens"),
        ("acp", "acp-omp", "max_turn_requests"),
        ("acp", "acp-omp", "max_tokens"),
        ("bridge", "acp-fx", "max_tokens"),
    ] {
        let owner = Owner::with(protocol);
        let chat = owner.chat("Origin", None);
        let turn = owner
            .scenario(
                &chat,
                provider,
                json!({
                    "fallback":{"action":"start", "title":"Unexpected", "message":"workspace"},
                    "stopReason":reason
                }),
            )
            .await;
        assert!(owner.inbox(&chat).is_empty());
        assert_eq!(owner.view("chats").as_array().unwrap().len(), 1);
        assert_eq!(owner.review(&chat, &turn)["problem"], "incomplete");
        assert!(
            !owner.messages(&chat).last().unwrap()["text"]
                .as_str()
                .unwrap()
                .contains("INF_CONTROL")
        );
        owner
            .scenario(&chat, provider, json!({"stopReason":reason}))
            .await;
        assert!(
            owner.messages(&chat).last().unwrap()["text"]
                .as_str()
                .unwrap()
                .contains("replies")
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn authenticated_fallback_dispatch_and_reply_wake_existing_direct_sessions() {
    for (protocol, provider) in [
        ("codex", "codex"),
        ("acp", "acp-omp"),
        ("claude", "claude-code"),
    ] {
        let owner = Owner::with(protocol);
        let chat = owner.chat("Origin", None);
        owner.scenario(&chat, provider, json!({})).await;
        owner
            .scenario(
                &chat,
                provider,
                json!({"fallback":{"action":"start","title":"Worker","message":"fallback worker"}}),
            )
            .await;
        let rows = owner.settled(&chat, 2).await;
        assert_eq!(rows[0]["incoming"], true);
        assert_eq!(rows[0]["taskId"], rows[1]["taskId"]);
        let messages = owner.messages(&chat);
        assert_eq!(messages.last().unwrap()["text"], "Received done fallback");
        assert!(
            messages
                .iter()
                .all(|m| !m["text"].as_str().unwrap().contains("INF_CONTROL "))
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn stale_confirmation_cannot_stop_a_different_chain_or_a_new_target() {
    let owner = Owner::with("bridge");
    let chat = owner.chat("Origin", None);
    let worker = owner.chat("Worker", None);
    let result = owner
        .commands(
            &chat,
            "codex",
            json!([{"action":"send","chat":"Worker","message":"wait"}]),
        )
        .await;
    let task = &result["replies"][0]["taskId"];
    owner.wait(&worker, |t| t["status"] == "running").await;
    let mut req = owner.address(&chat);
    req["taskId"] = task.clone();
    assert!(owner.call(ID, "stop", req.clone()).is_err());
    let view = owner.call(ID, "inbox", req.clone()).unwrap();
    assert_eq!(view["stop"]["targets"].as_array().unwrap().len(), 2);
    let mut action = req.clone();
    action["proof"] = view["stop"]["proof"].clone();
    owner
        .call("chats", "rename", json!({"id":worker,"title":"Updated"}))
        .unwrap();
    assert!(owner.call(ID, "stop", action.clone()).is_err());
    action["proof"] = owner.call(ID, "inbox", req).unwrap()["stop"]["proof"].clone();
    owner.call(ID, "stop", action).unwrap();
    owner.wait(&worker, |t| t["status"] == "cancelled").await;
    let messages = owner.inbox(&chat);
    assert_eq!(messages[0]["stopped"], true);
    assert!(
        owner
            .call(
                "providers",
                "retry",
                json!({"id":worker,"turnId":messages[0]["turnId"],"requestId":"retry-worker"})
            )
            .is_err()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn disabling_cancels_active_and_pending_deliveries_but_not_unrelated_work() {
    let owner = Owner::with("bridge");
    let chat = owner.chat("Origin", None);
    let busy = owner.chat("Busy", None);
    let ongoing = owner.send(&busy, "codex", "wait");
    let result = owner
        .commands(
            &chat,
            "codex",
            json!([
                {"action":"send","chat":"Busy","message":"Ready"},
                {"action":"start","title":"Worker","message":"wait"}
            ]),
        )
        .await;
    assert!(result["replies"][0]["taskId"].is_string());
    let worker = owner.inbox(&chat)[0]["targetId"]
        .as_str()
        .unwrap()
        .to_owned();
    owner
        .wait(&worker, |turn| turn["status"] == "running")
        .await;
    owner.call("plugins", "disable", json!({"id":ID})).unwrap();
    owner
        .wait(&worker, |turn| turn["status"] == "cancelled")
        .await;
    owner.call("plugins", "enable", json!({"id":ID})).unwrap();
    assert!(owner.inbox(&chat).iter().all(|m| m["stopped"] == true));
    assert_eq!(owner.view("providers")["turns"][&busy]["status"], "running");
    owner
        .call("providers", "cancel", json!({"id":busy,"turnId":ongoing}))
        .unwrap();
    owner
        .wait(&busy, |turn| turn["status"] == "cancelled")
        .await;
    assert_eq!(owner.messages(&busy).len(), 1);
}

#[test]
fn restart_never_replays_a_pending_or_previously_admitted_delivery() {
    let db = Connection::open_in_memory().unwrap();
    let sql = include_str!("schema.sql");
    db.execute_batch(sql).unwrap();
    for state in ["pending", "admitted", "completed"] {
        db.execute(
            "INSERT INTO inf_control_mail(id,root,task,source,destination,status,data)
            VALUES (?1,'root','task','owner','worker',?1,'{}')",
            [state],
        )
        .unwrap();
    }
    db.execute_batch(sql).unwrap();
    db.execute_batch(sql).unwrap();
    let mut query = db
        .prepare("SELECT status FROM inf_control_mail ORDER BY seq")
        .unwrap();
    assert_eq!(
        query
            .query_map([], |row| row.get::<_, String>(0))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap(),
        ["interrupted", "interrupted", "completed"]
    );
}
