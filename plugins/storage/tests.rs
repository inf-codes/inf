use super::*;
use crate::{Plugins, chats, concurrency_limit, providers};
use inf_codes_providers::Engine;
use inf_codes_sync::{Action, Config, Outcome};
use serde_json::Value;
use std::{fs, path::PathBuf};

fn setup() -> (Arc<Store>, Arc<Host>, PathBuf) {
    setup_node(&Config::local())
}

fn setup_node(config: &Config) -> (Arc<Store>, Arc<Host>, PathBuf) {
    let home = tempfile::Builder::new()
        .prefix("inf-storage-")
        .disable_cleanup(true)
        .tempdir()
        .unwrap()
        .keep();
    let store = Arc::new(Store::open(&home, config).unwrap());
    let mut host = Host::default();
    chats::install(&mut host, store.clone()).unwrap();
    let limits = concurrency_limit::install(&mut host, store.clone()).unwrap();
    providers::install(&mut host, store.clone(), Engine::empty(), limits).unwrap();
    install(&mut host, store.clone()).unwrap();
    Plugins::new(store.clone(), &config.id)
        .register(&mut host)
        .unwrap();
    (
        store,
        Arc::new(host),
        home.join("groups").join(&config.group).join(&config.id),
    )
}

fn query(host: &Host, payload: Value) -> Outcome {
    host.dispatch(Action {
        plugin: "storage".into(),
        action: "usage".into(),
        payload,
    })
}

#[test]
fn live_wal_and_shared_images_are_counted_once_without_changing_the_database() {
    let (store, host, root) = setup();
    store
        .with_connection(|db| {
            db.execute_batch(
                "PRAGMA journal_mode=WAL;
             PRAGMA wal_autocheckpoint=0;
             BEGIN;
             INSERT INTO chat_messages(chat_id,id,text,created_at,turn_id)
                VALUES ('a',1,'private text',1,'shared'),('b',1,'copy',2,'shared');
             INSERT INTO chat_attachments VALUES
                ('a',1,0,'same','private.txt','text/plain',zeroblob(19200)),
                ('b',1,0,'same','private.txt','text/plain',zeroblob(19200));
             INSERT INTO provider_images VALUES ('shared','one',zeroblob(36000));
             CREATE TABLE scratch(data BLOB);
             INSERT INTO scratch VALUES(zeroblob(128000));
             DROP TABLE scratch;
             COMMIT;",
            )?;
            let free: u32 = db.query_row("PRAGMA freelist_count", [], |row| row.get(0))?;
            assert!(free > 0);
            Ok(())
        })
        .unwrap();

    let sizes = || {
        ["state.sqlite3", "state.sqlite3-wal", "state.sqlite3-shm"]
            .map(|name| fs::metadata(root.join(name)).unwrap().len())
    };
    let before = sizes();
    assert!(before[1] > 0);
    let initial = host.snapshot();
    let report = query(&host, Value::Null).unwrap();
    assert_eq!(sizes(), before);
    assert_eq!(initial, host.snapshot());
    assert_eq!(report["database"]["bytes"], before.iter().sum::<u64>());
    let tables = &report["tables"];
    assert_eq!(tables["history"]["count"], 2);
    // A fork copies attachment rows but references the original generated image.
    assert_eq!(tables["attachments"]["count"], 2);
    assert_eq!(tables["images"]["count"], 1);
    let assigned =
        ["history", "attachments", "images"].map(|name| tables[name]["bytes"].as_u64().unwrap());
    assert!(assigned[1] >= 38400 && assigned[2] >= 36000);
    assert!(assigned.iter().sum::<u64>() < before.iter().sum::<u64>());
    assert!(!report.to_string().contains("private"));

    // Exhaust the page budget on a tiny WAL database, then simulate the
    // large-file fast path without creating a multi-gigabyte fixture.
    for (bytes, budget) in [(before.iter().sum(), 1), (2_000_000_000, usize::MAX)] {
        let database = Size {
            bytes,
            ..Size::default()
        };
        let (pages, logical) = breakdown(&store, &database, budget);
        assert!(pages.is_none());
        let logical = logical.unwrap();
        assert_eq!(logical.history.bytes, 16);
        assert_eq!(logical.attachments.bytes, 38_400);
        assert_eq!(logical.images.bytes, 36_000);
        assert!(!logical.attachments.partial);
    }
    let limited = payloads(&store, 1);
    assert!(limited.history.partial && limited.attachments.partial);
    assert_eq!(limited.attachments.bytes, 19_200);
    assert_eq!(limited.images.bytes, 36_000);
    assert!(!limited.images.partial);
    assert_eq!(sizes(), before);
}

#[test]
fn refresh_counts_only_owned_files_and_deduplicates_across_categories() {
    let (_, host, root) = setup();
    let threads = root.join("threads/chat");
    let browser = root.join("browser/Default/Cache");
    fs::create_dir_all(&threads).unwrap();
    fs::create_dir_all(&browser).unwrap();
    let data = threads.join("report.md");
    fs::write(&data, b"report").unwrap();
    fs::hard_link(&data, browser.join("duplicate")).unwrap();
    fs::hard_link(root.join("state.sqlite3"), threads.join("alias")).unwrap();
    fs::write(browser.join("page"), b"cache").unwrap();
    for dir in [
        "groups/local/other/threads",
        "groups/other/desktop/threads",
        "workspace",
        "run",
    ] {
        let path = root.ancestors().nth(3).unwrap().join(dir);
        fs::create_dir_all(&path).unwrap();
        fs::write(path.join("outside"), [1; 100]).unwrap();
    }
    let report = query(&host, Value::Null).unwrap();
    assert_eq!(
        report["artifacts"],
        json!({"count":1,"bytes":6,"partial":false})
    );
    assert_eq!(
        report["browser"],
        json!({"count":1,"bytes":5,"partial":false})
    );
    assert_eq!(report["tables"]["history"]["bytes"], 0);
    assert!(!report.to_string().contains("report.md"));
    fs::write(threads.join("next"), [0; 18]).unwrap();
    let refreshed = query(&host, Value::Null).unwrap();
    assert_eq!(refreshed["artifacts"]["bytes"], 24);
}

