//! Real provider turns with a synthetic peer. Gates allow the test to order
//! the two completions without relying on process launch or sleep timings.
use super::*;
use std::{fs, path::PathBuf};

fn script(scenario: Value) -> String {
    format!("test:{scenario}")
}

fn start(title: &str, message: &str) -> Value {
    json!({"action":"start", "title":title, "message":message})
}

fn report(message: &str) -> Value {
    json!({"action":"reply", "message":message, "final":true})
}

fn worker(command: Value) -> String {
    script(json!({"checkWorker":true, "commands":[command, command]}))
}

impl Owner {
    fn configure_control(&self, field: &str, value: Value) -> Value {
        let settings = self.view(ID);
        json!({
            "nodeId":self.view("node")["id"], "scope":self.view("settings")["scope"],
            "epoch":settings["epoch"], "revision":settings["revision"], field:value
        })
    }

    pub(super) fn set_archive(&self, enabled: bool) -> Value {
        self.call(
            ID,
            "configure",
            self.configure_control("autoArchive", json!(enabled)),
        )
        .unwrap()
    }

    fn row(&self, name: &str) -> Value {
        self.view("chats")
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["title"] == name)
            .cloned()
            .unwrap_or_default()
    }

    async fn until(&self, done: impl Fn() -> bool) {
        let mut updates = self.0.host.subscribe();
        tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                updates.borrow_and_update();
                if done() {
                    break;
                }
                updates.changed().await.unwrap();
            }
        })
        .await
        .unwrap_or_else(|_| {
            panic!(
                "missing transition: {} {}",
                self.view("chats"),
                self.view("providers")["turns"]
            )
        });
    }

    pub(super) async fn archived(&self, name: &str) {
        self.until(|| self.row(name)["archived"] == true).await;
    }

    fn archive_project(&self) -> (PathBuf, String) {
        let repo = worktrees::repository("archive");
        let project = self
            .call("projects", "create", json!({"name":"Archive", "path":repo}))
            .unwrap();
        (repo, self.chat("Coordinator", project["id"].as_str()))
    }

    fn assign(&self, chat: &str, commands: Value) -> String {
        self.send(chat, "codex", &script(json!({"commands":commands})))
    }
}

