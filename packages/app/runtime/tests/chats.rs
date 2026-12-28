use base64::prelude::{BASE64_URL_SAFE_NO_PAD, Engine as _};
use inf_codes_relay::Relay;
use inf_codes_runtime::Server;
use inf_codes_sync::{Action, ActionError, Config, Host, Network, Outcome};
use serde_json::{Value, json};
use std::{sync::Arc, thread, time::Duration};
use tokio::{net::TcpListener, task::JoinSet, time::timeout};
use url::Url;

fn host() -> Host {
    (*Server::in_memory(Config::local()).unwrap().host).clone()
}

fn action(method: &str, payload: Value) -> Action {
    Action {
        plugin: "chats".into(),
        action: method.into(),
        payload,
    }
}

fn call(host: &Host, method: &str, payload: Value) -> Outcome {
    host.dispatch(action(method, payload))
}

fn create(host: &Host, title: &str) -> Value {
    call(host, "create", json!({ "title": title })).unwrap()["id"].clone()
}

#[test]
fn history_is_scoped_to_one_chat_and_one_node_and_never_part_of_chats_list() {
    let a = host();
    let b = host();
    let first = create(&a, "a");
    let second = create(&a, "b");
    let sent = call(
        &a,
        "send",
        json!({ "id": first, "text": "  private\ntext" }),
    )
    .unwrap();
    assert_eq!(sent["id"], 1);
    assert_eq!(sent["text"], "  private\ntext");
    assert!(sent["createdAt"].as_u64().unwrap() > 0);
    let list = call(&a, "list", Value::Null).unwrap();
    assert_eq!(list, a.snapshot().plugins["chats"]);
    assert!(!list.to_string().contains("private"));
    assert_eq!(list[0]["id"], first);
    assert_eq!(list[0]["messageCount"], 1);
    assert_eq!(list[0]["updatedAt"], sent["createdAt"]);
    assert_eq!(list[1]["messageCount"], 0);
    assert_eq!(
        call(&a, "messages", json!({ "id": second })).unwrap(),
        json!({ "messages": [], "hasMore": false })
    );
    let other = call(&a, "send", json!({ "id": second, "text": "other" })).unwrap();
    assert_eq!(other["id"], 1);
    let renamed = call(&a, "rename", json!({ "id": first, "title": " edited " })).unwrap();
    assert_eq!(renamed["messageCount"], 1);
    assert_eq!(renamed["title"], "edited");
    assert_eq!(
        call(&a, "messages", json!({ "id": first })).unwrap(),
        json!({ "messages": [sent], "hasMore": false })
    );
    assert_eq!(
        call(&b, "messages", json!({ "id": first })),
        Err(ActionError::Unavailable)
    );
    assert_eq!(
        call(&b, "send", json!({ "id": first, "text": "no" })),
        Err(ActionError::Unavailable)
    );
}

#[test]
fn pinning_is_owner_scoped_idempotent_and_independent_of_history_and_archive() {
    let a = host();
    let b = host();
    let chat = create(&a, "Notes");
    let other = create(&a, "Notes");
    let before = a.snapshot().plugins["chats"].clone();
    let pin = json!({"id":chat,"pinned":true});
    assert_eq!(call(&b, "pin", pin.clone()), Err(ActionError::Unavailable));
    for bad in [
        json!([chat, true]),
        json!({"id":chat,"pinned":true,"title":"other"}),
        json!({"id":chat}),
    ] {
        assert_eq!(call(&a, "pin", bad), Err(ActionError::InvalidPayload));
    }
    assert_eq!(call(&a, "pin", pin.clone()).unwrap(), pin);
    let changed = a.snapshot();
    assert_eq!(call(&a, "pin", pin.clone()).unwrap(), pin);
    assert_eq!(a.snapshot(), changed);
    let rows = &changed.plugins["chats"];
    assert_eq!(rows[0]["id"], other);
    assert_eq!(rows[1]["updatedAt"], before[1]["updatedAt"]);
    assert_eq!(rows[1]["messageCount"], 0);
    assert_eq!(rows[1]["pinned"], true);
    for archived in [true, false] {
        let row = call(&a, "archive", json!({"id":chat,"archived":archived})).unwrap();
        assert_eq!(row["pinned"], true);
    }
    call(&a, "pin", json!({"id":chat,"pinned":false})).unwrap();
    assert_eq!(a.snapshot().plugins["chats"], before);
}

#[test]
fn invalid_requests_cannot_change_history_or_publish_a_revision() {
    let host = host();
    let id = create(&host, "a");
    let before = host.snapshot();
    for input in [
        json!({ "id": id, "text": "  \n " }),
        json!({ "id": id, "text": "я".repeat(4097) }),
        json!({ "id": id, "text": "x", "role": "assistant" }),
        json!({ "id": id, "text": null }),
        json!({ "text": "x" }),
    ] {
        assert_eq!(call(&host, "send", input), Err(ActionError::InvalidPayload));
    }
    for input in [
        json!({ "id": id, "limit": 0 }),
        json!({ "id": id, "limit": 21 }),
        json!({ "id": id, "before": 0 }),
        json!({ "id": id, "before": -1 }),
        json!({ "id": id, "before": "1" }),
        json!({ "id": id, "chat": "other" }),
    ] {
        assert_eq!(
            call(&host, "messages", input),
            Err(ActionError::InvalidPayload)
        );
    }
    assert_eq!(host.snapshot(), before);
    let message = call(
        &host,
        "send",
        json!({ "id": id, "text": "🌳".repeat(4096) }),
    )
    .unwrap();
    assert_eq!(message["id"], 1);
}