#[cfg(unix)]
#[test]
fn unsafe_links_and_unreadable_subtrees_never_look_empty() {
    use std::os::unix::fs::symlink;
    let (store, host, root) = setup();
    let outside = root.parent().unwrap().join("other");
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("hidden"), [0; 1000]).unwrap();
    fs::create_dir_all(root.join("threads/chat")).unwrap();
    symlink(&outside, root.join("threads/chat/link")).unwrap();
    symlink(outside.join("hidden"), root.join("threads/chat/file")).unwrap();
    symlink(&outside, root.join("browser")).unwrap();
    let report = query(&host, Value::Null).unwrap();
    for key in ["artifacts", "browser"] {
        assert_eq!(report[key], json!({"count":0,"bytes":0,"partial":true}));
    }
    let folder = StorageFolder::new(host.clone(), store);
    let moved = root.with_file_name("original");
    fs::rename(&root, &moved).unwrap();
    symlink(&moved, &root).unwrap();
    assert!(folder.path().is_err());
    assert_eq!(query(&host, Value::Null), Err(ActionError::Unavailable));
}

#[test]
fn only_the_native_folder_capability_can_resolve_the_local_node_while_enabled() {
    let (store, host, root) = setup();
    let folder = StorageFolder::new(host.clone(), store);
    assert_eq!(folder.path().unwrap(), root);
    for payload in [
        json!({"path":"../other"}),
        json!({"node":"other"}),
        json!({}),
    ] {
        assert_eq!(query(&host, payload), Err(ActionError::InvalidPayload));
    }
    assert!(
        host.dispatch(Action {
            plugin: "storage".into(),
            action: "open".into(),
            payload: Value::Null,
        })
        .is_err()
    );
    host.dispatch(Action {
        plugin: "plugins".into(),
        action: "disable".into(),
        payload: json!({"id":"storage"}),
    })
    .unwrap();
    assert_eq!(query(&host, Value::Null), Err(ActionError::Unavailable));
    assert_eq!(folder.path(), Err(ActionError::Unavailable));
}

#[test]
fn replacing_the_node_directory_invalidates_both_capabilities() {
    let (store, host, root) = setup();
    let folder = StorageFolder::new(host.clone(), store);
    fs::rename(&root, root.with_file_name("previous")).unwrap();
    fs::create_dir(&root).unwrap();
    fs::write(root.join("server.lock"), []).unwrap();
    fs::write(root.join("state.sqlite3"), []).unwrap();
    assert!(folder.path().is_err());
    assert_eq!(query(&host, Value::Null), Err(ActionError::Unavailable));
}

#[tokio::test]
async fn paired_phone_gets_only_totals_for_its_server_and_no_folder_action() {
    use base64::prelude::{BASE64_URL_SAFE_NO_PAD, Engine as _};
    use inf_codes_relay::Relay;
    use inf_codes_sync::Network;
    use tokio::{net::TcpListener, task::JoinSet, time::timeout};
    use url::Url;

    let mut tasks = JoinSet::new();
    let socket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("ws://{}/v1/state", socket.local_addr().unwrap());
    let pair = json!([{"left":"1".repeat(64), "right":"2".repeat(64)}]);
    let relay = Relay::new(&pair.to_string()).unwrap();
    tasks.spawn(async move { relay.serve(socket).await.unwrap() });
    let config = |id, kind, other, peer, token: &str| {
        json!({
            "id":id, "kind":kind, "group":"c".repeat(32), "relay":endpoint,
            "peers":[{"id":other, "kind":peer, "token":token.repeat(64), "key":"a".repeat(64)}]
        })
    };
    let server =
        serde_json::from_value(config("desktop", "server", "phone", "phone", "1")).unwrap();
    let (_, host, root) = setup_node(&server);
    fs::create_dir_all(root.join("threads/a")).unwrap();
    fs::write(root.join("threads/a/private.txt"), b"private text").unwrap();
    tasks.spawn(Arc::new(Network::server(host, server).unwrap()).run());

    let config = config("phone", "phone", "desktop", "server", "2");
    let url = Url::parse(&format!(
        "inf.codes://pair#{}",
        BASE64_URL_SAFE_NO_PAD.encode(config.to_string())
    ))
    .unwrap();
    let phone = Arc::new(Network::mobile(&url).unwrap());
    let mut views = phone.subscribe();
    tasks.spawn(phone.clone().run());
    timeout(
        Duration::from_secs(5),
        views.wait_for(|view| view.nodes["desktop"].online),
    )
    .await
    .unwrap()
    .unwrap();
    let action = |name: &str| Action {
        plugin: "storage".into(),
        action: name.into(),
        payload: Value::Null,
    };
    let report = phone.dispatch("desktop", action("usage")).await.unwrap();
    assert_eq!(report["artifacts"]["bytes"], 12);
    assert!(!report.to_string().contains("private"));
    assert!(!report.to_string().contains(root.to_str().unwrap()));
    assert!(phone.dispatch("other", action("usage")).await.is_err());
    assert!(
        phone
            .dispatch("desktop", action("open_storage_folder"))
            .await
            .is_err()
    );
}
