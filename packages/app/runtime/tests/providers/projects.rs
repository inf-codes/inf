use super::*;
use std::path::Path;

// Only fixture paths and constant scope labels cross this mock. Every query
// checks the real process working directory against the JSON-RPC parameter.
const PROJECT_BRIDGE: &str = r#"
read -r _ || exit 1
echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":2,"capabilities":{"grammarVersions":[3,3],"commands":{"list":true},"fork":"tip"}}}'
read -r method || exit 2
cwd=$(pwd -P)
case "$method" in *'"cwd":"'"$cwd"'"'*) ;; *) exit 3 ;; esac
scope=${cwd##*/}
case "$scope" in src|tests|runtime) ;; *) exit 4 ;; esac
case "$method" in
    *commands/list*) sleep 0.1; echo '{"jsonrpc":"2.0","id":2,"result":{"commands":[{"name":"'"$scope"'","description":"fixture"}]}}'; exit ;;
    *model/list*) echo '{"jsonrpc":"2.0","id":2,"result":{"models":[{"model":"'"$scope"'"}]}}'; exit ;;
    *provider/health*) echo '{"jsonrpc":"2.0","id":2,"result":{"supported":true,"health":{"status":"ready","installedVersion":"'"$scope"'"}}}'; exit ;;
    *provider/usage*) echo '{"jsonrpc":"2.0","id":2,"result":{"supported":true,"usage":{"status":"ok","windows":[{"label":"'"$scope"'","usedPercent":1}]}}}'; exit ;;
    *thread/fork*origin-"$scope"*) sleep 0.1; echo '{"jsonrpc":"2.0","id":2,"result":{"providerThreadId":"child-'"$scope"'"}}'; exit ;;
    *thread/start*) session=origin-"$scope"; mode=fresh ;;
    *thread/resume*origin-"$scope"*) session=origin-"$scope"; mode=resumed ;;
    *thread/resume*child-"$scope"*) session=child-"$scope"; mode=branch ;;
    *) exit 5 ;;
esac
echo '{"jsonrpc":"2.0","id":2,"result":{"providerThreadId":"'"$session"'"}}'
read -r _ || exit 6
echo '{"jsonrpc":"2.0","method":"thread/delta","params":{"deltas":[{"kind":"item.textDelta","channel":"reasoningText","text":"'"$mode-$scope"'"},{"kind":"item.textDelta","channel":"agentMessage","text":"done"},{"kind":"turn.boundary","status":"completed"}]}}'
"#;

fn project_host() -> Host {
    let engine = Engine::with_bridge(ProviderConfig {
        builtins: false,
        cwd: Some(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .canonicalize()
                .unwrap(),
        ),
        providers: vec![Agent {
            id: "test".into(),
            name: "Project probe".into(),
            kind: Kind::Pi,
            command: "/bin/sh".into(),
            args: vec!["-c".into(), PROJECT_BRIDGE.into()],
            ..Default::default()
        }],
    })
    .unwrap();
    (*Server::in_memory_with_providers(Config::local(), engine)
        .unwrap()
        .host)
        .clone()
}

fn project_chat(host: &Host, label: &str) -> (String, String) {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join(label);
    let project = host
        .dispatch(action("projects", "create", json!({"path":path})))
        .unwrap();
    let id = host
        .dispatch(action(
            "chats",
            "create",
            json!({"title":"Test","projectId":project["id"]}),
        ))
        .unwrap();
    (
        project["id"].as_str().unwrap().into(),
        id["id"].as_str().unwrap().into(),
    )
}