#[test]
fn legacy_limits_survive_upgrade_and_changes_from_both_client_versions() {
    let store = Store::memory().unwrap();
    let legacy = json!({"revision":12, "limit":16, "epoch":3});
    store
        .with_connection(|db| {
            db.execute(
                "INSERT INTO state(plugin,value) VALUES (?1,?2)",
                params![ID, legacy.to_string()],
            )
        })
        .unwrap();
    let owner =
        Owner(Server::new(Config::local(), store, Engine::empty(), None, |_| Ok(())).unwrap());
    assert_eq!(
        owner.view(ID),
        json!({"revision":12,"limit":16,"epoch":3,"autoArchive":false,"archiveRevision":0,"supportsUnlimited":true})
    );
    let stale = owner.configure_control("limit", json!(4));
    let old_toggle = owner.configure_control("autoArchive", json!(false));
    let changed = owner.set_archive(true);
    assert_eq!(
        changed,
        json!({"revision":13,"limit":16,"epoch":3,"autoArchive":true,"archiveRevision":13,"supportsUnlimited":true})
    );
    assert_eq!(owner.set_archive(true), changed);
    assert_eq!(owner.call(ID, "configure", stale), Err(ActionError::Busy));
    assert_eq!(
        owner.call(ID, "configure", old_toggle),
        Err(ActionError::Busy)
    );
    let mut both = owner.configure_control("limit", json!(4));
    both["autoArchive"] = json!(false);
    assert_eq!(
        owner.call(ID, "configure", both),
        Err(ActionError::InvalidPayload)
    );
    for (field, invalid) in [
        ("autoArchive", json!("true")),
        ("nodeId", json!("other")),
        ("scope", json!("other")),
    ] {
        let mut bad = owner.configure_control("autoArchive", json!(false));
        bad[field] = invalid;
        assert!(owner.call(ID, "configure", bad).is_err());
    }
    let limit = owner
        .call(ID, "configure", owner.configure_control("limit", json!(4)))
        .unwrap();
    assert_eq!(
        limit,
        json!({"revision":14,"limit":4,"epoch":4,"autoArchive":true,"archiveRevision":13,"supportsUnlimited":true})
    );
    assert_eq!(
        owner.set_archive(false),
        json!({"revision":15,"limit":4,"epoch":4,"autoArchive":false,"archiveRevision":15,"supportsUnlimited":true})
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn only_an_explicit_worker_final_on_a_new_start_can_archive() {
    let owner = Owner::with("bridge");
    let chat = owner.chat("Coordinator", None);
    assert_eq!(owner.view(ID)["autoArchive"], false);
    let final_message = worker(report("done"));
    owner.assign(&chat, json!([start("Before", &final_message)]));
    owner.settled(&chat, 2).await;
    assert_eq!(owner.row("Before")["archived"], false);
    owner.set_archive(true);
    let existing = owner.chat("Existing", None);
    owner.assign(
        &chat,
        json!([
            start("Question", &worker(json!({"action":"reply","message":"done"}))),
            start("Silent", "done"),
            {"action":"create","title":"Empty"},
            {"action":"send","chat":"Existing","message":final_message},
            {"action":"send","chat":"Empty","message":final_message},
        ]),
    );
    owner.settled(&chat, 9).await;
    let task = owner
        .inbox(&chat)
        .into_iter()
        .find(|row| row["targetId"] == existing)
        .unwrap()["taskId"]
        .clone();
    let denied = owner
        .commands(
            &chat,
            "codex",
            json!([
                {"action":"reply","task":task,"message":"invalid","final":true},
                {"action":"send","chat":"Existing","message":"invalid","final":true},
                {"action":"reply","task":task,"message":"invalid","final":"true"}
            ]),
        )
        .await;
    assert!(
        denied["replies"]
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["error"].is_string())
    );
    assert_eq!(owner.inbox(&chat).len(), 9);
    assert!(
        owner
            .view("chats")
            .as_array()
            .unwrap()
            .iter()
            .all(|row| row["archived"] == false)
    );
    let others = owner.messages(&existing);
    assert_eq!(others.len(), 2);
    assert_eq!(owner.row("Question")["messageCount"], 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn either_side_can_finish_last_and_restoring_beats_replay() {
    for gate in ["owner", "worker"] {
        let owner = Owner::with("bridge");
        let (repo, chat) = owner.archive_project();
        owner.set_archive(true);
        let answer = if gate == "owner" {
            script(json!({"gate":gate}))
        } else {
            "done early".into()
        };
        let command = report(&answer);
        let mut scenario = json!({"checkWorker":true,"commands":[command, command]});
        if gate == "worker" {
            scenario["gate"] = json!(gate);
        }
        let start = start("Worker", &script(scenario));
        let request = json!({
            "id":chat, "requestId":"dispatch", "provider":"codex","model":"test",
            "text":script(json!({"commands":[start,start]}))
        });
        let first = owner.call("providers", "send", request.clone()).unwrap();
        owner
            .until(|| {
                let rows = owner.inbox(&chat);
                rows.len() == 2
                    && rows.iter().all(|row| {
                        let waiting = (row["incoming"] == true) == (gate == "owner");
                        row["status"] == if waiting { "admitted" } else { "completed" }
                    })
            })
            .await;
        let worker = owner.row("Worker");
        assert_eq!(worker["archived"], false);
        let id = worker["id"].as_str().unwrap();
        fs::write(repo.with_file_name(format!("release-{gate}")), "").unwrap();
        owner.archived("Worker").await;
        let rows = owner.settled(&chat, 2).await;
        assert_eq!(rows[0]["final"], true);
        assert!(rows[1].get("final").is_none());
        assert_eq!(rows[0]["used"], 2);
        assert_eq!(rows[0]["text"], answer);
        assert_eq!(owner.row("Coordinator")["archived"], false);
        let before = owner.messages(id);
        owner
            .call("chats", "archive", json!({"id":id,"archived":false}))
            .unwrap();
        let replay = owner.call("providers", "send", request).unwrap();
        assert_eq!(first["turnId"], replay["turnId"]);
        assert_eq!(owner.inbox(&chat), rows);
        assert_eq!(owner.messages(id), before);
        assert_eq!(owner.row("Worker")["archived"], false);
        assert_eq!(worktrees::git(&repo, &["branch", "--show-current"]), "main");
        assert_eq!(worktrees::git(&repo, &["status", "--porcelain"]), "");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn a_busy_send_and_two_new_assignments_share_one_budget_without_duplicates() {
    let owner = Owner::with("bridge");
    let (repo, chat) = owner.archive_project();
    owner.call(ID, "configure", owner.settings(8)).unwrap();
    owner.set_archive(true);
    let busy = owner.chat("Existing", owner.row("Coordinator")["projectId"].as_str());
    owner.send(&busy, "codex", &script(json!({"gate":"worker"})));
    owner.wait(&busy, |t| t["status"] == "running").await;
    let send = json!({"action":"send","chat":"Existing","message":"workspace"});
    let first = start("First", &worker(report("done first")));
    let second = start("Second", &worker(report("done second")));
    owner.assign(&chat, json!([send, send, first, first, second, second]));
    owner
        .until(|| {
            let rows = owner.inbox(&chat);
            rows.iter()
                .any(|r| r["targetId"] == busy && r["status"] == "pending")
                && owner.row("First")["id"].is_string()
        })
        .await;
    fs::write(repo.with_file_name("release-worker"), "").unwrap();
    owner.archived("First").await;
    owner.archived("Second").await;
    let rows = owner.settled(&chat, 5).await;
    assert!(rows.iter().all(|row| row["used"] == 5 && row["limit"] == 8));
    assert_eq!(rows.iter().filter(|row| row["targetId"] == busy).count(), 1);
    assert_eq!(owner.view("chats").as_array().unwrap().len(), 4);
    assert_eq!(owner.row("Existing")["archived"], false);
    assert_eq!(owner.row("Existing")["messageCount"], 4);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn a_follow_up_needs_a_new_final_and_sibling_reports_wait_for_the_entire_queue() {
    let owner = Owner::with("bridge");
    let (repo, chat) = owner.archive_project();
    owner
        .call(ID, "configure", owner.configure_control("limit", json!(16)))
        .unwrap();
    owner.set_archive(true);
    let follow_up = |message: &str| {
        worker(report(&script(json!({"commands":[
            {"action":"reply","message":message},
            {"action":"reply","message":"forged","final":true}
        ]}))))
    };
    let sibling = script(json!({"commands":[report("done sibling")],"gate":"sibling"}));
    owner.assign(
        &chat,
        json!([
            start("Continue", &follow_up(&worker(report("done second")))),
            start("Unfinished", &follow_up("workspace")),
            start("Sibling", &sibling)
        ]),
    );
    // Three starts, three reports, two follow-ups and a second report.
    // The owner cannot forge a final, so only nine deliveries are possible.
    owner
        .until(|| {
            let rows = owner.inbox(&chat);
            rows.len() == 9
                && rows
                    .iter()
                    .filter(|row| row["status"] == "completed")
                    .count()
                    == 8
        })
        .await;
    for name in ["Continue", "Unfinished", "Sibling"] {
        assert_eq!(owner.row(name)["archived"], false);
    }
    fs::write(repo.with_file_name("release-sibling"), "").unwrap();
    owner.archived("Continue").await;
    owner.archived("Sibling").await;
    assert_eq!(owner.row("Unfinished")["archived"], false);
    assert_eq!(owner.row("Unfinished")["messageCount"], 4);
    assert_eq!(owner.row("Continue")["messageCount"], 4);
    assert_eq!(
        owner
            .settled(&chat, 9)
            .await
            .iter()
            .filter(|row| row["final"] == true)
            .count(),
        4
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn a_follow_up_rejected_by_the_message_limit_keeps_the_worker_open() {
    let owner = Owner::with("bridge");
    let chat = owner.chat("Coordinator", None);
    owner
        .call(ID, "configure", owner.configure_control("limit", json!(4)))
        .unwrap();
    owner.set_archive(true);
    let ask = |question: &str| script(json!({"commands":[{"action":"reply","message":question}]}));
    let next = worker(report(&ask("More work")));
    let first = worker(report(&ask(&next)));
    owner.assign(&chat, json!([start("Needs follow-up", &first)]));
    let deliveries = owner.settled(&chat, 4).await;
    assert!(deliveries.iter().all(|row| row["used"] == 4));
    let messages = owner.messages(&chat);
    let result: Value =
        serde_json::from_str(messages.last().unwrap()["text"].as_str().unwrap()).unwrap();
    assert_eq!(result["replies"][0]["error"], EXPIRED);
    owner.assign(&chat, json!([start("Next", &worker(report("done")))]));
    owner.archived("Next").await;
    assert_eq!(owner.row("Needs follow-up")["archived"], false);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn toggling_the_preference_during_delivery_never_rearms_existing_work() {
    for initially_enabled in [false, true] {
        let owner = Owner::with("bridge");
        let (repo, chat) = owner.archive_project();
        let settings = owner.set_archive(initially_enabled);
        let before_delivery = owner.configure_control("autoArchive", json!(!initially_enabled));
        let message = worker(report(&script(json!({"gate":"owner"}))));
        owner.assign(&chat, json!([start("Worker", &message)]));
        owner
            .until(|| {
                let rows = owner.inbox(&chat);
                rows.len() == 2
                    && rows[0]["status"] == "admitted"
                    && rows[1]["status"] == "completed"
            })
            .await;
        owner.call(ID, "configure", before_delivery).unwrap();
        let changed = owner.set_archive(true);
        assert_eq!(settings["epoch"], changed["epoch"]);
        assert_eq!(settings["limit"], changed["limit"]);
        fs::write(repo.with_file_name("release-owner"), "").unwrap();
        let rows = owner.settled(&chat, 2).await;
        assert!(
            rows.iter()
                .all(|row| row["stopped"] == false && row["used"] == 2)
        );
        owner.assign(&chat, json!([start("Next", &message)]));
        owner.archived("Next").await;
        assert_eq!(owner.row("Worker")["archived"], false);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn manual_edits_and_reuse_during_coordinator_review_take_precedence() {
    let owner = Owner::with("bridge");
    let (repo, chat) = owner.archive_project();
    owner
        .call(ID, "configure", owner.configure_control("limit", json!(16)))
        .unwrap();
    owner.set_archive(true);
    let message = worker(report("done"));
    let mut starts = vec![start(
        "Guard",
        &worker(report(&script(json!({"gate":"owner"})))),
    )];
    for name in [
        "Pinned", "Unpinned", "Renamed", "Restored", "Typed", "Reused", "Busy",
    ] {
        starts.push(start(name, &message));
    }
    owner.assign(&chat, json!(starts));
    owner
        .until(|| {
            [
                "Guard", "Pinned", "Unpinned", "Renamed", "Restored", "Typed", "Reused", "Busy",
            ]
            .iter()
            .all(|name| owner.row(name)["messageCount"] == 2)
        })
        .await;
    let id = |name| owner.row(name)["id"].as_str().unwrap().to_owned();
    for name in ["Pinned", "Unpinned"] {
        owner
            .call("chats", "pin", json!({"id":id(name),"pinned":true}))
            .unwrap();
    }
    owner
        .call("chats", "pin", json!({"id":id("Unpinned"),"pinned":false}))
        .unwrap();
    let renamed = id("Renamed");
    for name in ["Manual name", "Renamed"] {
        owner
            .call("chats", "rename", json!({"id":renamed,"title":name}))
            .unwrap();
    }
    for archived in [true, false] {
        owner
            .call(
                "chats",
                "archive",
                json!({"id":id("Restored"),"archived":archived}),
            )
            .unwrap();
    }
    owner
        .call(
            "chats",
            "send",
            json!({"id":id("Typed"),"text":"Manual edit"}),
        )
        .unwrap();
    let other = owner.chat("Other", None);
    owner.assign(
        &other,
        json!([{"action":"send","chat":"Reused","message":"wait"}]),
    );
    let reused = id("Reused");
    owner.wait(&reused, |t| t["status"] == "running").await;
    let busy = id("Busy");
    owner.send(&busy, "codex", "wait");
    owner.wait(&busy, |t| t["status"] == "running").await;
    fs::write(repo.with_file_name("release-owner"), "").unwrap();
    owner.archived("Guard").await;
    for id in [&busy, &reused] {
        let turn = &owner.view("providers")["turns"][id];
        assert_eq!(turn["status"], "running");
        owner
            .call("providers", "cancel", json!({"id":id,"turnId":turn["id"]}))
            .unwrap();
        owner.wait(id, |t| t["status"] == "cancelled").await;
    }
    for name in [
        "Pinned", "Unpinned", "Renamed", "Restored", "Typed", "Reused", "Busy",
    ] {
        assert_eq!(owner.row(name)["archived"], false, "{name}");
    }
    assert_eq!(owner.row("Pinned")["pinned"], true);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn failed_turns_and_revoked_dispatches_never_archive() {
    for failure in ["worker", "owner", "stop", "plugin"] {
        let owner = Owner::with("bridge");
        let (repo, chat) = owner.archive_project();
        owner.set_archive(true);
        let answer = match failure {
            "owner" => script(json!({"failAfter":true})),
            "worker" => "done".into(),
            _ => script(json!({"gate":"owner"})),
        };
        let message = script(json!({"commands":[report(&answer)],"failAfter":failure=="worker"}));
        owner.assign(&chat, json!([start("Worker", &message)]));
        if matches!(failure, "worker" | "owner") {
            owner
                .until(|| {
                    let rows = owner.inbox(&chat);
                    rows.len() == 2
                        && rows
                            .iter()
                            .all(|r| r["status"] == "failed" || r["status"] == "completed")
                })
                .await;
            assert!(owner.inbox(&chat).iter().any(|r| r["status"] == "failed"));
        } else {
            owner
                .until(|| {
                    let rows = owner.inbox(&chat);
                    rows.len() == 2
                        && rows[0]["status"] == "admitted"
                        && rows[1]["status"] == "completed"
                })
                .await;
            if failure == "stop" {
                let mut req = owner.address(&chat);
                req["taskId"] = owner.inbox(&chat)[0]["taskId"].clone();
                req["proof"] =
                    owner.call(ID, "inbox", req.clone()).unwrap()["stop"]["proof"].clone();
                owner.call(ID, "stop", req).unwrap();
            } else {
                for action in ["disable", "enable"] {
                    owner.call("plugins", action, json!({"id":ID})).unwrap();
                }
            }
            fs::write(repo.with_file_name("release-owner"), "").unwrap();
            owner
                .wait(&chat, |t| {
                    t["delegated"] == true
                        && t["status"] != "running"
                        && t["status"] != "cancelling"
                })
                .await;
            assert!(owner.inbox(&chat).iter().all(|r| r["stopped"] == true));
        }
        assert_eq!(owner.row("Worker")["archived"], false, "{failure}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn restart_preserves_the_setting_and_reports_without_rearming_old_workers() {
    let repo = worktrees::repository("history");
    let home = repo.with_file_name("data");
    let config = Config::local();
    let open = |store| {
        Owner(Server::new(config.clone(), store, engine("bridge"), None, |_| Ok(())).unwrap())
    };
    let owner = open(Store::open(&home, &config).unwrap());
    let chat = owner.chat("Coordinator", None);
    owner.set_archive(true);
    owner.assign(
        &chat,
        json!([
            start("Restored", &worker(report("done restored"))),
            start("Waiting", "workspace"),
        ]),
    );
    owner.archived("Restored").await;
    let restored = owner.row("Restored")["id"].clone();
    owner
        .call("chats", "archive", json!({"id":restored,"archived":false}))
        .unwrap();
    let deliveries = owner.settled(&chat, 3).await;
    let waiting = deliveries
        .iter()
        .find(|row| row["title"] == "Waiting")
        .unwrap()["taskId"]
        .clone();
    let chats = owner.view("chats");
    let history = owner.messages(&chat);
    drop(owner);
    // A just-finished watcher or a concurrently spawned fixture may still
    // hold the owner's lease briefly. Only open a second owner after release.
    let store = tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            match Store::open(&home, &config) {
                Ok(store) => break store,
                Err(error) if error.to_string() == "Node storage in use" => {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
                Err(error) => panic!("Failed to reopen the test owner: {error}"),
            }
        }
    })
    .await
    .unwrap();
    let owner = open(store);
    assert_eq!(owner.view(ID)["autoArchive"], true);
    assert_eq!(owner.view("chats"), chats);
    assert_eq!(owner.inbox(&chat), deliveries);
    assert_eq!(owner.messages(&chat), history);
    owner.assign(
        &chat,
        json!([
            {"action":"reply","task":waiting,"message":worker(report("done later"))}
        ]),
    );
    owner.settled(&chat, 5).await;
    owner.assign(&chat, json!([start("New", &worker(report("done new")))]));
    owner.archived("New").await;
    assert_eq!(owner.row("Waiting")["archived"], false);
    assert_eq!(owner.row("Restored")["archived"], false);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn direct_provider_fallback_reports_reach_the_owner_without_extra_turns() {
    for (protocol, provider) in [
        ("codex", "codex"),
        ("claude", "claude-code"),
        ("acp", "acp-omp"),
    ] {
        let owner = Owner::with(protocol);
        owner.set_archive(true);
        let chat = owner.chat("Coordinator", None);
        let message = script(json!({"checkWorker":true,"fallback":report("done fallback")}));
        owner.send(
            &chat,
            provider,
            &script(json!({"fallback":start("Worker", &message)})),
        );
        owner.archived("Worker").await;
        let rows = owner.settled(&chat, 2).await;
        assert_eq!(rows[0]["final"], true);
        assert_eq!(rows[0]["text"], "done fallback");
        assert_eq!(owner.messages(&chat).len(), 4);
        assert_eq!(
            owner.messages(&chat).last().unwrap()["text"],
            "Received done fallback"
        );
    }
}
