use super::*;
use inf_codes_providers::Engine;
use inf_codes_sync::Action;

#[path = "files_tests.rs"]
mod files;

fn open(store: &Arc<Store>) -> Host {
    let mut host = Host::default();
    install(&mut host, store.clone()).unwrap();
    crate::chats::install(&mut host, store.clone()).unwrap();
    let limits = crate::concurrency_limit::install(&mut host, store.clone()).unwrap();
    crate::providers::install(&mut host, store.clone(), Engine::empty(), limits).unwrap();
    host
}

fn call(host: &Host, plugin: &str, action: &str, payload: Value) -> Outcome {
    host.dispatch(Action {
        plugin: plugin.into(),
        action: action.into(),
        payload,
    })
}

fn source() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("src")
}

#[test]
fn canonical_projects_are_idempotent_private_and_durable() {
    let store = Arc::new(Store::memory().unwrap());
    let host = open(&store);
    let project = call(
        &host,
        "projects",
        "create",
        json!({"path":source(),"name":"  Demo  "}),
    )
    .unwrap();
    let canonical = source().canonicalize().unwrap();
    assert_eq!(project, json!({"id":project["id"], "name":"Demo"}));
    let snapshot = host.snapshot();
    assert_eq!(snapshot.plugins["projects"], json!([project]));
    let alias = call(
        &host,
        "projects",
        "create",
        json!({"path":source().join("..").join("src"),"name":"Other"}),
    )
    .unwrap();
    assert_eq!(alias, project);
    assert_eq!(snapshot, host.snapshot());
    let reopened = open(&store);
    assert_eq!(reopened.snapshot().plugins["projects"], json!([project]));
    assert_eq!(store.get::<Value>("projects").unwrap(), json!([project]));
    assert_eq!(
        call(&reopened, "projects", "list", Value::Null).unwrap(),
        json!([{"id":project["id"],"name":"Demo","path":canonical}])
    );
    let other = call(
        &reopened,
        "projects",
        "create",
        json!({"path":source().parent()}),
    )
    .unwrap();
    assert_eq!(other["name"], "runtime");
    assert_ne!(other["id"], project["id"]);
}

#[test]
fn existing_project_rows_remain_listed_after_upgrading_the_database() {
    let store = Arc::new(Store::memory().unwrap());
    let folder = source().canonicalize().unwrap();
    let project = json!({"id":"legacy","name":"Original"});
    store
        .with_connection(|db| {
            db.execute_batch(
                "CREATE TABLE projects (
            id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL UNIQUE
        )",
            )?;
            db.execute(
                "INSERT INTO projects VALUES ('legacy','Original',?1)",
                [folder.to_str().unwrap()],
            )?;
            db.execute(
                "INSERT INTO state VALUES ('projects',?1)",
                [json!([project]).to_string()],
            )
        })
        .unwrap();
    let host = open(&store);
    assert_eq!(host.snapshot().plugins["projects"], json!([project]));
    assert_eq!(resolve(&store, "legacy").unwrap(), folder);
    assert_eq!(
        call(&host, "projects", "list", Value::Null).unwrap()[0]["path"],
        json!(folder)
    );
    let renamed = json!({"id":"legacy","name":"Renamed"});
    assert_eq!(
        call(&host, "projects", "rename", renamed.clone()),
        Ok(renamed.clone())
    );
    assert_eq!(
        open(&store).snapshot().plugins["projects"],
        json!([renamed])
    );
}

