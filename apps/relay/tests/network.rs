use base64::prelude::{BASE64_URL_SAFE_NO_PAD, Engine as _};
use inf_codes_relay::Relay;
use inf_codes_sync::{Action, ActionError, Host, Network, View};
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
use tokio::{net::TcpListener, sync::watch, task::JoinSet, time::timeout};
use url::Url;

const DEVICES: [&str; 5] = ["mac", "server", "laptop", "iphone", "pixel"];

async fn setup(tasks: &mut JoinSet<()>) -> [Value; 5] {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("ws://{}/v1/state", listener.local_addr().unwrap());
    let kind = |id: &str| {
        if matches!(id, "iphone" | "pixel") {
            "phone"
        } else {
            "server"
        }
    };
    let mut configs = DEVICES.map(
        |id| json!({"id": id, "kind":kind(id), "group": "a".repeat(32), "peers": [], "relay": url}),
    );
    let mut rooms = Vec::new();
    for (i, a) in DEVICES[..3].iter().enumerate() {
        for (j, b) in DEVICES.iter().enumerate().skip(i + 1) {
            let left = format!("{:064x}", rooms.len() * 3);
            let right = format!("{:064x}", rooms.len() * 3 + 1);
            let key = format!("{:064x}", rooms.len() * 3 + 2);
            configs[i]["peers"]
                .as_array_mut()
                .unwrap()
                .push(json!({"id": b, "kind":kind(b), "key": key, "token": left}));
            configs[j]["peers"]
                .as_array_mut()
                .unwrap()
                .push(json!({"id": a, "kind":kind(a), "key": key, "token": right}));
            rooms.push(json!({"left": left, "right": right}));
        }
    }
    let relay = Relay::new(&json!(rooms).to_string()).unwrap();
    tasks.spawn(async move { relay.serve(listener).await.unwrap() });
    configs
}

fn server(config: &Value, title: &str) -> Arc<Network> {
    let mut host = Host::default();
    host.publish("chats", json!([{"id": "same", "title": title}]))
        .unwrap();
    host.register("chats", "rename", |host, title| {
        host.publish("chats", json!([{"id": "same", "title": title}]))?;
        Ok(title)
    })
    .unwrap();
    Arc::new(
        Network::server(
            Arc::new(host),
            serde_json::from_value(config.clone()).unwrap(),
        )
        .unwrap(),
    )
}

fn pairing_link(config: &Value) -> Url {
    let fragment = BASE64_URL_SAFE_NO_PAD.encode(config.to_string());
    Url::parse(&format!("inf.codes://pair#{fragment}")).unwrap()
}

fn rename(title: &str) -> Action {
    Action {
        plugin: "chats".into(),
        action: "rename".into(),
        payload: json!(title),
    }
}

async fn expect_node(rx: &mut watch::Receiver<View>, id: &str, title: &str, online: bool) {
    timeout(
        Duration::from_secs(8),
        rx.wait_for(|view| {
            view.nodes.get(id).is_some_and(|node| {
                node.online == online
                    && node.snapshot.as_ref().is_some_and(|snapshot| {
                        snapshot
                            .plugins
                            .get("chats")
                            .is_some_and(|chats| chats[0]["title"] == title)
                    })
            })
        }),
    )
    .await
    .unwrap_or_else(|_| panic!("missing expected {id} snapshot"))
    .unwrap();
}

