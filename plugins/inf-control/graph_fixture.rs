//! Two synthetic owners deliberately reuse chat and task IDs. History is
//! preloaded in private, temporary SQLite databases, without running a model.
use super::*;

pub(super) const LAB: &str = "lab";

fn seed(owner: &Owner, label: &str, live: bool) {
    let copy: Value = serde_json::from_str(include_str!("graph.fixture.ru.json")).unwrap();
    let grant = Grant::read(&owner.0.host).unwrap();
    let store = owner.0.plugins.storage_lease().upgrade().unwrap();
    let began = now();
    let workers = if label == LAB { 9 } else { 17 };
    let names = if live {
        std::iter::once("owner")
            .chain(std::iter::repeat_n("reviewer", workers))
            .collect()
    } else {
        vec![
            "owner", "worker", "worker", "long", "archived", "distinct", "history",
        ]
    };
    let chats: Vec<Chat> = names
        .iter()
        .enumerate()
        .map(|(i, name)| {
            let title = copy[*name].as_str().unwrap();
            let title = if *name == "reviewer" {
                format!("{title} {i}")
            } else {
                title.into()
            };
            serde_json::from_value(json!({
                "id":format!("{i:032x}"),"title":title,"updatedAt":began,
                "archived":*name=="archived"
            }))
            .unwrap()
        })
        .collect();
    owner
        .call(
            "devices",
            "profile",
            json!({"name":copy[label],"icon":"laptop"}),
        )
        .unwrap();
    store
        .update(&owner.0.host, "chats", |state: &mut Vec<Chat>| {
            state.clone_from(&chats);
            Ok(Value::Null)
        })
        .unwrap();
    let endpoint = |id: usize| {
        json!({
            "id":chats[id].id,"title":chats[id].title,"project":null,"anchor":0,
            "agent":{"provider":"codex","model":"test"}
        })
    };
    let text = |index: u32| {
        format!(
            "{} · {} {index}",
            copy[label].as_str().unwrap(),
            copy["message"].as_str().unwrap()
        )
    };
    store
        .update_with_tx(&owner.0.host, ID, |state: &mut Settings, tx| {
            let send =
                |root: u32, index: u32, worker: usize, reply: bool, line: u32, status: &str| {
                    let (from, to) = if reply { (worker, 0) } else { (0, worker) };
                    let id = random_id().unwrap();
                    let root = format!("chain-{root}");
                    let task = format!("{index:06x}{index:026x}");
                    let ticket = json!({
                        "id":id,"task":{"id":task,"root":root,"began":began,"grant":grant,
                        "owner":endpoint(0),"worker":endpoint(worker)},
                        "from":chats[from].id,"to":chats[to].id,"text":text(line)
                    });
                    tx.execute(
                        "INSERT INTO inf_control_mail(id,root,task,source,destination,status,data)
                 VALUES (?1,?2,?3,?4,?5,?6,?7)",
                        params![
                            id,
                            root,
                            task,
                            chats[from].id,
                            chats[to].id,
                            status,
                            ticket.to_string()
                        ],
                    )
                    .unwrap();
                };
            state.revision += 1;
            if live {
                for worker in 1..=workers as u32 {
                    send(2, worker, worker as usize, false, worker, "pending");
                }
                return Ok(Value::Null);
            }
            for index in 10..36 {
                send(index, index, 6, false, index, "completed");
            }
            send(1, 1, 1, false, 1, "completed");
            send(1, 2, 1, false, 2, "completed");
            for index in 3..=128 {
                send(
                    1,
                    if index % 4 < 2 { 1 } else { 2 },
                    1,
                    index % 2 == 1,
                    index,
                    "completed",
                );
            }
            for worker in 2..=5 {
                send(
                    1,
                    worker + 1,
                    worker as usize,
                    false,
                    128 + worker,
                    if worker == 5 { "failed" } else { "completed" },
                );
            }
            Ok(Value::Null)
        })
        .unwrap();
}

