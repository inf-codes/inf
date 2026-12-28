use super::*;
use crate::{Plugins, concurrency_limit, node, projects, providers};
use inf_codes_providers::{Config as ProviderConfig, Engine, Kind, ProviderConfig as Fixture};
use inf_codes_sync::Network;
use std::time::Duration;
use tokio::time::timeout;

fn plan(target: &str, steps: &[&str]) -> Value {
    json!({
        "title":"Review build","target":target,"timezone":"Europe/Paris",
        "schedule":{"kind":"delay","minutes":60},"steps":steps
    })
}

fn configured(kind: Kind, script: String) -> ProviderConfig {
    ProviderConfig {
        builtins: false,
        providers: vec![Fixture {
            id: "fixture".into(),
            name: "Synthetic agent".into(),
            kind,
            command: "/bin/sh".into(),
            args: vec!["-c".into(), script],
            ..Default::default()
        }],
        ..Default::default()
    }
}

fn engine() -> Engine {
    let script = include_str!("fixtures/bridge.sh").replace(
        "%PLAN%",
        &plan("source", &["/example review --dry-run", "report result"]).to_string(),
    );
    Engine::with_bridge(configured(Kind::Codex, script)).unwrap()
}

// Reopen all handlers over the same SQLite database, including provider recovery.
struct Node {
    host: Arc<Host>,
    scheduler: Scheduler,
    _network: Network,
}

impl Node {
    fn open(store: Arc<Store>) -> Self {
        Self::with_agent(store, engine())
    }

    fn with_agent(store: Arc<Store>, agent: Engine) -> Self {
        let config = Config::local();
        let mut host = node::identity(&config.id).unwrap();
        projects::install(&mut host, store.clone()).unwrap();
        chats::install(&mut host, store.clone()).unwrap();
        let limits = concurrency_limit::install(&mut host, store.clone()).unwrap();
        let runtime = providers::install(&mut host, store.clone(), agent, limits.clone()).unwrap();
        install(&mut host, store.clone()).unwrap();
        Plugins::new(store.clone(), &config.id)
            .register(&mut host)
            .unwrap();
        let host = Arc::new(host);
        let network = Network::server(host.clone(), config).unwrap();
        limits.connect(&host, &network);
        Self {
            host,
            scheduler: Scheduler::new(store, runtime),
            _network: network,
        }
    }

    fn memory() -> Self {
        Self::open(Arc::new(Store::memory().unwrap()))
    }

    fn action(&self, method: &str, payload: Value) -> Value {
        call(&self.host, ID, method, payload).unwrap()
    }

    fn task(&self) -> Value {
        let list = self.action("list", Value::Null);
        assert_eq!(list.as_array().unwrap().len(), 1);
        list[0].clone()
    }

    fn messages(&self, chat: &str) -> Value {
        call(&self.host, "chats", "messages", json!({"id":chat})).unwrap()["messages"].clone()
    }

    fn tick(&self, at: i64) {
        self.scheduler.tick(&self.host, at).unwrap();
    }

    fn toggle(&self, method: &str) {
        call(&self.host, "plugins", method, json!({"id":ID})).unwrap();
    }

    fn send(&self, chat: &str, prompt: &str) -> String {
        let receipt = call(
            &self.host,
            "providers",
            "send",
            json!({
                "id":chat, "requestId":new_id().unwrap(), "provider":"fixture",
                "model":"fixture-model", "text":prompt, "permissionMode":"full"
            }),
        )
        .unwrap();
        receipt["turnId"].as_str().unwrap().into()
    }

    async fn wait(&self, chat: &str, field: &str, value: &str) {
        let mut rx = self.host.subscribe();
        timeout(
            Duration::from_secs(5),
            rx.wait_for(|snap| snap.plugins["providers"]["turns"][chat][field] == value),
        )
        .await
        .unwrap_or_else(|_| {
            panic!(
                "missing {field}={value}: {}",
                self.host.snapshot().plugins["providers"]["turns"][chat]
            )
        })
        .unwrap();
    }

    fn chat(&self, project: Option<&str>) -> String {
        let chat = call(
            &self.host,
            "chats",
            "create",
            json!({"title":"Build","projectId":project}),
        )
        .unwrap();
        chat["id"].as_str().unwrap().into()
    }

