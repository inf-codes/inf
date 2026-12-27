use super::*;
use crate::Server;
use inf_codes_sync::{Action, Config};

fn action(method: &str, payload: Value) -> Action {
    Action {
        plugin: "browser".into(),
        action: method.into(),
        payload,
    }
}

#[test]
fn validate_addresses_events_and_permissions_on_host() {
    let server = Server::in_memory(Config::local()).unwrap();
    let host = &server.host;
    for url in [
        "https://localhost:3000/path#ok",
        "http://127.0.0.1:8080",
        "http://[::1]/",
    ] {
        assert!(local_url(url).is_some());
    }
    for url in [
        "file:///tmp/test",
        "http://localhost.example",
        "https://localhost@evil.test/",
        "http://name:secret@localhost/",
        "http://192.168.1.1",
        "http://[::]",
        "https://localhost:0",
        "javascript:void(0)",
    ] {
        assert_eq!(
            host.dispatch(action("open", json!({"url":url}))),
            Err(ActionError::InvalidPayload)
        );
        assert_eq!(
            host.dispatch(action(
                "input",
                json!({"id":"x","event":{"type":"navigate","url":url}})
            )),
            Err(ActionError::InvalidPayload)
        );
    }
    for event in [
        json!({"type":"click","x":2,"y":0}),
        json!({"type":"text","text":"x".repeat(8193)}),
        json!({"type":"key","key":"F12"}),
        json!({"type":"evaluate","script":"x"}),
    ] {
        assert_eq!(
            host.dispatch(action("input", json!({"id":"x","event":event}))),
            Err(ActionError::InvalidPayload)
        );
    }
    host.dispatch(Action {
        plugin: "plugins".into(),
        action: "disable".into(),
        payload: json!({"id":"browser"}),
    })
    .unwrap();
    for method in ["open", "input", "close", "frame"] {
        assert_eq!(
            host.dispatch(action(method, Value::Null)),
            Err(ActionError::Unavailable)
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires installed Chrome or Chromium"]
async fn desktop_and_phone_share_a_live_local_page() {
    use axum::{Router, response::Html, routing::get};
    use base64::prelude::{BASE64_URL_SAFE_NO_PAD, Engine as _};
    use inf_codes_relay::Relay;
    use inf_codes_sync::Network;
    use tokio::{
        net::TcpListener,
        task::JoinSet,
        time::{sleep, timeout},
    };

    let mut tasks = JoinSet::new();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/", listener.local_addr().unwrap());
    const PAGE: &str = r#"<style>*{margin:0}body{height:3000px}input,button{display:block;width:300px;height:100px}</style>
    <input onkeydown="if(event.key==='Enter')location.hash=this.value">
    <button onclick="location.hash='clicked'">Click</button>
    <script>onscroll=()=>location.hash='scrolled'</script>"#;
    let app = Router::new()
        .route("/", get(|| async { Html(PAGE) }))
        .route(
            "/away",
            get(|| async { axum::response::Redirect::temporary("http://example.invalid/") }),
        );
    tasks.spawn(async move { axum::serve(listener, app).await.unwrap() });
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let relay = format!("ws://{}/v1/state", listener.local_addr().unwrap());
    let router =
        Relay::new(&json!([{"left":"1".repeat(64),"right":"2".repeat(64)}]).to_string()).unwrap();
    tasks.spawn(async move { router.serve(listener).await.unwrap() });
    let config = |id: &str, kind: &str, other: &str, peer: &str, token: &str| {
        json!({
            "id":id,"kind":kind,"group":"a".repeat(32),"relay":relay,
            "peers":[{"id":other,"kind":peer,"token":token.repeat(64),"key":"b".repeat(64)}]
        })
    };
    let server = Server::in_memory(
        serde_json::from_value(config("mac", "server", "phone", "phone", "1")).unwrap(),
    )
    .unwrap();
    let link =
        BASE64_URL_SAFE_NO_PAD.encode(config("phone", "phone", "mac", "server", "2").to_string());
    let phone = Arc::new(
        Network::mobile(&Url::parse(&format!("inf.codes://pair#{link}")).unwrap()).unwrap(),
    );
    tasks.spawn(server.network.clone().run());
    tasks.spawn(phone.clone().run());
    let host = &server.host;
    let id = host
        .dispatch(action("open", json!({"url":url,"narrow":true})))
        .unwrap()["id"]
        .clone();
    assert_eq!(
        host.dispatch(action("open", json!({"url":url}))),
        Err(ActionError::Busy)
    );
    timeout(
        Duration::from_secs(5),
        phone.subscribe().wait_for(|view| {
            view.nodes["mac"]
                .snapshot
                .as_ref()
                .is_some_and(|s| s.plugins["browser"]["id"] == id)
        }),
    )
    .await
    .unwrap()
    .unwrap();
    let wait = |suffix: &'static str| {
        let id = id.clone();
        let phone = phone.clone();
        async move {
            for _ in 0..50 {
                let frame = phone
                    .dispatch("mac", action("frame", json!({"id":id})))
                    .await
                    .unwrap();
                if frame["url"].as_str().is_some_and(|v| v.ends_with(suffix)) {
                    assert!(frame["image"].as_str().unwrap().starts_with("/9j/"));
                    return frame;
                }
                sleep(Duration::from_millis(50)).await;
            }
            panic!("page did not reach {suffix}");
        }
    };
    let frame = wait("/").await;
    assert!(frame["narrow"].as_bool().unwrap());
    assert!(
        host.dispatch(action("frame", json!({"id":id,"previous":frame["digest"]})))
            .unwrap()["image"]
            .is_null()
    );
    let input =
        |event: Value| phone.dispatch("mac", action("input", json!({"id":id,"event":event})));
    input(json!({"type":"click","x":0.2,"y":0.2}))
        .await
        .unwrap();
    wait("#clicked").await;
    input(json!({"type":"click","x":0.2,"y":0.05}))
        .await
        .unwrap();
    input(json!({"type":"text","text":"phone42"}))
        .await
        .unwrap();
    input(json!({"type":"key","key":"Enter"})).await.unwrap();
    wait("#phone42").await;
    input(json!({"type":"back"})).await.unwrap();
    wait("#clicked").await;
    input(json!({"type":"forward"})).await.unwrap();
    wait("#phone42").await;
    input(json!({"type":"scroll","x":0.5,"y":0.5,"dx":0,"dy":300}))
        .await
        .unwrap();
    wait("#scrolled").await;
    input(json!({"type":"viewport","narrow":false}))
        .await
        .unwrap();
    assert_eq!(wait("#scrolled").await["narrow"], false);
    assert_eq!(host.snapshot().plugins["browser"], json!({"id":id}));
    input(json!({"type":"navigate","url":format!("{url}away")}))
        .await
        .unwrap();
    let blocked = host.dispatch(action("frame", json!({"id":id}))).unwrap();
    assert_eq!(blocked["blocked"], true);
    host.dispatch(action("close", json!({"id":id}))).unwrap();
    assert_eq!(
        input(json!({"type":"reload"})).await,
        Err(ActionError::Unavailable)
    );
    assert!(host.snapshot().plugins["browser"]["id"].is_null());
    let next = host.dispatch(action("open", json!({"url":url}))).unwrap();
    assert_ne!(next["id"], id);
    assert_eq!(
        input(json!({"type":"reload"})).await,
        Err(ActionError::Unavailable)
    );
    host.dispatch(Action {
        plugin: "plugins".into(),
        action: "disable".into(),
        payload: json!({"id":"browser"}),
    })
    .unwrap();
    timeout(
        Duration::from_secs(5),
        host.subscribe()
            .wait_for(|state| state.plugins["browser"]["id"].is_null()),
    )
    .await
    .unwrap()
    .unwrap();
}
