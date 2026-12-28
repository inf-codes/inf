use super::*;
use crate::Server;
use inf_codes_providers::{Config as Providers, Engine, Kind, ProviderConfig};
use inf_codes_sync::{Action, Config};
use std::time::Duration;

#[path = "graph_tests.rs"]
mod graph;

#[path = "worktree_tests.rs"]
mod worktrees;

#[path = "security_tests.rs"]
mod security;

#[path = "limit_tests.rs"]
mod limits;

#[path = "transport_tests.rs"]
mod transport;

#[path = "adapter_tests.rs"]
mod adapters;

#[path = "archive_tests.rs"]
mod archive;

const BRIDGES: &[(&str, Kind)] = &[
    ("codex", Kind::Codex),
    ("claude-code", Kind::Claude),
    ("pi", Kind::Pi),
    ("acp-opencode", Kind::Acp),
    ("acp-omp", Kind::Acp),
    ("acp-grok", Kind::Acp),
    ("acp-hermes-agent", Kind::Acp),
    ("acp-antigravity", Kind::Acp),
    ("acp-fx", Kind::Acp),
];

fn engine(protocol: &str) -> Engine {
    let fixture = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../plugins/inf-control/fixture.ts"
    );
    let config = Providers {
        builtins: false,
        providers: BRIDGES
            .iter()
            .map(|(id, kind)| ProviderConfig {
                id: (*id).into(),
                name: match *id {
                    "codex" => "Codex",
                    "claude-code" => "Claude Code",
                    "pi" => "Pi",
                    _ => id,
                }
                .to_string(),
                kind: *kind,
                command: "bun".into(),
                args: vec![fixture.into(), protocol.into()],
                models: serde_json::from_value(json!([
                    {"id":"test","name":"Test","default":true},
                    {"id":"extra","name":"Extra"}
                ]))
                .unwrap(),
                ..Default::default()
            })
            .collect(),
        ..Default::default()
    };
    if protocol == "bridge" {
        Engine::with_bridge(config)
    } else {
        Engine::new(config)
    }
    .unwrap()
}

struct Owner(Server);
impl Owner {
    fn with(protocol: &str) -> Self {
        Self(Server::in_memory_with_providers(Config::local(), engine(protocol)).unwrap())
    }

    fn call(&self, plugin: &str, action: &str, payload: Value) -> Outcome {
        self.0.host.dispatch(Action {
            plugin: plugin.into(),
            action: action.into(),
            payload,
        })
    }

    fn view(&self, name: &str) -> Value {
        self.0.host.snapshot().plugins[name].clone()
    }

    fn address(&self, chat: &str) -> Value {
        json!({"nodeId":self.view("node")["id"], "scope":self.view("settings")["scope"], "chatId":chat})
    }

    fn review(&self, chat: &str, turn: &str) -> Value {
        let mut req = self.address(chat);
        req["turnId"] = json!(turn);
        self.call(ID, "review", req).unwrap()
    }

