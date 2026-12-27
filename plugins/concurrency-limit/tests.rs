use super::*;
use inf_codes_sync::{Action, NodeState};

fn call(host: &Host, plugin: &str, action: &str, payload: Value) -> Outcome {
    host.dispatch(Action {
        plugin: plugin.into(),
        action: action.into(),
        payload,
    })
}

#[test]
fn clock_changes_cannot_reserve_the_only_group_slot_for_a_later_local_turn() {
    let mut state = State {
        config: Configuration {
            revision: 1,
            writer: "a".into(),
            global_limit: Some(1),
            ..Default::default()
        },
        available_parallelism: 4,
        max_running: crate::providers::MAX_RUNNING,
        ..Default::default()
    };
    let mut snapshot = Snapshot::default();
    snapshot.plugins.insert(
        "plugins".into(),
        json!({ (ID): {"status": "enabled","digest":null} }),
    );
    snapshot.plugins.insert(ID.into(), json!(state));
    snapshot.plugins.insert(
        "providers".into(),
        json!({"turns":{
            "a":{"id":"later","status":"queued","queue":{"position":2,"since":100}},
            "z":{"id":"first","status":"queued","queue":{"position":1,"since":200}}
        }}),
    );
    let view = View {
        local: Some("a".into()),
        nodes: [
            (
                "a".into(),
                NodeState {
                    online: true,
                    snapshot: Some(Arc::new(snapshot)),
                },
            ),
            ("b".into(), NodeState::default()),
        ]
        .into(),
        ..Default::default()
    };
    assert!(allocation::allocate(&view, &mut state));
    assert_eq!(json!(state.grants)["a"]["turns"], json!(["first"]));
    assert!(!allocation::allocate(&view, &mut state));
}

#[test]
fn unknown_server_capacity_has_a_safe_fallback_and_phones_are_not_workers() {
    let config = serde_json::from_value(json!({
        "id":"a", "kind":"server", "relay":"ws://127.0.0.1:1/v1/state", "group":"a".repeat(32),
        "peers":[
            {"id":"b","kind":"server","token":"1".repeat(64),"key":"2".repeat(64)},
            {"id":"phone","kind":"phone","token":"3".repeat(64),"key":"4".repeat(64)}
        ]
    }))
    .unwrap();
    let server = crate::Server::in_memory(config).unwrap();
    let settings = call(&server.host, ID, "configuration", Value::Null).unwrap();
    assert_eq!(settings["hosts"].as_array().unwrap().len(), 2);
    let remote = &settings["hosts"][1];
    assert_eq!(remote["id"], "b");
    assert!(remote["availableParallelism"].is_null());
    assert_eq!(remote["automaticLimit"], 1);
    assert_eq!(remote["effectiveLimit"], 1);
    assert_eq!(
        call(
            &server.host,
            ID,
            "update",
            json!({"hostId":"phone","limit":1})
        ),
        Err(ActionError::InvalidPayload)
    );
    let settings = call(
        &server.host,
        ID,
        "update",
        json!({"hostId":"b","limit":10000}),
    )
    .unwrap();
    assert_eq!(
        settings["hosts"][1]["effectiveLimit"],
        crate::providers::MAX_RUNNING
    );
}

#[cfg(unix)]
#[tokio::test]
async fn reopening_restores_the_pause_and_receipt_but_never_replays_the_queue() {
    use inf_codes_providers::{Config as ProviderConfig, Engine, ProviderConfig as Agent};
    use inf_codes_sync::Config;

    let store = Arc::new(Store::memory().unwrap());
    let open = || {
        let mut host = Host::default();
        crate::chats::install(&mut host, store.clone()).unwrap();
        let limits = install(&mut host, store.clone()).unwrap();
        let engine = Engine::new(ProviderConfig {
            builtins: false,
            providers: vec![Agent {
                id: "local".into(),
                name: "Local".into(),
                command: "/bin/sh".into(),
                args: vec!["-c".into(), "exit 1".into()],
                ..Default::default()
            }],
            ..Default::default()
        })
        .unwrap();
        crate::providers::install(&mut host, store.clone(), engine, limits.clone()).unwrap();
        crate::Plugins::new(store.clone(), "desktop")
            .register(&mut host)
            .unwrap();
        let host = Arc::new(host);
        let network = Network::server(host.clone(), Config::local()).unwrap();
        limits.connect(&host, &network);
        (host, network)
    };
    let (host, network) = open();
    let chat = call(&host, "chats", "create", json!({"title":"Queue"})).unwrap();
    let id = chat["id"].as_str().unwrap();
    let request = json!({"id":id,"provider":"local","requestId":"once","text":"queued"});
    let settings = call(&host, ID, "update", json!({"globalLimit":0})).unwrap();
    let receipt = call(&host, "providers", "send", request.clone()).unwrap();
    assert_eq!(
        host.snapshot().plugins["providers"]["turns"][id]["status"],
        "queued"
    );
    let old = Arc::downgrade(&host);
    drop((network, host));
    tokio::task::yield_now().await;
    assert!(old.upgrade().is_none());

    let (host, _network) = open();
    assert_eq!(
        call(&host, ID, "configuration", Value::Null).unwrap(),
        settings
    );
    assert_eq!(
        call(&host, "providers", "send", request),
        Ok(receipt.clone())
    );
    let turn = &host.snapshot().plugins["providers"]["turns"][id];
    assert_eq!(turn["status"], "interrupted");
    assert_eq!(turn["id"], receipt["turnId"]);
    assert!(turn.get("queue").is_none());
    call(&host, "plugins", "disable", json!({"id":ID})).unwrap();
    let (restored, _network) = open();
    assert_eq!(
        call(&restored, ID, "configuration", Value::Null),
        Err(ActionError::Unavailable)
    );
    call(&restored, "plugins", "enable", json!({"id":ID})).unwrap();
    assert_eq!(
        call(&restored, ID, "configuration", Value::Null).unwrap(),
        settings
    );
}