#[test]
fn project_edits_are_private_durable_and_limited_to_the_owner() {
    let store = Arc::new(Store::memory().unwrap());
    let host = open(&store);
    let other = open(&Arc::new(Store::memory().unwrap()));
    let project = call(&host, "projects", "create", json!({"path":source()})).unwrap();
    let id = &project["id"];
    let before = host.snapshot();
    for (action, data) in [
        ("rename", json!({"id":id,"name":" "})),
        ("rename", json!({"id":id,"name":"bad\\name"})),
        ("rename", json!({"id":id,"name":"bad/name"})),
        ("rename", json!({"id":id,"name":"line\nbreak"})),
        ("rename", json!({"id":id,"name":"я".repeat(121)})),
        (
            "rename",
            json!({"id":id,"name":"Other","path":source().parent()}),
        ),
        ("delete", json!({"id":id,"node":"other"})),
        ("delete", json!({"path":source()})),
        ("delete", json!([id])),
        ("rename", json!([id, "Other"])),
        ("list", json!({"chatId":"chat","id":id})),
    ] {
        assert_eq!(
            call(&host, "projects", action, data),
            Err(ActionError::InvalidPayload)
        );
    }
    let rename = json!({"id":id,"name":"  Рабочий проект  "});
    let delete = json!({"id":id});
    for (action, data) in [("rename", &rename), ("delete", &delete)] {
        assert_eq!(
            call(&other, "projects", action, data.clone()),
            Err(ActionError::Unavailable)
        );
    }
    assert_eq!(host.snapshot(), before);
    let renamed = json!({"id":id,"name":"Рабочий проект"});
    for _ in 0..2 {
        assert_eq!(
            call(&host, "projects", "rename", rename.clone()).unwrap(),
            renamed
        );
    }
    let after = host.snapshot();
    assert_eq!(after.revision, before.revision + 1);
    assert_eq!(after.plugins["projects"], json!([renamed]));
    let host = open(&store);
    assert_eq!(host.snapshot().plugins["projects"], json!([renamed]));
    assert_eq!(
        call(&host, "projects", "list", Value::Null).unwrap(),
        json!([{"id":id,"name":renamed["name"],"path":source().canonicalize().unwrap()}])
    );
    assert_eq!(
        call(&host, "projects", "create", json!({"path":source()})).unwrap(),
        renamed
    );
    assert_eq!(
        call(&host, "projects", "delete", delete.clone()),
        Ok(json!(true))
    );
    assert_eq!(
        call(&host, "projects", "delete", delete),
        Err(ActionError::Unavailable)
    );
    assert_eq!(
        call(&host, "projects", "rename", rename),
        Err(ActionError::Unavailable)
    );
    assert!(source().is_dir());
    assert_eq!(
        resolve_folder(&store, id.as_str().unwrap(), true),
        Err(ActionError::Unavailable)
    );
    let host = open(&store);
    assert_eq!(host.snapshot().plugins["projects"], json!([]));
    assert_eq!(
        call(&host, "projects", "list", Value::Null).unwrap(),
        json!([])
    );
}

#[test]
fn removing_a_project_keeps_only_existing_chat_bindings_until_the_last_chat_is_gone() {
    let store = Arc::new(Store::memory().unwrap());
    let host = open(&store);
    let project = call(&host, "projects", "create", json!({"path":source()})).unwrap();
    let id = project["id"].as_str().unwrap();
    let payload = json!({"title":"Test","projectId":id});
    let active = call(&host, "chats", "create", payload.clone()).unwrap();
    let archived = call(&host, "chats", "create", payload.clone()).unwrap();
    let message = call(
        &host,
        "chats",
        "send",
        json!({"id":active["id"],"text":"Keep"}),
    )
    .unwrap();
    call(
        &host,
        "chats",
        "archive",
        json!({"id":archived["id"],"archived":true}),
    )
    .unwrap();
    let before = host.snapshot();
    let folder = call(&host, "projects", "list", Value::Null).unwrap();
    call(&host, "projects", "delete", json!({"id":id})).unwrap();
    let after = host.snapshot();
    assert_eq!(after.revision, before.revision + 1);
    assert_eq!(after.plugins["projects"], json!([]));
    assert_eq!(after.plugins["chats"], before.plugins["chats"]);
    let host = open(&store);
    assert_eq!(
        call(&host, "projects", "list", Value::Null).unwrap(),
        json!([])
    );
    assert_eq!(resolve(&store, id), Err(ActionError::Unavailable));
    assert_eq!(
        call(&host, "chats", "create", payload),
        Err(ActionError::Unavailable)
    );
    assert_eq!(
        call(&host, "projects", "list", json!({"chatId":"unknown"})),
        Err(ActionError::Unavailable)
    );
    for chat in [&active, &archived] {
        assert_eq!(
            call(&host, "projects", "list", json!({"chatId":chat["id"]})).unwrap(),
            folder
        );
    }
    assert_eq!(
        call(&host, "chats", "messages", json!({"id":active["id"]})).unwrap()["messages"],
        json!([message])
    );
    let another = call(
        &host,
        "projects",
        "create",
        json!({"path": source().parent()}),
    )
    .unwrap();
    let restored = call(
        &host,
        "projects",
        "create",
        json!({"path":source(),"name":"New"}),
    )
    .unwrap();
    assert_eq!(restored, json!({"id":id,"name":"New"}));
    assert_eq!(
        host.snapshot().plugins["projects"],
        json!([restored, another])
    );
    assert_eq!(
        call(&host, "projects", "list", Value::Null).unwrap()[0]["id"],
        id
    );
    assert_eq!(
        resolve(&store, id).unwrap(),
        source().canonicalize().unwrap()
    );
    call(&host, "chats", "delete", json!({"id":active["id"]})).unwrap();
    call(&host, "projects", "delete", json!({"id":id})).unwrap();
    assert_eq!(
        resolve_folder(&store, id, true).unwrap(),
        source().canonicalize().unwrap()
    );
    call(&host, "chats", "delete", json!({"id":archived["id"]})).unwrap();
    assert_eq!(
        resolve_folder(&store, id, true),
        Err(ActionError::Unavailable)
    );
}

