use super::*;
use inf_codes_relay::Relay;
use inf_codes_sync::{Action, Config, Host, PRODUCTION_RELAY};
use std::{sync::Mutex, time::Duration};
use tokio::{net::TcpListener, task::JoinSet, time::timeout};
use url::Url;

struct Desktop {
    network: Arc<Network>,
    phone: Arc<Mutex<Option<Arc<Network>>>>,
}

impl Desktop {
    fn new(store: Arc<Store>, relay: &str) -> Self {
        let host = Arc::new(Host::default());
        host.publish("test", json!("desktop snapshot")).unwrap();
        let mut network = Network::server(host, Config::local()).unwrap();
        let phone = Arc::new(Mutex::new(None));
        let receiver = phone.clone();
        install(&mut network, store, "desktop".into(), relay, move |link| {
            let client = Network::mobile(&Url::parse(link).unwrap()).unwrap();
            *receiver.lock().unwrap() = Some(Arc::new(client));
            super::super::encode(link)
        })
        .unwrap();
        Self {
            network: Arc::new(network),
            phone,
        }
    }

    async fn pair(&self) -> (String, Arc<Network>) {
        let response = call(&self.network, "pair", Value::Null).await.unwrap();
        assert!(response["qr"].as_array().unwrap().len() >= 21);
        (
            response["id"].as_str().unwrap().to_owned(),
            self.phone.lock().unwrap().take().unwrap(),
        )
    }
}

async fn call(node: &Network, action: &str, payload: Value) -> Outcome {
    node.dispatch(
        "desktop",
        Action {
            plugin: "devices".into(),
            action: action.to_owned(),
            payload,
        },
    )
    .await
}

async fn online(phone: &Network, expected: bool) {
    let mut views = phone.subscribe();
    timeout(
        Duration::from_secs(12),
        views.wait_for(|view| {
            assert!(!view.can_pair_phone && view.devices.is_empty());
            let node = &view.nodes["desktop"];
            node.online == expected
                && node.snapshot.as_ref().is_some_and(|s| {
                    s.plugins.len() == 1 && s.plugins["test"] == "desktop snapshot"
                })
        }),
    )
    .await
    .expect("phone connection did not change")
    .unwrap();
}

#[tokio::test]
async fn desktop_keeps_two_independent_phones_across_restart_and_revokes_only_one() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("ws://{}/v1/state", listener.local_addr().unwrap());
    let relay = tokio::spawn(Relay::public("[]").unwrap().serve(listener));
    lifecycle(&url).await;
    relay.abort();
}

#[tokio::test]
#[ignore = "uses the public relay with ephemeral keys and synthetic data"]
async fn production_desktop_pairing() {
    lifecycle(PRODUCTION_RELAY).await;
}

async fn lifecycle(url: &str) {
    let mut tasks = JoinSet::new();
    let store = Arc::new(Store::memory().unwrap());
    let desktop = Desktop::new(store.clone(), url);
    let run = tasks.spawn(desktop.network.clone().run());
    assert!(desktop.network.subscribe().borrow().devices.is_empty());
    let (discarded_id, discarded) = desktop.pair().await;
    call(&desktop.network, "cancel", json!(discarded_id))
        .await
        .unwrap();
    tasks.spawn(discarded.clone().run());
    let (first, phone) = desktop.pair().await;
    call(&desktop.network, "cancel", json!(discarded_id))
        .await
        .unwrap();
    assert!(saved(&store, url).unwrap().0.is_empty());
    assert!(matches!(
        call(&desktop.network, "pair", Value::Null).await,
        Err(ActionError::Busy)
    ));
    tasks.spawn(phone.clone().run());
    online(&phone, true).await;
    assert_eq!(saved(&store, url).unwrap().0.len(), 1);
    let connected_at = desktop.network.subscribe().borrow().devices[&first]
        .connected_at
        .unwrap();
    assert!(!discarded.subscribe().borrow().nodes["desktop"].online);
    for action in ["pair", "cancel", "revoke"] {
        assert_eq!(
            call(&phone, action, json!(first)).await,
            Err(ActionError::Unavailable)
        );
    }
    // The local dialog closes when the phone is authenticated.
    call(&desktop.network, "cancel", json!(first))
        .await
        .unwrap();
    let (second, other) = desktop.pair().await;
    assert_ne!(first, second);
    tasks.spawn(other.clone().run());
    online(&other, true).await;
    assert_eq!(saved(&store, url).unwrap().0.len(), 2);
    assert_eq!(
        desktop.network.subscribe().borrow().devices[&first].connected_at,
        Some(connected_at)
    );
    assert_eq!(
        desktop
            .network
            .subscribe()
            .borrow()
            .connected_devices()
            .count(),
        2
    );
    run.abort();
    online(&phone, false).await;
    online(&other, false).await;

    let reopened = Desktop::new(store.clone(), url);
    assert_eq!(reopened.network.subscribe().borrow().devices.len(), 2);
    tasks.spawn(reopened.network.clone().run());
    online(&phone, true).await;
    online(&other, true).await;
    let connected_at = reopened.network.subscribe().borrow().devices[&second]
        .connected_at
        .unwrap();
    call(&reopened.network, "revoke", json!(first))
        .await
        .unwrap();
    online(&phone, false).await;
    assert_eq!(
        saved(&store, url).unwrap().0.keys().collect::<Vec<_>>(),
        vec![&second]
    );
    assert_eq!(reopened.network.subscribe().borrow().devices.len(), 1);
    assert_eq!(
        call(&reopened.network, "revoke", json!(first)).await,
        Err(ActionError::InvalidPayload)
    );
    let (third, fresh) = reopened.pair().await;
    assert_ne!(third, first);
    assert_ne!(third, second);
    tasks.spawn(fresh.clone().run());
    online(&fresh, true).await;
    assert_eq!(
        reopened.network.subscribe().borrow().devices[&second].connected_at,
        Some(connected_at)
    );
    assert!(other.subscribe().borrow().nodes["desktop"].online);
    assert!(!phone.subscribe().borrow().nodes["desktop"].online);
    assert!(!discarded.subscribe().borrow().nodes["desktop"].online);
}

