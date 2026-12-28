use super::*;
use inf_codes_sync::Outcome;
use tokio::task::AbortHandle;

const ID: &str = "concurrency-limit";

fn update(host: &Host, payload: Value) -> Outcome {
    host.dispatch(action(ID, "update", payload))
}

fn status(host: &Host) -> Value {
    host.dispatch(action(ID, "configuration", Value::Null))
        .unwrap()
}

fn toggle(host: &Host, method: &str) -> Outcome {
    host.dispatch(action("plugins", method, json!({"id":ID})))
}

fn cancel(host: &Host, chat: &str, receipt: &Value) -> Outcome {
    host.dispatch(providers(
        "cancel",
        json!({"id":chat, "turnId":receipt["turnId"]}),
    ))
}

#[test]
fn configuration_validates_the_whole_change_and_obeys_the_plugin_switch() {
    let owner = server();
    let host = &owner.host;
    let initial = status(host);
    assert!(initial["globalLimit"].is_null());
    assert_eq!(initial["hostOverrides"], json!([]));
    let local = &initial["hosts"][0];
    assert_eq!(local["id"], "desktop");
    assert_eq!(local["status"], "connected");
    assert!(local["availableParallelism"].as_u64().unwrap() > 0);
    assert_eq!(local["automaticLimit"], local["availableParallelism"]);
    assert!(local["override"].is_null());
    let fixed = update(
        host,
        json!({
            "globalLimit":10000,"hostOverrides":[{"hostId":"desktop","limit":0}]
        }),
    )
    .unwrap();
    assert_eq!(fixed["hosts"][0]["effectiveLimit"], 0);
    assert_eq!(fixed["globalLimit"], 10000);
    assert_eq!(
        update(host, json!({"hostId":"desktop","limit":0})),
        Ok(fixed.clone())
    );
    for bad in [
        json!({}),
        json!(null),
        json!({"globalLimit":-1}),
        json!({"globalLimit":2.5}),
        json!({"globalLimit":"5"}),
        json!({"globalLimit":10001}),
        json!({"globalLimit":0, "grants":{}}),
        json!({"hostId":"desktop"}),
        json!({"hostId":"other","limit":null}),
        json!({"hostId":"desktop","limit":10001}),
        json!({"hostOverrides":[]}),
        json!({"globalLimit":null,"hostOverrides":[
            {"hostId":"desktop","limit":2}, {"hostId":"desktop","limit":1}
        ]}),
    ] {
        assert_eq!(
            update(host, bad.clone()),
            Err(ActionError::InvalidPayload),
            "{bad}"
        );
    }
    assert_eq!(status(host), fixed);
    assert_eq!(toggle(host, "uninstall"), Err(ActionError::Protected));
    toggle(host, "disable").unwrap();
    assert_eq!(
        host.dispatch(action(ID, "configuration", Value::Null)),
        Err(ActionError::Unavailable)
    );
    assert_eq!(
        update(host, json!({"globalLimit":0})),
        Err(ActionError::Unavailable)
    );
    assert_eq!(update(host, json!({})), Err(ActionError::Unavailable));
    toggle(host, "enable").unwrap();
    assert_eq!(status(host), fixed);
    let auto = update(host, json!({"hostId":"desktop","limit":null})).unwrap();
    assert_eq!(auto["hosts"], initial["hosts"]);
    assert_eq!(auto["globalLimit"], 10000);
    assert_eq!(
        update(host, json!({"globalLimit":null})).unwrap()["globalLimit"],
        Value::Null
    );
}

