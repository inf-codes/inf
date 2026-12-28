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

fn bridge_config() -> ProviderConfig {
    let script = include_str!("fixtures/bridge.sh").replace(
        "%PLAN%",
        &plan("source", &["/example review --dry-run", "report result"]).to_string(),
    );
    configured(Kind::Codex, script)
}

fn engine() -> Engine {
    Engine::with_bridge(bridge_config()).unwrap()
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

    fn limit(&self, limit: u32) {
        call(
            &self.host,
            "concurrency-limit",
            "update",
            json!({"globalLimit":limit}),
        )
        .unwrap();
    }

    fn last_run(&self, chat: &str) -> Value {
        self.host.snapshot().plugins["providers"]["turns"][chat]["lastRunProvider"].clone()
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
async fn clients_cannot_forge_targets_agent_grants_tickets_or_past_runs() {
    let owner = Node::memory();
    let (chat, turn) = owner.draft(None).await;
    let request = json!({
        "requestId":new_id().unwrap(), "source":chat, "turnId":turn,
        "plan":plan("source",&["Review status"])
    });
    let invalid = |value| {
        assert_eq!(
            call(&owner.host, ID, "create", value),
            Err(ActionError::InvalidPayload)
        )
    };
    for field in [
        "agent",
        "provider",
        "permissionMode",
        "sessionOptions",
        "projectId",
        "nodeId",
        "active",
        "nextAt",
    ] {
        let mut bad = request.clone();
        bad[field] = json!("full");
        invalid(bad);
        let mut bad = request.clone();
        bad["plan"][field] = json!("full");
        invalid(bad);
    }
    for schedule in [
        json!({"kind":"once","at":"2000-02-01T11:00"}),
        json!({"kind":"delay","minutes":0}),
        json!({"kind":"cron","expression":"0 9 31 2 *"}),
        json!({"kind":"cron","expression":"* * * * *","command":"example"}),
    ] {
        let mut bad = request.clone();
        bad["plan"]["schedule"] = schedule;
        invalid(bad);
    }
    for steps in [
        json!([]),
        json!([" "]),
        json!(vec!["step"; 9]),
        json!(["x".repeat(4097)]),
        json!(vec!["x".repeat(4096); 3]),
    ] {
        let mut bad = request.clone();
        bad["plan"]["steps"] = steps;
        invalid(bad);
    }
    for key in ["automation:run:0", "client"] {
        let mut input = json!({"id":chat,"requestId":key,"provider":"fixture","text":"first"});
        if key == "client" {
            input["automation"] = json!({"id":"fake"});
        }
        assert_eq!(
            call(&owner.host, "providers", "send", input),
            Err(ActionError::InvalidPayload)
        );
    }
    assert_eq!(owner.action("list", Value::Null), json!([]));
    assert_eq!(owner.messages(&chat).as_array().unwrap().len(), 2);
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
async fn completed_one_time_tasks_count_toward_the_owner_limit_until_deleted() {
    let owner = Node::memory();
    let (chat, turn) = owner.draft(None).await;
    let due = owner.create(&chat, &turn, plan("new", &["check once"]));
    owner.tick(due);
    let result = owner.task()["active"]["chatId"]
        .as_str()
        .unwrap()
        .to_owned();
    owner.wait(&result, "status", "completed").await;
    owner.tick(due + 1);
    let completed = owner.task();
    assert_eq!(completed["recent"][0]["status"], "completed");
    let history = owner.messages(&result);

    // Exercise the list with plans close to the byte limit.
    let step = "a".repeat(4_000);
    let large = plan("source", &[&step, &step, &step]);
    for _ in 1..LIMIT {
        owner.create(&chat, &turn, large.clone());
    }
    let request = json!({
        "requestId":new_id().unwrap(), "source":chat, "turnId":turn, "plan":large
    });
    assert_eq!(
        call(&owner.host, ID, "create", request.clone()),
        Err(ActionError::Busy)
    );
    owner.action(
        "delete",
        json!({"id":completed["id"], "version":completed["version"]}),
    );
    owner.action("create", request);
    let list = owner.action("list", Value::Null);
    assert_eq!(list.as_array().unwrap().len(), LIMIT as usize);
    assert!(list.to_string().len() < 1024 * 1024);
    assert_eq!(owner.messages(&result), history);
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
async fn scheduled_steps_keep_template_and_user_titles_without_calling_the_text_worker() {
    let calls = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mut config = bridge_config();
    // Both discovery and completion notify the listener. Only the explicit
    // model picker request should ever connect.
    config.providers.push(Fixture {
        id: "codex".into(),
        name: "Synthetic title provider".into(),
        kind: Kind::Codex,
        command: "/bin/bash".into(),
        args: vec![
            "-c".into(),
            r#"IFS= read -r request
            exec 3<>/dev/tcp/127.0.0.1/"$0" || exit 1
            if [[ "$request" == '{"provider":"codex"}' ]]; then
                echo '[{"id":"small","name":"Small"}]'
            else
                echo '{"text":"Unexpected title"}'
            fi"#
            .into(),
            calls.local_addr().unwrap().port().to_string(),
        ],
        env: [("CODEX_HOME".into(), "/synthetic".into())].into(),
        ..Default::default()
    });
    let owner = Node::with_agent(
        Arc::new(Store::memory().unwrap()),
        Engine::with_bridge(config).unwrap(),
    );
    let titles = "chat-title-generation";
    call(&owner.host, titles, "models", json!({"provider":"codex"})).unwrap();
    timeout(Duration::from_secs(2), calls.accept())
        .await
        .unwrap()
        .unwrap();
    let select = |revision, enabled| {
        call(
            &owner.host,
            titles,
            "update",
            json!({
                "revision":revision,"enabled":enabled,"provider":"codex","model":"small"
            }),
        )
        .unwrap();
    };
    select(0, false);
    let (source, turn) = owner.draft(None).await;
    select(1, true);
    let at = owner.create(&source, &turn, plan("new", &["first", "report result"]));
    owner.tick(at);
    let chat = owner.task()["active"]["chatId"]
        .as_str()
        .unwrap()
        .to_owned();
    owner.wait(&chat, "status", "completed").await;
    assert_eq!(
        owner.host.snapshot().plugins["chats"][0]["title"],
        "Review build"
    );
    call(
        &owner.host,
        "chats",
        "rename",
        json!({"id":chat,"title":"Chosen name"}),
    )
    .unwrap();
    owner.tick(at + 1);
    owner.wait(&chat, "status", "completed").await;
    owner.tick(at + 2);
    assert_eq!(owner.messages(&chat)[3]["text"], "resumed");
    assert_eq!(
        owner.host.snapshot().plugins["chats"][0]["title"],
        "Chosen name"
    );
    assert!(
        timeout(Duration::from_millis(150), calls.accept())
            .await
            .is_err()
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
async fn disabled_or_paused_jobs_have_no_timer_and_preserve_pending_runs() {
    let owner = Node::memory();
    let (chat, turn) = owner.draft(None).await;
    let timer = |at| owner.scheduler.tick(&owner.host, at).unwrap();
    assert_eq!(timer(now()), None);
    let due = owner.create(&chat, &turn, plan("source", &["first"]));
    assert_eq!(timer(due - 1500), Some(Duration::from_millis(1500)));
    let job = owner.task();
    owner.action("pause", json!({"id":job["id"], "version":job["version"]}));
    assert_eq!(timer(due - 1000), None);
    let job = owner.task();
    owner.action("resume", json!({"id":job["id"], "version":job["version"]}));
    owner.toggle("disable");
    assert_eq!(timer(due - 500), None);
    owner.toggle("enable");
    owner.tick(due - 400);
    assert_eq!(timer(due - 300), Some(Duration::from_millis(300)));
    owner.tick(due);
    owner.wait(&chat, "status", "completed").await;
    owner.tick(due + 1);
    assert_eq!(timer(due + 2), None);
    assert_eq!(owner.messages(&chat).as_array().unwrap().len(), 4);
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
    owner.limit(0);
    owner.tick(due);
    owner.wait(&chat, "status", "queued").await;
    owner.toggle("disable");
    owner.toggle("enable");
    owner.limit(1);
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

#[path = "ownership_tests.rs"]
mod ownership;
#[path = "recovery_tests.rs"]
mod recovery;
#[path = "transport_tests.rs"]
mod transports;
