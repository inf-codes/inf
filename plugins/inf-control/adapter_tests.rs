//! Exercise the shipped, compiled adapters with a local synthetic CLI on
//! the far side. Do not discover installed agent CLIs or use account data.
use super::*;
use std::fs;

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
#[ignore = "requires bun run build:providers and local synthetic CLIs"]
async fn compiled_inf_control_adapters() {
    let mut failures = Vec::new();
    for &(id, kind) in BRIDGES {
        let cwd = worktrees::repository("project");
        let home = cwd.with_file_name("adapter");
        fs::create_dir(&home).unwrap();
        let adapter = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../plugins/inf-control/adapter.ts"
        );
        let engine = Engine::with_bridge(Providers {
            builtins: false,
            cwd: Some(cwd),
            providers: vec![ProviderConfig {
                id: id.into(),
                name: "Synthetic".into(),
                kind,
                command: "bun".into(),
                args: vec![adapter.into(), id.into(), home.to_str().unwrap().into()],
                ..Default::default()
            }],
        })
        .unwrap();
        let owner = Owner(Server::in_memory_with_providers(Config::local(), engine).unwrap());
        let send = |chat: &str, title: &str| {
            owner
                .call(
                    "providers",
                    "send",
                    json!({
                        "id":chat,"requestId":random_id().unwrap(), "provider":id,
                        "text":title,
                    }),
                )
                .unwrap()["turnId"]
                .as_str()
                .unwrap()
                .to_owned()
        };
        let chat = owner.chat("Original", None);
        for title in ["Renamed", "Resumed"] {
            let turn = send(&chat, title);
            let mut updates = owner.0.host.subscribe();
            let completed = tokio::time::timeout(
                Duration::from_secs(14),
                updates.wait_for(|snap| {
                    let row = &snap.plugins["providers"]["turns"][&chat];
                    row["id"] == turn
                        && matches!(
                            row["status"].as_str(),
                            Some("completed" | "failed" | "cancelled")
                        )
                }),
            )
            .await
            .is_ok();
            let row = owner.view("providers")["turns"][&chat].clone();
            let ok = completed
                && row["status"] == "completed"
                && owner.view("chats")[0]["title"] == title;
            let trace = fs::read_to_string(home.join("trace")).unwrap_or_default();
            eprintln!(
                "{id} {title} {} {} {}",
                row["status"],
                row["error"],
                trace.trim()
            );
            if !ok {
                failures.push(id);
                break;
            }
        }
        if failures.contains(&id) {
            continue;
        }
        let chat = if id == "codex" {
            let existing = owner.chat("Existing", None);
            owner.call("plugins", "disable", json!({"id":ID})).unwrap();
            let first = owner.send(&existing, id, "Before update");
            owner
                .wait(&existing, |t| {
                    t["id"] == first && t["status"] == "completed"
                })
                .await;
            owner.call("plugins", "enable", json!({"id":ID})).unwrap();
            existing
        } else {
            chat
        };
        let resumed = send(&chat, "Old catalog");
        owner
            .wait(&chat, |t| {
                t["id"] == resumed && matches!(t["status"].as_str(), Some("completed" | "failed"))
            })
            .await;
        if owner.view("providers")["turns"][&chat]["status"] != "completed" {
            let trace = fs::read_to_string(home.join("trace")).unwrap_or_default();
            eprintln!("{id} fallback failed: {}", trace.trim());
            failures.push(id);
            continue;
        }
        let card = owner.review(&chat, &resumed);
        let proposal = &card["proposals"][0];
        assert_eq!(
            proposal["title"],
            if id == "codex" { "Existing" } else { "Resumed" }
        );
        assert_eq!(proposal["newTitle"], "Old catalog");
        let mut action = owner.address(&chat);
        action["turnId"] = json!(resumed);
        action["proof"] = proposal["proof"].clone();
        let receipt = owner.call(ID, "confirm", action).unwrap();
        assert_eq!(receipt["chat"]["title"], "Old catalog");
        eprintln!("{id} resumed with an old tool catalog and a live fallback");

        if id == "codex" {
            owner.set_archive(true);
            for mode in ["tool", "fallback"] {
                let chat = owner.chat("Coordinator", None);
                owner.send(&chat, id, &format!("Assign {mode}"));
                owner.archived(&format!("Worker {mode}")).await;
                let rows = owner.settled(&chat, 2).await;
                assert_eq!(rows[0]["final"], true);
                assert_eq!(rows[0]["limit"], "unlimited");
                assert_eq!(rows[0]["used"], 2);
                assert_eq!(rows[0]["text"], format!("Result {mode}"));
                assert_eq!(
                    owner.messages(&chat).last().unwrap()["text"],
                    "Report received"
                );
                eprintln!("codex archived the worker after a final {mode} report");
            }
        }
    }
    assert!(failures.is_empty(), "adapter failures: {failures:?}");
}