#[test]
fn rejected_project_edits_roll_back_private_rows_and_public_names() {
    let store = Arc::new(Store::memory().unwrap());
    let host = open(&store);
    let project = call(&host, "projects", "create", json!({"path":source()})).unwrap();
    let before = host.snapshot();
    let rows = call(&host, "projects", "list", Value::Null).unwrap();
    store
        .with_connection(|db| {
            db.execute_batch(
                "CREATE TRIGGER reject_projects BEFORE UPDATE ON state
            WHEN NEW.plugin='projects' BEGIN SELECT RAISE(ABORT,'reject'); END;",
            )
        })
        .unwrap();
    for (action, data) in [
        ("rename", json!({"id":project["id"],"name":"Rejected"})),
        ("delete", json!({"id":project["id"]})),
    ] {
        assert_eq!(
            call(&host, "projects", action, data),
            Err(ActionError::Failed)
        );
        assert_eq!(host.snapshot(), before);
        assert_eq!(call(&host, "projects", "list", Value::Null).unwrap(), rows);
        assert_eq!(
            open(&store).snapshot().plugins["projects"],
            json!([project])
        );
    }
}

#[test]
fn unsafe_or_stale_projects_never_fall_back_to_a_different_directory() {
    let store = Arc::new(Store::memory().unwrap());
    let host = open(&store);
    let before = host.snapshot();
    let file = source().join("lib.rs");
    for payload in [
        json!({"path":"src"}),
        json!({"path":file}),
        json!({"path":file.join("missing")}),
        json!({"path":source(),"name":" "}),
        json!({"path":source(),"name":"a/b"}),
        json!({"path":source(),"name":"X".repeat(121)}),
        json!({"path":source(),"name":"test","id":"forced"}),
    ] {
        assert_eq!(
            call(&host, "projects", "create", payload),
            Err(ActionError::InvalidPayload)
        );
    }
    assert_eq!(
        call(&host, "projects", "list", json!({"path":file})),
        Err(ActionError::InvalidPayload)
    );
    assert_eq!(
        call(
            &host,
            "chats",
            "create",
            json!({"title":"New","projectId":"missing"})
        ),
        Err(ActionError::Unavailable)
    );
    assert_eq!(host.snapshot(), before);
    let project = call(&host, "projects", "create", json!({"path":source()})).unwrap();
    let id = project["id"].as_str().unwrap();
    assert_eq!(
        resolve(&store, id).unwrap(),
        source().canonicalize().unwrap()
    );
    for stale in [file, source().join("..").join("src")] {
        store
            .with_connection(|db| {
                db.execute("UPDATE projects SET path=?1", [stale.to_str().unwrap()])
            })
            .unwrap();
        assert_eq!(resolve(&store, id), Err(ActionError::Unavailable));
        assert_eq!(
            call(
                &host,
                "chats",
                "create",
                json!({"title":"No","projectId":id})
            ),
            Err(ActionError::Unavailable)
        );
    }
}

