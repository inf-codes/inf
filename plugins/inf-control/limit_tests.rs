use super::*;
use std::collections::BTreeSet;

fn launch(store: Store) -> Owner {
    Owner(Server::new(Config::local(), store, engine("bridge"), None, |_| Ok(())).unwrap())
}

#[tokio::test]
async fn upgrade_only_changes_the_untouched_eight_even_after_other_revisions() {
    for (limit, epoch, revision, archive_revision) in [
        (8, 0, 0, None),
        (8, 0, 42, None),
        (8, 0, 1, Some(1)),
        (8, 0, 42, Some(15)),
        (8, 2, 8, None),
        (8, 2, 8, Some(6)),
        (0, 0, 0, None),
        (0, 1, 5, Some(2)),
        (4, 1, 1, None),
        (16, 3, 10, Some(2)),
    ] {
        let store = Store::memory().unwrap();
        let mut legacy = json!({"limit": limit, "epoch": epoch, "revision": revision});
        if let Some(version) = archive_revision {
            legacy["autoArchive"] = json!(true);
            legacy["archiveRevision"] = json!(version);
        }
        store
            .with_connection(|db| {
                db.execute(
                    "INSERT INTO state(plugin,value) VALUES (?1,?2)",
                    params![ID, legacy.to_string()],
                )
            })
            .unwrap();
        let owner = launch(store);
        let state = owner.view(ID);
        assert_eq!(state["supportsUnlimited"], true);
        assert_eq!(state["autoArchive"], archive_revision.is_some());
        assert_eq!(
            state["archiveRevision"],
            archive_revision.unwrap_or_default()
        );
        if epoch == 0 && limit == 8 {
            assert_eq!(state["limit"], "unlimited");
            assert_eq!(state["epoch"], 1);
            assert_eq!(state["revision"], revision + 1);
            let mut stale = owner.settings(4);
            stale["epoch"] = json!(epoch);
            stale["revision"] = json!(revision);
            assert!(owner.call(ID, "configure", stale).is_err());
        } else {
            for key in ["limit", "epoch", "revision"] {
                assert_eq!(state[key], legacy[key]);
            }
        }
        let storage = owner.0.plugins.storage_lease().upgrade().unwrap();
        assert_eq!(storage.get::<Value>(ID).unwrap(), state);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn migrating_a_used_default_preserves_its_old_grant_and_blocks_a_second_allowance() {
    let home = std::env::temp_dir().join(format!("inf-policy-{}", random_id().unwrap()));
    let config = Config::local();
    let owner = launch(Store::open(&home, &config).unwrap());
    let chat = owner.chat("Origin", None);
    // Simulate the legacy owner before any manual policy change. Let real
    // delivery and recovery write and read the private ticket and receipt.
    let store = owner.0.plugins.storage_lease().upgrade().unwrap();
    store
        .update(&owner.0.host, ID, |state: &mut Value| {
            *state = json!({"limit": 8, "epoch": 0, "revision": 0});
            Ok(Value::Null)
        })
        .unwrap();
    let scenario = json!({
        "commands": [{"action": "start", "title": "Worker", "message": "Ready"}],
        "failAfter": true,
        "retryCommands": [{"action": "start", "title": "Another", "message": "Ready"}],
    });
    let turn = owner.send(&chat, "codex", &format!("test:{scenario}"));
    owner
        .wait(&chat, |t| t["id"] == turn && t["status"] == "failed")
        .await;
    let original = owner.settled(&chat, 1).await;
    assert_eq!(original[0]["limit"], 8);
    assert_eq!(original[0]["stopped"], false);
    drop(store);
    drop(owner);

    let upgraded = launch(transport::reopen(&home, &config).await);
    assert_eq!(upgraded.view(ID)["limit"], "unlimited");
    let mut expected = original;
    expected[0]["stopped"] = json!(true);
    assert_eq!(upgraded.inbox(&chat), expected);
    let retry = upgraded
        .call(
            "providers",
            "retry",
            json!({
                "id": chat, "turnId": turn, "requestId": random_id().unwrap()
            }),
        )
        .unwrap();
    upgraded
        .wait(&chat, |t| {
            t["id"] == retry["turnId"] && t["status"] == "completed"
        })
        .await;
    let messages = upgraded.messages(&chat);
    let result: Value =
        serde_json::from_str(messages.last().unwrap()["text"].as_str().unwrap()).unwrap();
    assert_eq!(result["replies"][0]["error"], EXPIRED);
    assert_eq!(upgraded.inbox(&chat), expected);
    assert_eq!(upgraded.view("chats").as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn every_choice_survives_restarts_and_invalid_inputs_never_grant_access() {
    let home = std::env::temp_dir().join(format!("inf-policy-{}", random_id().unwrap()));
    let config = Config::local();
    let mut owner = launch(Store::open(&home, &config).unwrap());
    assert_eq!(owner.view(ID)["limit"], "unlimited");
    for invalid in [
        json!(null),
        json!("8"),
        json!(-1),
        json!(1),
        json!(32),
        json!(true),
        json!({"unlimited": true}),
        json!("Unlimited"),
    ] {
        assert_eq!(
            owner.call(ID, "configure", owner.settings(invalid)),
            Err(ActionError::InvalidPayload)
        );
    }
    let mut missing = owner.settings(0);
    missing.as_object_mut().unwrap().remove("limit");
    assert_eq!(
        owner.call(ID, "configure", missing),
        Err(ActionError::InvalidPayload)
    );
    let mut future = owner.settings(0);
    future["revision"] = json!(1);
    assert_eq!(owner.call(ID, "configure", future), Err(ActionError::Busy));
    for (limit, archive) in [
        (json!(null), json!(true)),
        (json!("unlimited"), json!(null)),
    ] {
        let mut ambiguous = owner.settings(limit);
        ambiguous["autoArchive"] = archive;
        assert_eq!(
            owner.call(ID, "configure", ambiguous),
            Err(ActionError::InvalidPayload)
        );
    }
    for (i, limit) in [
        json!(4),
        json!(8),
        json!(0),
        json!("unlimited"),
        json!(16),
        json!("unlimited"),
    ]
    .into_iter()
    .enumerate()
    {
        let stale = owner.settings("unlimited");
        let state = owner.call(ID, "configure", owner.settings(&limit)).unwrap();
        assert_eq!(state["epoch"], i + 1);
        assert_eq!(state["revision"], i + 1);
        assert_eq!(state["limit"], limit);
        assert_eq!(
            owner.call(ID, "configure", owner.settings(&limit)).unwrap(),
            state
        );
        assert!(owner.call(ID, "configure", stale).is_err());
        drop(owner);
        owner = launch(transport::reopen(&home, &config).await);
        assert_eq!(owner.view(ID), state);
    }
}

async fn wait_for_count(owner: &Owner, chat: &str, count: usize) -> Vec<Value> {
    let mut updates = owner.0.host.subscribe();
    tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            updates.borrow_and_update();
            let rows = owner.inbox(chat);
            if rows.first().is_some_and(|r| r["used"] == count)
                && rows.iter().all(|r| r["status"] == "completed")
            {
                return rows;
            }
            updates.changed().await.unwrap();
        }
    })
    .await
    .expect("the directed exchange completed")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn one_start_can_complete_twenty_five_messages_without_growing_model_input() {
    let owner = Owner::with("bridge");
    let chat = owner.chat("Origin", None);
    let scenario = json!({
        "commands": [{"action": "start", "title": "Worker", "message": "cycle 0"}]
    });
    owner.send(&chat, "codex", &format!("test:{scenario}"));
    let rows = wait_for_count(&owner, &chat, 25).await;
    let task = &rows[0]["taskId"];
    let worker = rows[0]["targetId"].as_str().unwrap();
    assert_eq!(owner.view("chats").as_array().unwrap().len(), 2);
    assert_eq!(owner.messages(worker).last().unwrap()["text"], "Complete");
    for id in [&chat[..], worker] {
        let recent = owner.messages(id);
        let earlier = owner
            .call(
                "chats",
                "messages",
                json!({"id": id, "before": recent[0]["id"]}),
            )
            .unwrap();
        let sizes: Vec<_> = earlier["messages"]
            .as_array()
            .unwrap()
            .iter()
            .chain(&recent)
            .filter_map(|row| {
                let answer: Value = serde_json::from_str(row["text"].as_str()?).ok()?;
                answer["inputBytes"].as_u64()
            })
            .collect();
        assert_eq!(sizes.len(), 12);
        // Compare resumed turns. An earlier message or tool result must
        // never be appended to the next provider request by Inf Control.
        let resumed = &sizes[1..];
        assert!(
            resumed.iter().max().unwrap() - resumed.iter().min().unwrap() < 128,
            "{sizes:?}"
        );
    }
    let history = owner
        .commands(
            &chat,
            "codex",
            json!([
                {"action": "tasks"}, {"action": "tasks", "offset": 12}, {"action": "tasks", "offset": 24}
            ]),
        )
        .await;
    let mut ids = BTreeSet::new();
    for (i, size) in [12, 12, 1].into_iter().enumerate() {
        let mut req = owner.address(&chat);
        req["offset"] = json!(i * 12);
        let inbox = owner.call(ID, "inbox", req).unwrap();
        let page = &history["replies"][i];
        assert_eq!(page["total"], 25);
        assert_eq!(inbox["total"], 25);
        assert_eq!(page["nextOffset"], json!((i < 2).then_some((i + 1) * 12)));
        assert_eq!(inbox["nextOffset"], page["nextOffset"]);
        assert_eq!(page["items"].as_array().unwrap().len(), size);
        for (j, item) in page["items"].as_array().unwrap().iter().enumerate() {
            assert!(ids.insert(item["messageId"].as_str().unwrap()));
            assert_eq!(item["messageId"], inbox["items"][j]["messageId"]);
            assert_eq!(item["status"], "completed");
            assert_eq!(item["taskId"], *task);
            assert_eq!(item["used"], 25);
            assert_eq!(item["limit"], "unlimited");
            assert_eq!(item["expiresAt"], rows[0]["expiresAt"]);
            assert!(item["expiresAt"].as_u64().unwrap() > now());
            for private in ["text", "targetId", "turnId", "proof"] {
                assert!(item.get(private).is_none());
            }
        }
    }
    assert_eq!(ids.len(), 25);
    let mut req = owner.address(&chat);
    req["taskId"] = task.clone();
    req["proof"] = owner.call(ID, "inbox", req.clone()).unwrap()["stop"]["proof"].clone();
    owner.call(ID, "stop", req).unwrap();
    let retry = owner
        .commands(
            &chat,
            "codex",
            json!([{"action": "reply", "task": task, "message": "again"}]),
        )
        .await;
    assert_eq!(retry["replies"][0]["error"], EXPIRED);
    assert!(
        owner
            .inbox(&chat)
            .iter()
            .all(|row| row["stopped"] == true && row["used"] == 25)
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn only_the_last_explicit_report_archives_a_long_exchange() {
    let owner = Owner::with("bridge");
    let chat = owner.chat("Origin", None);
    let settings = owner.set_archive(true);
    assert_eq!(settings["limit"], "unlimited");
    assert_eq!(settings["epoch"], 0);
    let scenario = json!({
        "commands": [{"action": "start", "title": "Worker", "message": "cycle 0 final"}]
    });
    owner.send(&chat, "codex", &format!("test:{scenario}"));
    owner.archived("Worker").await;
    let rows = wait_for_count(&owner, &chat, 26).await;
    assert_eq!(rows[0]["final"], true);
    assert_eq!(rows[0]["text"], "done final");
    assert_eq!(rows[0]["limit"], "unlimited");
    assert_eq!(
        owner.messages(&chat).last().unwrap()["text"],
        "Received done final"
    );
    let chats = owner.view("chats");
    let origin = chats
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == chat)
        .unwrap();
    assert_eq!(origin["archived"], false);
    assert_eq!(
        owner.view(ID)["archiveRevision"],
        settings["archiveRevision"]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn sixteen_still_stops_the_same_exchange_and_upgrading_cannot_reopen_it() {
    let owner = Owner::with("bridge");
    let chat = owner.chat("Origin", None);
    owner.call(ID, "configure", owner.settings(16)).unwrap();
    let scenario = json!({
        "commands": [{"action": "start", "title": "Worker", "message": "cycle 0"}]
    });
    owner.send(&chat, "codex", &format!("test:{scenario}"));
    let rows = wait_for_count(&owner, &chat, 16).await;
    assert_eq!(
        owner.messages(&chat).last().unwrap()["text"],
        "Limit reached"
    );
    assert!(
        rows.iter()
            .all(|row| row["limit"] == 16 && row["used"] == 16)
    );
    owner
        .call(ID, "configure", owner.settings("unlimited"))
        .unwrap();
    let response = owner
        .commands(
            &chat,
            "codex",
            json!([{"action": "reply", "task": rows[0]["taskId"], "message": "again"}]),
        )
        .await;
    assert!(response["replies"][0]["error"].is_string());
    assert!(
        owner
            .inbox(&chat)
            .iter()
            .all(|row| row["limit"] == 16 && row["stopped"] == true)
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn directed_replies_can_fill_but_never_overflow_the_queue() {
    let owner = Owner::with("bridge");
    let chat = owner.chat("Coordinator", None);
    let scenario = json!({
        "commands": [{"action": "start", "title": "Worker", "message": "fill queue"}],
        "hold": true
    });
    let turn = owner.send(&chat, "codex", &format!("test:{scenario}"));
    let mut updates = owner.0.host.subscribe();
    let snapshot = tokio::time::timeout(
        Duration::from_secs(12),
        updates.wait_for(|snap| snap.plugins["chats"].as_array().unwrap().len() == 2),
    )
    .await
    .unwrap()
    .unwrap()
    .clone();
    let worker = snapshot.plugins["chats"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] != chat)
        .unwrap()["id"]
        .as_str()
        .unwrap();
    owner.wait(worker, |t| t["status"] == "completed").await;
    assert_eq!(owner.messages(worker).last().unwrap()["text"], "Queue full");
    let page = owner.call(ID, "inbox", owner.address(&chat)).unwrap();
    assert_eq!(page["activeCount"], 63);
    assert_eq!(page["items"][0]["used"], 64);
    assert_eq!(page["items"][0]["status"], "pending");
    let epoch = owner.view(ID)["epoch"].as_u64().unwrap();
    let changed = owner.call(ID, "configure", owner.settings(0)).unwrap();
    assert_eq!(changed["epoch"], epoch + 1);
    assert!(owner.inbox(&chat).iter().all(|row| row["stopped"] == true));
    assert!(
        owner.call(ID, "inbox", owner.address(&chat)).unwrap()["items"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    owner
        .call("providers", "cancel", json!({"id": chat, "turnId": turn}))
        .unwrap();
    owner.wait(&chat, |t| t["status"] == "cancelled").await;
    assert_eq!(owner.messages(&chat).len(), 1);
}
