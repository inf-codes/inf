use super::*;
pub(super) use crate::projects::worktrees::fixture::{git, repository};
use std::{fs, path::Path};

fn register(owner: &Owner, path: &Path) -> String {
    owner
        .call("projects", "create", json!({"name":"Example","path":path}))
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .into()
}

fn confirm(owner: &Owner, chat: &str, turn: &str, draft: &Value) -> Outcome {
    let mut req = owner.address(chat);
    req["turnId"] = json!(turn);
    req["proof"] = draft["proof"].clone();
    owner.call(ID, "confirm", req)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn turning_off_worktrees_revokes_old_plans_but_keeps_chat_controls_and_messages() {
    let owner = Owner::with("bridge");
    let root = repository("studio");
    let project = register(&owner, &root);
    let chat = owner.chat("Owner", Some(&project));
    let turn = owner
        .scenario(
            &chat,
            "codex",
            json!({"commands":[
                {"action":"start","title":"Isolated","message":"workspace","worktree":"new:review"},
                {"action":"create","title":"Empty"}
            ]}),
        )
        .await;
    let card = owner.review(&chat, &turn);
    let draft = &card["proposals"][0];
    assert!(draft["proof"].is_string());
    for action in ["disable", "enable", "disable"] {
        owner
            .call("plugins", action, json!({"id":"worktrees"}))
            .unwrap();
        let card = owner.review(&chat, &turn);
        assert_eq!(card["problem"], "stale");
        assert_eq!(card["proposals"], json!([]));
        assert_eq!(card["links"][0]["title"], "Empty");
        assert!(confirm(&owner, &chat, &turn, draft).is_err());
    }
    let result = owner
        .commands(
            &chat,
            "codex",
            json!([
                {"action":"worktrees"},
                {"action":"create","title":"Isolated","worktree":"new:review"},
                {"action":"start","title":"Other","message":"workspace","worktree":"new:review"},
                {"action":"rename","chat":"current","title":"Coordinator"},
                {"action":"create","title":"Notes"},
                {"action":"send","chat":"Empty","message":"workspace"}
            ]),
        )
        .await;
    let replies = &result["replies"];
    for reply in &replies.as_array().unwrap()[..3] {
        assert!(reply["error"].is_string());
    }
    assert_eq!(replies[3]["chat"]["title"], "Coordinator");
    assert_eq!(replies[4]["chat"]["title"], "Notes");
    assert!(replies[5]["taskId"].is_string());
    let worker = card["links"][0]["id"].as_str().unwrap();
    owner.wait(worker, |t| t["status"] == "completed").await;
    assert_eq!(owner.messages(worker)[1]["text"], "studio");
    assert!(!root.with_file_name("studio-inf-review").exists());
    assert_eq!(git(&root, &["branch", "--list"]), "* main");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn reviewed_branches_are_isolated_and_retry_returns_the_original_chat() {
    let owner = Owner::with("bridge");
    let root = repository("examples");
    let project = register(&owner, &root);
    let chat = owner.chat("Coordinator", Some(&project));
    let before = git(&root, &["rev-parse", "HEAD"]);
    let turn=owner.scenario(&chat,"codex",json!({"commands":[
        {"action":"start","title":"Alpha","message":"workspace","worktree":"new:alpha"},
        {"action":"start","title":"Beta","message":"workspace","worktree":"new:beta","provider":"pi"}
    ]})).await;
    assert_eq!(git(&root, &["branch", "--list"]), "* main");
    let card = owner.review(&chat, &turn);
    let proposals = card["proposals"].as_array().unwrap();
    assert_eq!(
        proposals.len(),
        2,
        "{}",
        owner.messages(&chat).last().unwrap()["text"]
    );
    for (name, draft) in ["alpha", "beta"].into_iter().zip(proposals) {
        let dir = root.with_file_name(format!("examples-inf-{name}"));
        assert_eq!(draft["worktree"]["branch"], format!("inf/{name}"));
        assert_eq!(draft["worktree"]["path"], dir.to_str().unwrap());
        assert_eq!(draft["worktree"]["base"], before);
        assert_eq!(draft["project"]["id"], project);
        assert_eq!(draft["message"], "workspace");
        let first = confirm(&owner, &chat, &turn, draft).unwrap();
        let reply = confirm(&owner, &chat, &turn, draft).unwrap();
        assert_eq!(first["taskId"], reply["taskId"]);
        assert_eq!(first["chat"]["id"], reply["chat"]["id"]);
        let worker = draft["id"].as_str().unwrap();
        owner.wait(worker, |t| t["status"] == "completed").await;
        let messages = owner.messages(worker);
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0]["origin"]["senderId"], chat);
        assert_eq!(messages[0]["origin"]["taskId"], first["taskId"]);
        assert_eq!(messages[1]["text"], format!("examples-inf-{name}"));
        assert_eq!(
            git(&dir, &["branch", "--show-current"]),
            format!("inf/{name}")
        );
        assert_eq!(git(&dir, &["rev-parse", "HEAD"]), before);
        fs::write(dir.join("worker-result"), name).unwrap();
    }
    assert_eq!(git(&root, &["rev-parse", "HEAD"]), before);
    assert_eq!(git(&root, &["branch", "--show-current"]), "main");
    assert_eq!(git(&root, &["status", "--porcelain"]), "");
    assert_eq!(fs::read_to_string(root.join("notes")).unwrap(), "base");
    for name in ["alpha", "beta"] {
        assert_eq!(
            fs::read_to_string(
                root.with_file_name(format!("examples-inf-{name}"))
                    .join("worker-result")
            )
            .unwrap(),
            name
        );
    }
    assert_eq!(owner.view("projects").as_array().unwrap().len(), 3);
    let rows = owner
        .commands(&chat, "codex", json!([{"action":"worktrees"}]))
        .await;
    let selected = rows["replies"][0]["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["name"] == "inf/beta")
        .unwrap();
    assert!(selected.get("path").is_none());
    let turn = owner
        .scenario(
            &chat,
            "codex",
            json!({"commands":[
                {"action":"create","title":"Review","worktree":selected["id"]}
            ]}),
        )
        .await;
    let card = owner.review(&chat, &turn);
    let draft = &card["proposals"][0];
    assert_eq!(draft["worktree"]["create"], false);
    confirm(&owner, &chat, &turn, draft).unwrap();
    assert_eq!(owner.view("projects").as_array().unwrap().len(), 3);
    let chats = owner.view("chats");
    let project_for = |name: &str| {
        chats
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["title"] == name)
            .unwrap()["projectId"]
            .clone()
    };
    assert_eq!(project_for("Review"), project_for("Beta"));
    assert_ne!(project_for("Alpha"), project_for("Beta"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn worktree_follow_ups_accept_new_commits_but_never_a_different_branch() {
    let owner = Owner::with("bridge");
    let root = repository("atlas");
    let project = register(&owner, &root);
    let chat = owner.chat("Owner", Some(&project));
    let turn = owner
        .scenario(
            &chat,
            "codex",
            json!({"commands":[
                {"action":"start","title":"Isolated","message":"workspace","worktree":"new:review"}
            ]}),
        )
        .await;
    let card = owner.review(&chat, &turn);
    let draft = &card["proposals"][0];
    let receipt = confirm(&owner, &chat, &turn, draft).unwrap();
    let worker = draft["id"].as_str().unwrap();
    owner.wait(worker, |t| t["status"] == "completed").await;
    let folder = root.with_file_name("atlas-inf-review");
    let first_turn = owner.view("providers")["turns"][worker]["id"].clone();
    git(
        &folder,
        &["commit", "--allow-empty", "-m", "Advance this branch"],
    );
    let follow = json!([{"action":"reply","task":receipt["taskId"],"message":"workspace"}]);
    let sent = owner.commands(&chat, "codex", follow.clone()).await;
    assert_eq!(sent["replies"][0]["taskId"], receipt["taskId"]);
    owner
        .wait(worker, |t| {
            t["status"] == "completed" && t["id"] != first_turn
        })
        .await;
    assert_eq!(owner.messages(worker)[3]["text"], "atlas-inf-review");
    git(&folder, &["branch", "another"]);
    git(&folder, &["symbolic-ref", "HEAD", "refs/heads/another"]);
    let denied = owner.commands(&chat, "codex", follow).await;
    assert!(denied["replies"][0]["error"].is_string());
    assert_eq!(owner.messages(worker).len(), 4);
    assert_eq!(git(&folder, &["branch", "--show-current"]), "another");
    assert_eq!(git(&root, &["branch", "--show-current"]), "main");
}

async fn incoming(owner: &Owner, chat: &str, waiting: bool) -> Value {
    let mut updates = owner.0.host.subscribe();
    tokio::time::timeout(Duration::from_secs(8), async {
        loop {
            updates.borrow_and_update();
            if let Some(row) = owner
                .inbox(chat)
                .into_iter()
                .find(|row| row["incoming"] == true)
            {
                let active = matches!(row["status"].as_str(), Some("pending" | "admitted"));
                if active == waiting {
                    return row;
                }
            }
            updates.changed().await.unwrap();
        }
    })
    .await
    .expect("delivery did not reach the expected state")
}

async fn queued_checkout(reply: bool, switch: bool) {
    let owner = Owner::with("bridge");
    let root = repository("atlas");
    let project = register(&owner, &root);
    let access = crate::projects::worktrees::Access::read(&owner.0.host).unwrap();
    let plan = owner
        .call(
            "worktrees",
            "preview",
            json!({
                "address":access, "projectId":project, "title":"Isolated", "choice":"new:review"
            }),
        )
        .unwrap();
    let approved = owner
        .call(
            "worktrees",
            "confirm",
            json!({
                "address":access,"projectId":project,"proof":plan["proof"]
            }),
        )
        .unwrap();
    let chat = approved["chatId"].as_str().unwrap();
    let other = owner.chat("Other", None);
    let turn = if reply {
        let scenario = json!({
            "commands":[{"action":"send","chat":"Other","message":"report details"}],
            "hold":true
        });
        owner.send(chat, "codex", &format!("test:{scenario}"))
    } else {
        let busy = owner.send(chat, "codex", "wait");
        let response = owner
            .commands(
                &other,
                "codex",
                json!([
                    {"action":"send", "chat":"Isolated", "message":"workspace"}
                ]),
            )
            .await;
        assert!(response["replies"][0]["taskId"].is_string());
        busy
    };
    let pending = incoming(&owner, chat, true).await;
    assert_eq!(pending["status"], "pending");
    assert_eq!(pending["targetId"], other);
    assert_eq!(
        pending["text"],
        if reply { "done details" } else { "workspace" }
    );
    let folder = root.with_file_name("atlas-inf-review");
    let commit = git(&folder, &["rev-parse", "HEAD"]);
    if switch {
        git(&folder, &["branch", "another"]);
        git(&folder, &["symbolic-ref", "HEAD", "refs/heads/another"]);
        assert_eq!(git(&folder, &["rev-parse", "HEAD"]), commit);
    } else {
        git(&folder, &["commit", "--allow-empty", "-m", "Advance"]);
        assert_ne!(git(&folder, &["rev-parse", "HEAD"]), commit);
    }
    owner
        .call("providers", "cancel", json!({"id":chat,"turnId":turn}))
        .unwrap();
    let result = incoming(&owner, chat, false).await;
    assert_eq!(result["messageId"], pending["messageId"]);
    let messages = owner.messages(chat);
    if switch {
        assert_eq!(result["status"], "failed");
        assert!(result["turnId"].is_null());
        assert_eq!(messages.len(), 1);
    } else {
        assert_eq!(result["status"], "completed");
        assert_eq!(messages.len(), 3);
        assert_eq!(messages[1]["text"], pending["text"]);
        assert_eq!(
            messages[2]["text"],
            if reply {
                "Received done details"
            } else {
                "atlas-inf-review"
            }
        );
    }
    assert_eq!(git(&root, &["branch", "--show-current"]), "main");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn queued_send_to_an_existing_worktree_tracks_its_branch() {
    queued_checkout(false, false).await;
    queued_checkout(false, true).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn queued_reply_to_a_worktree_coordinator_tracks_its_branch() {
    queued_checkout(true, false).await;
    queued_checkout(true, true).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn no_cross_repository_checkout_path_collision_filter_or_stale_commit() {
    let owner = Owner::with("bridge");
    let root = repository("examples");
    let project = register(&owner, &root);
    let chat = owner.chat("Coordinator", Some(&project));
    let other = repository("other");
    let other_project = register(&owner, &other);
    let other_chat = owner.chat("Other", Some(&other_project));
    let trees = owner
        .commands(&other_chat, "codex", json!([{"action":"worktrees"}]))
        .await;
    let foreign = &trees["replies"][0]["items"][0]["id"];
    assert!(foreign.is_string());
    git(&root, &["branch", "inf/branch"]);
    fs::create_dir(root.with_file_name("examples-inf-collision")).unwrap();
    let result = owner
        .commands(
            &chat,
            "codex",
            json!([
                {"action":"create","worktree":foreign,"title":"Other"},
                {"action":"create","worktree":"new:branch","title":"Conflict"},
                {"action":"create","worktree":"new:collision","title":"Collision"},
                {"action":"create","worktree":"new:../escape","title":"Path"},
                {"action":"create","worktree":"new:-b","title":"Flag"},
                {"action":"create","worktree":"new:ok","title":"Valid"}
            ]),
        )
        .await;
    for reply in &result["replies"].as_array().unwrap()[..5] {
        assert!(reply["error"].is_string());
    }
    let turn = owner.view("providers")["turns"][&chat]["id"].clone();
    let turn = turn.as_str().unwrap();
    let card = owner.review(&chat, turn);
    assert_eq!(card["proposals"].as_array().unwrap().len(), 1);
    git(&root, &["commit", "--allow-empty", "-m", "Changed"]);
    assert!(confirm(&owner, &chat, turn, &card["proposals"][0]).is_err());
    assert!(!root.with_file_name("examples-inf-ok").exists());
    git(&root, &["config", "filter.fixture.smudge", "false"]);
    let result = owner
        .commands(
            &chat,
            "codex",
            json!([
                {"action":"create","worktree":"new:blocked","title":"Filter"}
            ]),
        )
        .await;
    assert!(result["replies"][0]["error"].is_string());
    assert_eq!(owner.view("chats").as_array().unwrap().len(), 2);
    assert_eq!(git(&other, &["branch", "--list"]), "* main");
    assert_eq!(git(&root, &["status", "--porcelain"]), "");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn stale_paths_branches_and_stopped_chains_are_rejected_before_checkout() {
    let owner = Owner::with("bridge");
    let repo = repository("studio");
    let project = register(&owner, &repo);
    let chat = owner.chat("Owner", Some(&project));
    let turn = owner.scenario(&chat, "codex", json!({"commands":[
        {"action":"create","title":"Path","worktree":"new:path"},
        {"action":"create","title":"Branch","worktree":"new:branch"},
        {"action":"start","title":"Cancelled","worktree":"new:cancel","message":"workspace"},
        {"action":"start","title":"Worker","message":"wait"}
    ]})).await;
    let card = owner.review(&chat, &turn);
    let drafts = card["proposals"].as_array().unwrap();
    assert_eq!(drafts.len(), 3);
    let collision = repo.with_file_name("studio-inf-path");
    fs::create_dir(&collision).unwrap();
    git(&repo, &["branch", "inf/branch"]);
    for draft in &drafts[..2] {
        assert!(confirm(&owner, &chat, &turn, draft).is_err());
    }
    assert!(fs::read_dir(&collision).unwrap().next().is_none());
    assert!(!repo.with_file_name("studio-inf-branch").exists());
    let mut req = owner.address(&chat);
    let row = owner.call(ID, "inbox", req.clone()).unwrap()["items"][0].clone();
    owner
        .wait(row["targetId"].as_str().unwrap(), |t| {
            t["status"] == "running"
        })
        .await;
    req["taskId"] = row["taskId"].clone();
    req["proof"] = owner.call(ID, "inbox", req.clone()).unwrap()["stop"]["proof"].clone();
    assert_eq!(owner.call(ID, "stop", req).unwrap(), true);
    assert!(confirm(&owner, &chat, &turn, &drafts[2]).is_err());
    assert!(owner.review(&chat, &turn)["proposals"][2]["proof"].is_null());
    assert!(!repo.with_file_name("studio-inf-cancel").exists());
    assert!(git(&repo, &["branch", "--list", "inf/cancel", "inf/path"]).is_empty());
    assert_eq!(owner.view("chats").as_array().unwrap().len(), 2);
    assert_eq!(owner.view("projects").as_array().unwrap().len(), 1);
    owner
        .wait(row["targetId"].as_str().unwrap(), |t| {
            t["status"] == "cancelled"
        })
        .await;
}