#[test]
fn archive_retains_history_and_project_and_rejects_another_nodes_chat() {
    let store = Arc::new(Store::memory().unwrap());
    let host = open(&store);
    let other = open(&Arc::new(Store::memory().unwrap()));
    let project = call(&host, "projects", "create", json!({"path":source()})).unwrap();
    let payload = json!({"title":"A","projectId":project["id"]});
    assert_eq!(
        call(&other, "chats", "create", payload.clone()),
        Err(ActionError::Unavailable)
    );
    let chat = call(&host, "chats", "create", payload).unwrap();
    let id = &chat["id"];
    let sent = call(&host, "chats", "send", json!({"id":id,"text":"private"})).unwrap();
    let archive = json!({"id":id,"archived":true});
    let archived = call(&host, "chats", "archive", archive.clone()).unwrap();
    assert_eq!(archived["archived"], true);
    assert_eq!(archived["projectId"], project["id"]);
    assert_eq!(archived["messageCount"], 1);
    assert_eq!(archived["updatedAt"], sent["createdAt"]);
    let before = host.snapshot();
    assert_eq!(
        call(&host, "chats", "archive", archive.clone()).unwrap(),
        archived
    );
    assert_eq!(
        call(&host, "chats", "send", json!({"id":id,"text":"x"})),
        Err(ActionError::Forbidden)
    );
    assert_eq!(
        call(
            &host,
            "chats",
            "archive",
            json!({"id":id,"archived":false,"projectId":null})
        ),
        Err(ActionError::InvalidPayload)
    );
    assert_eq!(
        call(&host, "chats", "delete", json!({"id":id,"node":"foreign"})),
        Err(ActionError::InvalidPayload)
    );
    assert_eq!(
        call(&other, "chats", "archive", archive),
        Err(ActionError::Unavailable)
    );
    assert_eq!(
        call(&other, "chats", "delete", json!({"id":id})),
        Err(ActionError::Unavailable)
    );
    assert_eq!(host.snapshot(), before);
    let reopened = open(&store);
    assert_eq!(reopened.snapshot().plugins["chats"][0], archived);
    assert_eq!(
        call(&reopened, "chats", "messages", json!({"id":id})).unwrap()["messages"],
        json!([sent])
    );
    let restored = call(
        &reopened,
        "chats",
        "archive",
        json!({"id":id,"archived":false}),
    )
    .unwrap();
    assert_eq!(restored["archived"], false);
    assert_eq!(restored["projectId"], project["id"]);
    assert_eq!(
        call(&reopened, "chats", "send", json!({"id":id,"text":"again"})).unwrap()["id"],
        2
    );
}