    async fn draft(&self, project: Option<&str>) -> (String, String) {
        let id = self.chat(project);
        let turn = self.send(&id, "make a draft");
        self.wait(&id, "status", "completed").await;
        (id, turn)
    }

    fn create(&self, chat: &str, turn: &str, plan: Value) -> i64 {
        self.action(
            "create",
            json!({"source":chat,"turnId":turn,"plan":plan,"requestId":new_id().unwrap()}),
        )["nextAt"]
            .as_i64()
            .unwrap()
    }
}

#[tokio::test]
async fn native_card_needs_confirmation_and_runs_an_ordered_pipeline_once() {
    let owner = Node::memory();
    let (chat, turn) = owner.draft(None).await;
    assert_eq!(owner.action("list", Value::Null), json!([]));
    let payload = json!({"source":chat,"turnId":turn});
    let card = owner.action("proposal", payload.clone());
    assert_eq!(card["confirmed"], false);
    assert_eq!(card["agent"]["model"], "fixture-model");
    assert!(
        !owner.messages(&chat)[1]["text"]
            .as_str()
            .unwrap()
            .contains("propose_automation")
    );
    let mut save = payload.clone();
    save["proposal"] = json!(true);
    save["plan"] = serde_json::from_str(card["body"].as_str().unwrap()).unwrap();
    let first = owner.action("create", save.clone());
    assert_eq!(owner.action("create", save.clone()), first);
    assert_eq!(owner.action("proposal", payload)["confirmed"], true);
    assert!(owner.host.snapshot().plugins[ID].is_number());
    let due = first["nextAt"].as_i64().unwrap();
    owner.tick(due - 1);
    assert_eq!(owner.messages(&chat).as_array().unwrap().len(), 2);
    owner.tick(due);
    owner.wait(&chat, "status", "completed").await;
    assert_eq!(
        owner.messages(&chat)[2]["text"],
        "/example review --dry-run"
    );
    assert_eq!(owner.messages(&chat)[3]["text"], "resumed-command");
    owner.tick(due + 1);
    owner.wait(&chat, "status", "completed").await;
    for _ in 0..4 {
        owner.tick(due + 2);
    }
    let history = owner.messages(&chat);
    assert_eq!(history.as_array().unwrap().len(), 6);
    assert_eq!(history[4]["text"], "report result");
    assert_eq!(history[5]["text"], "resumed");
    assert_eq!(owner.task()["recent"][0]["status"], "completed");
    assert!(owner.task()["nextAt"].is_null());
    let task = owner.task();
    owner.action("delete", json!({"id":task["id"],"version":task["version"]}));
    assert_eq!(
        call(&owner.host, ID, "create", save),
        Err(ActionError::Unavailable)
    );
    assert_eq!(owner.action("list", Value::Null), json!([]));
}