#[tokio::test(start_paused = true)]
async fn an_unclaimed_qr_expires_without_persisting_credentials() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("ws://{}/v1/state", listener.local_addr().unwrap());
    let store = Arc::new(Store::memory().unwrap());
    let desktop = Desktop::new(store.clone(), &url);
    let task = tokio::spawn(desktop.network.clone().run());
    desktop.pair().await;
    tokio::task::yield_now().await;
    tokio::time::advance(Duration::from_secs(61)).await;
    tokio::task::yield_now().await;
    assert!(saved(&store, &url).unwrap().0.is_empty());
    desktop.pair().await;
    task.abort();
}

#[tokio::test]
async fn migrating_a_single_phone_keeps_its_identity_and_never_resurrects_it() {
    let store = Arc::new(Store::memory().unwrap());
    let key = "a".repeat(64);
    let [token, _] = public_tokens(&[1; 32], &[2; 32]);
    store
        .with_connection(|db| {
            db.execute_batch(
                "CREATE TABLE device_phone (
            slot INTEGER PRIMARY KEY CHECK (slot = 1),
            token TEXT NOT NULL, noise_key TEXT NOT NULL
        )",
            )?;
            db.execute(
                "INSERT INTO device_phone VALUES (1, ?1, ?2)",
                params![token, key],
            )
        })
        .unwrap();
    let desktop = Desktop::new(store.clone(), PRODUCTION_RELAY);
    assert!(desktop.network.subscribe().borrow().devices["mobile"].managed);
    assert_eq!(saved(&store, PRODUCTION_RELAY).unwrap().0.len(), 1);
    assert_eq!(desktop.pair().await.0, "mobile-2");
    call(&desktop.network, "revoke", json!("mobile"))
        .await
        .unwrap();
    let reopened = Desktop::new(store, PRODUCTION_RELAY);
    assert!(reopened.network.subscribe().borrow().devices.is_empty());
    assert_ne!(reopened.pair().await.0, "mobile");
}

#[tokio::test]
async fn configured_server_keeps_static_phones_separate_from_local_grants() {
    let config: Config = serde_json::from_value(json!({
        "id": "server", "kind": "server", "group": "a".repeat(32), "relay": PRODUCTION_RELAY,
        "peers": [{"id": "mobile", "kind": "phone", "token": "b".repeat(64), "key": "c".repeat(64)}]
    }))
    .unwrap();
    let mut node = Network::server(Arc::new(Host::default()), config.clone()).unwrap();
    super::super::install(&mut node, config, Arc::new(Store::memory().unwrap())).unwrap();
    let action = |name: &str, payload| Action {
        plugin: "devices".into(),
        action: name.to_owned(),
        payload,
    };
    assert!(!node.subscribe().borrow().devices["mobile"].managed);
    assert_eq!(
        node.dispatch("server", action("revoke", json!("mobile")))
            .await,
        Err(ActionError::InvalidPayload)
    );
    let response = node
        .dispatch("server", action("pair", Value::Null))
        .await
        .unwrap();
    assert_eq!(response["id"], "mobile-2");
}