#[tokio::test]
async fn project_queries_return_only_requested_data_to_trusted_phones() {
    let owner = bridge_server();
    let (_tasks, first, second) = phones(&owner).await;
    let path = tempfile::tempdir().unwrap().keep();
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    const SIZE: usize = inf_codes_providers::MAX_ATTACHMENT_BYTES;
    const CHUNK: usize = 384 * 1024;
    let data = vec![b'x'; SIZE];
    std::fs::write(path.join("example.txt"), &data).unwrap();
    let project = owner
        .host
        .dispatch(action("projects", "create", json!({"path":path})))
        .unwrap();
    let before = owner.host.snapshot();
    let found = first
        .dispatch(action(
            "projects",
            "search",
            json!({"projectId":project["id"], "query":"exam"}),
        ))
        .await
        .unwrap();
    assert_eq!(found, json!({"paths":["example.txt"],"truncated":false}));
    let mut version = None;
    let mut received = Vec::new();
    for offset in (0..SIZE).step_by(CHUNK) {
        let file = second
            .dispatch(action(
                "projects",
                "file",
                json!({"projectId":project["id"],"path":"example.txt","offset":offset}),
            ))
            .await
            .unwrap();
        assert_eq!(file["size"], SIZE);
        assert_eq!(
            &file["version"],
            version.get_or_insert_with(|| file["version"].clone())
        );
        let bytes = STANDARD.decode(file["data"].as_str().unwrap()).unwrap();
        assert_eq!(bytes.len(), CHUNK.min(SIZE - offset));
        received.extend(bytes);
    }
    assert_eq!(SIZE.div_ceil(CHUNK), 5);
    assert_eq!(received, data);
    assert_eq!(owner.host.snapshot(), before);
}

#[tokio::test]
async fn trusted_phones_keep_paths_out_of_snapshots_and_cannot_remove_a_pending_turn() {
    let owner = bridge_server();
    let (_tasks, first, second) = phones(&owner).await;
    timeout(Duration::from_secs(8), async {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let project = first
            .dispatch(action(
                "projects",
                "create",
                json!({"path":path,"name":"Fixture"}),
            ))
            .await
            .unwrap();
        assert_eq!(project, json!({"name":"Fixture","id":project["id"]}));
        let list = second
            .dispatch(action("projects", "list", Value::Null))
            .await
            .unwrap();
        assert_eq!(list[0]["path"], json!(path.canonicalize().unwrap()));
        let chat = first
            .dispatch(action(
                "chats",
                "create",
                json!({
                    "title":"Test","projectId":project["id"]
                }),
            ))
            .await
            .unwrap();
        let id = chat["id"].as_str().unwrap();
        let mut request = send(id, "remote");
        request.payload["promptMode"] = json!("plan");
        request.payload["sessionOptions"] = json!({"thinking":true});
        first.dispatch(request).await.unwrap();
        let turn = remote_turn(&second, id, "waiting").await;
        let snapshot = second.subscribe().borrow().clone().unwrap();
        assert_eq!(snapshot.plugins["projects"], json!([project]));
        assert_eq!(snapshot.plugins["chats"][0]["projectId"], project["id"]);
        let renamed = json!({"id":project["id"],"name":"Renamed"});
        let mut updates = first.subscribe();
        assert_eq!(
            second
                .dispatch(action("projects", "rename", renamed.clone()))
                .await,
            Ok(renamed.clone())
        );
        updates
            .wait_for(|snap| {
                snap.as_ref()
                    .is_some_and(|s| s.plugins["projects"] == json!([renamed]))
            })
            .await
            .unwrap();
        assert_eq!(
            second
                .dispatch(action("projects", "delete", json!({"id": project["id"]})))
                .await,
            Ok(json!(true))
        );
        updates
            .wait_for(|snap| {
                snap.as_ref()
                    .is_some_and(|s| s.plugins["projects"] == json!([]))
            })
            .await
            .unwrap();
        assert_eq!(
            first
                .dispatch(action("projects", "list", Value::Null))
                .await,
            Ok(json!([]))
        );
        assert_eq!(
            first
                .dispatch(action("projects", "list", json!({"chatId":id})))
                .await
                .unwrap()[0]["path"],
            list[0]["path"]
        );
        let archive =
            |archived: bool| action("chats", "archive", json!({"id":id,"archived":archived}));
        let delete = || action("chats", "delete", json!({"id":id}));
        assert_eq!(second.dispatch(archive(true)).await, Err(ActionError::Busy));
        assert_eq!(second.dispatch(delete()).await, Err(ActionError::Busy));
        first
            .dispatch(providers("cancel", json!({"id":id,"turnId":turn["id"]})))
            .await
            .unwrap();
        remote_turn(&second, id, "cancelled").await;
        assert_eq!(
            second.dispatch(archive(true)).await.unwrap()["archived"],
            true
        );
        assert_eq!(
            first.dispatch(send(id, "blocked")).await,
            Err(ActionError::Forbidden)
        );
        assert_eq!(
            first.dispatch(archive(false)).await.unwrap()["archived"],
            false
        );
        let mut updates = first.subscribe();
        let revision = owner.host.snapshot().revision;
        assert_eq!(second.dispatch(delete()).await, Ok(json!(true)));
        let final_state = updates
            .wait_for(|snap| snap.as_ref().is_some_and(|s| s.revision > revision))
            .await
            .unwrap()
            .clone()
            .unwrap();
        assert_eq!(final_state.revision, revision + 1);
        assert_eq!(final_state.plugins["providers"]["turns"], json!({}));
        assert_eq!(final_state.plugins["chats"], json!([]));
        assert_eq!(
            first.dispatch(delete()).await,
            Err(ActionError::Unavailable)
        );
    })
    .await
    .unwrap();
}

