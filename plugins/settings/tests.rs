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
        let mut bad = example();
        bad["colors"]["primary"] = json!(invalid);
        assert!(agent::create(&host, bad).is_err());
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
