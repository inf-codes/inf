use super::*;

#[tokio::test]
async fn queued_receipt_is_interrupted_on_restart_and_never_resubmitted() {
    let store = Arc::new(Store::memory().unwrap());
    let owner = Node::open(store.clone());
    let (chat, turn) = owner.draft(None).await;
    let due = owner.create(&chat, &turn, plan("source", &["report result", "more"]));
    owner.limit(0);
    owner.tick(due);
    owner.wait(&chat, "status", "queued").await;
    owner.tick(due + 10);
    assert_eq!(owner.messages(&chat).as_array().unwrap().len(), 3);
    drop(owner);
    tokio::task::yield_now().await;
    let owner = Node::open(store);
    owner.tick(due + 100);
    assert_eq!(owner.task()["recent"][0]["error"], "unknown");
    owner.limit(1);
    owner.tick(due + 100_000);
    assert_eq!(owner.messages(&chat).as_array().unwrap().len(), 3);
}

#[test]
fn last_agent_follows_launch_through_queue_cancellation_and_abrupt_runtime_shutdown() {
    for (target, outcome) in [
        ("source", "queued"),
        ("source", "cancelled"),
        ("source", "interrupted"),
        ("source", "completed"),
        ("new", "queued"),
        ("new", "cancelled"),
        ("new", "interrupted"),
        ("new", "completed"),
    ] {
        let store = Arc::new(Store::memory().unwrap());
        let open = || {
            let mut cfg = bridge_config();
            let mut other = cfg.providers[0].clone();
            other.id = "other".into();
            other.args[1] = other.args[1].replace("native-$", "other-$");
            cfg.providers.push(other);
            Node::with_agent(store.clone(), Engine::with_bridge(cfg).unwrap())
        };
        let runtime = || {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap()
        };
        let (source, chat, due, launched, count) = runtime().block_on(async {
            let owner = open();
            let (source, turn) = owner.draft(None).await;
            call(
                &owner.host,
                "providers",
                "send",
                json!({
                    "requestId":new_id().unwrap(), "id":source, "provider":"other",
                    "model":"fixture-model", "text":"make a draft","permissionMode":"full"
                }),
            )
            .unwrap();
            owner.wait(&source, "status", "completed").await;
            assert_eq!(owner.last_run(&source), "other");
            let step = if outcome == "interrupted" {
                "block until stopped"
            } else {
                "first"
            };
            let due = owner.create(&source, &turn, plan(target, &[step, "report result"]));
            assert_eq!(owner.last_run(&source), "other");
            owner.limit(0);
            owner.tick(due);
            let chat = owner.task()["active"]["chatId"]
                .as_str()
                .unwrap()
                .to_owned();
            assert_eq!(chat == source, target == "source");
            owner.wait(&chat, "status", "queued").await;
            let before = if chat == source {
                json!("other")
            } else {
                Value::Null
            };
            assert_eq!(owner.last_run(&chat), before);
            if outcome == "cancelled" {
                let task = owner.task();
                owner.action("pause", json!({"id":task["id"], "version":task["version"]}));
                owner.wait(&chat, "status", "cancelled").await;
                owner.tick(due + 1);
                assert_eq!(owner.last_run(&chat), before);
            } else if outcome != "queued" {
                owner.limit(1);
                if outcome == "interrupted" {
                    owner.wait(&chat, "text", "waiting").await;
                } else {
                    owner.wait(&chat, "status", "completed").await;
                    owner.tick(due + 1);
                    owner.wait(&chat, "status", "completed").await;
                    owner.tick(due + 2);
                    let history = owner.messages(&chat);
                    let last = history.as_array().unwrap().last().unwrap();
                    assert_eq!(last["text"], "resumed");
                }
                assert_eq!(owner.last_run(&chat), "fixture");
            }
            let count = owner.messages(&chat).as_array().unwrap().len();
            (source, chat.clone(), due, owner.last_run(&chat), count)
        });
        // Drop the executor with the process still running or queued. No
        // scheduler cancellation or graceful provider settlement can occur.
        runtime().block_on(async {
            let owner = open();
            assert_eq!(owner.last_run(&chat), launched);
            if source != chat {
                assert_eq!(owner.last_run(&source), "other");
            }
            owner.limit(1);
            owner.tick(due + 10);
            owner.tick(due + 20);
            let job = owner.task();
            let recent = &job["recent"][0];
            match outcome {
                "completed" | "cancelled" => assert_eq!(recent["status"], outcome),
                _ => {
                    assert_eq!(recent["error"], "unknown");
                    assert_eq!(job["paused"], true);
                }
            }
            assert_eq!(owner.messages(&chat).as_array().unwrap().len(), count);
            assert_eq!(owner.last_run(&chat), launched);
        });
    }
}

#[tokio::test]
async fn restart_after_disable_skips_missed_times_even_if_watch_updates_coalesced() {
    let store = Arc::new(Store::memory().unwrap());
    let owner = Node::open(store.clone());
    let (chat, turn) = owner.draft(None).await;
    let once = owner.create(&chat, &turn, plan("source", &["first"]));
    let mut cron = plan("new", &["recurring"]);
    cron["schedule"] = json!({"kind":"cron","expression":"* * * * *"});
    owner.create(&chat, &turn, cron);
    owner.toggle("disable");
    drop(owner);
    let owner = Node::open(store);
    owner.tick(once + 10);
    assert_eq!(
        call(&owner.host, ID, "list", Value::Null),
        Err(ActionError::Unavailable)
    );
    owner.toggle("enable");
    owner.tick(once + 10);
    let tasks = owner.action("list", Value::Null);
    assert_eq!(tasks[1]["paused"], true);
    assert_eq!(tasks[1]["notice"], "skipped");
    assert!(tasks[0]["nextAt"].as_i64().unwrap() > once + 10);
    assert_eq!(owner.messages(&chat).as_array().unwrap().len(), 2);
    assert_eq!(
        owner.host.snapshot().plugins["chats"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}
