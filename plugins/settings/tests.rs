use super::*;
use inf_codes_sync::{Action, NodeState, Snapshot};

fn open(store: &Arc<Store>, config: &Config) -> Host {
    let mut host = Host::default();
    install(&mut host, store.clone(), config).unwrap();
    crate::Plugins::new(store.clone(), &config.id)
        .register(&mut host)
        .unwrap();
    host
}

fn example() -> Value {
    serde_json::from_str(
        include_str!("instructions.md")
            .lines()
            .find(|line| line.starts_with('{'))
            .unwrap(),
    )
    .unwrap()
}

#[tokio::test]
async fn a_phone_paired_after_creation_receives_the_standalone_library_and_can_edit_it() {
    use base64::prelude::{BASE64_URL_SAFE_NO_PAD, Engine as _};
    use inf_codes_relay::Relay;
    use inf_codes_sync::Endpoint;
    use std::time::Duration;
    use tokio::{net::TcpListener, task::JoinSet, time::timeout};
    use url::Url;

    let mut tasks = JoinSet::new();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let relay = format!("ws://{}/v1/state", listener.local_addr().unwrap());
    let rooms = json!([{"left": "1".repeat(64), "right": "2".repeat(64)}]);
    let router = Relay::new(&rooms.to_string()).unwrap();
    tasks.spawn(async move { router.serve(listener).await.unwrap() });

    let store = Arc::new(Store::memory().unwrap());
    let host = Arc::new(open(&store, &Config::local()));
    let mut network = Network::server(host.clone(), Config::local()).unwrap();
    let phones = network.register_phones(BTreeMap::new()).unwrap();
    let desktop = Arc::new(network);
    tasks.spawn(desktop.clone().run());
    let owner = host.clone();
    tasks.spawn(async move { Themes(store).replicate(&desktop, &owner).await });
    agent::create(&host, example()).unwrap();
    let saved = host.snapshot().plugins[ID].clone();
    let id = saved["themes"].as_object().unwrap().keys().next().unwrap();

    // Managed phones join through a separate grant, without becoming servers
    // in the desktop's node list or sharing its local storage group ID.
    let endpoint = Endpoint::new(&relay, &"1".repeat(64), &"3".repeat(64)).unwrap();
    phones.invite("mobile", endpoint, || true).unwrap();
    let invite = json!({
        "id": "mobile", "kind": "phone", "group": "b".repeat(32), "relay": relay,
        "peers": [{"id": "desktop", "kind": "server", "token": "2".repeat(64), "key": "3".repeat(64)}]
    });
    let fragment = BASE64_URL_SAFE_NO_PAD.encode(invite.to_string());
    let url = Url::parse(&format!("inf.codes://pair#{fragment}")).unwrap();
    let phone = Arc::new(Network::mobile(&url).unwrap());
    let mut views = phone.subscribe();
    tasks.spawn(phone.clone().run());
    timeout(
        Duration::from_secs(8),
        views.wait_for(|view| {
            view.nodes["desktop"]
                .snapshot
                .as_ref()
                .is_some_and(|snapshot| snapshot.plugins[ID] == saved)
        }),
    )
    .await
    .unwrap()
    .unwrap();
    let mut theme = example();
    theme["name"] = json!("Copper");
    theme["colors"]["separator"] = json!("#ae8562");
    phone
        .dispatch(
            "desktop",
            Action {
                plugin: ID.into(),
                action: "theme".into(),
                payload: json!({
                    "operation": "edit", "scope": saved["scope"], "id": id,
                    "revision": 1, "writer": "desktop", "theme": theme
                }),
            },
        )
        .await
        .unwrap();
    assert_eq!(host.snapshot().plugins[ID]["themes"][id]["theme"], theme);
}

