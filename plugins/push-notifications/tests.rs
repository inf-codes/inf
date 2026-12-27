use super::*;
use crate::Server;
use inf_codes_sync::Action;
use tokio::{task::yield_now, time::advance};

fn call(server: &Server, method: &str, payload: Value) -> Outcome {
    server.host.dispatch(action(ID, method, payload))
}

fn action(plugin: &str, method: &str, payload: Value) -> Action {
    Action {
        plugin: plugin.into(),
        action: method.into(),
        payload,
    }
}

fn server() -> Arc<Server> {
    let server = Arc::new(Server::in_memory(Config::local()).unwrap());
    publish(
        &server,
        "chats",
        json!([{"id":"chat","title":"Private chat"}]),
    );
    server
}

fn publish(server: &Server, plugin: &str, data: Value) {
    server.host.publish(plugin, data).unwrap();
}

fn events(server: &Server) -> Value {
    server.host.subscribe().borrow().plugins[ID]["events"].clone()
}

fn run(server: &Arc<Server>) -> tokio::task::JoinHandle<()> {
    let server = server.clone();
    tokio::spawn(async move {
        server.replicate().await;
    })
}

async fn step(seconds: u64) {
    for _ in 0..3 {
        yield_now().await;
    }
    advance(Duration::from_secs(seconds)).await;
    for _ in 0..3 {
        yield_now().await;
    }
}

#[tokio::test(start_paused = true)]
async fn routes_once_and_rechecks_read_and_withdrawal_before_delivery() {
    let server = server();
    let task = run(&server);
    let send = |turn| publish(&server, "providers", json!({"turns":{"chat":turn}}));
    let waiting = json!({"id":"t","status":"waiting","question":{"id":"question","questions":[{"prompt":"private"}]}});
    send(waiting.clone());
    step(1).await;
    assert_eq!(events(&server)[0]["channels"], json!([]));
    let id = events(&server)[0]["id"].clone();
    send(json!({"id":"t","status":"running"}));
    step(2).await;
    assert_eq!(events(&server), json!([]));
    send(waiting.clone());
    step(2).await;
    let question = events(&server);
    assert_eq!(question[0]["kind"], "question");
    assert_eq!(question[0]["channels"], json!(["desktop", "web", "mobile"]));
    assert!(!question.to_string().contains("private"));
    assert_eq!(call(&server, "read", json!({"id":id})).unwrap(), false);
    send(json!({"id":"t","status":"waiting","question":{"id":"question"},"thinking":"delta"}));
    step(3).await;
    assert_eq!(events(&server), question);
    call(&server, "read", json!({"id":question[0]["id"]})).unwrap();
    send(
        json!({"id":"t","status":"waiting","permissions":[{"id":"request","description":"private"}]}),
    );
    step(1).await;
    assert_eq!(events(&server)[0]["kind"], "permission");
    call(&server, "read", json!({"id":events(&server)[0]["id"]})).unwrap();
    step(2).await;
    assert_eq!(events(&server), json!([]));
    send(json!({"id":"t","status":"failed","error":"private error"}));
    step(2).await;
    assert_eq!(events(&server)[0]["kind"], "error");
    send(json!({"id":"t2","status":"cancelled"}));
    step(3).await;
    assert_eq!(events(&server), json!([]));
    publish(&server, "secrets", json!({"chat":"request"}));
    step(2).await;
    assert_eq!(events(&server)[0]["kind"], "secret");
    publish(&server, "secrets", json!({}));
    send(json!({"id":"t3","status":"completed"}));
    step(2).await;
    assert_eq!(events(&server)[0]["kind"], "finished");
    for archived in [true, false] {
        publish(&server, "chats", json!([{"id":"chat","archived":archived}]));
        step(3).await;
        assert_eq!(events(&server), json!([]));
    }
    task.abort();
}

