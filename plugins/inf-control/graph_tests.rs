use super::*;

fn payload(owner: &Owner, query: Value) -> Value {
    let grant = Grant::read(&owner.0.host).unwrap();
    json!({
        "nodeId":grant.node, "scope":grant.scope, "installation":grant.installation,
        "epoch":grant.epoch, "query":query
    })
}

fn read(owner: &Owner, query: Value) -> Value {
    owner.call(ID, "graph", payload(owner, query)).unwrap()["data"].clone()
}

fn overview() -> Value {
    json!({"kind":"overview","chainPage":0})
}

#[test]
fn graph_requires_a_live_owner_installation_and_an_exact_query() {
    let owner = Owner::with("bridge");
    let empty = payload(&owner, overview());
    assert_eq!(
        read(&owner, overview()),
        json!({"kind":"overview","items":[],"selected":null,"more":false})
    );
    for (field, value) in [
        ("nodeId", json!("other")),
        ("scope", json!("b".repeat(64))),
        ("epoch", json!(987)),
        ("installation", json!([98, "other"])),
    ] {
        let mut bad = empty.clone();
        bad[field] = value;
        assert_eq!(owner.call(ID, "graph", bad), Err(ActionError::Forbidden));
    }
    for query in [
        json!({"kind":"overview","chainPage":0,"proof":"unexpected"}),
        json!({"kind":"messages","taskId":"short"}),
        json!({"kind":"messages","taskId":"a".repeat(32),"before":2,"after":1}),
        json!({"kind":"messages","taskId":"a".repeat(32),"after":-1}),
        json!({"kind":"messages","taskId":"a".repeat(32),"before":0}),
        json!({"kind":"send","message":"no"}),
    ] {
        assert_eq!(
            owner.call(ID, "graph", payload(&owner, query)),
            Err(ActionError::InvalidPayload)
        );
    }
    owner.call("plugins", "disable", json!({"id":ID})).unwrap();
    assert!(owner.call(ID, "graph", empty.clone()).is_err());
    owner.call("plugins", "enable", json!({"id":ID})).unwrap();
    assert_eq!(owner.call(ID, "graph", empty), Err(ActionError::Forbidden));
    assert!(read(&owner, overview())["selected"].is_null());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn graph_groups_real_deliveries_without_transcripts_or_new_turns() {
    let owner = Owner::with("bridge");
    let chat = owner.chat("Origin", None);
    let worker = owner.chat("Worker", None);
    let other = owner.chat("Other", None);
    // Keep both assignments queued at the same conversation position.
    let busy = owner.send(&worker, "codex", "wait");
    owner
        .wait(&worker, |turn| turn["status"] == "running")
        .await;
    let result = owner
        .commands(
            &chat,
            "codex",
            json!([
                {"action":"send","chat":"Worker","message":"report one"},
                {"action":"send","chat":"Other","message":"report two"},
                {"action":"send","chat":"Worker","message":"Another request"},
                {"action":"graph"}
            ]),
        )
        .await;
    assert!(result["replies"][3]["error"].is_string());
    let id = &result["replies"][0]["taskId"];
    let sibling = &result["replies"][1]["taskId"];
    let extra = &result["replies"][2]["taskId"];
    assert!(extra.is_string(), "{result}");
    let active = read(&owner, overview());
    assert_eq!(active["selected"]["chain"]["active"], true);
    assert_eq!(active["selected"]["edges"][0]["tasks"], 2);
    assert_eq!(active["selected"]["edges"][0]["sent"], "pending");
    owner
        .call("providers", "cancel", json!({"id":worker, "turnId":busy}))
        .unwrap();
    owner.settled(&chat, 5).await;
    owner
        .call("chats", "rename", json!({"id":other,"title":"Worker"}))
        .unwrap();
    owner
        .call("chats", "archive", json!({"id":other,"archived":true}))
        .unwrap();
    // The journal commits first. Delegated turns then wake Inf Control and
    // publish the provider state. Wait for those exact terminal events.
    for participant in [&chat, &worker, &other] {
        let turn_id = owner.view("providers")["turns"][participant]["id"].clone();
        owner
            .wait(participant, |turn| {
                turn["id"] == turn_id && turn["status"] == "completed"
            })
            .await;
    }
    let ready = owner.0.host.snapshot();
    let store = owner.0.plugins.storage_lease().upgrade().unwrap();
    let writes = || store.with_connection(|db| Ok(db.total_changes())).unwrap();
    let conversations = || [&chat, &worker, &other].map(|id| owner.messages(id));
    let before = conversations();
    let deliveries = owner.inbox(&chat);
    let changes = writes();
    let graph = read(
        &owner,
        json!({"kind":"overview","chainPage":0,"taskId":sibling}),
    );
    let selected = &graph["selected"];
    assert_eq!(graph["items"].as_array().unwrap().len(), 1);
    assert_eq!(selected["chain"]["taskId"], *id);
    assert_eq!(selected["chain"]["owner"], chat);
    assert_eq!(selected["focus"], other);
    assert_eq!(
        selected["edges"],
        json!([
            {"worker":worker,"reply":"completed","sent":"completed","tasks":2},
            {"worker":other,"reply":"completed","sent":"completed","tasks":1}
        ])
    );
    assert_eq!(selected["chain"]["active"], false);
    assert!(!graph.to_string().contains("report"));
    let history = read(
        &owner,
        json!({"kind":"messages","taskId":extra,"worker":worker}),
    );
    let rows = history["items"].as_array().unwrap();
    assert_eq!(rows.len(), 3);
    assert!(
        rows.windows(2)
            .all(|p| p[0]["seq"].as_i64() < p[1]["seq"].as_i64())
    );
    assert_eq!(rows[0]["from"], chat);
    assert_eq!(rows[0]["to"], worker);
    assert_eq!(rows[0]["assignment"], true);
    let report = rows.iter().find(|row| row["from"] == worker).unwrap();
    assert_eq!(report["assignment"], false);
    assert!(report.get("final").is_none());
    assert_eq!(report["text"], "done one");
    assert_eq!(report["taskId"], *id);
    assert_eq!(report["to"], chat);
    for hidden in [
        "report two",
        "Received done",
        "Reported",
        "turnId",
        "grant",
        "agent",
        "path",
        "proof",
    ] {
        assert!(!history.to_string().contains(hidden));
    }
    let all = read(&owner, json!({"kind":"messages","taskId":id}));
    assert_eq!(all["items"].as_array().unwrap().len(), 5);
    assert_eq!(writes(), changes);
    assert_eq!(owner.0.host.snapshot().revision, ready.revision);
    assert_eq!(owner.0.host.snapshot().plugins, ready.plugins);
    assert_eq!(conversations(), before);
    assert_eq!(owner.inbox(&chat), deliveries);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn graph_keeps_report_delivery_and_archive_independent_across_policies() {
    let owner = Owner::with("bridge");
    let chat = owner.chat("Origin", None);
    assert_eq!(owner.set_archive(true)["limit"], "unlimited");
    let scenario = json!({
        "commands":[{"action":"start","title":"Worker","message":"cycle 0 final"}]
    });
    owner.send(&chat, "codex", &format!("test:{scenario}"));
    owner.archived("Worker").await;
    let inbox = owner.inbox(&chat);
    let task = &inbox[0]["taskId"];
    let worker = inbox[0]["targetId"].as_str().unwrap();
    assert_eq!(inbox[0]["used"], 26);
    let query = json!({"kind":"messages","worker":worker,"taskId":task});
    let stale = payload(&owner, query.clone());
    let last = read(&owner, query.clone());
    let mut before = query.clone();
    let mut page = last.clone();
    for (index, length) in [12, 12, 2].into_iter().enumerate() {
        let rows = page["items"].as_array().unwrap();
        assert_eq!(rows.len(), length);
        for row in rows {
            assert_eq!(row["status"], "completed");
            assert!(row["text"].as_str().unwrap().contains("final"));
            assert_eq!(row.get("final").is_some(), row["text"] == "done final");
        }
        assert_eq!(page["older"], index < 2);
        if index < 2 {
            before["before"] = rows[0]["seq"].clone();
            page = read(&owner, before.clone());
        }
    }
    assert_eq!(last["items"][11]["final"], true);
    assert_eq!(last["items"][11]["from"], worker);
    assert_eq!(last["items"][11]["to"], chat);
    let worker_turn = owner.view("providers")["turns"][worker]["id"].clone();
    assert!(!last.to_string().contains(worker_turn.as_str().unwrap()));
    assert!(!last.to_string().contains("final_for"));

    owner
        .call("chats", "archive", json!({"id":worker,"archived":false}))
        .unwrap();
    assert_eq!(read(&owner, query.clone()), last);
    owner.call(ID, "configure", owner.settings(4)).unwrap();
    assert_eq!(owner.call(ID, "graph", stale), Err(ActionError::Forbidden));
    assert_eq!(read(&owner, query), last);
    // A legacy numeric inbox does not gain access to unlimited history.
    assert_eq!(
        owner.call(ID, "inbox", owner.address(&chat)).unwrap()["total"],
        0
    );
    let numeric = owner.chat("Numeric", None);
    owner
        .commands(
            &numeric,
            "codex",
            json!([
                {"action":"send","chat":"Worker","message":"report final"}
            ]),
        )
        .await;
    let rows = owner.settled(&numeric, 2).await;
    assert_eq!(
        owner.call(ID, "inbox", owner.address(&numeric)).unwrap()["total"],
        2
    );
    let regular = read(
        &owner,
        json!({"kind":"messages","taskId":rows[0]["taskId"]}),
    );
    assert_eq!(regular["items"][1]["text"], last["items"][11]["text"]);
    assert!(regular["items"][1].get("final").is_none());
    let graph = read(&owner, overview());
    assert_eq!(graph["items"][0]["closed"], false);
    assert_eq!(graph["items"][1]["closed"], true);
}

// Seed only the delivery journal to exercise history beyond any sending policy.
fn insert(
    db: &Connection,
    grant: &Grant,
    root: u32,
    task: u32,
    worker: u32,
    reply: bool,
    status: &str,
) {
    let mut from = "coordinator".to_owned();
    let mut to = format!("worker-{worker}");
    if reply {
        std::mem::swap(&mut from, &mut to);
    }
    let data = json!({
        "task":{"grant":grant,"began":now(),"worker":{"id":format!("worker-{worker}")},
            "workspace":{"path":"private checkout"}},
        "text":format!("Delivery {task}"), "proof":"private proof"
    });
    db.execute(
        "INSERT INTO inf_control_mail(id,root,task,source,destination,status,data)
         VALUES (?1,?2,?3,?4,?5,?6,?7)",
        params![
            random_id().unwrap(),
            format!("root-{root}"),
            format!("{task:032x}"),
            from,
            to,
            status,
            data.to_string()
        ],
    )
    .unwrap();
}

#[test]
fn graph_pages_active_chains_workers_and_long_exchanges_by_stable_ids() {
    let owner = Owner::with("bridge");
    let grant = Grant::read(&owner.0.host).unwrap();
    let store = owner.0.plugins.storage_lease().upgrade().unwrap();
    store
        .with_connection(|db| {
            insert(db, &grant, 0, 1, 1, false, "admitted");
            for i in 2..=20 {
                insert(db, &grant, 0, i, i, false, "completed");
            }
            for i in 0..1000 {
                insert(db, &grant, 0, 20, 20, i % 2 == 0, "completed");
            }
            for i in 21..=60 {
                insert(db, &grant, i, i, i, false, "completed");
            }
            let mut foreign = grant.clone();
            foreign.scope = "b".repeat(64);
            insert(db, &foreign, 0, 61, 61, false, "pending");
            foreign = grant.clone();
            foreign.node = "other".into();
            insert(db, &foreign, 62, 62, 62, false, "pending");
            insert(db, &grant, 63, 63, 63, false, "removed");
            insert(db, &grant, 64, 64, 64, false, "pending");
            db.execute(
                "INSERT INTO inf_control_stopped(root) VALUES ('root-64')",
                [],
            )?;
            Ok(())
        })
        .unwrap();
    // No dispatchers run against this preloaded journal, so both SQLite
    // write counts and the entire host snapshot must stay unchanged.
    let writes = || store.with_connection(|db| Ok(db.total_changes())).unwrap();
    let before = owner.0.host.snapshot();
    let changes = writes();
    let first = read(&owner, overview());
    assert_eq!(first["items"].as_array().unwrap().len(), 24);
    assert_eq!(first["more"], true);
    assert_eq!(first["items"][0]["active"], true);
    assert_eq!(first["items"][1]["closed"], true);
    assert_eq!(first["items"][1]["active"], false);
    assert_eq!(first["selected"]["pages"], 3);
    assert_eq!(first["selected"]["edges"].as_array().unwrap().len(), 8);
    assert_eq!(first["selected"]["edges"][0]["sent"], "admitted");
    assert!(first["selected"]["edges"][0]["reply"].is_null());
    let id = format!("{:032x}", 20);
    let next = read(&owner, json!({"kind":"overview","taskId":id,"chainPage":1}));
    assert_eq!(next["more"], false);
    assert_eq!(next["items"].as_array().unwrap().len(), 18);
    assert_eq!(next["selected"]["focus"], "worker-20");
    assert_eq!(next["selected"]["page"], 2);
    assert_eq!(next["selected"]["edges"].as_array().unwrap().len(), 4);
    assert_eq!(next["selected"]["edges"][3]["reply"], "completed");
    let outside = json!({"kind":"overview","taskId":id,"chainPage":0,"workerPage":3});
    assert_eq!(
        owner.call(ID, "graph", payload(&owner, outside)),
        Err(ActionError::Unavailable)
    );
    assert!(next.to_string().len() < 7500);
    for forbidden in [61, 62, 63] {
        let query = json!({"kind":"messages","taskId":format!("{forbidden:032x}")});
        assert_eq!(
            owner.call(ID, "graph", payload(&owner, query)),
            Err(ActionError::Unavailable)
        );
    }
    let mut query = json!({"kind":"messages","taskId":id,"worker":"worker-20"});
    let first_page = json!({"kind":"messages","taskId":id,"worker":"worker-20","after":0});
    let beginning = read(&owner, first_page.clone());
    assert_eq!(beginning["older"], false);
    assert_eq!(beginning["newer"], true);
    assert_eq!(beginning["items"][0]["seq"], 20);
    assert_eq!(beginning["items"][0]["assignment"], true);
    let last = read(&owner, query.clone());
    assert_eq!(last["items"].as_array().unwrap().len(), 12);
    assert_eq!(last["older"], true);
    assert_eq!(last["newer"], false);
    assert!(!last.to_string().contains("private"));
    let boundary = last["items"][0]["seq"].as_i64().unwrap();
    query["before"] = json!(boundary);
    let page = read(&owner, query.clone());
    assert_eq!(page["items"][11]["seq"], boundary - 1);
    assert_eq!(page["newer"], true);
    assert_eq!(writes(), changes);
    assert_eq!(owner.0.host.snapshot().revision, before.revision);
    assert_eq!(owner.0.host.snapshot().plugins, before.plugins);
    store
        .with_connection(|db| {
            insert(db, &grant, 0, 20, 20, true, "completed");
            Ok(())
        })
        .unwrap();
    assert_eq!(read(&owner, query), page);
    assert_eq!(read(&owner, first_page), beginning);
    let forward = read(
        &owner,
        json!({"kind":"messages","worker":"worker-20","taskId":id,"after":boundary-1}),
    );
    assert_eq!(forward["items"], last["items"]);
    assert_eq!(forward["newer"], true);
    // A reply on a later page should take the user to the right worker
    // without changing the order of the branches.
    store
        .with_connection(|db| {
            db.execute(
                "UPDATE inf_control_mail SET status='completed' WHERE status='admitted'",
                [],
            )?;
            insert(db, &grant, 0, 20, 20, true, "pending");
            Ok(())
        })
        .unwrap();
    let live = read(&owner, overview());
    assert_eq!(live["selected"]["focus"], "worker-20");
    assert_eq!(live["selected"]["page"], 2);
    assert_eq!(live["selected"]["received"], "pending");
    assert_eq!(live["selected"]["edges"][3]["sent"], "completed");
    assert_eq!(live["selected"]["edges"][3]["reply"], "pending");
}