#[test]
fn metadata_queries_are_scoped_to_the_registered_project_and_never_share_across_projects() {
    let before = std::env::current_dir().unwrap();
    let host = project_host();
    let (a, chat_a) = project_chat(&host, "src");
    let (b, chat_b) = project_chat(&host, "tests");
    let command =
        |scope: Value| host.dispatch(providers("commands", scope)).unwrap()[0]["name"].clone();
    let barrier = Barrier::new(2);
    std::thread::scope(|scope| {
        let first = scope.spawn(|| {
            barrier.wait();
            command(json!({"id":"test","chatId":chat_a}))
        });
        barrier.wait();
        assert_eq!(command(json!({"id":"test","projectId":b})), "tests");
        assert_eq!(first.join().unwrap(), "src");
    });
    assert_eq!(command(json!({"id":"test"})), "runtime");
    let query = |method| {
        host.dispatch(providers(method, json!({"id":"test","chatId":chat_b})))
            .unwrap()
    };
    assert_eq!(query("models")[0]["id"], "tests");
    assert_eq!(query("health")["health"]["installedVersion"], "tests");
    assert_eq!(query("usage")["usage"]["windows"][0]["label"], "tests");
    for (input, failure) in [
        (
            json!({"id":"test","chatId":chat_a,"projectId":a}),
            ActionError::InvalidPayload,
        ),
        (
            json!({"id":"test","cwd":"unregistered"}),
            ActionError::InvalidPayload,
        ),
        (
            json!({"id":"test","chatId":"missing"}),
            ActionError::Unavailable,
        ),
        (
            json!({"id":"test","projectId":"missing"}),
            ActionError::Unavailable,
        ),
    ] {
        assert_eq!(host.dispatch(providers("commands", input)), Err(failure));
    }
    assert_eq!(std::env::current_dir().unwrap(), before);
}

