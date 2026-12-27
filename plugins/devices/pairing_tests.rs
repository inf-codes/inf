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

    async fn pair(&self) -> Arc<Network> {
        let mask = call(&self.network, "pair", Value::Null).await.unwrap();
        assert!(mask.as_array().unwrap().len() >= 21);
        self.phone.lock().unwrap().take().unwrap()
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
            assert!(view.phone_slot.is_none() && view.devices.is_empty());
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
async fn desktop_pairs_persists_only_after_authentication_and_revokes_a_live_phone() {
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
    let discarded = desktop.pair().await;
    call(&desktop.network, "cancel", Value::Null).await.unwrap();
    tasks.spawn(discarded.clone().run());
    let phone = desktop.pair().await;
    assert!(saved(&store, url).unwrap().is_none());
    assert!(matches!(
        call(&desktop.network, "pair", Value::Null).await,
        Err(ActionError::Busy)
    ));
    tasks.spawn(phone.clone().run());
    online(&phone, true).await;
    assert!(saved(&store, url).unwrap().is_some());
    assert!(
        desktop.network.subscribe().borrow().devices[PHONE]
            .connected_at
            .is_some()
    );
    assert!(!discarded.subscribe().borrow().nodes["desktop"].online);
    for action in ["pair", "cancel", "revoke"] {
        assert_eq!(
            call(&phone, action, json!(PHONE)).await,
            Err(ActionError::Unavailable)
        );
    }
    // The local dialog closes when the phone is authenticated.
    call(&desktop.network, "cancel", Value::Null).await.unwrap();
    assert!(saved(&store, url).unwrap().is_some());
    run.abort();
    online(&phone, false).await;

    let reopened = Desktop::new(store.clone(), url);
    assert!(
        reopened
            .network
            .subscribe()
            .borrow()
            .devices
            .contains_key(PHONE)
    );
    tasks.spawn(reopened.network.clone().run());
    online(&phone, true).await;
    call(&reopened.network, "revoke", json!(PHONE))
        .await
        .unwrap();
    online(&phone, false).await;
    assert!(saved(&store, url).unwrap().is_none());
    assert!(reopened.network.subscribe().borrow().devices.is_empty());
    let fresh = reopened.pair().await;
    tasks.spawn(fresh.clone().run());
    online(&fresh, true).await;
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
    assert!(saved(&store, &url).unwrap().is_none());
    desktop.pair().await;
    task.abort();
}
