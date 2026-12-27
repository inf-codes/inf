use inf_codes_relay::Relay;
use inf_codes_sync::{Action, ActionError, Endpoint, Host, Remote, Snapshot};
use serde_json::{Value, json};
use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
        mpsc,
    },
    time::Duration,
};
use tokio::{net::TcpListener, sync::watch, task::JoinSet, time::timeout};
use tokio_tungstenite::{
    connect_async,
    tungstenite::{Error, client::IntoClientRequest, http::StatusCode},
};

fn endpoint(url: &str, role: char, key: char) -> Endpoint {
    Endpoint::new(
        url,
        &role.to_string().repeat(64),
        &key.to_string().repeat(64),
    )
    .unwrap()
}

fn pairs() -> Value {
    json!([
        { "left": "a".repeat(64), "right": "b".repeat(64) },
        { "left": "c".repeat(64), "right": "d".repeat(64) }
    ])
}

async fn relay(tasks: &mut JoinSet<()>) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("ws://{}/v1/state", listener.local_addr().unwrap());
    let relay = Relay::new(&pairs().to_string()).unwrap();
    tasks.spawn(async move { relay.serve(listener).await.unwrap() });
    url
}

fn desktop(name: &str) -> Arc<Host> {
    let mut server = Host::default();
    server.publish("project", json!({ "name": name })).unwrap();
    server
        .register("project", "rename", |desktop, payload| {
            let name = payload.as_str().ok_or(ActionError::InvalidPayload)?;
            desktop.publish("project", json!({ "name": name }))?;
            Ok(json!({ "renamed": true }))
        })
        .unwrap();
    Arc::new(server)
}

fn rename(name: &str) -> Action {
    Action {
        plugin: "project".into(),
        action: "rename".into(),
        payload: json!(name),
    }
}

async fn wait_for(rx: &mut watch::Receiver<Option<Snapshot>>, expected: Option<&str>) {
    timeout(
        Duration::from_secs(5),
        rx.wait_for(|state| match (state, expected) {
            (None, None) => true,
            (Some(state), Some(name)) => state.plugins["project"]["name"] == name,
            _ => false,
        }),
    )
    .await
    .expect("state did not converge")
    .unwrap();
}