    fn chat(&self, title: &str, project: Option<&str>) -> String {
        self.call(
            "chats",
            "create",
            json!({"title":title,"projectId":project}),
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .into()
    }

    fn messages(&self, chat: &str) -> Vec<Value> {
        self.call("chats", "messages", json!({"id":chat})).unwrap()["messages"]
            .as_array()
            .unwrap()
            .clone()
    }

    fn send(&self, chat: &str, provider: &str, prompt: &str) -> String {
        let response = self
            .call(
                "providers",
                "send",
                json!({
                    "id":chat, "requestId":random_id().unwrap(), "provider":provider,
                    "model":"test","text":prompt,
                }),
            )
            .unwrap();
        response["turnId"].as_str().unwrap().to_owned()
    }

    async fn wait(&self, chat: &str, done: impl Fn(&Value) -> bool) {
        let mut updates = self.0.host.subscribe();
        tokio::time::timeout(
            Duration::from_secs(12),
            updates.wait_for(|snap| done(&snap.plugins["providers"]["turns"][chat])),
        )
        .await
        .unwrap_or_else(|_| {
            panic!(
                "missing turn status for {chat}: {}",
                self.view("providers")["turns"][chat]
            )
        })
        .unwrap();
    }

    async fn scenario(&self, chat: &str, provider: &str, scenario: Value) -> String {
        let turn = self.send(chat, provider, &format!("test:{scenario}"));
        // A fast worker can wake the coordinator before the subscriber sees
        // the original completion. Verify that exact turn in the journal.
        self.wait(chat, |t| {
            (t["id"] == turn && t["status"] == "completed") || t["delegated"] == true
        })
        .await;
        let storage = self.0.plugins.storage_lease().upgrade().unwrap();
        let status: String = storage
            .with_connection(|db| {
                db.query_row(
                    "SELECT json_extract(state,'$.status') FROM provider_turns
                     WHERE chat_id=?1 AND turn_id=?2 AND active=0",
                    params![chat, turn],
                    |row| row.get(0),
                )
            })
            .unwrap();
        assert_eq!(status, "completed");
        turn
    }

    async fn commands(&self, chat: &str, provider: &str, commands: Value) -> Value {
        let turn = self
            .scenario(chat, provider, json!({"commands":commands}))
            .await;
        let messages = self.messages(chat);
        let response = messages
            .iter()
            .find(|row| row["turnId"] == turn && row["role"] == "assistant")
            .expect("assistant response to the original command");
        serde_json::from_str(response["text"].as_str().unwrap()).unwrap()
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn actual_bridges_can_create_search_rename_reopen_and_replay_once() {
    for protocol in ["bridge", "codex"] {
        let owner = Owner::with(protocol);
        for (provider, kind) in BRIDGES {
            if protocol == "codex" && *kind != Kind::Codex {
                continue;
            }
            let origin = owner.chat(provider, None);
            let name = format!("Notes {provider}");
            let create = json!({"action":"create","title":name});
            let result = owner
                .commands(
                    &origin,
                    provider,
                    json!([
                        {"action":"rename","chat":"current","title":"Coordinator"},
                        create,create,{"action":"list","query":name}
                    ]),
                )
                .await;
            let rows = &result["replies"];
            assert_eq!(
                rows[0]["chat"]["title"], "Coordinator",
                "{protocol}/{provider} {result}"
            );
            assert_eq!(rows[1], rows[2]);
            assert_eq!(rows[3]["total"], 1);
            let target = &rows[1]["chat"]["id"];
            assert_eq!(rows[3]["items"][0]["id"], *target);
            let result=owner.commands(&origin,provider,json!([
                {"action":"info","chat":target},{"action":"rename","chat":target,"title":"Updated"},
                {"action":"pin","chat":target},{"action":"unpin","chat":target},
                {"action":"archive","chat":target},{"action":"restore","chat":target},
                {"action":"open","chat":target},
            ])).await;
            assert_eq!(result["resumed"], true);
            let rows = &result["replies"];
            assert_eq!(rows[0]["items"][0]["title"], name);
            assert_eq!(rows[1]["chat"]["title"], "Updated");
            assert_eq!(rows[2]["chat"]["pinned"], true);
            assert_eq!(rows[3]["chat"]["pinned"], false);
            assert_eq!(rows[4]["chat"]["archived"], true);
            assert_eq!(rows[5]["chat"]["archived"], false);
            assert_eq!(rows[6]["status"], "link_ready");
            let turn = owner.view("providers")["turns"][&origin]["id"].clone();
            assert_eq!(
                owner.review(&origin, turn.as_str().unwrap())["links"][0]["title"],
                "Updated"
            );
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn two_workers_reply_to_a_busy_orchestrator_once() {
    let owner = Owner::with("bridge");
    let chat = owner.chat("Coordinator", None);
    let worker = json!({"action":"start","title":"One","message":"report one","provider":"pi"});
    owner.send(
        &chat,
        "codex",
        &format!(
            "test:{}",
            json!({"commands":[worker,worker,
        {"action":"start","title":"Two","message":"report two","provider":"claude-code"}
    ],"wait":600})
        ),
    );
    let mut updates = owner.0.host.subscribe();
    tokio::time::timeout(
        Duration::from_secs(8),
        updates.wait_for(|snap| {
            let turn = &snap.plugins["providers"]["turns"][&chat];
            turn["status"] == "completed"
                && turn["delegated"] == true
                && snap.plugins["chats"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|row| row["id"] == chat && row["messageCount"] == 6)
        }),
    )
    .await
    .unwrap_or_else(|_| {
        panic!(
            "missing messages: {} {}",
            owner.view("providers")["turns"],
            owner.call(ID, "inbox", owner.address(&chat)).unwrap()
        )
    })
    .unwrap();
    let items = owner.call(ID, "inbox", owner.address(&chat)).unwrap()["items"].clone();
    assert_eq!(items.as_array().unwrap().len(), 4);
    for row in items.as_array().unwrap() {
        assert_eq!(row["used"], 4);
        assert_eq!(row["status"], "completed");
    }
    let rows = owner.messages(&chat);
    for text in ["done one", "done two"] {
        assert_eq!(rows.iter().filter(|r| r["text"] == text).count(), 1);
    }
    assert_eq!(owner.view("chats").as_array().unwrap().len(), 3);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn fallback_needs_a_live_nonce_and_a_trusted_review_even_on_resume() {
    for (protocol, provider) in [
        ("codex", "codex"),
        ("bridge", "claude-code"),
        ("claude", "claude-code"),
        ("acp", "acp-omp"),
    ] {
        let owner = Owner::with(protocol);
        let chat = owner.chat("Original", None);
        let command = json!({"action":"rename","title":"Renamed","chat":"current"});
        for (prefix, suffix) in [
            ("> ", ""),
            ("quoted ", ""),
            ("", " extra"),
            ("", "\nother text"),
        ] {
            let turn = owner
                .scenario(
                    &chat,
                    provider,
                    json!({"fallback":command,"before":prefix,"after":suffix}),
                )
                .await;
            let mut req = owner.address(&chat);
            req["turnId"] = json!(turn);
            assert!(owner.call(ID, "review", req).is_err());
        }
        let turn = owner
            .scenario(&chat, provider, json!({"fallback":command}))
            .await;
        assert_eq!(owner.view("chats")[0]["title"], "Original");
        let card = owner.review(&chat, &turn);
        let mut req = owner.address(&chat);
        req["turnId"] = json!(turn);
        req["proof"] = json!("fabricated");
        assert!(owner.call(ID, "confirm", req.clone()).is_err());
        req["proof"] = card["proposals"][0]["proof"].clone();
        assert!(req["proof"].is_string(), "{protocol} {card}");
        let result = owner.call(ID, "confirm", req.clone()).unwrap();
        assert_eq!(result["chat"]["title"], "Renamed");
        assert_eq!(owner.call(ID, "confirm", req).unwrap(), result);
    }
}