#[tokio::test]
async fn fresh_chats_keep_project_model_and_one_context_per_coalesced_run() {
    let owner = Node::memory();
    let workspace = std::env::current_dir().unwrap().canonicalize().unwrap();
    let project = call(
        &owner.host,
        "projects",
        "create",
        json!({"path":workspace,"name":"Fixture"}),
    )
    .unwrap();
    let (chat, turn) = owner.draft(project["id"].as_str()).await;
    let mut draft = plan("new", &["/example review --dry-run", "report result"]);
    draft["schedule"] = json!({"kind":"cron","expression":"* * * * *"});
    let due = owner.create(&chat, &turn, draft);
    let at = due + 60_000 * 90;
    owner.tick(at);
    let first = owner.task()["active"]["chatId"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_ne!(first, chat);
    owner.wait(&first, "status", "completed").await;
    assert_eq!(owner.messages(&first)[1]["text"], "fresh-command");
    assert_eq!(
        owner.host.snapshot().plugins["chats"][0]["projectId"],
        project["id"]
    );
    owner.tick(at + 1);
    owner.wait(&first, "status", "completed").await;
    assert_eq!(owner.messages(&first)[3]["text"], "resumed");
    owner.tick(at + 2);
    assert_eq!(owner.task()["nextAt"], at + 60_000);
    assert_eq!(
        owner.host.snapshot().plugins["chats"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    owner.tick(at + 60_000);
    let next = owner.task()["active"]["chatId"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_ne!(first, next);
    owner.wait(&next, "status", "completed").await;
    assert_eq!(owner.messages(&next)[1]["text"], "fresh-command");
    assert_eq!(owner.messages(&chat).as_array().unwrap().len(), 2);
    owner.tick(at + 60_001);
    owner.wait(&next, "status", "completed").await;
    owner.tick(at + 60_002);
    call(
        &owner.host,
        "projects",
        "delete",
        json!({"id":project["id"]}),
    )
    .unwrap();
    owner.tick(at + 120_000);
    assert_eq!(owner.task()["recent"][0]["error"], "unavailable");
    assert_eq!(
        owner.host.snapshot().plugins["chats"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
}

#[tokio::test]
async fn permission_failure_cancellation_and_contention_do_not_advance_the_pipeline() {
    for (prompt, reason) in [
        ("require approval", "permission_required"),
        ("break here", "provider_disconnected"),
        ("block until stopped", "cancelled"),
        ("occupied", "busy"),
    ] {
        let owner = Node::memory();
        let (chat, turn) = owner.draft(None).await;
        let due = owner.create(&chat, &turn, plan("source", &[prompt, "report result"]));
        if prompt == "occupied" {
            owner.send(&chat, "hold chat");
        }
        owner.tick(due);
        if prompt == "block until stopped" {
            owner.wait(&chat, "text", "waiting").await;
            let active = owner.task();
            owner.action(
                "pause",
                json!({"id":active["id"],"version":active["version"]}),
            );
            owner.tick(due + 1);
            owner.wait(&chat, "status", "cancelled").await;
        } else if prompt != "occupied" {
            owner.wait(&chat, "status", "failed").await;
        }
        owner.tick(due + 2);
        let task = owner.task();
        assert_eq!(task["recent"][0]["error"], reason, "{prompt}: {task}");
        assert_eq!(task["paused"], true);
        assert!(
            !owner
                .messages(&chat)
                .as_array()
                .unwrap()
                .iter()
                .any(|m| m["text"] == "report result")
        );
        if prompt == "occupied" {
            let turn = owner.host.snapshot().plugins["providers"]["turns"][&chat]["id"].clone();
            call(
                &owner.host,
                "providers",
                "cancel",
                json!({"id":chat,"turnId":turn}),
            )
            .unwrap();
            owner.wait(&chat, "status", "cancelled").await;
        }
    }
}

#[tokio::test]
async fn disabling_during_first_step_cancels_and_prevents_second_step_and_stale_cards() {
    let owner = Node::memory();
    let (chat, turn) = owner.draft(None).await;
    let due = owner.create(
        &chat,
        &turn,
        plan("source", &["block until stopped", "report result"]),
    );
    owner.tick(due);
    owner.wait(&chat, "text", "waiting").await;
    owner.tick(due + 12 * 60_000);
    assert_eq!(owner.messages(&chat).as_array().unwrap().len(), 3);
    owner.toggle("disable");
    owner.tick(due + 12 * 60_000);
    owner.wait(&chat, "status", "cancelled").await;
    owner.tick(due + 12 * 60_000 + 1);
    owner.send(&chat, "while disabled");
    owner.wait(&chat, "status", "completed").await;
    owner.toggle("enable");
    owner.tick(due + 12 * 60_000 + 2);
    assert_eq!(owner.task()["recent"][0]["error"], "disabled");
    assert!(owner.task()["active"].is_null());
    assert_eq!(
        call(
            &owner.host,
            ID,
            "proposal",
            json!({"source":chat,"turnId":turn})
        ),
        Err(ActionError::Unavailable)
    );
    assert!(
        !owner
            .messages(&chat)
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m["text"] == "report result")
    );
}

#[tokio::test]
async fn reenable_between_steps_preserves_the_completed_step_without_launching_another() {
    let owner = Node::memory();
    let (chat, turn) = owner.draft(None).await;
    let due = owner.create(&chat, &turn, plan("source", &["first", "report result"]));
    owner.tick(due);
    owner.wait(&chat, "status", "completed").await;
    owner.toggle("disable");
    owner.toggle("enable");
    owner.tick(due + 1);
    owner.tick(due + 2);
    let task = owner.task();
    let run = &task["recent"][0];
    assert_eq!(run["error"], "disabled");
    assert!(task["nextAt"].is_null());
    assert_eq!(owner.messages(&chat).as_array().unwrap().len(), 4);
    assert_eq!(
        owner.action("history", json!({"id":task["id"], "runId":run["id"]})),
        json!([
            {"text":"first", "status":"completed"},
            {"text":"report result", "status":"cancelled"}
        ])
    );
}

#[tokio::test]
async fn queued_receipt_is_interrupted_on_restart_and_never_resubmitted() {
    let store = Arc::new(Store::memory().unwrap());
    let owner = Node::open(store.clone());
    let (chat, turn) = owner.draft(None).await;
    let due = owner.create(&chat, &turn, plan("source", &["report result", "more"]));
    call(
        &owner.host,
        "concurrency-limit",
        "update",
        json!({"globalLimit":0}),
    )
    .unwrap();
    owner.tick(due);
    owner.wait(&chat, "status", "queued").await;
    owner.tick(due + 10);
    assert_eq!(owner.messages(&chat).as_array().unwrap().len(), 3);
    drop(owner);
    tokio::task::yield_now().await;
    let owner = Node::open(store);
    owner.tick(due + 100);
    assert_eq!(owner.task()["recent"][0]["error"], "unknown");
    call(
        &owner.host,
        "concurrency-limit",
        "update",
        json!({"globalLimit":1}),
    )
    .unwrap();
    owner.tick(due + 100_000);
    assert_eq!(owner.messages(&chat).as_array().unwrap().len(), 3);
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

#[tokio::test]
async fn forks_cannot_reauthorize_a_copied_proposal_and_two_clients_save_only_once() {
    let owner = Node::memory();
    let (chat, turn) = owner.draft(None).await;
    let branch = call(
        &owner.host,
        "providers",
        "fork",
        json!({
            "id":chat, "turnId":turn, "requestId":"fork", "title":"Copy"
        }),
    )
    .unwrap();
    let child = branch["id"].as_str().unwrap();
    owner.wait(child, "status", "completed").await;
    let history = owner.messages(child);
    assert_eq!(history[1]["text"], owner.messages(&chat)[1]["text"]);
    for id in [&history[1]["turnId"], &json!(turn)] {
        assert_eq!(
            call(
                &owner.host,
                ID,
                "proposal",
                json!({"source":child,"turnId":id})
            ),
            Err(ActionError::Unavailable)
        );
        assert_eq!(
            call(
                &owner.host,
                ID,
                "create",
                json!({
                    "source":child,"turnId":id,"proposal":true,"plan":plan("source",&["copy"])
                })
            ),
            Err(ActionError::Unavailable)
        );
    }
    let payload =
        json!({"source":chat,"turnId":turn,"proposal":true,"plan":plan("source",&["one"])});
    let save = || owner.action("create", payload.clone());
    std::thread::scope(|scope| {
        let first = scope.spawn(save);
        assert_eq!(save(), first.join().unwrap());
    });
    let job = owner.task();
    let mut conflicting = payload;
    conflicting["plan"]["title"] = json!("Another title");
    assert_eq!(
        call(&owner.host, ID, "create", conflicting),
        Err(ActionError::Busy)
    );
    let current = json!({"id":job["id"],"version":job["version"]});
    owner.action("pause", current.clone());
    assert_eq!(
        call(&owner.host, ID, "delete", current),
        Err(ActionError::Busy)
    );
    assert_eq!(owner.task()["paused"], true);
}

#[tokio::test]
async fn queued_job_loses_authority_when_the_plugin_is_toggled_before_dequeue() {
    let owner = Node::memory();
    let (chat, turn) = owner.draft(None).await;
    let due = owner.create(&chat, &turn, plan("source", &["report result", "second"]));
    call(
        &owner.host,
        "concurrency-limit",
        "update",
        json!({"globalLimit":0}),
    )
    .unwrap();
    owner.tick(due);
    owner.wait(&chat, "status", "queued").await;
    owner.toggle("disable");
    owner.toggle("enable");
    call(
        &owner.host,
        "concurrency-limit",
        "update",
        json!({"globalLimit":1}),
    )
    .unwrap();
    owner.wait(&chat, "status", "cancelled").await;
    owner.tick(due + 100);
    assert_eq!(owner.task()["recent"][0]["error"], "disabled");
    assert_eq!(owner.messages(&chat).as_array().unwrap().len(), 3);
}

#[tokio::test]
async fn successful_step_is_recovered_once_and_a_changed_chat_stops_the_pipeline() {
    for changed in [false, true] {
        let store = Arc::new(Store::memory().unwrap());
        let owner = Node::open(store.clone());
        let (chat, turn) = owner.draft(None).await;
        let due = owner.create(&chat, &turn, plan("source", &["first", "report result"]));
        drop(owner);
        let owner = Node::open(store.clone());
        let overdue = due + 60_000;
        owner.tick(overdue);
        owner.wait(&chat, "status", "completed").await;
        if changed {
            owner.send(&chat, "make a draft");
            owner.wait(&chat, "status", "completed").await;
        }
        drop(owner);
        let owner = Node::open(store);
        owner.tick(overdue + 1);
        owner.wait(&chat, "status", "completed").await;
        owner.tick(overdue + 2);
        let result = owner.task();
        let history = owner.messages(&chat);
        assert_eq!(history.as_array().unwrap().len(), 6);
        assert_eq!(history[2]["text"], "first");
        if changed {
            assert_eq!(history[4]["text"], "make a draft");
            assert_eq!(result["recent"][0]["error"], "busy");
        } else {
            assert_eq!(history[4]["text"], "report result");
            assert_eq!(result["recent"][0]["status"], "completed");
        }
    }
}

#[tokio::test]
async fn native_codex_skill_turn_offers_a_card_and_resumes_with_safe_launch_options() {
    let draft = plan("source", &["check now"]);
    let script = include_str!("fixtures/codex.sh").replace("%PLAN%", &draft.to_string());
    let agent = Engine::new(configured(Kind::Codex, script)).unwrap();
    let owner = Node::with_agent(Arc::new(Store::memory().unwrap()), agent);
    let chat = owner.chat(None);
    let turn = call(
        &owner.host,
        "providers",
        "send",
        json!({
            "requestId":new_id().unwrap(), "id":chat, "provider":"fixture",
            "text":"$review check later","skills":[{"name":"review","start":0}],
            "model":"fixture-model", "effort":"high", "serviceTier":"fast"
        }),
    )
    .unwrap()["turnId"]
        .clone();
    owner.wait(&chat, "status", "completed").await;
    let card = owner.action("proposal", json!({"source":chat,"turnId":turn}));
    assert_eq!(card["confirmed"], false);
    assert_eq!(card["body"], draft.to_string());
    let due = owner.action(
        "create",
        json!({
            "source":chat,"turnId":turn,"proposal":true,"plan":draft
        }),
    )["nextAt"]
        .as_i64()
        .unwrap();
    owner.tick(due);
    owner.wait(&chat, "status", "completed").await;
    owner.tick(due + 1);
    assert_eq!(owner.task()["recent"][0]["status"], "completed");
    owner.toggle("disable");
    let disabled = call(
        &owner.host,
        "providers",
        "send",
        json!({
            "requestId":new_id().unwrap(), "id":chat, "provider":"fixture","text":"disabled session"
        }),
    )
    .unwrap()["turnId"]
        .clone();
    owner.wait(&chat, "status", "completed").await;
    owner.toggle("enable");
    for turn_id in [turn, disabled] {
        assert_eq!(
            call(
                &owner.host,
                ID,
                "proposal",
                json!({"source":chat,"turnId":turn_id})
            ),
            Err(ActionError::Unavailable)
        );
    }
}

#[tokio::test]
async fn acp_fallback_only_recognizes_original_replies_and_cannot_recurse() {
    let draft = plan("source", &["check once", "truncated answer", "never start"]);
    let block = format!("```automations\n{draft}\n```");
    let script = include_str!("fixtures/acp.sh")
        .replace("%BLOCK%", &json!(block).to_string())
        .replace("%QUOTE%", &json!(format!("A quote:\n{block}")).to_string());
    let agent = Engine::new(configured(Kind::Acp, script)).unwrap();
    let owner = Node::with_agent(Arc::new(Store::memory().unwrap()), agent);
    let chat = owner.chat(None);
    let send = |text: &str| {
        call(&owner.host,"providers","send",json!({
            "requestId":new_id().unwrap(), "id":chat, "provider":"fixture", "model":"fixture-model", "text":text
        })).unwrap()["turnId"].clone()
    };
    let card = |id: &Value| {
        call(
            &owner.host,
            ID,
            "proposal",
            json!({"source":chat,"turnId":id}),
        )
    };
    for prompt in ["a quote".to_owned(), format!("copied user\n{block}")] {
        let turn = send(&prompt);
        owner.wait(&chat, "status", "completed").await;
        assert_eq!(card(&turn), Err(ActionError::Unavailable));
    }
    let turn = send("check this in an hour");
    owner.wait(&chat, "status", "completed").await;
    assert_eq!(card(&turn).unwrap()["body"], draft.to_string());
    assert_eq!(owner.action("list", Value::Null), json!([]));
    let due = owner.action(
        "create",
        json!({
            "source":chat,"turnId":turn,"proposal":true,"plan":draft
        }),
    )["nextAt"]
        .as_i64()
        .unwrap();
    owner.tick(due);
    owner.wait(&chat, "status", "completed").await;
    let transcript = owner.messages(&chat);
    assert_eq!(transcript[7]["text"], block);
    assert_eq!(
        card(&transcript[7]["turnId"]),
        Err(ActionError::Unavailable)
    );
    owner.tick(due + 1);
    owner.wait(&chat, "status", "failed").await;
    owner.tick(due + 2);
    assert_eq!(owner.task()["recent"][0]["step"], 1);
    assert_eq!(owner.task()["paused"], true);
    assert!(
        !owner
            .messages(&chat)
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m["text"] == "never start")
    );
    owner.toggle("disable");
    let disabled = send("disabled session");
    owner.wait(&chat, "status", "completed").await;
    owner.toggle("enable");
    assert_eq!(card(&disabled), Err(ActionError::Unavailable));
}

#[tokio::test]
async fn run_history_keeps_original_steps_across_edits_and_bounds_list_responses() {
    let owner = Node::memory();
    let (chat, turn) = owner.draft(None).await;
    let due = owner.create(
        &chat,
        &turn,
        plan("source", &["one", "require approval", "three"]),
    );
    owner.tick(due);
    owner.wait(&chat, "status", "completed").await;
    owner.tick(due + 1);
    owner.wait(&chat, "status", "failed").await;
    owner.tick(due + 2);
    let task = owner.task();
    let run = &task["recent"][0];
    assert_eq!(run["error"], "permission_required");
    assert_eq!(run["step"], 1);
    assert_eq!(run["total"], 3);
    assert!(run.get("instructions").is_none());
    let target = json!({"id":task["id"],"version":task["version"]});
    assert_eq!(
        call(&owner.host, ID, "resume", target.clone()),
        Err(ActionError::InvalidPayload)
    );
    let mut request = target;
    request["plan"] = plan("source", &["new"]);
    assert_eq!(
        call(&owner.host, ID, "edit", request.clone()),
        Err(ActionError::InvalidPayload)
    );
    let restart = owner.action("restart", request.clone());
    assert_eq!(
        call(&owner.host, ID, "restart", request),
        Err(ActionError::Busy)
    );
    assert_eq!(
        owner.action("history", json!({"id":task["id"],"runId":run["id"]})),
        json!([
            {"status":"completed","text":"one"},
            {"status":"failed","text":"require approval"},
            {"status":"not_started","text":"three"}
        ])
    );
    assert_eq!(owner.task()["paused"], false);
    let next = restart["nextAt"].as_i64().unwrap();
    let previous = owner.messages(&chat).as_array().unwrap().len();
    owner.tick(next - 1);
    assert_eq!(owner.messages(&chat).as_array().unwrap().len(), previous);
    owner.tick(next);
    owner.wait(&chat, "status", "completed").await;
    assert_eq!(owner.messages(&chat)[previous]["text"], "new");
    assert_eq!(
        call(
            &owner.host,
            ID,
            "history",
            json!({"id":task["id"],"runId":"other"})
        ),
        Err(ActionError::Unavailable)
    );
}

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
    create(&store,&owner.host,json!({"source":chat,"turnId":turn,"requestId":new_id().unwrap(),"plan":plan("source",&["report result"])}),synthetic_now).unwrap();
    drop(owner);
    tokio::task::yield_now().await;
    let storage = if let Some(path) = folder {
        drop(store);
        Store::open(&path, &config).unwrap()
    } else {
        Arc::try_unwrap(store).ok().expect("released fixture")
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
}