#[tokio::test(start_paused = true)]
async fn fast_completion_after_approval_differs_from_closing_an_old_card() {
    let server = server();
    let task = run(&server);
    let turn = |row| publish(&server, "providers", json!({"turns": {"chat": row}}));
    turn(json!({"id": "a", "status": "waiting", "permissions": [{"id": "p"}]}));
    step(1).await;
    turn(json!({"id": "a", "status": "completed"}));
    step(2).await;
    let finished = events(&server);
    assert_eq!(finished[0]["kind"], "finished");
    assert_eq!(finished[0]["channels"], json!(["desktop", "web", "mobile"]));
    let question = json!({"id": "q"});
    turn(json!({"id": "b", "status": "waiting", "question": question}));
    step(1).await;
    let pending = events(&server)[0]["id"].clone();
    turn(json!({"id": "b", "status": "completed", "question": question}));
    step(1).await;
    assert_eq!(events(&server)[0]["id"], pending);
    assert_eq!(events(&server)[0]["kind"], "question");
    assert_eq!(
        events(&server)[0]["channels"],
        json!(["desktop", "web", "mobile"])
    );
    turn(json!({"id": "b", "status": "completed"}));
    step(2).await;
    assert_eq!(events(&server), json!([]));
    task.abort();
}

#[tokio::test(start_paused = true)]
async fn active_channel_gets_five_seconds_to_ack_and_other_channels_wait_only_for_unread_events() {
    let server = server();
    let task = run(&server);
    call(&server, "configure", json!({"activeDeviceFirst":true})).unwrap();
    let finish = |turn| {
        publish(
            &server,
            "providers",
            json!({"turns":{"chat":{"id":turn,"status":"completed"}}}),
        )
    };
    call(&server, "touch", json!({"channel":"desktop"})).unwrap();
    finish("first");
    step(2).await;
    assert_eq!(events(&server)[0]["channels"], json!(["desktop"]));
    step(5).await;
    assert_eq!(
        events(&server)[0]["channels"],
        json!(["desktop", "web", "mobile"])
    );
    finish("second");
    step(2).await;
    call(&server, "ack", json!({"id":events(&server)[0]["id"]})).unwrap();
    step(89).await;
    assert_eq!(events(&server)[0]["channels"], json!(["desktop"]));
    call(&server, "configure", json!({"webEnabled":false})).unwrap();
    step(1).await;
    assert_eq!(events(&server)[0]["channels"], json!(["desktop", "mobile"]));
    finish("third");
    step(2).await;
    let id = events(&server)[0]["id"].clone();
    call(&server, "ack", json!({"id":id})).unwrap();
    call(&server, "read", json!({"id":id})).unwrap();
    step(95).await;
    assert_eq!(events(&server), json!([]));
    assert_eq!(
        call(&server, "status", Value::Null).unwrap()["activeChannels"],
        json!([])
    );
    task.abort();
}

#[tokio::test(start_paused = true)]
async fn disabling_cancels_pending_work_and_does_not_replay_on_enable() {
    let server = server();
    let task = run(&server);
    publish(
        &server,
        "providers",
        json!({"turns":{"chat":{"id":"a","status":"completed"}}}),
    );
    step(1).await;
    assert_eq!(events(&server)[0]["kind"], "finished");
    server
        .host
        .dispatch(action("plugins", "disable", json!({"id":ID})))
        .unwrap();
    step(3).await;
    assert_eq!(events(&server), json!([]));
    for method in [
        "status",
        "configure",
        "chat",
        "read",
        "touch",
        "ack",
        "send",
        "test",
        "subscribe",
        "unsubscribe",
        "subscription",
        "list",
        "add",
        "remove",
    ] {
        assert_eq!(
            server
                .network
                .dispatch("desktop", action(ID, method, Value::Null))
                .await,
            Err(ActionError::Unavailable),
            "{method}"
        );
    }
    publish(
        &server,
        "providers",
        json!({"turns":{"chat":{"id":"b","status":"failed"}}}),
    );
    server
        .host
        .dispatch(action("plugins", "enable", json!({"id":ID})))
        .unwrap();
    step(100).await;
    assert_eq!(events(&server), json!([]));
    task.abort();
}