fn seed_turn(store: &Store, id: &str) {
    let state = json!({"id":"turn","provider":"test","status":"completed",
        "text":"","thinking":"","tools":[],"permissions":[]});
    store.with_connection(|db| {
        db.execute("UPDATE chat_messages SET turn_id='turn' WHERE chat_id=?1", [id])?;
        db.execute("INSERT INTO provider_turns(request_id,turn_id,chat_id,provider,prompt_id,state,active,native_session,history)
            VALUES('send','turn',?1,'test',1,?2,0,'native','{\"events\":[{\"type\":\"thinking\",\"delta\":\"private\"}]}')",params![id,state.to_string()])?;
        db.execute("INSERT INTO provider_steers VALUES ('steer',?1,'turn','private',1)",[id])
    }).unwrap();
}

#[test]
fn shared_turn_details_survive_only_while_a_branch_references_them() {
    let store = Arc::new(Store::memory().unwrap());
    let host = open(&store);
    let [source, first, second, unrelated] = ["Source", "First", "Second", "Other"].map(|title| {
        let chat = call(&host, "chats", "create", json!({"title":title})).unwrap();
        let id = chat["id"].as_str().unwrap();
        call(&host, "chats", "send", json!({"id":id,"text":"private"})).unwrap();
        id.to_owned()
    });
    seed_turn(&store, &source);
    store
        .with_connection(|db| {
            db.execute(
                "UPDATE chat_messages SET turn_id='turn' WHERE chat_id IN (?1,?2)",
                params![first, second],
            )
        })
        .unwrap();
    let counts = || {
        store
            .with_connection(|db| {
                db.query_row(
                    "SELECT (SELECT count(*) FROM provider_turns),
                (SELECT count(*) FROM provider_ancestry)",
                    [],
                    |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
                )
            })
            .unwrap()
    };
    let delete = |id: &str| call(&host, "chats", "delete", json!({"id":id})).unwrap();
    assert_eq!(counts(), (1, 0));
    delete(&source);
    assert_eq!(counts(), (0, 1));
    delete(&first);
    assert_eq!(counts(), (0, 1));
    let reopened = open(&store);
    let details = |id: &str| {
        call(
            &reopened,
            "providers",
            "details",
            json!({"id":id,"turnId":"turn"}),
        )
    };
    assert_eq!(details(&second).unwrap()["thinking"], "private");
    assert_eq!(details(&unrelated), Err(ActionError::Unavailable));
    call(&reopened, "chats", "delete", json!({"id":second})).unwrap();
    assert_eq!(counts(), (0, 0));
}

#[test]
fn a_rejected_delete_rolls_back_sessions_and_history_then_success_clears_one_revision() {
    let store = Arc::new(Store::memory().unwrap());
    let host = open(&store);
    let chat = call(&host, "chats", "create", json!({"title":"Temporary"})).unwrap();
    let id = chat["id"].as_str().unwrap();
    call(&host, "chats", "send", json!({"id":id,"text":"private"})).unwrap();
    seed_turn(&store, id);
    store.with_connection(|db| {
        db.execute_batch("CREATE TABLE rejection (enabled INTEGER);
            INSERT INTO rejection VALUES (1);
            CREATE TRIGGER reject_delete BEFORE DELETE ON chat_messages WHEN (SELECT enabled FROM rejection)=1
            BEGIN SELECT RAISE(ABORT,'reject'); END;")
    }).unwrap();
    let host = open(&store);
    let before = host.snapshot();
    let delete = || call(&host, "chats", "delete", json!({"id":id}));
    let details = || {
        call(
            &host,
            "providers",
            "details",
            json!({"id":id,"turnId":"turn"}),
        )
    };
    assert_eq!(delete(), Err(ActionError::Failed));
    assert_eq!(host.snapshot(), before);
    assert_eq!(details().unwrap()["thinking"], "private");
    store
        .with_connection(|db| {
            assert_eq!(
                db.query_row("SELECT native_session FROM provider_turns", [], |row| {
                    row.get::<_, String>(0)
                })?,
                "native"
            );
            db.execute("UPDATE rejection SET enabled=0", [])
        })
        .unwrap();
    assert_eq!(delete(), Ok(json!(true)));
    let after = host.snapshot();
    assert_eq!(after.revision, before.revision + 1);
    assert_eq!(after.plugins["providers"]["turns"], json!({}));
    assert_eq!(after.plugins["chats"], json!([]));
    assert_eq!(delete(), Err(ActionError::Unavailable));
    assert_eq!(details(), Err(ActionError::Unavailable));
    assert_eq!(host.snapshot(), after);
    store
        .with_connection(|db| {
            for table in [
                "chat_messages",
                "provider_turns",
                "provider_steers",
                "provider_forks",
                "provider_ancestry",
            ] {
                assert_eq!(
                    db.query_row(&format!("SELECT count(*) FROM {table}"), [], |row| row
                        .get::<_, i64>(0))?,
                    0
                );
            }
            Ok(())
        })
        .unwrap();
    assert_eq!(open(&store).snapshot().plugins, after.plugins);
}