#[test]
fn rejects_unstructured_themes_forged_operations_and_storage_errors() {
    let store = Arc::new(Store::memory().unwrap());
    let host = open(&store, &Config::local());
    let before = host.snapshot();
    for invalid in [
        "#fff",
        "red",
        "#12345677",
        "url(https://example.org)",
        "<svg>",
        "var(--input)",
    ] {
        for key in ["primary", "control", "separator", "focus"] {
            let mut bad = example();
            bad["colors"][key] = json!(invalid);
            assert!(agent::create(&host, bad).is_err());
        }
    }
    for key in [
        "name",
        "target",
        "scope",
        "id",
        "operation",
        "chatId",
        "turnId",
        "css",
    ] {
        let mut bad = example();
        bad[key] = json!("<b>test</b>");
        assert!(agent::create(&host, bad).is_err());
    }
    let mut bad = example();
    bad["colors"]["unknown"] = json!("#000000");
    assert!(agent::create(&host, bad).is_err());
    let mut missing = example();
    missing["colors"].as_object_mut().unwrap().remove("border");
    missing["colors"]["control"] = json!("#000000");
    assert!(agent::create(&host, missing).is_err());
    for name in ["", "a\nb", "https://example.org", &"a".repeat(49)] {
        let mut bad = example();
        bad["name"] = json!(name);
        assert!(agent::create(&host, bad).is_err());
    }
    assert_eq!(
        host.dispatch(Action {
            plugin: ID.into(),
            action: "theme".into(),
            payload: json!({"scope":"other","operation":"create","theme":example()})
        }),
        Err(ActionError::InvalidPayload)
    );
    store
        .with_connection(|db| db.execute_batch("PRAGMA query_only=ON"))
        .unwrap();
    assert!(agent::create(&host, example()).is_err());
    assert_eq!(host.snapshot(), before);
}

#[test]
fn overrides_are_optional_in_the_tool_and_survive_reopening_beside_legacy_palettes() {
    let tool = agent::definition();
    let schema = &tool.input_schema["properties"]["colors"];
    assert_eq!(schema["required"], json!(ROLES));
    let store = Arc::new(Store::memory().unwrap());
    let config = Config::local();
    let host = open(&store, &config);
    agent::create(&host, example()).unwrap();
    for role in OPTIONAL_ROLES {
        assert_eq!(schema["properties"][role]["type"], "string");
        let mut theme = example();
        theme["name"] = json!(role);
        theme["colors"][role] = json!("#324567");
        agent::create(&host, theme).unwrap();
    }
    let saved = host.snapshot().plugins[ID].clone();
    assert_eq!(saved["themes"].as_object().unwrap().len(), 4);
    drop(host);
    let restored = open(&store, &config);
    assert_eq!(restored.snapshot().plugins[ID], saved);
}

#[test]
fn reopens_sqlite_state_and_converges_per_id_without_echo_or_group_leakage() {
    let store = Arc::new(Store::memory().unwrap());
    let config = Config::local();
    let host = open(&store, &config);
    let result = agent::create(&host, example()).unwrap();
    assert_eq!(result["name"], "Clay");
    assert_eq!(result["applied"], false);
    let saved = host.snapshot().plugins[ID].clone();
    drop(host);
    let restored = open(&store, &config);
    assert_eq!(restored.snapshot().plugins[ID], saved);
    let mut foreign = config.clone();
    foreign.group = "b".repeat(32);
    let other = open(&Arc::new(Store::memory().unwrap()), &foreign);
    let mut state: Library = serde_json::from_value(other.snapshot().plugins[ID].clone()).unwrap();
    let make_view = |data: Value| {
        let mut snapshot = Snapshot::default();
        snapshot.plugins.insert(ID.into(), data);
        View {
            local: Some("local".into()),
            nodes: [
                (
                    "desktop".into(),
                    NodeState {
                        online: true,
                        snapshot: Some(Arc::new(snapshot)),
                    },
                ),
                ("remote".into(), NodeState::default()),
            ]
            .into(),
            ..Default::default()
        }
    };
    state.merge(&make_view(saved.clone()));
    assert!(state.themes.is_empty());

    let key = saved["themes"].as_object().unwrap().keys().next().unwrap();
    let mut replica = saved.clone();
    let entries = &mut replica["themes"];
    entries[key]["writer"] = json!("remote");
    entries[key]["theme"]["name"] = json!("Ochre");
    entries["d".repeat(32)] = json!({"writer":"desktop","revision":1,"theme":example()});
    entries["e".repeat(32)] = json!({"writer":"remote","revision":2});
    entries["f".repeat(32)] = json!({"writer":"remote","revision":2,"theme":{"css":"url()"}});
    let view = make_view(replica);
    let sync = |v: &View| {
        store
            .update(&restored, ID, |library: &mut Library| {
                library.merge(v);
                Ok(Value::Null)
            })
            .unwrap()
    };
    sync(&view);
    let merged = restored.snapshot();
    assert_eq!(merged.plugins[ID]["themes"].as_object().unwrap().len(), 2);
    assert_eq!(merged.plugins[ID]["themes"][key]["theme"]["name"], "Ochre");
    sync(&view);
    sync(&make_view(saved));
    assert_eq!(restored.snapshot(), merged);
}
