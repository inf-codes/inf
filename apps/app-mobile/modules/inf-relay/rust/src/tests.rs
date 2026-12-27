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
    let mut host = Host::default();
    host.publish("chats", json!("From desktop")).unwrap();
    host.register("chats", "send", |host, payload| {
        host.publish("chats", payload.clone())?;
        Ok(payload)
    })
    .unwrap();

    let desktop = Arc::new(Network::server(
        Arc::new(host),
        serde_json::from_value(json!({
            "id": "mac", "kind": "server", "relay": endpoint, "group": "a".repeat(32),
            "peers": [{"id":"iphone","kind":"phone","key":"b".repeat(64),"token":"d".repeat(64)}]
        })).unwrap(),
    ).unwrap());
    let desktop_task = RUNTIME.spawn(desktop.clone().run());

    let open = json!({"op":"open","link":link(&endpoint)}).to_string();
    let session = control(&open).unwrap();
    assert_eq!(control(&open), Err(ActionError::Busy));
    let client = PHONE
        .lock()
        .unwrap()
        .client(session.as_u64().unwrap() as u32)
        .unwrap();
    let wait = |expected: &str| {
        RUNTIME.block_on(async {
            timeout(Duration::from_secs(8), async {
                loop {
                    let view = client.read().await.unwrap();
                    assert!(view["local"].is_null());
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
    wait("From desktop");
    let send = json!({
        "op":"dispatch", "session": session, "target":"mac",
        "action":{"plugin":"chats","action":"send","payload":"С iPhone"}
    })
    .to_string();
    assert_eq!(exchange(&send), Ok(json!("С iPhone")));
    wait("С iPhone");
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
    assert_ne!(
        exchange(&json!({"op":"next","session":new_session}).to_string()),
        Err(ActionError::Offline)
    );
    control(&json!({"op":"close","session":new_session}).to_string()).unwrap();

    desktop_task.abort();
    relay_task.abort();
}