#[tokio::test]
async fn every_device_sees_all_three_servers_and_actions_stay_on_their_target() {
    let mut tasks = JoinSet::new();
    let [a, b, c, d, _] = setup(&mut tasks).await;
    let mac = server(&a, "M");
    let server_node = server(&b, "S");
    let laptop = server(&c, "L");
    let phone = Arc::new(Network::mobile(&pairing_link(&d)).unwrap());
    tasks.spawn(mac.clone().run());
    tasks.spawn(server_node.clone().run());
    let old_laptop = tasks.spawn(laptop.clone().run());
    tasks.spawn(phone.clone().run());
    let devices = [&mac, &server_node, &laptop, &phone];
    let mut views = devices.map(|device| device.subscribe());
    for rx in &mut views {
        for (id, title) in [("mac", "M"), ("server", "S"), ("laptop", "L")] {
            expect_node(rx, id, title, true).await;
        }
        assert_eq!(rx.borrow().nodes.len(), 3);
    }
    assert_eq!(views[0].borrow().local.as_deref(), Some("mac"));
    assert_eq!(views[3].borrow().local, None);

    let (to_mac, to_server, to_laptop) = tokio::join!(
        server_node.dispatch("mac", rename("M2")),
        mac.dispatch("server", rename("S2")),
        phone.dispatch("laptop", rename("L2")),
    );
    assert_eq!(to_mac, Ok(json!("M2")));
    assert_eq!(to_server, Ok(json!("S2")));
    assert_eq!(to_laptop, Ok(json!("L2")));
    for rx in &mut views {
        for (id, title) in [("mac", "M2"), ("server", "S2"), ("laptop", "L2")] {
            expect_node(rx, id, title, true).await;
        }
    }
    assert_eq!(
        mac.dispatch("iphone", rename("no")).await,
        Err(ActionError::Unavailable)
    );
    assert_eq!(
        phone.dispatch("other", rename("no")).await,
        Err(ActionError::Unavailable)
    );

    old_laptop.abort();
    expect_node(&mut views[3], "laptop", "L2", false).await;
    assert_eq!(
        phone.dispatch("laptop", rename("stale")).await,
        Err(ActionError::Offline)
    );
    phone.dispatch("server", rename("S3")).await.unwrap();
    expect_node(&mut views[0], "server", "S3", true).await;
    tasks.spawn(server(&c, "Reconnected").run());
    expect_node(&mut views[3], "laptop", "Reconnected", true).await;
}

#[tokio::test]
async fn invalid_configs_cannot_impersonate_nodes_or_reuse_keys() {
    let mut tasks = JoinSet::new();
    let [mut mac, _, _, mut phone, _] = setup(&mut tasks).await;
    assert!(Network::mobile(&pairing_link(&mac)).is_err());
    let invalid = |config| {
        Network::server(
            Arc::new(Host::default()),
            serde_json::from_value(config).unwrap(),
        )
        .is_err()
    };
    assert!(invalid(phone.clone()));
    phone["peers"][0]["kind"] = json!("phone");
    assert!(Network::mobile(&pairing_link(&phone)).is_err());
    mac["peers"][0]["key"] = mac["peers"][1]["key"].clone();
    assert!(invalid(mac));
    for link in [
        "inf.codes://pair",
        "inf.codes://pair?secret=test",
        "inf.codes://other#123",
        "inf.codes://pair#invalid",
    ] {
        assert!(Network::mobile(&Url::parse(link).unwrap()).is_err());
    }
}

#[tokio::test]
async fn both_hosts_can_send_large_initial_snapshots_at_the_same_time() {
    let mut tasks = JoinSet::new();
    let [a, b, _, _, _] = setup(&mut tasks).await;
    let first = "a".repeat(900_000);
    let second = "b".repeat(900_000);
    let mac = server(&a, &first);
    let linux = server(&b, &second);
    let mut on_mac = mac.subscribe();
    let mut on_linux = linux.subscribe();
    tasks.spawn(mac.run());
    tasks.spawn(linux.run());
    expect_node(&mut on_mac, "server", &second, true).await;
    expect_node(&mut on_linux, "mac", &first, true).await;
}