#[tokio::test]
async fn a_removed_project_is_only_resolved_through_its_existing_chat() {
    let host = project_host();
    let (project, id) = project_chat(&host, "src");
    host.dispatch(send(&id, "start")).unwrap();
    wait(&host, &id, "completed").await;
    host.dispatch(action("projects", "delete", json!({"id":project})))
        .unwrap();
    assert_eq!(
        host.dispatch(providers(
            "commands",
            json!({"id":"test","projectId":project})
        )),
        Err(ActionError::Unavailable)
    );
    assert_eq!(
        host.dispatch(providers("commands", json!({"id":"test","chatId":id})))
            .unwrap()[0]["name"],
        "src"
    );
    let resumed = host.dispatch(send(&id, "continue")).unwrap();
    wait(&host, &id, "completed").await;
    let details = host
        .dispatch(providers(
            "details",
            json!({"id":id,"turnId":resumed["turnId"]}),
        ))
        .unwrap();
    assert_eq!(details["thinking"], "resumed-src");
}

#[tokio::test]
async fn deleting_a_source_or_branch_preserves_the_other_chat_without_replaying_deleted_requests() {
    let host = project_host();
    let (project, id) = project_chat(&host, "src");
    let first = host.dispatch(send(&id, "first")).unwrap();
    wait(&host, &id, "completed").await;
    let second = host.dispatch(send(&id, "second")).unwrap();
    let completed = wait(&host, &id, "completed").await;
    let details = |chat: &str, turn: &Value| {
        host.dispatch(providers("details", json!({"id":chat,"turnId":turn})))
    };
    let delete = |chat: &str| host.dispatch(action("chats", "delete", json!({"id":chat})));
    let fork = |key: &str| {
        host.dispatch(providers(
            "fork",
            json!({"id":id,"turnId":completed["id"],"requestId":key,"title":"Branch"}),
        ))
    };
    assert_eq!(
        details(&id, &first["turnId"]).unwrap()["thinking"],
        "fresh-src"
    );
    assert_eq!(
        details(&id, &second["turnId"]).unwrap()["thinking"],
        "resumed-src"
    );
    let branch = fork("remove-child").unwrap();
    assert_eq!(branch["projectId"], project);
    let child = branch["id"].as_str().unwrap();
    assert_eq!(delete(child), Err(ActionError::Busy));
    assert_eq!(delete(&id), Err(ActionError::Busy));
    wait(&host, child, "completed").await;
    delete(child).unwrap();
    assert_eq!(fork("remove-child"), Err(ActionError::Unavailable));
    assert_eq!(
        host.snapshot().plugins["chats"].as_array().unwrap().len(),
        1
    );
    let branch = fork("keep-child").unwrap();
    let child = branch["id"].as_str().unwrap();
    let forked = wait(&host, child, "completed").await;
    let before = host.snapshot().revision;
    delete(&id).unwrap();
    let snapshot = host.snapshot();
    assert_eq!(snapshot.revision, before + 1);
    assert_eq!(snapshot.plugins["chats"], json!([branch]));
    assert!(snapshot.plugins["providers"]["turns"].get(&id).is_none());
    assert_eq!(
        host.dispatch(send(&id, "first")),
        Err(ActionError::Unavailable)
    );
    assert_eq!(fork("keep-child"), Err(ActionError::Unavailable));
    assert_eq!(
        details(&id, &first["turnId"]),
        Err(ActionError::Unavailable)
    );
    assert_eq!(
        details(child, &first["turnId"]).unwrap()["thinking"],
        "fresh-src"
    );
    assert_eq!(
        details(child, &forked["id"]).unwrap()["thinking"],
        "resumed-src"
    );
    assert_eq!(
        details(child, &second["turnId"]),
        Err(ActionError::Unavailable)
    );
    let resumed = host.dispatch(send(child, "resume-branch")).unwrap();
    wait(&host, child, "completed").await;
    assert_eq!(
        details(child, &resumed["turnId"]).unwrap()["thinking"],
        "branch-src"
    );
    delete(child).unwrap();
    assert_eq!(
        details(child, &first["turnId"]),
        Err(ActionError::Unavailable)
    );
    assert_eq!(host.snapshot().plugins["chats"], json!([]));
    assert_eq!(host.snapshot().plugins["providers"]["turns"], json!({}));
}
