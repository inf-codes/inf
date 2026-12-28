use super::*;

#[tokio::test]
async fn existing_group_picks_up_the_builtin_without_changing_other_choices() {
    let store = Arc::new(Store::memory().unwrap());
    let owner = Node::open(store.clone());
    call(&owner.host, "plugins", "disable", json!({"id":"memory"})).unwrap();
    let (chat, turn) = owner.draft(None).await;
    drop(owner);
    // Older catalog and chat headers lack the new entry and archived flag.
    store
        .with_connection(|db| {
            db.execute(
                "UPDATE state SET value=json_remove(value,'$[0].archived') WHERE plugin='chats'",
                [],
            )?;
            db.execute(
                "UPDATE state SET value=json_remove(value,'$.automations') WHERE plugin='plugins'",
                [],
            )
        })
        .unwrap();
    let owner = Node::open(store);
    assert!(plugins::enabled(&owner.host, ID).is_ok());
    assert_eq!(
        plugins::enabled(&owner.host, "memory"),
        Err(ActionError::Unavailable)
    );
    assert_eq!(owner.messages(&chat).as_array().unwrap().len(), 2);
    assert_eq!(owner.action("list", Value::Null), json!([]));
    let due = owner.create(&chat, &turn, plan("source", &["first"]));
    owner.tick(due);
    owner.wait(&chat, "status", "completed").await;
    owner.tick(due + 1);
    assert_eq!(owner.task()["recent"][0]["status"], "completed");
}

#[tokio::test]
async fn owning_service_runs_overdue_work_without_a_client_and_holds_the_node_lease() {
    let config = Config::local();
    // Optional on-disk verification uses an isolated fixture directory. CI
    // exercises the identical transactions in a private SQLite connection.
    let folder = std::env::var_os("INF_AUTOMATIONS_FIXTURE_DIR")
        .map(|path| std::path::PathBuf::from(path).join(new_id().unwrap()));
    let store = if let Some(path) = &folder {
        let db = Store::open(path, &config).unwrap();
        assert!(Store::open(path, &config).is_err());
        db
    } else {
        Store::memory().unwrap()
    };
    let store = Arc::new(store);
    let owner = Node::open(store.clone());
    let (chat, turn) = owner.draft(None).await;
    let synthetic_now = now() - 3_601_000;
    let request = json!({
        "source":chat, "turnId":turn, "proposal":true,
        "plan":plan("source",&["report result"])
    });
    create(&store, &owner.host, request.clone(), synthetic_now).unwrap();
    // Same node name and storage root, different paired device group.
    let mut other = config.clone();
    other.group = "b".repeat(32);
    let isolated = match &folder {
        Some(path) => Store::open(path, &other).unwrap(),
        None => Store::memory().unwrap(),
    };
    let peer = crate::Server::new(other, isolated, engine(), None, |_| Ok(())).unwrap();
    assert_eq!(call(&peer.host, ID, "list", Value::Null), Ok(json!([])));
    let task = owner.task();
    for (method, payload) in [
        ("proposal", json!({"source":chat,"turnId":turn})),
        ("create", request),
        ("pause", json!({"id":task["id"],"version":task["version"]})),
    ] {
        assert_eq!(
            call(&peer.host, ID, method, payload),
            Err(ActionError::Unavailable)
        );
    }
    call(&peer.host, "plugins", "disable", json!({"id":ID})).unwrap();
    assert_eq!(owner.task(), task);
    drop(owner);
    tokio::task::yield_now().await;
    let store = Arc::try_unwrap(store).ok().expect("released fixture");
    let storage = if let Some(path) = folder {
        drop(store);
        // A concurrent test child may briefly inherit the lock between fork
        // and exec. Wait only for this lease, before starting any scheduler.
        timeout(Duration::from_secs(2), async {
            loop {
                match Store::open(&path, &config) {
                    Ok(store) => break store,
                    Err(error) if error.to_string() == "Node storage in use" => {
                        tokio::time::sleep(Duration::from_millis(10)).await;
                    }
                    Err(error) => panic!("fixture reopen failed: {error}"),
                }
            }
        })
        .await
        .expect("fixture lease was released")
    } else {
        store
    };
    let server = crate::Server::new(config, storage, engine(), None, |_| Ok(())).unwrap();
    let mut watch = server.host.subscribe();
    let done = async {
        loop {
            watch.changed().await.unwrap();
            let tasks = call(&server.host, ID, "list", Value::Null).unwrap();
            if tasks[0]["recent"][0]["status"] == "completed" {
                break;
            }
        }
    };
    tokio::select! {
        _ = server.replicate() => panic!("service unexpectedly ended"),
        result = timeout(Duration::from_secs(5),done) => result.unwrap(),
    }
    let history = call(&server.host, "chats", "messages", json!({"id":chat})).unwrap();
    assert_eq!(history["messages"].as_array().unwrap().len(), 4);
    assert_eq!(history["messages"][3]["text"], "resumed");
    call(&peer.host, "plugins", "enable", json!({"id":ID})).unwrap();
    assert_eq!(call(&peer.host, ID, "list", Value::Null), Ok(json!([])));
}