#[tokio::test]
async fn both_servers_and_a_phone_exchange_large_calls_and_live_snapshots() {
    let mut tasks = JoinSet::new();
    let [a, b, _, iphone, _] = setup(&mut tasks).await;
    let mac = server(&a, "M");
    let linux = server(&b, "S");
    let phone = Arc::new(Network::mobile(&pairing_link(&iphone)).unwrap());
    let mut views = [&mac, &linux, &phone].map(|device| device.subscribe());
    for device in [&mac, &linux, &phone] {
        tasks.spawn(device.clone().run());
    }
    for view in &mut views {
        expect_node(view, "mac", "M", true).await;
        expect_node(view, "server", "S", true).await;
    }
    // Each rename emits a multi-frame result and a multi-frame state change.
    // First call both peers from one another, then address both from the phone.
    for (to_mac, to_linux, prefix) in [(&linux, &mac, "node"), (&phone, &phone, "phone")] {
        let first = format!("{prefix}-{}", "m".repeat(200_000));
        let second = format!("{prefix}-{}", "s".repeat(200_000));
        let (on_mac, on_linux) = timeout(Duration::from_secs(8), async {
            tokio::join!(
                to_mac.dispatch("mac", rename(&first)),
                to_linux.dispatch("server", rename(&second)),
            )
        })
        .await
        .expect("simultaneous calls blocked");
        assert!(on_mac.unwrap() == first);
        assert!(on_linux.unwrap() == second);
        for view in &mut views {
            expect_node(view, "mac", &first, true).await;
            expect_node(view, "server", &second, true).await;
        }
    }
}

async fn expect_connections(rx: &mut watch::Receiver<View>, expected: &[&str]) {
    timeout(
        Duration::from_secs(8),
        rx.wait_for(|view| {
            view.connected_devices()
                .map(|(id, _)| id)
                .eq(expected.iter().copied())
        }),
    )
    .await
    .expect("authenticated devices did not converge")
    .unwrap();
}

#[tokio::test]
async fn two_phones_share_the_same_servers_and_disconnect_independently() {
    let mut tasks = JoinSet::new();
    let [a, b, c, iphone, pixel] = setup(&mut tasks).await;
    let mac = server(&a, "Before");
    let mut connections = mac.subscribe();
    assert_eq!(connections.borrow().connected_devices().count(), 0);
    tasks.spawn(mac.run());
    for config in [b, c] {
        tasks.spawn(server(&config, "Before").run());
    }
    let phone1 = Arc::new(Network::mobile(&pairing_link(&iphone)).unwrap());
    let phone2 = Arc::new(Network::mobile(&pairing_link(&pixel)).unwrap());
    let mut first = phone1.subscribe();
    let mut second = phone2.subscribe();
    let first_session = tasks.spawn(phone1.clone().run());
    tasks.spawn(phone2.clone().run());
    for rx in [&mut first, &mut second] {
        for id in &DEVICES[..3] {
            expect_node(rx, id, "Before", true).await;
        }
        assert_eq!(rx.borrow().nodes.len(), 3);
        assert!(rx.borrow().devices.is_empty());
    }
    let all = ["iphone", "laptop", "pixel", "server"];
    expect_connections(&mut connections, &all).await;
    assert!(matches!(connections.borrow().devices["pixel"].connected_at, Some(t) if t > 0));
    let (a, b) = tokio::join!(
        phone1.dispatch("mac", rename("From iPhone")),
        phone2.dispatch("server", rename("From Pixel")),
    );
    assert_eq!(a, Ok(json!("From iPhone")));
    assert_eq!(b, Ok(json!("From Pixel")));
    expect_node(&mut first, "server", "From Pixel", true).await;
    expect_node(&mut second, "mac", "From iPhone", true).await;
    first_session.abort();
    expect_connections(&mut connections, &["laptop", "pixel", "server"]).await;
    phone2
        .dispatch("mac", rename("Still online"))
        .await
        .unwrap();
    expect_node(&mut second, "mac", "Still online", true).await;
    let reconnected = Arc::new(Network::mobile(&pairing_link(&iphone)).unwrap());
    let mut rx = reconnected.subscribe();
    tasks.spawn(reconnected.run());
    expect_node(&mut rx, "mac", "Still online", true).await;
    expect_connections(&mut connections, &all).await;
}