#[test]
fn malformed_or_reused_credentials_cannot_open_rooms() {
    assert!(Relay::new("[]").is_err());
    assert!(Relay::new(r#"[{"left":"weak","right":"weak"}]"#).is_err());
    let mut duplicate = pairs();
    duplicate[1]["right"] = duplicate[0]["left"].clone();
    assert!(Relay::new(&duplicate.to_string()).is_err());
}

#[tokio::test]
async fn upgrade_requires_the_correct_endpoint_and_a_free_authorized_slot() {
    let mut tasks = JoinSet::new();
    let url = relay(&mut tasks).await;
    let mut request = url.as_str().into_client_request().unwrap();
    let denied = async |request, status| {
        let Err(Error::Http(response)) = connect_async(request).await else {
            panic!("expected HTTP rejection");
        };
        assert_eq!(response.status(), status);
    };

    denied(request.clone(), StatusCode::UNAUTHORIZED).await;
    request.headers_mut().insert(
        "authorization",
        format!("Bearer {}", "f".repeat(64)).parse().unwrap(),
    );
    denied(request.clone(), StatusCode::UNAUTHORIZED).await;
    request.headers_mut().insert(
        "authorization",
        format!("Bearer {}", "a".repeat(64)).parse().unwrap(),
    );
    let mut with_query = request.clone();
    *with_query.uri_mut() = format!("{url}?unsafe=token").parse().unwrap();
    denied(with_query, StatusCode::NOT_FOUND).await;
    let (mut original, _) = connect_async(request.clone()).await.unwrap();
    denied(request, StatusCode::CONFLICT).await;
    original.close(None).await.unwrap();
}

#[tokio::test]
async fn desktop_and_phone_exchange_full_snapshots_and_authorized_actions() {
    let mut tasks = JoinSet::new();
    let url = relay(&mut tasks).await;
    let desktop = desktop("One");
    let phone = Arc::new(Remote::default());
    let mut state = phone.subscribe();
    assert_eq!(
        phone.dispatch(rename("Lost")).await,
        Err(ActionError::Offline)
    );
    tasks.spawn(desktop.clone().run(endpoint(&url, 'a', '1')));
    tasks.spawn(phone.clone().run(endpoint(&url, 'b', '1')));
    wait_for(&mut state, Some("One")).await;

    let large = "й".repeat(95_000);
    desktop.publish("chat", json!({ "body": large })).unwrap();
    let result = phone.dispatch(rename("Two")).await;
    assert_eq!(result, Ok(json!({ "renamed": true })));
    wait_for(&mut state, Some("Two")).await;
    assert_eq!(
        state.borrow().as_ref().unwrap().plugins["chat"]["body"],
        large
    );
    assert_eq!(desktop.snapshot(), state.borrow().clone().unwrap());

    let mut forbidden = rename("Third");
    forbidden.action = "unknown".into();
    assert_eq!(
        phone.dispatch(forbidden).await,
        Err(ActionError::Unavailable)
    );
    let mut invalid = rename("Third");
    invalid.payload = json!(false);
    assert_eq!(
        phone.dispatch(invalid).await,
        Err(ActionError::InvalidPayload)
    );
    assert_eq!(desktop.snapshot().plugins["project"]["name"], "Two");
}

#[tokio::test]
async fn slow_queries_do_not_block_mutations_snapshots_or_cross_connection_boundaries() {
    let mut tasks = JoinSet::new();
    let url = relay(&mut tasks).await;
    let mut server = (*desktop("Initial")).clone();
    let (started, mut ready) = tokio::sync::mpsc::channel(4);
    let gate = Arc::new((Mutex::new(false), std::sync::Condvar::new()));
    let release = gate.clone();
    server
        .register_query("project", "inspect", move |_, value| {
            started.blocking_send(()).unwrap();
            let (released, _) = gate
                .1
                .wait_timeout_while(gate.0.lock().unwrap(), Duration::from_secs(8), |done| {
                    !*done
                })
                .unwrap();
            if !*released {
                return Err(ActionError::Failed);
            }
            Ok(value)
        })
        .unwrap();
    let owner = tasks.spawn(Arc::new(server).run(endpoint(&url, 'a', '1')));
    let phone = Arc::new(Remote::default());
    let mut state = phone.subscribe();
    tasks.spawn(phone.clone().run(endpoint(&url, 'b', '1')));
    wait_for(&mut state, Some("Initial")).await;
    let inspect = |index| Action {
        action: "inspect".into(),
        payload: json!(index),
        ..rename("")
    };
    let mut pending = JoinSet::new();
    for index in 0..4 {
        let phone = phone.clone();
        pending.spawn(async move { phone.dispatch(inspect(index)).await });
    }
    for _ in 0..4 {
        timeout(Duration::from_secs(3), ready.recv())
            .await
            .unwrap()
            .unwrap();
    }
    assert_eq!(phone.dispatch(inspect(5)).await, Err(ActionError::Busy));
    assert_eq!(
        phone.dispatch(rename("Live")).await,
        Ok(json!({"renamed":true}))
    );
    wait_for(&mut state, Some("Live")).await;
    owner.abort();
    wait_for(&mut state, None).await;
    while let Some(outcome) = pending.join_next().await {
        assert_eq!(outcome.unwrap(), Err(ActionError::OutcomeUnknown));
    }
    tasks.spawn(desktop("Replaced").run(endpoint(&url, 'a', '1')));
    wait_for(&mut state, Some("Replaced")).await;
    *release.0.lock().unwrap() = true;
    release.1.notify_all();
    assert_eq!(
        phone.dispatch(rename("New")).await,
        Ok(json!({"renamed":true}))
    );
    wait_for(&mut state, Some("New")).await;
}

#[tokio::test]
async fn stopping_the_relay_closes_established_sessions() {
    let mut listeners = JoinSet::new();
    let url = relay(&mut listeners).await;
    let mut clients = JoinSet::new();
    let phone = Arc::new(Remote::default());
    let mut state = phone.subscribe();
    clients.spawn(desktop("Online").run(endpoint(&url, 'a', '1')));
    clients.spawn(phone.clone().run(endpoint(&url, 'b', '1')));
    wait_for(&mut state, Some("Online")).await;

    listeners.shutdown().await;
    wait_for(&mut state, None).await;
    assert_eq!(
        phone.dispatch(rename("Offline")).await,
        Err(ActionError::Offline)
    );
}

#[tokio::test]
async fn concurrent_calls_receive_their_own_results_and_oversized_actions_stay_local() {
    let mut tasks = JoinSet::new();
    let url = relay(&mut tasks).await;
    let mut server = Host::default();
    server
        .publish("project", json!({ "name": "Ready" }))
        .unwrap();
    server
        .register("project", "echo", |_, value| Ok(value))
        .unwrap();
    tasks.spawn(Arc::new(server).run(endpoint(&url, 'a', '1')));
    let phone = Arc::new(Remote::default());
    let mut state = phone.subscribe();
    tasks.spawn(phone.clone().run(endpoint(&url, 'b', '1')));
    wait_for(&mut state, Some("Ready")).await;
    let echo = |payload| Action {
        action: "echo".into(),
        payload,
        ..rename("")
    };
    assert_eq!(
        phone
            .dispatch(echo(json!("x".repeat(inf_codes_protocol::MAX_MESSAGE))))
            .await,
        Err(ActionError::InvalidPayload)
    );
    let (a, b, c) = tokio::join!(
        phone.dispatch(echo(json!("A"))),
        phone.dispatch(echo(json!(2))),
        phone.dispatch(echo(json!([3])))
    );
    assert_eq!(a, Ok(json!("A")));
    assert_eq!(b, Ok(json!(2)));
    assert_eq!(c, Ok(json!([3])));
}

#[tokio::test]
async fn connections_are_isolated_and_reconnect_starts_from_the_new_desktop() {
    let mut tasks = JoinSet::new();
    let url = relay(&mut tasks).await;
    let phone_a = Arc::new(Remote::default());
    let phone_b = Arc::new(Remote::default());
    let mut a = phone_a.subscribe();
    let mut b = phone_b.subscribe();
    tasks.spawn(phone_a.clone().run(endpoint(&url, 'b', '1')));
    tasks.spawn(phone_b.clone().run(endpoint(&url, 'd', '2')));
    let old = tasks.spawn(desktop("A").run(endpoint(&url, 'a', '1')));
    tasks.spawn(desktop("B").run(endpoint(&url, 'c', '2')));
    wait_for(&mut a, Some("A")).await;
    wait_for(&mut b, Some("B")).await;

    phone_a.dispatch(rename("Changed")).await.unwrap();
    wait_for(&mut a, Some("Changed")).await;
    assert_eq!(b.borrow().as_ref().unwrap().plugins["project"]["name"], "B");
    old.abort();
    wait_for(&mut a, None).await;
    assert_eq!(
        phone_a.dispatch(rename("Stale")).await,
        Err(ActionError::Offline)
    );
    tasks.spawn(desktop("New").run(endpoint(&url, 'a', '1')));
    wait_for(&mut a, Some("New")).await;
    assert_eq!(b.borrow().as_ref().unwrap().plugins["project"]["name"], "B");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_disconnected_phone_does_not_repeat_an_action_with_an_unknown_outcome() {
    let mut tasks = JoinSet::new();
    let url = relay(&mut tasks).await;
    let mut desktop = Host::default();
    desktop
        .publish("project", json!({ "name": "Before" }))
        .unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let counter = calls.clone();
    let (started, mut running) = tokio::sync::mpsc::channel(1);
    let (release, wait) = mpsc::channel();
    let wait = Mutex::new(wait);
    desktop
        .register("project", "rename", move |desktop, name| {
            if counter.fetch_add(1, Ordering::SeqCst) == 0 {
                started.try_send(()).unwrap();
                wait.lock()
                    .unwrap()
                    .recv_timeout(Duration::from_secs(5))
                    .unwrap();
            }
            desktop.publish("project", json!({ "name": name }))?;
            Ok(Value::Null)
        })
        .unwrap();
    tasks.spawn(Arc::new(desktop).run(endpoint(&url, 'a', '1')));
    let phone = Arc::new(Remote::default());
    let mut state = phone.subscribe();
    let connection = tasks.spawn(phone.clone().run(endpoint(&url, 'b', '1')));
    wait_for(&mut state, Some("Before")).await;

    let client = phone.clone();
    let reply = tokio::spawn(async move { client.dispatch(rename("After")).await });
    timeout(Duration::from_secs(5), running.recv())
        .await
        .unwrap()
        .unwrap();
    connection.abort();
    wait_for(&mut state, None).await;
    release.send(()).unwrap();
    assert_eq!(reply.await.unwrap(), Err(ActionError::OutcomeUnknown));

    tasks.spawn(phone.clone().run(endpoint(&url, 'b', '1')));
    wait_for(&mut state, Some("After")).await;
    phone.dispatch(rename("Next")).await.unwrap();
    wait_for(&mut state, Some("Next")).await;
    assert_eq!(calls.load(Ordering::SeqCst), 2);
}
