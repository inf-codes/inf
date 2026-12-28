use super::fixture::{git, repository};
use super::*;
use crate::Server;
use inf_codes_providers::Engine;
use inf_codes_sync::{Action, Config};
use std::fs;
use std::path::Path;

fn server() -> Server {
    Server::in_memory_with_providers(Config::local(), Engine::empty()).unwrap()
}

fn call(owner: &Server, plugin: &str, action: &str, payload: Value) -> Outcome {
    owner.host.dispatch(Action {
        plugin: plugin.into(),
        action: action.into(),
        payload,
    })
}

fn access(owner: &Server) -> Value {
    json!(Access::read(&owner.host).unwrap())
}

fn project(owner: &Server, path: &Path) -> String {
    call(
        owner,
        "projects",
        "create",
        json!({"name":"Example","path":path}),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned()
}

fn prepare(owner: &Server, project: &str, choice: &str) -> Value {
    call(
        owner,
        ID,
        "preview",
        json!({
            "address":access(owner),"projectId":project,
            "choice":choice, "title":"Independent work"
        }),
    )
    .unwrap()
}

fn decision(review: &Value) -> Value {
    json!({"address":review["address"],"projectId":review["projectId"],"proof":review["proof"]})
}

fn lookup(review: &Value) -> Value {
    json!({"address":review["address"],"projectId":review["projectId"],"receipt":review["receipt"]})
}

#[test]
fn separate_plugin_works_without_inf_control_and_never_rebinds_an_existing_chat() {
    let owner = server();
    let repo = repository("demo");
    let source = project(&owner, &repo);
    let initial = call(
        &owner,
        "chats",
        "create",
        json!({"title":"Origin","projectId":source}),
    )
    .unwrap();
    call(&owner, "plugins", "disable", json!({"id":"inf-control"})).unwrap();
    let review = prepare(&owner, &source, "new:layout");
    let dest = repo.with_file_name("demo-inf-layout");
    assert_eq!(review["tree"]["path"], dest.to_str().unwrap());
    assert_eq!(review["tree"]["branch"], "inf/layout");
    assert!(!dest.exists());
    let req = decision(&review);
    let read = lookup(&review);
    assert!(call(&owner, ID, "result", read.clone()).is_err());
    assert!(call(&owner, ID, "confirm", read.clone()).is_err());
    let mut forged = req.clone();
    forged["proof"] = review["receipt"].clone();
    assert!(call(&owner, ID, "confirm", forged).is_err());
    assert!(!dest.exists());
    let created = call(&owner, ID, "confirm", req.clone()).unwrap();
    assert_eq!(created["chatId"], review["chatId"]);
    assert_eq!(call(&owner, ID, "result", read.clone()).unwrap(), created);
    assert!(call(&owner, ID, "result", req.clone()).is_err());
    let mut other = read.clone();
    other["projectId"] = json!("other");
    assert!(call(&owner, ID, "result", other).is_err());
    assert_eq!(call(&owner, ID, "confirm", req.clone()).unwrap(), created);
    assert_eq!(git(&dest, &["branch", "--show-current"]), "inf/layout");
    let registered = owner.host.snapshot().plugins["projects"][0].clone();
    assert_eq!(registered["worktreeOf"], source);
    assert_eq!(registered["name"], "Example · layout");
    call(
        &owner,
        "projects",
        "rename",
        json!({"id":registered["id"], "name":"Custom label"}),
    )
    .unwrap();
    let list = call(
        &owner,
        ID,
        "list",
        json!({"address":access(&owner),"projectId":source}),
    )
    .unwrap();
    let other = list["trees"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["branch"] == "inf/layout")
        .unwrap();
    let same = prepare(&owner, &source, other["id"].as_str().unwrap());
    let next = call(&owner, ID, "confirm", decision(&same)).unwrap();
    assert_ne!(next["chatId"], created["chatId"]);
    let state = owner.host.snapshot();
    let chats = state.plugins["chats"].as_array().unwrap();
    assert_eq!(chats.len(), 3);
    assert_eq!(chats[0]["projectId"], chats[1]["projectId"]);
    assert_ne!(chats[0]["projectId"], source);
    assert_eq!(chats[0]["messageCount"], 0);
    assert_eq!(chats[1]["manuallyNamed"], true);
    assert_eq!(chats[2], initial);
    assert_eq!(state.plugins["projects"].as_array().unwrap().len(), 2);
    assert_eq!(state.plugins["projects"][0]["name"], "Custom label");
    assert!(state.plugins["projects"][0].get("worktreeOf").is_none());
    assert!(
        !state.plugins[ID]
            .to_string()
            .contains(dest.to_str().unwrap())
    );
    assert_eq!(git(&repo, &["status", "--porcelain"]), "");
    assert_eq!(git(&repo, &["branch", "--show-current"]), "main");
    call(&owner, "plugins", "disable", json!({"id":ID})).unwrap();
    assert_eq!(
        owner.host.snapshot().plugins["chats"],
        state.plugins["chats"]
    );
    assert!(dest.is_dir());
    call(&owner, "plugins", "enable", json!({"id":ID})).unwrap();
    assert!(call(&owner, ID, "result", read.clone()).is_err());
    let mut shifted = read;
    shifted["address"] = access(&owner);
    assert!(call(&owner, ID, "result", shifted).is_err());
}

#[test]
fn old_installation_owner_project_and_same_commit_branch_changes_invalidate_approval() {
    let owner = server();
    let repo = repository("demo");
    let source = project(&owner, &repo);
    let review = prepare(&owner, &source, "new:stale");
    let req = decision(&review);
    for (field, invalid) in [
        ("nodeId", json!("another")),
        ("scope", json!("a".repeat(64))),
        ("revision", json!(400)),
        ("writer", json!("other")),
    ] {
        let mut bad = req.clone();
        bad["address"][field] = invalid;
        assert!(call(&owner, ID, "confirm", bad).is_err());
    }
    let mut forged = req.clone();
    forged["path"] = json!("/elsewhere");
    assert_eq!(
        call(&owner, ID, "confirm", forged),
        Err(ActionError::InvalidPayload)
    );
    call(&owner, "plugins", "disable", json!({"id":ID})).unwrap();
    for action in ["list", "preview", "confirm", "status", "result"] {
        assert!(call(&owner, ID, action, req.clone()).is_err());
    }
    call(&owner, "plugins", "enable", json!({"id":ID})).unwrap();
    assert!(call(&owner, ID, "confirm", req.clone()).is_err());
    let mut shifted = req;
    shifted["address"] = access(&owner);
    assert!(call(&owner, ID, "confirm", shifted).is_err());
    let rename = prepare(&owner, &source, "new:stale");
    call(
        &owner,
        "projects",
        "rename",
        json!({"id":source,"name":"Renamed"}),
    )
    .unwrap();
    assert!(call(&owner, ID, "confirm", decision(&rename)).is_err());
    let stale = prepare(&owner, &source, "new:stale");
    git(&repo, &["branch", "other"]);
    git(&repo, &["symbolic-ref", "HEAD", "refs/heads/other"]);
    assert!(call(&owner, ID, "confirm", decision(&stale)).is_err());
    assert!(!repo.with_file_name("demo-inf-stale").exists());
    assert!(git(&repo, &["branch", "--list", "inf/stale"]).is_empty());
}

#[test]
fn badges_follow_external_branch_and_detached_head_and_keep_duplicate_folder_names_separate() {
    let owner = server();
    let left = repository("same");
    let right = repository("same");
    let first = project(&owner, &left);
    let second = project(&owner, &right);
    let plain = left.with_file_name("plain");
    fs::create_dir(&plain).unwrap();
    let other = project(&owner, &plain);
    let status = || {
        call(
            &owner,
            ID,
            "status",
            json!({
                "address":access(&owner), "projects":[first, first, second, other]
            }),
        )
        .unwrap()["rows"]
            .clone()
    };
    assert_eq!(status().as_object().unwrap().len(), 3);
    assert_eq!(status()[&first], json!({"name":"same","branch":"main"}));
    assert!(status()[&other].is_null());
    git(&left, &["branch", "topic/chat"]);
    git(&left, &["symbolic-ref", "HEAD", "refs/heads/topic/chat"]);
    assert_eq!(status()[&first]["branch"], "topic/chat");
    assert_eq!(status()[&second]["branch"], "main");
    let sha = git(&left, &["rev-parse", "HEAD"]);
    git(&left, &["update-ref", "--no-deref", "HEAD", &sha]);
    assert_eq!(status()[&first], json!({"name":"same","head":sha}));
    fs::rename(&right, right.with_file_name("moved")).unwrap();
    assert_eq!(status()[&second], json!({"missing":true}));
    assert_eq!(status()[&first]["head"], sha);
}
