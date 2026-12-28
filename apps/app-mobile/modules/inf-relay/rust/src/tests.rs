use super::*;
use base64::prelude::{BASE64_URL_SAFE_NO_PAD, Engine as _};
use inf_codes_relay::Relay;
use inf_codes_sync::Host;
use std::time::Duration;
use tokio::{net::TcpListener, time::timeout};

fn link(relay: &str) -> String {
    let phone = json!({
        "id": "iphone", "kind": "phone", "relay": relay, "group": "a".repeat(32),
        "peers": [{"id":"mac", "kind":"server", "key":"b".repeat(64), "token":"c".repeat(64)}]
    });
    let fragment = BASE64_URL_SAFE_NO_PAD.encode(phone.to_string());
    format!("inf.codes://pair#{fragment}")
}

#[test]
fn web_requests_cannot_control_pairing() {
    assert_eq!(
        exchange(r#"{"op":"open","link":"private"}"#),
        Err(ActionError::InvalidPayload)
    );
    assert_eq!(
        control(r#"{"op":"next","session":1}"#),
        Err(ActionError::InvalidPayload)
    );
    assert_eq!(
        control(&json!({"op":"preview","link":link("ws://remote.invalid/v1/state")}).to_string()),
        Err(ActionError::InvalidPayload)
    );
    assert_eq!(
        control(&json!({"op":"preview","link":link("wss://example.org/v1/state")}).to_string()),
        Ok(json!(["mac"]))
    );
}

#[test]
fn expo_session_exchanges_real_relay_actions_and_cancels_stale_readers() {
    let listener = RUNTIME.block_on(TcpListener::bind("127.0.0.1:0")).unwrap();
    let endpoint = format!("ws://{}/v1/state", listener.local_addr().unwrap());
    let relay =
        Relay::new(&json!([{"left":"d".repeat(64),"right":"c".repeat(64)}]).to_string()).unwrap();
    let relay_task = RUNTIME.spawn(relay.serve(listener));
    check_session(
        json!({
            "id": "mac", "kind": "server", "relay": endpoint, "group": "a".repeat(32),
            "peers": [{"id":"iphone","kind":"phone","key":"b".repeat(64),"token":"d".repeat(64)}]
        }),
        &link(&endpoint),
    );
    relay_task.abort();
}

#[test]
#[ignore = "requires Bun and a live production relay"]
fn production_pair_reaches_the_native_mobile_client() {
    // Generate a disposable pair in memory. Do not load anyone's node files
    // or forward a pairing URL through argv or the test harness logs.
    let pairing = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../../../packages/relay/pairing");
    let script = r#"
        import { pairDevices } from "./pair.ts";
        const group = pairDevices(["mac"], ["iphone"]);
        process.stdout.write(JSON.stringify(group));
    "#;
    let output = std::process::Command::new("bun")
        .current_dir(pairing)
        .args(["-e", script])
        .output()
        .unwrap();
    assert!(output.status.success());
    let mut group: Value = serde_json::from_slice(&output.stdout).unwrap();
    let node = group["nodes"][0].take();
    assert_eq!(node["relay"], inf_codes_sync::PRODUCTION_RELAY);
    assert_eq!(group["rooms"], json!([]));
    check_session(node, group["links"][0]["link"].as_str().unwrap());
}

fn check_session(node: Value, invitation: &str) {
    let mut host = Host::default();
    host.publish("chats", json!("From desktop")).unwrap();
    host.register("chats", "send", |host, payload| {
        host.publish("chats", payload.clone())?;
        Ok(payload)
    })
    .unwrap();

    let desktop =
        Arc::new(Network::server(Arc::new(host), serde_json::from_value(node).unwrap()).unwrap());
    let desktop_task = RUNTIME.spawn(desktop.clone().run());

    assert_eq!(
        control(&json!({"op":"preview","link":invitation}).to_string()),
        Ok(json!(["mac"]))
    );
    let open = json!({"op":"open","link":invitation}).to_string();
    let session = control(&open).unwrap();
    assert_eq!(control(&open), Err(ActionError::Busy));
    let client = PHONE
        .lock()
        .unwrap()
        .client(session.as_u64().unwrap() as u32)
        .unwrap();
    assert_eq!(
        exchange(&json!({"op":"dispatch","target":"mac","session":session,"action":{"plugin":"browser","action":"openLocalSite","payload":null}}).to_string()),
        Err(ActionError::Forbidden)
    );
    let wait = |client: &Connection, expected: &str| {
        RUNTIME.block_on(async {
            timeout(Duration::from_secs(20), async {
                loop {
                    let view = client.read().await.unwrap();
                    assert!(view["local"].is_null());
                    assert_eq!(view["phoneId"], "iphone");
                    assert!(view.get("canPairPhone").is_none());
                    assert!(view.get("devices").is_none());
                    if view["nodes"]["mac"]["online"] == true
                        && view["nodes"]["mac"]["snapshot"]["plugins"]["chats"] == expected
                    {
                        break;
                    }
                }
            })
            .await
            .unwrap()
        })
    };
    wait(&client, "From desktop");
    // Older owners do not advertise a preview. Reject it locally so a new
    // binary packet never reaches them and ordinary chat still works.
    assert_eq!(
        exchange(
            &json!({"op":"openBrowser","session":session,"attempt":1,"target":"mac","grant":"a".repeat(32)})
                .to_string()
        ),
        Err(ActionError::Forbidden)
    );
    let mut address = json!({"op":"openLocalSite","session":session,"attempt":2,"target":"mac",
        "url":"http://localhost:3000/orders?x=1#item",
        "offer":{"ticket":format!("open:{}", "a".repeat(32)), "scope":"c".repeat(64),"revision":1,"writer":"mac"}
    });
    assert_eq!(exchange(&address.to_string()), Err(ActionError::Forbidden));
    for attempt in [3, 1] {
        assert_eq!(
            control(&json!({"op":"cancelOpen","session":session,"attempt":attempt}).to_string()),
            Ok(Value::Null)
        );
    }
    address["attempt"] = json!(3);
    assert_eq!(exchange(&address.to_string()), Err(ActionError::Offline));
    address["attempt"] = json!(4);
    assert_eq!(exchange(&address.to_string()), Err(ActionError::Forbidden));
    address["phone"] = json!("another");
    assert_eq!(
        exchange(&address.to_string()),
        Err(ActionError::InvalidPayload)
    );
    let send = json!({
        "op":"dispatch", "session": session, "target":"mac",
        "action":{"plugin":"chats","action":"send","payload":"С iPhone"}
    })
    .to_string();
    assert_eq!(exchange(&send), Ok(json!("С iPhone")));
    wait(&client, "С iPhone");
    assert_eq!(
        desktop.subscribe().borrow().nodes["mac"]
            .snapshot
            .as_ref()
            .unwrap()
            .plugins["chats"],
        "С iPhone"
    );

    let close = json!({"op":"close","session":session}).to_string();
    control(&close).unwrap();
    assert_eq!(RUNTIME.block_on(client.read()), Err(ActionError::Offline));
    let new_session = control(&open).unwrap();
    assert_ne!(session, new_session);
    control(&close).unwrap();
    assert_eq!(exchange(&send), Err(ActionError::Offline));
    let next = PHONE
        .lock()
        .unwrap()
        .client(new_session.as_u64().unwrap() as u32)
        .unwrap();
    wait(&next, "С iPhone");
    control(&json!({"op":"close","session":new_session}).to_string()).unwrap();

    desktop_task.abort();
}