// Advance one real journal revision per test command. Each assignment and
// its reply move through the same states as a provider delivery.
pub(super) fn advance(owner: &Owner, step: u64) {
    assert!((1..=85).contains(&step));
    let worker = (step - 1) / 5 + 1;
    let stage = (step - 1) % 5;
    let task = format!("{worker:06x}{worker:026x}");
    owner.0.plugins.storage_lease().upgrade().unwrap()
        .update_with_tx(&owner.0.host, ID, |state: &mut Settings, tx| {
            let changed = if stage == 2 {
                tx.execute(
                    "INSERT INTO inf_control_mail(id,root,task,source,destination,status,data)
                     SELECT ?1,root,task,destination,source,'pending',
                        json_set(data,'$.id',?1,'$.from',destination,'$.to',source)
                     FROM inf_control_mail WHERE root='chain-2' AND task=?2 AND status='completed'",
                    params![random_id().unwrap(), task]
                )
            } else {
                let (old, next) = if stage == 0 || stage == 3 {
                    ("pending", "admitted")
                } else if step == 85 {
                    // The last update is distinct from every prior revision.
                    ("admitted", "failed")
                } else {
                    ("admitted", "completed")
                };
                tx.execute(
                    "UPDATE inf_control_mail SET status=?1 WHERE root='chain-2' AND task=?2 AND status=?3",
                    params![next, task, old],
                )
            }.unwrap();
            assert_eq!(changed, 1);
            state.revision += 1;
            Ok(Value::Null)
        }).unwrap();
}

#[ignore = "Driven by apps/app-frontend/tests/agent-graph.browser.ts"]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn owners() {
    serve(false).await
}

#[ignore = "Driven by apps/app-frontend/tests/agent-graph-live.browser.ts"]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn stream() {
    serve(true).await
}

async fn serve(live: bool) {
    let mut jobs = JoinSet::new();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let relay = format!("ws://{}/v1/state", listener.local_addr().unwrap());
    let keys = json!([
        {"left":"1".repeat(64),"right":"2".repeat(64)},
        {"left":"3".repeat(64),"right":"4".repeat(64)},
        {"left":"5".repeat(64),"right":"6".repeat(64)}
    ]);
    let router = Relay::new(&keys.to_string()).unwrap();
    jobs.spawn(async move { router.serve(listener).await.unwrap() });
    let kind = |id: &str| if id == PHONE { "phone" } else { "server" };
    let peer = |id: &str, token: &str, key: &str| {
        json!({
            "id":id,"kind":kind(id),"token":token.repeat(64),"key":key.repeat(64)
        })
    };
    let config = |id: &str, peers: Value| {
        json!({
            "id":id,"kind":kind(id),"group":"a".repeat(32),"relay":relay,"peers":peers
        })
    };
    let setup = |id: &str, peers: Value| {
        let config = serde_json::from_value(config(id, peers)).unwrap();
        let owner = start(&config, Store::memory().unwrap());
        seed(&owner, id, live);
        owner
    };
    let desktop = setup(NODE, json!([peer(PHONE, "1", "b"), peer(LAB, "3", "c")]));
    let lab = setup(LAB, json!([peer(NODE, "4", "c"), peer(PHONE, "5", "d")]));
    let mobile = config(PHONE, json!([peer(NODE, "2", "b"), peer(LAB, "6", "d")]));
    let link = BASE64_URL_SAFE_NO_PAD.encode(mobile.to_string());
    let url = Url::parse(&format!("inf.codes://pair#{link}")).unwrap();
    let phone = Arc::new(Network::mobile(&url).unwrap());
    for network in [&desktop.0.network, &lab.0.network, &phone] {
        jobs.spawn(network.clone().run());
    }
    for client in [&desktop.0.network, &phone] {
        timeout(
            Duration::from_secs(8),
            client.subscribe().wait_for(|view| {
                [NODE, LAB]
                    .iter()
                    .all(|node| view.nodes[*node].online && view.nodes[*node].snapshot.is_some())
            }),
        )
        .await
        .unwrap()
        .unwrap();
    }
    serve_fixture(&desktop, &phone, &mut jobs, None).await;
}
