use super::*;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

pub(super) fn git(dir: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .current_dir(dir)
        .env_clear()
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .args([
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=test@example.invalid",
        ])
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap().trim().to_owned()
}

pub(super) fn repository(name: &str) -> PathBuf {
    let base = Path::new("/tmp")
        .canonicalize()
        .unwrap()
        .join(format!("inf-{}", &random_id().unwrap()[..12]));
    fs::create_dir(&base).unwrap();
    let dir = base.join(name);
    fs::create_dir(&dir).unwrap();
    git(&dir, &["init", "-b", "main"]);
    fs::write(dir.join("notes"), "base").unwrap();
    git(&dir, &["add", "notes"]);
    git(&dir, &["commit", "-m", "Fixture base"]);
    dir
}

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