#[tokio::test]
async fn paused_requests_keep_their_receipt_can_be_cancelled_and_start_in_order() {
    let owner = server();
    let host = &owner.host;
    let [a, b, c] = [chat(host), chat(host), chat(host)];
    update(host, json!({"hostId":"desktop","limit":0})).unwrap();
    let one = host.dispatch(send(&a, "one")).unwrap();
    let two = host.dispatch(send(&b, "two")).unwrap();
    let three = host.dispatch(send(&c, "three")).unwrap();
    assert_eq!(host.dispatch(send(&a, "one")), Ok(one.clone()));
    let queued = wait(host, &a, "queued").await;
    assert_eq!(queued.get("lastRunProvider"), Some(&Value::Null));
    assert_eq!(queued["queue"]["scope"], "host");
    assert_eq!(queued["queue"]["limit"], 0);
    assert_eq!(queued["queue"]["position"], 1);
    assert_eq!(wait(host, &c, "queued").await["queue"]["position"], 3);
    let details = host
        .dispatch(providers("details", json!({"id":a,"turnId":one["turnId"]})))
        .unwrap();
    assert_eq!(details["status"], "queued");
    assert_eq!(details["queue"], queued["queue"]);
    let info = status(host);
    assert_eq!(info["hosts"][0]["running"], 0);
    assert_eq!(info["hosts"][0]["queued"], 3);
    for blocked in [
        providers("disable", json!({"id":"test"})),
        send(&a, "again"),
        action("chats", "send", json!({"id":a,"text":"note"})),
        action("chats", "archive", json!({"id":a,"archived":true})),
        action("chats", "delete", json!({"id":a})),
    ] {
        assert_eq!(host.dispatch(blocked), Err(ActionError::Busy));
    }
    assert_eq!(cancel(host, &a, &two), Err(ActionError::Unavailable));
    assert_eq!(cancel(host, &b, &two), Ok(json!(true)));
    assert_eq!(
        host.snapshot().plugins["providers"]["turns"][&c]["queue"]["position"],
        2
    );
    assert_eq!(cancel(host, &b, &two), Err(ActionError::Unavailable));
    assert_eq!(host.dispatch(send(&b, "two")), Ok(two.clone()));
    update(host, json!({"hostId":"desktop","limit":1})).unwrap();
    let first = wait(host, &a, "waiting").await;
    assert_eq!(first["lastRunProvider"], "test");
    assert_eq!(first["id"], one["turnId"]);
    assert!(first.get("queue").is_none());
    assert_eq!(wait(host, &c, "queued").await["queue"]["position"], 1);
    assert_eq!(status(host)["hosts"][0]["running"], 1);
    host.dispatch(answer(&a, &first, false)).unwrap();
    let third = wait(host, &c, "waiting").await;
    assert_eq!(third["id"], three["turnId"]);
    let cancelled = wait(host, &b, "cancelled").await;
    assert_eq!(cancelled["permissions"], json!([]));
    assert_eq!(cancelled.get("lastRunProvider"), Some(&Value::Null));
    host.dispatch(answer(&c, &third, true)).unwrap();
    wait(host, &c, "completed").await;
    let page = host
        .dispatch(action("chats", "messages", json!({"id":a})))
        .unwrap();
    assert_eq!(page["messages"].as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn switching_providers_takes_effect_only_after_leaving_the_queue_and_launching() {
    let engine = Engine::new(ProviderConfig {
        builtins: false,
        providers: ["test", "second"]
            .into_iter()
            .map(|id| Agent {
                id: id.into(),
                name: id.into(),
                kind: Kind::Acp,
                command: "/bin/sh".into(),
                args: vec!["-c".into(), AGENT.into()],
                ..Default::default()
            })
            .collect(),
        ..Default::default()
    })
    .unwrap();
    let owner = Server::in_memory_with_providers(Config::local(), engine).unwrap();
    let host = &owner.host;
    let id = chat(host);
    host.dispatch(send(&id, "first")).unwrap();
    let first = wait(host, &id, "waiting").await;
    host.dispatch(answer(&id, &first, true)).unwrap();
    assert_eq!(
        wait(host, &id, "completed").await["lastRunProvider"],
        "test"
    );

    update(host, json!({"hostId":"desktop","limit":0})).unwrap();
    let mut next = send(&id, "second");
    next.payload["provider"] = json!("second");
    let receipt = host.dispatch(next.clone()).unwrap();
    let queued = wait(host, &id, "queued").await;
    assert_eq!(queued["provider"], "second");
    assert_eq!(queued["lastRunProvider"], "test");
    cancel(host, &id, &receipt).unwrap();
    assert_eq!(
        wait(host, &id, "cancelled").await["lastRunProvider"],
        "test"
    );

    next.payload["requestId"] = json!("retry");
    host.dispatch(next).unwrap();
    assert_eq!(wait(host, &id, "queued").await["lastRunProvider"], "test");
    update(host, json!({"hostId":"desktop","limit":1})).unwrap();
    let second = wait(host, &id, "waiting").await;
    assert_eq!(second["lastRunProvider"], "second");
    host.dispatch(answer(&id, &second, true)).unwrap();
    assert_eq!(
        wait(host, &id, "completed").await["lastRunProvider"],
        "second"
    );
}

#[tokio::test]
async fn a_full_queue_rejects_before_writing_and_releases_capacity_on_cancellation() {
    let owner = server();
    let host = &owner.host;
    update(host, json!({"globalLimit":0})).unwrap();
    let first = chat(host);
    let receipt = host.dispatch(send(&first, "first")).unwrap();
    for i in 1..64 {
        let id = chat(host);
        host.dispatch(send(&id, &format!("job-{i}"))).unwrap();
    }
    let last = chat(host);
    assert_eq!(host.dispatch(send(&first, "first")), Ok(receipt.clone()));
    assert_eq!(host.dispatch(send(&last, "later")), Err(ActionError::Busy));
    let page = host
        .dispatch(action("chats", "messages", json!({"id":last})))
        .unwrap();
    assert_eq!(page["messages"], json!([]));
    cancel(host, &first, &receipt).unwrap();
    host.dispatch(send(&last, "later")).unwrap();
    assert_eq!(wait(host, &last, "queued").await["queue"]["position"], 64);
}

#[tokio::test]
async fn a_lower_limit_preserves_live_work_and_disabling_drains_paused_retries() {
    let owner = server();
    let host = &owner.host;
    let [a, b, c] = [chat(host), chat(host), chat(host)];
    update(host, json!({"hostId":"desktop","limit":4})).unwrap();
    host.dispatch(send(&a, "a")).unwrap();
    let active = wait(host, &a, "waiting").await;
    update(host, json!({"globalLimit":0})).unwrap();
    let receipt = host.dispatch(send(&b, "b")).unwrap();
    let queued = wait(host, &b, "queued").await;
    assert_eq!(queued["queue"]["scope"], "global");
    assert_eq!(queued["queue"]["limit"], 0);
    host.dispatch(answer(&a, &active, true)).unwrap();
    wait(host, &a, "completed").await;
    cancel(host, &b, &receipt).unwrap();
    let retry = providers(
        "retry",
        json!({"id":b,"turnId":receipt["turnId"],"requestId":"retry"}),
    );
    let retried = host.dispatch(retry.clone()).unwrap();
    assert_eq!(wait(host, &b, "queued").await["retryOf"], receipt["turnId"]);
    toggle(host, "disable").unwrap();
    let resumed = wait(host, &b, "waiting").await;
    assert_eq!(resumed["id"], retried["turnId"]);
    assert_eq!(host.dispatch(retry), Ok(retried.clone()));
    let direct = host.dispatch(send(&c, "c")).unwrap();
    wait(host, &c, "waiting").await;
    toggle(host, "enable").unwrap();
    assert_eq!(status(host)["globalLimit"], 0);
    assert_eq!(status(host)["hosts"][0]["running"], 2);
    cancel(host, &b, &retried).unwrap();
    cancel(host, &c, &direct).unwrap();
    wait(host, &b, "cancelled").await;
    wait(host, &c, "cancelled").await;
}

#[tokio::test]
async fn failure_and_cancellation_release_slots_without_retrying_a_prompt() {
    let owner = server();
    let host = &owner.host;
    update(host, json!({"globalLimit":1})).unwrap();
    let [a, b, c] = [chat(host), chat(host), chat(host)];
    let first = host.dispatch(send(&a, "a")).unwrap();
    wait(host, &a, "waiting").await;
    let mut broken = send(&b, "b");
    broken.payload["text"] = json!("disconnect");
    host.dispatch(broken).unwrap();
    host.dispatch(send(&c, "c")).unwrap();
    wait(host, &b, "queued").await;
    wait(host, &c, "queued").await;
    cancel(host, &a, &first).unwrap();
    wait(host, &b, "failed").await;
    let last = wait(host, &c, "waiting").await;
    host.dispatch(answer(&c, &last, false)).unwrap();
    wait(host, &c, "completed").await;
}

async fn pair() -> (JoinSet<()>, Arc<Server>, Arc<Server>, [AbortHandle; 2]) {
    let mut tasks = JoinSet::new();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let relay = format!("ws://{}/v1/state", listener.local_addr().unwrap());
    let keys = json!([{"left":"1".repeat(64),"right":"2".repeat(64)}]);
    let router = Relay::new(&keys.to_string()).unwrap();
    tasks.spawn(async move { router.serve(listener).await.unwrap() });
    let node = |id: &str, peer: &str, token: &str| {
        let config = serde_json::from_value(json!({
            "id":id,"kind":"server","relay":relay,"group":"a".repeat(32),
            "peers":[{"id":peer,"kind":"server","token":token.repeat(64),"key":"b".repeat(64)}]
        }))
        .unwrap();
        Arc::new(server_on(config, Kind::Acp, AGENT))
    };
    let a = node("a", "b", "1");
    let b = node("b", "a", "2");
    let links = [a.clone(), b.clone()].map(|server| {
        let link = tasks.spawn(server.network.clone().run());
        tasks.spawn(async move { server.replicate().await });
        link
    });
    for server in [&a, &b] {
        let mut view = server.network.subscribe();
        timeout(
            Duration::from_secs(5),
            view.wait_for(|v| v.nodes.values().all(|n| n.online)),
        )
        .await
        .unwrap()
        .unwrap();
    }
    (tasks, a, b, links)
}

async fn disconnected(observer: &Server, peer: &str) {
    let mut view = observer.network.subscribe();
    timeout(
        Duration::from_secs(5),
        view.wait_for(|v| !v.nodes[peer].online),
    )
    .await
    .unwrap()
    .unwrap();
}

async fn replicated(host: &Host, revision: &Value) {
    let mut snapshot = host.subscribe();
    timeout(
        Duration::from_secs(5),
        snapshot.wait_for(|s| s.plugins[ID]["revision"] == *revision),
    )
    .await
    .unwrap()
    .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn simultaneous_submissions_on_two_computers_share_one_slot_and_release_it() {
    let (_tasks, a, b, _) = pair().await;
    let limits = update(&b.host, json!({"globalLimit":1})).unwrap();
    assert_eq!(limits["coordinator"], "a");
    assert_eq!(limits["hosts"].as_array().unwrap().len(), 2);
    assert!(limits["hosts"][0]["availableParallelism"].as_u64().unwrap() > 0);
    replicated(&a.host, &limits["revision"]).await;
    let first = chat(&a.host);
    let second = chat(&b.host);
    let (one, two) = tokio::join!(
        a.network.dispatch("a", send(&first, "same-key")),
        b.network.dispatch("b", send(&second, "same-key"))
    );
    one.unwrap();
    two.unwrap();
    let (running, chat_a, queued, chat_b) = tokio::select! {
        _ = wait(&a.host, &first, "waiting") => (&a.host, first, &b.host, second),
        _ = wait(&b.host, &second, "waiting") => (&b.host, second, &a.host, first),
    };
    let turn = wait(running, &chat_a, "waiting").await;
    let held = wait(queued, &chat_b, "queued").await;
    assert_eq!(held["queue"]["scope"], "global");
    assert_eq!(held["queue"]["limit"], 1);
    // Both servers observe the active owner before the release.
    let mut view = a.network.subscribe();
    timeout(
        Duration::from_secs(5),
        view.wait_for(|v| {
            v.nodes.values().any(|node| {
                node.snapshot.as_deref().is_some_and(|s| {
                    s.plugins["providers"]["turns"][&chat_a]["status"] == "waiting"
                })
            })
        }),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(
        queued.snapshot().plugins["providers"]["turns"][&chat_b]["status"],
        "queued"
    );
    running.dispatch(answer(&chat_a, &turn, true)).unwrap();
    wait(running, &chat_a, "completed").await;
    let next = wait(queued, &chat_b, "waiting").await;
    assert_eq!(next["id"], held["id"]);
    queued.dispatch(answer(&chat_b, &next, false)).unwrap();
    wait(queued, &chat_b, "completed").await;
}

#[tokio::test]
async fn a_paused_host_does_not_consume_the_group_slot_and_the_switch_replicates() {
    let (_tasks, a, b, _) = pair().await;
    let limits = update(
        &a.host,
        json!({"globalLimit":1,"hostOverrides":[{"hostId":"a","limit":0}]}),
    )
    .unwrap();
    replicated(&b.host, &limits["revision"]).await;
    let first = chat(&a.host);
    let second = chat(&b.host);
    a.host.dispatch(send(&first, "a")).unwrap();
    assert_eq!(
        wait(&a.host, &first, "queued").await["queue"]["scope"],
        "host"
    );
    b.host.dispatch(send(&second, "b")).unwrap();
    let started = wait(&b.host, &second, "waiting").await;
    toggle(&b.host, "disable").unwrap();
    let drained = wait(&a.host, &first, "waiting").await;
    assert_eq!(
        update(&a.host, json!({"globalLimit":null})),
        Err(ActionError::Unavailable)
    );
    a.host.dispatch(answer(&first, &drained, false)).unwrap();
    b.host.dispatch(answer(&second, &started, false)).unwrap();
    wait(&a.host, &first, "completed").await;
    wait(&b.host, &second, "completed").await;
}

#[tokio::test]
async fn coordinator_disconnect_holds_new_turns_until_reconnection() {
    let (mut tasks, a, b, links) = pair().await;
    let limits = update(&a.host, json!({"globalLimit":1})).unwrap();
    replicated(&b.host, &limits["revision"]).await;
    links[0].abort();
    disconnected(&b, "a").await;
    let remote = &status(&b.host)["hosts"][0];
    assert_eq!(remote["status"], "disconnected");
    assert!(remote["availableParallelism"].as_u64().unwrap() > 0);

    let id = chat(&b.host);
    let receipt = b.host.dispatch(send(&id, "once")).unwrap();
    let held = wait(&b.host, &id, "queued").await;
    assert_eq!(held["queue"]["scope"], "coordinator");
    assert_eq!(held["queue"]["node"], "a");
    tasks.spawn(a.network.clone().run());
    let active = wait(&b.host, &id, "waiting").await;
    assert_eq!(active["id"], receipt["turnId"]);
    assert_eq!(b.host.dispatch(send(&id, "once")), Ok(receipt));
    b.host.dispatch(answer(&id, &active, true)).unwrap();
    wait(&b.host, &id, "completed").await;
}

#[tokio::test]
async fn an_offline_worker_keeps_its_slot_until_the_coordinator_observes_completion() {
    let (mut tasks, a, b, links) = pair().await;
    let limits = update(&a.host, json!({"globalLimit":1})).unwrap();
    replicated(&b.host, &limits["revision"]).await;
    let first = chat(&b.host);
    b.host.dispatch(send(&first, "b")).unwrap();
    let active = wait(&b.host, &first, "waiting").await;
    links[1].abort();
    disconnected(&a, "b").await;
    let second = chat(&a.host);
    a.host.dispatch(send(&second, "a")).unwrap();
    wait(&a.host, &second, "queued").await;
    b.host.dispatch(answer(&first, &active, false)).unwrap();
    wait(&b.host, &first, "completed").await;
    let state = a.host.snapshot();
    assert_eq!(
        state.plugins[ID]["grants"]["b"]["turns"],
        json!([active["id"]])
    );
    assert_eq!(
        state.plugins["providers"]["turns"][&second]["status"],
        "queued"
    );
    tasks.spawn(b.network.clone().run());
    let running = wait(&a.host, &second, "waiting").await;
    a.host.dispatch(answer(&second, &running, true)).unwrap();
    wait(&a.host, &second, "completed").await;
}