#[test]
fn settings_and_ancestry_are_resolved_by_the_owner_and_manual_sends_are_bounded() {
    let server = server();
    publish(&server, "chats", json!([{"id":"a"},{"id":"b"},{"id":"c"}]));
    server
        .notifications
        .store
        .with_connection(|db| {
            db.execute_batch(
                "INSERT INTO provider_forks VALUES
            ('b','a','turn1','B','{\"id\":\"b\"}'),
            ('c','b','turn2','C','{\"id\":\"c\"}')",
            )
        })
        .unwrap();
    let setting = |payload| call(&server, "chat", payload).unwrap();
    assert_eq!(setting(json!({"chatId":"a"}))["effective"], "all");
    assert_eq!(setting(json!({"chatId":"c"}))["effective"], "input-only");
    setting(json!({"chatId":"a","level":"muted"}));
    let child = setting(json!({"chatId":"c","level":"all"}));
    assert_eq!(child["effective"], "muted");
    assert_eq!(child["limitedBy"], "a");
    setting(json!({"chatId":"a","level":"inherit"}));
    assert_eq!(setting(json!({"chatId":"c"}))["effective"], "all");
    setting(json!({"chatId":"c","level":"muted"}));
    for input in [
        json!({"desktopEnabled":"false"}),
        json!({"defaultLevel":"inherit"}),
        json!({"expoPushUrl":"https://invalid.invalid/send"}),
        json!({}),
        json!([]),
    ] {
        assert_eq!(
            call(&server, "configure", input),
            Err(ActionError::InvalidPayload)
        );
    }
    call(&server, "configure", json!({"webEnabled":false})).unwrap();
    assert_eq!(
        call(&server, "test", json!({"channel":"web"})),
        Err(ActionError::Forbidden)
    );
    assert_eq!(
        call(&server, "send", json!({"title":"  "})),
        Err(ActionError::InvalidPayload)
    );
    assert_eq!(
        call(&server, "send", json!({"title":"Test","chatId":"absent"})),
        Err(ActionError::Unavailable)
    );
    let result = call(
        &server,
        "send",
        json!({"title":"🦀".repeat(90),"body":"ю".repeat(200),"chatId":"c"}),
    )
    .unwrap();
    assert_eq!(result["channels"], json!(["desktop"]));
    let row = &events(&server)[0];
    assert_eq!(row["title"], "🦀".repeat(80));
    assert_eq!(row["body"], "ю".repeat(180));
    assert_eq!(
        call(&server, "subscribe", json!({})),
        Err(ActionError::Forbidden)
    );
    assert_eq!(
        call(&server, "touch", json!({"channel":"mobile"})),
        Err(ActionError::Forbidden)
    );
}

#[tokio::test]
async fn revoking_an_unnamed_phone_forgets_only_its_push_address_and_receipts() {
    let store = Store::memory().unwrap();
    subscriptions::init(&store).unwrap();
    let [token, _] = inf_codes_sync::public_tokens(&[1; 32], &[2; 32]);
    store
        .with_connection(|db| {
            db.execute_batch(
                "CREATE TABLE device_phone (slot INTEGER PRIMARY KEY, token TEXT, noise_key TEXT);
             INSERT INTO push_devices VALUES
                ('first', 'mobile', 'paired', 'ios', 'mobile', 'ru', 0, 1),
                ('second', NULL, 'other', 'android', 'Other', 'ru', 0, 1);
             INSERT INTO push_receipts VALUES ('ticket', 'first', 1, 0);
             INSERT INTO push_banners VALUES ('notice', 'first', 1, 0);",
            )?;
            db.execute(
                "INSERT INTO device_phone VALUES (1, ?1, ?2)",
                [token, "a".repeat(64)],
            )
        })
        .unwrap();
    let server = Server::new(Config::local(), store, crate::Engine::empty(), None, |_| {
        Ok(())
    })
    .unwrap();
    let store = &server.notifications.store;
    assert_eq!(subscriptions::recipients(store, None).unwrap().len(), 2);
    server
        .network
        .dispatch("desktop", action("devices", "revoke", json!("mobile")))
        .await
        .unwrap();
    let left = subscriptions::recipients(store, None).unwrap();
    assert_eq!(left.len(), 1);
    assert_eq!(left[0].id, "second");
    let pending = store
        .with_connection(|db| {
            db.query_row(
                "SELECT (SELECT count(*) FROM push_receipts) + (SELECT count(*) FROM push_banners)",
                [],
                |row| row.get::<_, i64>(0),
            )
        })
        .unwrap();
    assert_eq!(pending, 0);
}