#[test]
fn history_larger_than_a_snapshot_uses_bounded_stable_pages() {
    let host = host();
    let id = create(&host, "large");
    let escaped = "\u{1}".repeat(4096);
    for _ in 0..45 {
        call(&host, "send", json!({ "id": id, "text": escaped })).unwrap();
    }
    let latest = call(&host, "messages", json!({ "id": id })).unwrap();
    assert!(serde_json::to_vec(&latest).unwrap().len() < 512 * 1024);
    assert_eq!(latest["hasMore"], true);
    assert_eq!(latest["messages"][0]["id"], 26);
    assert_eq!(latest["messages"][19]["id"], 45);
    call(&host, "send", json!({ "id": id, "text": "new" })).unwrap();
    let earlier = call(
        &host,
        "messages",
        json!({ "id": id, "before": 26, "limit": 5 }),
    )
    .unwrap();
    assert_eq!(earlier["messages"][0]["id"], 21);
    assert_eq!(earlier["messages"][4]["id"], 25);
    assert_eq!(earlier["hasMore"], true);
    let first = call(&host, "messages", json!({ "id": id, "before": 21 })).unwrap();
    assert_eq!(first["messages"][0]["id"], 1);
    assert_eq!(first["messages"][19]["id"], 20);
    assert_eq!(first["hasMore"], false);
}

#[test]
fn concurrent_sends_have_distinct_ids_and_never_lose_a_counter_update() {
    let host = host();
    let id = create(&host, "shared");
    thread::scope(|scope| {
        for _ in 0..8 {
            scope.spawn(|| {
                call(&host, "send", json!({ "id": id, "text": "concurrent" })).unwrap();
            });
        }
    });
    let history = call(&host, "messages", json!({ "id": id })).unwrap();
    assert_eq!(history["messages"].as_array().unwrap().len(), 8);
    for index in 0..8 {
        assert_eq!(history["messages"][index]["id"], index + 1);
    }
    assert_eq!(host.snapshot().plugins["chats"][0]["messageCount"], 8);
}

#[tokio::test]
async fn two_phones_follow_the_same_counter_and_read_full_pages_on_demand_through_the_relay() {
    let mut tasks = JoinSet::new();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let relay = format!("ws://{}/v1/state", listener.local_addr().unwrap());
    let tokens = json!([
        { "left": "1".repeat(64), "right": "2".repeat(64) },
        { "left": "3".repeat(64), "right": "4".repeat(64) },
    ]);
    let router = Relay::new(&tokens.to_string()).unwrap();
    tasks.spawn(async move { router.serve(listener).await.unwrap() });

    let mac = json!({
        "id": "mac", "kind": "server", "group": "a".repeat(32), "relay": relay,
        "peers": [
            { "id": "iphone", "kind": "phone", "token": "1".repeat(64), "key": "b".repeat(64) },
            { "id": "pixel", "kind": "phone", "token": "3".repeat(64), "key": "c".repeat(64) }
        ],
    });
    let server = Server::in_memory(serde_json::from_value(mac).unwrap()).unwrap();
    tasks.spawn(server.network.clone().run());
    let phone = |id: &str, token: &str, key: &str| {
        let config = json!({
            "id": id, "kind": "phone", "group": "a".repeat(32), "relay": relay,
            "peers": [{ "id":"mac", "kind":"server", "token": token.repeat(64), "key": key.repeat(64) }],
        });
        let link = BASE64_URL_SAFE_NO_PAD.encode(config.to_string());
        let url = Url::parse(&format!("inf.codes://pair#{link}")).unwrap();
        Arc::new(Network::mobile(&url).unwrap())
    };
    let iphone = phone("iphone", "2", "b");
    let pixel = phone("pixel", "4", "c");
    for phone in [&iphone, &pixel] {
        tasks.spawn(phone.clone().run());
        timeout(
            Duration::from_secs(5),
            phone.subscribe().wait_for(|view| view.nodes["mac"].online),
        )
        .await
        .unwrap()
        .unwrap();
    }
    let chat = iphone
        .dispatch("mac", action("create", json!({"title":"group"})))
        .await
        .unwrap();
    let mut sent = vec![];
    // Escaped JSON spans multiple relay frames even though the snapshot stays small.
    for phone in [&pixel, &iphone, &pixel] {
        let input = json!({ "id": chat["id"], "text": "\u{1}".repeat(4096) });
        sent.push(phone.dispatch("mac", action("send", input)).await.unwrap());
    }
    for phone in [&iphone, &pixel] {
        timeout(
            Duration::from_secs(5),
            phone.subscribe().wait_for(|view| {
                view.nodes["mac"]
                    .snapshot
                    .as_ref()
                    .is_some_and(|snapshot| snapshot.plugins["chats"][0]["messageCount"] == 3)
            }),
        )
        .await
        .unwrap()
        .unwrap();
        let page = phone
            .dispatch("mac", action("messages", json!({"id":chat["id"]})))
            .await
            .unwrap();
        assert_eq!(page["messages"], json!(sent));
    }
}
