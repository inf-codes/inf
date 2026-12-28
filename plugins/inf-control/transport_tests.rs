//! Real owner, relay and paired phone with synthetic local model processes.
//! The optional browser harness only replaces native IPC around these peers.
use super::*;
use base64::prelude::{BASE64_URL_SAFE_NO_PAD, Engine as _};
use inf_codes_relay::Relay;
use inf_codes_sync::Network;
use std::io::BufRead;
use tokio::{
    io::copy,
    net::{TcpListener, TcpStream},
    sync::watch,
    task::JoinSet,
    time::timeout,
};
use url::Url;

const NODE: &str = "studio";
const PHONE: &str = "phone";
const DESKTOP: &str = "desktop";

#[path = "graph_fixture.rs"]
mod graph_fixture;

struct Pair {
    owner: Owner,
    phone: Arc<Network>,
    jobs: JoinSet<()>,
    chat: String,
    copy: Value,
    config: Config,
    home: std::path::PathBuf,
}

fn start(config: &Config, store: Store) -> Owner {
    Owner(Server::new(config.clone(), store, engine("bridge"), None, |_| Ok(())).unwrap())
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Link {
    Online,
    HoldReplies,
    Offline,
}

// Forward opaque relay traffic. Holding only the return direction lets the
// owner commit an action before an actual socket loss on the mobile link.
async fn phone_link(
    listener: TcpListener,
    destination: std::net::SocketAddr,
    mut link: watch::Receiver<Link>,
) {
    while let Ok((mut phone, _)) = listener.accept().await {
        if *link.borrow_and_update() == Link::Offline {
            continue;
        }
        let mut relay = TcpStream::connect(destination).await.unwrap();
        let (mut uplink, mut screen) = phone.split();
        let (mut replies, mut owner) = relay.split();
        loop {
            let mode = *link.borrow_and_update();
            if mode == Link::Offline {
                break;
            }
            tokio::select! {
                biased;
                state = link.changed() => if state.is_err() { return },
                _ = copy(&mut uplink, &mut owner) => break,
                _ = copy(&mut replies, &mut screen), if mode == Link::Online => break,
            }
        }
    }
}

impl Pair {
    async fn connect() -> Self {
        Self::with_link(None).await
    }

    async fn with_link(link: Option<watch::Receiver<Link>>) -> Self {
        let mut jobs = JoinSet::new();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let relay = format!("ws://{}/v1/state", listener.local_addr().unwrap());
        let phone_relay = if let Some(link) = link {
            let proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = proxy.local_addr().unwrap();
            jobs.spawn(phone_link(proxy, listener.local_addr().unwrap(), link));
            format!("ws://{addr}/v1/state")
        } else {
            relay.clone()
        };
        let router =
            Relay::new(&json!([{"left":"1".repeat(64),"right":"2".repeat(64)}]).to_string())
                .unwrap();
        jobs.spawn(async move { router.serve(listener).await.unwrap() });
        let config = serde_json::from_value(json!({
            "id":NODE,"kind":"server","group":"a".repeat(32),"relay":relay,
            "peers":[{"id":PHONE,"kind":"phone","token":"1".repeat(64),"key":"b".repeat(64)}]
        }))
        .unwrap();
        let repo = worktrees::repository("atlas");
        let home = repo.with_file_name("test-data");
        let owner = start(&config, Store::open(&home, &config).unwrap());
        let copy: Value = serde_json::from_str(include_str!("fixture.ru.json")).unwrap();
        owner
            .call(
                "devices",
                "profile",
                json!({"name":copy["computer"],"icon":"laptop"}),
            )
            .unwrap();
        let project = owner
            .call(
                "projects",
                "create",
                json!({"name":copy["project"],"path":repo}),
            )
            .unwrap();
        let chat = owner.chat(copy["original"].as_str().unwrap(), project["id"].as_str());
        // Two existing registered worktrees model an owner who has already
        // chosen separate projects. Each provider checks its actual cwd.
        for (branch, field) in [("design", "designProject"), ("writing", "writingProject")] {
            let path = repo.with_file_name(format!("atlas-{branch}"));
            worktrees::git(
                &repo,
                &[
                    "worktree",
                    "add",
                    "--no-track",
                    "-b",
                    branch,
                    "--",
                    path.to_str().unwrap(),
                    "HEAD",
                ],
            );
            owner
                .call(
                    "projects",
                    "create",
                    json!({"name":copy[field],"path":path}),
                )
                .unwrap();
        }
        owner.send(&chat, "codex", copy["introduction"].as_str().unwrap());
        owner
            .wait(&chat, |turn| turn["status"] == "completed")
            .await;
        jobs.spawn(owner.0.network.clone().run());

        let mobile = json!({
            "id":PHONE,"kind":"phone","group":"a".repeat(32),"relay":phone_relay,
            "peers":[{"id":NODE,"kind":"server","token":"2".repeat(64),"key":"b".repeat(64)}]
        });
        let link = BASE64_URL_SAFE_NO_PAD.encode(mobile.to_string());
        let url = Url::parse(&format!("inf.codes://pair#{link}")).unwrap();
        let phone = Arc::new(Network::mobile(&url).unwrap());
        jobs.spawn(phone.clone().run());
        timeout(
            Duration::from_secs(8),
            phone
                .subscribe()
                .wait_for(|view| view.nodes[NODE].online && view.nodes[NODE].snapshot.is_some()),
        )
        .await
        .unwrap()
        .unwrap();
        Self {
            owner,
            phone,
            jobs,
            chat,
            copy,
            config,
            home,
        }
    }

    async fn send(&self, prompt: &str) -> String {
        let receipt = self
            .phone
            .dispatch(
                NODE,
                Action {
                    plugin: "providers".into(),
                    action: "send".into(),
                    payload: json!({
                        "id":self.chat,"requestId":format!("fixture-{prompt}"),"text":self.copy[prompt],
                        "provider":"codex","model":"test"
                    }),
                },
            )
            .await
            .unwrap();
        receipt["turnId"].as_str().unwrap().into()
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn either_client_can_disable_messaging_during_delivery_but_cannot_replay_an_old_choice() {
    for mobile in [false, true] {
        let pair = Pair::connect().await;
        let (writer, other) = if mobile {
            (&pair.phone, &pair.owner.0.network)
        } else {
            (&pair.owner.0.network, &pair.phone)
        };
        pair.owner.set_archive(true);
        let configure = |limit| Action {
            plugin: ID.into(),
            action: "configure".into(),
            payload: pair.owner.settings(limit),
        };
        // Both clients have the same snapshot. A delivery overtakes the
        // first choice in transit, then a limit change overtakes the second.
        let off = configure(0);
        let stale = configure(16);
        let mut stale_archive = configure(0);
        stale_archive
            .payload
            .as_object_mut()
            .unwrap()
            .remove("limit");
        stale_archive.payload["autoArchive"] = json!(false);
        let original = pair.owner.view(ID);
        assert_eq!(original["limit"], "unlimited");
        pair.send("exchange").await;
        timeout(
            Duration::from_secs(8),
            pair.owner.0.host.subscribe().wait_for(|state| {
                state.plugins[ID]["revision"] != original["revision"]
                    && state.plugins["providers"]["turns"]
                        .as_object()
                        .unwrap()
                        .values()
                        .any(|turn| turn["delegated"] == true && turn["status"] == "running")
            }),
        )
        .await
        .unwrap()
        .unwrap();
        let changed = writer.dispatch(NODE, off).await.unwrap();
        assert_eq!(changed["limit"], 0);
        assert_eq!(changed["epoch"], 1);
        assert!(changed["revision"].as_u64().unwrap() > original["revision"].as_u64().unwrap() + 1);
        assert_eq!(changed["archiveRevision"], original["archiveRevision"]);
        assert!(other.dispatch(NODE, stale).await.is_err());
        assert!(other.dispatch(NODE, stale_archive).await.is_err());
        for client in [writer, other] {
            timeout(
                Duration::from_secs(8),
                client.subscribe().wait_for(|view| {
                    let state = &view.nodes[NODE].snapshot.as_ref().unwrap().plugins;
                    state[ID]["limit"] == 0
                        && state[ID]["epoch"] == 1
                        && state[ID]["autoArchive"] == true
                        && state[ID]["archiveRevision"] == original["archiveRevision"]
                        && state["providers"]["turns"]
                            .as_object()
                            .unwrap()
                            .values()
                            .all(|turn| turn["delegated"] != true || turn["status"] != "running")
                }),
            )
            .await
            .unwrap()
            .unwrap();
        }
        let rows = pair.owner.inbox(&pair.chat);
        assert!(!rows.is_empty());
        assert!(
            rows.iter()
                .all(|row| row["stopped"] == true && row["limit"] == "unlimited")
        );
        assert_eq!(pair.owner.view(ID)["limit"], 0);
        assert_eq!(pair.owner.view(ID)["autoArchive"], true);
        assert!(
            pair.owner
                .view("chats")
                .as_array()
                .unwrap()
                .iter()
                .all(|chat| chat["archived"] == false)
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn relay_delivers_model_actions_and_reports_to_both_clients_without_exposing_private_text() {
    let pair = Pair::connect().await;
    let first = pair.send("create").await;
    for client in [&pair.phone, &pair.owner.0.network] {
        timeout(
            Duration::from_secs(8),
            client.subscribe().wait_for(|view| {
                let plugins = &view.nodes[NODE].snapshot.as_ref().unwrap().plugins;
                let turn = &plugins["providers"]["turns"][&pair.chat];
                let chats = plugins["chats"].as_array().unwrap();
                turn["id"] == first
                    && turn["status"] == "completed"
                    && chats.len() == 2
                    && chats.iter().any(|row| {
                        row["id"] == pair.chat
                            && row["title"] == pair.copy["renamed"]
                            && row["pinned"] == true
                    })
            }),
        )
        .await
        .unwrap()
        .unwrap();
        let mut payload = pair.owner.address(&pair.chat);
        payload["turnId"] = json!(first);
        let card = client
            .dispatch(
                NODE,
                Action {
                    plugin: ID.into(),
                    action: "review".into(),
                    payload,
                },
            )
            .await
            .unwrap();
        assert_eq!(card["links"][0]["title"], pair.copy["empty"]);
    }
    let original = pair.send("delegate").await;
    let deliveries = pair.owner.settled(&pair.chat, 6).await;
    assert!(
        deliveries.iter().all(|row| row["used"] == 6
            && row["limit"] == "unlimited"
            && row["expiresAt"].is_u64())
    );
    assert_eq!(
        deliveries
            .iter()
            .filter(|row| row["incoming"] == true)
            .count(),
        3
    );
    for client in [&pair.phone, &pair.owner.0.network] {
        timeout(
            Duration::from_secs(8),
            client.subscribe().wait_for(|view| {
                let data = &view.nodes[NODE].snapshot.as_ref().unwrap().plugins;
                data["chats"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|row| row["id"] == pair.chat && row["messageCount"] == 12)
                    && data["providers"]["turns"][&pair.chat]["status"] == "completed"
            }),
        )
        .await
        .unwrap()
        .unwrap();
        let page = client
            .dispatch(
                NODE,
                Action {
                    plugin: "chats".into(),
                    action: "messages".into(),
                    payload: json!({"id":pair.chat}),
                },
            )
            .await
            .unwrap();
        let messages = page["messages"].as_array().unwrap();
        for name in ["designReport", "copyReport", "question"] {
            let report = messages
                .iter()
                .find(|row| row["text"] == pair.copy[name])
                .unwrap();
            assert!(report["origin"]["taskId"].is_string());
            let delivered = deliveries
                .iter()
                .find(|row| row["text"] == report["text"])
                .unwrap();
            assert_eq!(report["origin"]["senderId"], delivered["targetId"]);
            assert_eq!(report["origin"]["taskId"], delivered["taskId"]);
        }
        for (employee, expected) in [("design", 4), ("copy", 2)] {
            let first = deliveries
                .iter()
                .find(|row| row["title"] == pair.copy[employee])
                .unwrap();
            let page = client
                .dispatch(
                    NODE,
                    Action {
                        plugin: "chats".into(),
                        action: "messages".into(),
                        payload: json!({"id":first["targetId"]}),
                    },
                )
                .await
                .unwrap();
            let rows = page["messages"].as_array().unwrap();
            assert_eq!(rows.len(), expected);
            assert_eq!(rows[0]["origin"]["senderId"], pair.chat);
            assert_eq!(rows[0]["origin"]["taskId"], first["taskId"]);
            if employee == "design" {
                assert_eq!(rows[2]["text"], pair.copy["clarification"]);
                assert_eq!(rows[2]["origin"], rows[0]["origin"]);
            } else {
                for field in ["question", "clarification"] {
                    assert!(
                        !page
                            .to_string()
                            .contains(pair.copy[field].as_str().unwrap())
                    );
                }
            }
        }
        let state = client.subscribe().borrow().nodes[NODE]
            .snapshot
            .clone()
            .unwrap();
        assert!(
            !state.plugins[ID]
                .to_string()
                .contains(pair.copy["designReport"].as_str().unwrap())
        );
        assert!(messages.iter().all(|row| row.get("proof").is_none()));
    }
    let turn = pair.send("branch").await;
    pair.owner
        .wait(&pair.chat, |row| {
            row["id"] == turn && row["status"] == "completed"
        })
        .await;
    let mut payload = pair.owner.address(&pair.chat);
    payload["turnId"] = json!(turn);
    let pc = pair.owner.call(ID, "review", payload.clone()).unwrap();
    let mobile = pair
        .phone
        .dispatch(
            NODE,
            Action {
                plugin: ID.into(),
                action: "review".into(),
                payload: payload.clone(),
            },
        )
        .await
        .unwrap();
    let proof = &mobile["proposals"][0]["proof"];
    assert!(proof.is_string());
    assert_ne!(*proof, pc["proposals"][0]["proof"]);
    payload["proof"] = proof.clone();
    for action in ["confirm", "decline"] {
        assert_eq!(
            pair.owner.call(ID, action, payload.clone()),
            Err(ActionError::Forbidden)
        );
    }
    let mut stale = payload.clone();
    stale["proof"] = pc["proposals"][0]["proof"].clone();
    for _ in 0..2 {
        assert_eq!(
            pair.phone
                .dispatch(
                    NODE,
                    Action {
                        plugin: ID.into(),
                        action: "decline".into(),
                        payload: payload.clone(),
                    }
                )
                .await
                .unwrap(),
            true
        );
    }
    let declined = pair.owner.review(&pair.chat, &turn);
    assert_eq!(declined["proposals"][0]["declined"], true);
    assert!(declined["proposals"][0]["proof"].is_null());
    assert_eq!(
        pair.owner.call(ID, "confirm", stale.clone()),
        Err(ActionError::Forbidden)
    );
    let folder = pair.home.with_file_name("atlas-inf-release-links");
    assert!(!folder.exists());
    // Drop both network endpoints, reopen the same owner database and replay
    // the original client request ID. No saved action may run on startup.
    let Pair {
        owner,
        phone,
        mut jobs,
        config,
        home,
        chat,
        copy,
    } = pair;
    let lease = owner.0.plugins.storage_lease();
    assert!(
        matches!(Store::open(&home, &config), Err(e) if e.to_string() == "Node storage in use")
    );
    jobs.shutdown().await;
    drop(phone);
    drop(owner);
    // Neither a delivery watcher nor a network endpoint may retain the
    // database. Check this separately from the OS file descriptor below.
    timeout(Duration::from_secs(2), async {
        while lease.strong_count() > 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("all tasks released the original owner store");
    let storage = reopen(&home, &config).await;
    let reopened = start(&config, storage);
    assert_eq!(
        reopened.call(ID, "confirm", stale),
        Err(ActionError::Forbidden)
    );
    assert!(!folder.exists());
    let replay = reopened
        .call(
            "providers",
            "send",
            json!({
                "id":chat,"requestId":"fixture-delegate","text":copy["delegate"],
                "provider":"codex","model":"test"
            }),
        )
        .unwrap();
    assert_eq!(replay["turnId"], original);
    assert_eq!(reopened.settled(&chat, 6).await, deliveries);
    assert_eq!(reopened.view("chats").as_array().unwrap().len(), 4);
    assert_eq!(reopened.view("projects").as_array().unwrap().len(), 3);
}

// On Linux a concurrent fixture child can briefly inherit the node's
// storage lease between fork and exec. Wait for this lock only, before
// starting the new owner or submitting a single additional request.
pub(super) async fn reopen(home: &std::path::Path, config: &Config) -> Store {
    timeout(Duration::from_secs(2), async {
        loop {
            match Store::open(home, config) {
                Ok(store) => break store,
                Err(error) if error.to_string() == "Node storage in use" => {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
                Err(error) => panic!("Failed to reopen the test owner: {error}"),
            }
        }
    })
    .await
    .expect("test owner released its lease")
}

fn publish(value: Value) {
    println!("INF_TEST {value}");
}

// Run with the production desktop and phone page test. There is no public
// listener for test commands. Both sides use the same validated network calls
// as the actual native clients, and only the paired relay uses a loopback port.
#[ignore = "Driven by apps/app-frontend/tests/inf-control.browser.ts"]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn browser_fixture() {
    let (link, changes) = watch::channel(Link::Online);
    let mut pair = Pair::with_link(Some(changes)).await;
    serve_fixture(
        &pair.owner,
        &pair.phone,
        &mut pair.jobs,
        Some((link, &pair.home)),
    )
    .await;
}

async fn serve_fixture(
    desktop_owner: &Owner,
    phone: &Arc<Network>,
    jobs: &mut JoinSet<()>,
    controls: Option<(watch::Sender<Link>, &std::path::Path)>,
) {
    #[derive(Deserialize)]
    struct Request {
        id: u64,
        device: String,
        target: String,
        action: Action,
    }
    let desktop = &desktop_owner.0.network;
    for (device, client) in [(DESKTOP, desktop), (PHONE, phone)] {
        let mut updates = client.subscribe();
        jobs.spawn(async move {
            loop {
                publish(json!({"device":device,"view":&*updates.borrow_and_update()}));
                if updates.changed().await.is_err() {
                    break;
                }
            }
        });
    }
    for line in std::io::stdin().lock().lines() {
        let line = line.unwrap();
        if line == "close" {
            break;
        }
        let req: Request = serde_json::from_str(&line).unwrap();
        if controls.is_none()
            && req.device == DESKTOP
            && req.target == NODE
            && req.action.plugin == "test-graph"
            && req.action.action == "advance"
        {
            let step = req.action.payload.as_u64().unwrap();
            graph_fixture::advance(desktop_owner, step);
            publish(json!({"id": req.id, "result":{"Ok":step}}));
            continue;
        }
        if req.device == DESKTOP && req.action.plugin == "test-link" {
            let (link, _) = controls.as_ref().unwrap();
            let mode = match req.action.action.as_str() {
                "hold" => Link::HoldReplies,
                "drop" => Link::Offline,
                "resume" => Link::Online,
                _ => panic!("invalid test control"),
            };
            link.send(mode).unwrap();
            let online = mode != Link::Offline;
            timeout(
                Duration::from_secs(10),
                phone
                    .subscribe()
                    .wait_for(|view| view.nodes[NODE].online == online),
            )
            .await
            .unwrap()
            .unwrap();
            publish(json!({"id":req.id,"result":{"Ok":online}}));
            continue;
        }
        if req.device == DESKTOP && req.action.plugin == "test-worktrees" {
            let repo = controls.as_ref().unwrap().1.with_file_name("atlas");
            let count = match req.action.action.as_str() {
                "count" => crate::projects::worktrees::fixture::invocations(),
                "switch" => {
                    worktrees::git(&repo, &["branch", "review/ui"]);
                    worktrees::git(&repo, &["symbolic-ref", "HEAD", "refs/heads/review/ui"]);
                    crate::projects::worktrees::fixture::invocations()
                }
                _ => panic!("invalid test control"),
            };
            publish(json!({"id":req.id,"result":{"Ok":count}}));
            continue;
        }
        let client = match req.device.as_str() {
            DESKTOP => desktop.clone(),
            PHONE => phone.clone(),
            _ => panic!("invalid fixture client"),
        };
        jobs.spawn(async move {
            let allowed = matches!(
                (req.action.plugin.as_str(), req.action.action.as_str()),
                (
                    ID,
                    "review" | "confirm" | "decline" | "stop" | "inbox" | "graph" | "configure"
                ) | ("chats", "messages" | "rename" | "pin" | "list" | "archive")
                    | (
                        "providers",
                        "send"
                            | "models"
                            | "history"
                            | "turn"
                            | "commands"
                            | "skills"
                            | "details"
                            | "journal"
                    )
                    | ("plugins", "disable" | "enable")
                    | (
                        "worktrees",
                        "status" | "list" | "preview" | "confirm" | "result"
                    )
                    | ("projects", "list")
            );
            let result = if matches!(req.target.as_str(), NODE | graph_fixture::LAB) && allowed {
                client.dispatch(&req.target, req.action).await
            } else {
                Err(ActionError::Unavailable)
            };
            publish(json!({"id":req.id,"result":result}));
        });
    }
}