#[tokio::test]
async fn expo_tickets_and_delayed_receipts_only_invalidate_the_matching_token_generation() {
    use axum::{Json, Router, routing::post};
    use tokio::net::TcpListener;
    let server = server();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/send", listener.local_addr().unwrap());
    let mut gateway = expo::Gateway::new().unwrap();
    gateway.mock(url.parse().unwrap());
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let api = Router::new()
        .route(
            "/send",
            post(move |Json(payload): Json<Value>| async move {
                tx.send(payload).unwrap();
                Json(json!({"data":[
                    {"status":"ok","id":"first"},
                    {"status":"ok","id":"second"},
                    {"status":"error","details":{"error":"DeviceNotRegistered"}}
                ]}))
            }),
        )
        .route(
            "/getReceipts",
            post(|Json(payload): Json<Value>| async move {
                assert_eq!(payload["ids"].as_array().unwrap().len(), 2);
                Json(json!({"data":{
                    "first":{"status":"error","details":{"error":"DeviceNotRegistered"}},
                    "second":{"status":"error","details":{"error":"DeviceNotRegistered"}}
                }}))
            }),
        );
    let mock = tokio::spawn(async move { axum::serve(listener, api).await.unwrap() });
    let store = &server.notifications.store;
    for label in ["a", "b", "c"] {
        let input = json!({"token":format!("ExpoPushToken[synthetic-{label}]"),"label":label,"platform":"ios","locale":"ru"});
        let mut previous = None;
        for _ in 0..2 {
            let item = server
                .network
                .dispatch("desktop", action(ID, "add", input.clone()))
                .await
                .unwrap();
            if let Some(old) = previous {
                assert_eq!(item, old);
            }
            previous = Some(item);
        }
    }
    let list = server
        .network
        .dispatch("desktop", action(ID, "list", Value::Null))
        .await
        .unwrap();
    assert_eq!(list.as_array().unwrap().len(), 3);
    assert!(!list.to_string().contains("ExpoPushToken"));
    let event = Notice::new(Kind::Permission, Some("chat".into())).unwrap();
    assert_eq!(
        gateway
            .send(store, "desktop", &event, None, false, || true)
            .await,
        2
    );
    let messages = rx.recv().await.unwrap();
    assert_eq!(messages[0]["data"]["nodeId"], "desktop");
    assert_eq!(messages[0]["data"]["chatId"], "chat");
    assert_eq!(messages[0]["body"], "Агент запрашивает разрешение");
    assert!(!messages.to_string().contains("Private chat"));
    assert_eq!(subscriptions::recipients(store, None).unwrap().len(), 2);
    let first = messages[0]["data"]["subscriptionId"].as_str().unwrap();
    store
        .with_connection(|db| {
            db.execute(
                "UPDATE push_devices SET token='rotated', generation=generation+1 WHERE id=?1",
                [first],
            )
        })
        .unwrap();
    let banners = subscriptions::take_banners(store, &event.id).unwrap();
    assert_eq!(banners.len(), 1);
    assert_ne!(banners[0].id, first);
    assert!(
        subscriptions::take_banners(store, &event.id)
            .unwrap()
            .is_empty()
    );
    gateway
        .receipts(store, &server.host, now() + 60_000)
        .await
        .unwrap();
    assert_eq!(subscriptions::recipients(store, None).unwrap().len(), 2);
    // A replacement worker reads persisted tickets, not the sender's memory.
    let mut restarted = expo::Gateway::new().unwrap();
    restarted.mock(url.parse().unwrap());
    restarted
        .receipts(store, &server.host, now() + 1_000_000)
        .await
        .unwrap();
    let left = subscriptions::recipients(store, None).unwrap();
    assert_eq!(left.len(), 1);
    assert_eq!(left[0].token, "rotated");
    mock.abort();
}

#[tokio::test]
async fn burst_waits_for_a_slot_and_rechecks_reads_before_sending() {
    use axum::{Json, Router, routing::post};
    use tokio::{net::TcpListener, sync::Semaphore};
    let server = server();
    let store = &server.notifications.store;
    server
        .network
        .dispatch(
            "desktop",
            action(
                ID,
                "add",
                json!({
                    "token": "ExpoPushToken[test-device]", "label": "test", "platform": "android"
                }),
            ),
        )
        .await
        .unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mut gateway = expo::Gateway::new().unwrap();
    gateway.mock(
        format!("http://{}/send", listener.local_addr().unwrap())
            .parse()
            .unwrap(),
    );
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let permits = Arc::new(Semaphore::new(0));
    let gate = permits.clone();
    let api = Router::new().route(
        "/send",
        post(move |Json(payload): Json<Value>| async move {
            let data = &payload[0]["data"];
            tx.send(data.clone()).unwrap();
            gate.acquire().await.unwrap().forget();
            Json(json!({"data": [{"status": "ok", "id": data["id"]}]}))
        }),
    );
    let mock = tokio::spawn(async move { axum::serve(listener, api).await.unwrap() });

    let sending = (0..4).map(|_| {
        let event = Notice::new(Kind::Finished, Some("chat".into())).unwrap();
        let gateway = &gateway;
        async move {
            gateway
                .send(store, "desktop", &event, None, false, || true)
                .await
        }
    });
    let burst = futures_util::future::join_all(sending);
    let check = async {
        for _ in 0..4 {
            rx.recv().await.unwrap();
        }
        let unread = Notice::new(Kind::Question, Some("chat".into())).unwrap();
        let read = Notice::new(Kind::Error, Some("chat".into())).unwrap();
        let current = std::cell::Cell::new(true);
        let fifth = gateway.send(store, "desktop", &unread, None, false, || true);
        let stale = gateway.send(store, "desktop", &read, None, false, || current.get());
        tokio::pin!(fifth, stale);
        assert!(futures_util::poll!(&mut fifth).is_pending());
        assert!(futures_util::poll!(&mut stale).is_pending());
        current.set(false);
        permits.add_permits(6);
        assert_eq!(tokio::join!(fifth, stale), (1, 0));
        assert_eq!(rx.recv().await.unwrap()["id"], unread.id);
        assert!(rx.try_recv().is_err());
        assert_eq!(
            gateway
                .send(store, "desktop", &unread, None, true, || true)
                .await,
            1
        );
        let clear = rx.recv().await.unwrap();
        assert_eq!(clear["id"], unread.id);
        assert_eq!(clear["type"], "inf.codes.dismiss");
        assert_eq!(
            gateway
                .send(store, "desktop", &unread, None, true, || true)
                .await,
            0
        );
    };
    let (counts, ()) =
        tokio::time::timeout(Duration::from_secs(5), async { tokio::join!(burst, check) })
            .await
            .unwrap();
    assert_eq!(counts, [1; 4]);
    mock.abort();
}
