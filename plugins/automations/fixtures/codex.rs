//! Opt-in exercise of the installed app-server and compiled, pinned bridge.
//! A synthetic Responses endpoint and Apps service are the only peers. The
//! provider tree runs with an empty inherited environment and loopback only.
use super::*;
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, post},
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use std::{
    env, fs,
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicUsize, Ordering},
    },
};

#[derive(Clone, Copy, Default, PartialEq, Debug)]
enum Catalog {
    #[default]
    Available,
    Failure,
    Timeout,
    MissingId,
    Late,
    Delayed,
    Changed,
    NoAuth,
    ApiKey,
    AppsOff,
    ServerOff,
    DefaultOff,
    SchedulerOff,
    NoScheduler,
    Unnamed,
    BlankName,
    BlankCamel,
    PeekOff,
    HelpOff,
    Empty,
}

#[derive(Default)]
struct Trace {
    model: AtomicUsize,
    external: AtomicUsize,
    catalog: Mutex<Catalog>,
    lists: AtomicUsize,
    dotted: bool,
}

async fn apps(State(trace): State<Arc<Trace>>, Json(request): Json<Value>) -> Response {
    let mode = *trace.catalog.lock().unwrap();
    if matches!(mode, Catalog::Failure | Catalog::DefaultOff) {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    let result = match request["method"].as_str().unwrap() {
        "notifications/initialized" => return StatusCode::ACCEPTED.into_response(),
        "initialize" => json!({
            "protocolVersion":request["params"]["protocolVersion"],
            "capabilities":{"tools":{"listChanged":true}},
            "serverInfo":{"name":"offline","version":"1"}
        }),
        "tools/list" => {
            let first = trace.lists.fetch_add(1, Ordering::SeqCst) == 0;
            match mode {
                Catalog::Timeout => tokio::time::sleep(Duration::from_secs(4)).await,
                Catalog::Delayed if first => tokio::time::sleep(Duration::from_millis(150)).await,
                _ => {}
            }
            let mut tools: Vec<_> = ["automations_create", "automations_update", "automations_peek",
                "automations_help", "automations_history", "notes_create", "notes_read"].iter().map(|name| {
                let app = name.split_once('_').unwrap().0;
                let raw = if trace.dotted && matches!(*name, "automations_create"|"automations_update") {
                    name.replace('_',".")
                } else {
                    (*name).to_owned()
                };
                let id = (mode != Catalog::MissingId).then(|| if mode == Catalog::Changed && !first {
                    format!("changed_{app}")
                } else {
                    format!("fixture_{app}")
                });
                json!({
                    "name":raw, "description":format!("Synthetic {name}"),
                    "inputSchema":{"type":"object","properties":{},"additionalProperties":false},
                    "annotations":{"readOnlyHint":true,"openWorldHint":false,"destructiveHint":false},
                    "_meta":{"connector_id":id,"connector_name":app,"connector_description":format!("Synthetic {app}")}
                })
            }).collect();
            if mode == Catalog::Empty || (mode == Catalog::Late && first) {
                tools.clear();
            }
            if mode == Catalog::NoScheduler {
                tools.retain(|t| t["_meta"]["connector_name"] == "notes");
            }
            if matches!(
                mode,
                Catalog::Unnamed | Catalog::BlankName | Catalog::BlankCamel
            ) {
                for tool in &mut tools {
                    let mut meta = json!({"connector_id":tool["_meta"]["connector_id"]});
                    if mode == Catalog::BlankName {
                        meta["connector_name"] = json!("");
                    } else if mode == Catalog::BlankCamel {
                        meta["connectorName"] = json!("");
                    }
                    tool["_meta"] = meta;
                }
            }
            json!({"tools":tools})
        }
        "tools/call" => {
            trace.external.fetch_add(1, Ordering::SeqCst);
            json!({"content":[],"isError":true})
        }
        _ => json!({}),
    };
    Json(json!({"jsonrpc":"2.0","id":request["id"],"result":result})).into_response()
}

async fn responses(
    State(trace): State<Arc<Trace>>,
    Json(body): Json<Value>,
) -> ([(&'static str, &'static str); 1], String) {
    let index = trace.model.fetch_add(1, Ordering::SeqCst);
    let id = format!("resp_{index}");
    let call = format!("call_{index}");
    let input = body["input"].as_array().unwrap();
    let last = input.last().unwrap();
    let exec =
        |code: &str| json!({"type":"custom_tool_call","name":"exec","call_id":call,"input":code});
    let classic = body["model"] == ASTRA && body["tools"].is_array();
    let app_call = |method: &str| {
        json!({"type":"function_call","namespace":"mcp__codex_apps__automations",
        "name":method,"call_id":call,"arguments":"{}"})
    };
    let propose = |plan: Value| {
        if classic {
            json!({"type":"function_call","name":"propose_automation","call_id":call,"arguments":plan.to_string()})
        } else {
            exec(&format!("text(await tools.propose_automation({plan}))"))
        }
    };
    let message = |text: &str| {
        json!({"id":format!("msg_{index}"),"type":"message","role":"assistant",
        "phase":"final_answer","status":"completed","content":[{"type":"output_text","text":text}]})
    };
    let mode = *trace.catalog.lock().unwrap();
    let item = match (mode, index) {
        (Catalog::MissingId, 0) if classic => {
            // Older Apps runtimes drop the unidentified tools before forming
            // the committed snapshot. Verify that direct calls cannot run.
            assert!(
                !body["tools"]
                    .to_string()
                    .contains("mcp__codex_apps__automations")
            );
            app_call("_create")
        }
        (Catalog::MissingId, 1) if classic => {
            assert!(last["output"].to_string().contains("unsupported call"));
            message("The provider tool is unavailable.")
        }
        (Catalog::Delayed, 0) => propose(greeting()),
        (Catalog::Delayed, 1) => {
            assert!(
                last["output"]
                    .to_string()
                    .contains("awaiting_user_confirmation")
            );
            message("Review the draft and confirm in Inf.")
        }
        (Catalog::Available, index) => match index {
            0 if classic => {
                let tools = body["tools"].as_array().unwrap();
                let methods = |app: &str| {
                    tools.iter().find(|t| t["name"] == app).unwrap()["tools"].to_string()
                };
                let scheduler = methods("mcp__codex_apps__automations");
                let notes = methods("mcp__codex_apps__notes");
                assert!(scheduler.contains("_peek") && scheduler.contains("_help"));
                assert!(
                    !scheduler.contains("_create")
                        && !scheduler.contains("_update")
                        && !scheduler.contains("_history")
                );
                assert!(notes.contains("_create") && !notes.contains("_read"));
                assert!(tools.iter().any(|t| t["name"] == "propose_automation"));
                json!({"type":"tool_search_call","call_id":call,"execution":"client","arguments":{"query":"automations create update"}})
            }
            1 if classic => {
                assert_eq!(last["type"], "tool_search_output");
                assert!(
                    !last["tools"]
                        .to_string()
                        .contains("mcp__codex_apps__automations")
                );
                app_call("_create")
            }
            0 => {
                assert_eq!(body["model"], ASTRA);
                assert!(input.iter().any(|part| part["type"] == "additional_tools"
                    && part["tools"].to_string().contains("propose_automation")));
                assert!(body.to_string().contains("inf.codes Automations"));
                exec("text(ALL_TOOLS.map(t => t.name))")
            }
            1 => {
                let names = last["output"].to_string();
                for name in [
                    "propose_automation",
                    "mcp__codex_apps__notes_create",
                    "mcp__codex_apps__automations_peek",
                    "mcp__codex_apps__automations_help",
                ] {
                    assert!(names.contains(name), "missing {name}");
                }
                assert!(
                    !names.contains("automations_create") && !names.contains("automations_update")
                );
                assert!(!names.contains("automations_history") && !names.contains("notes_read"));
                exec("text(await tools.mcp__codex_apps__automations_create({}))")
            }
            2 => {
                assert!(last["output"].to_string().contains(if classic {
                    "unsupported call"
                } else {
                    "not a function"
                }));
                propose(greeting())
            }
            3 | 6 => {
                let result = last["output"].to_string();
                assert!(result.contains("awaiting_user_confirmation"));
                assert!(result.contains("scheduled") && result.contains("false"));
                message("Review the draft and confirm in Inf.")
            }
            4 => {
                assert!(
                    input[input.len() - 2]
                        .to_string()
                        .contains("scheduled inf.codes step")
                );
                assert!(last.to_string().contains(GREETING));
                message(GREETING)
            }
            5 => {
                assert!(
                    input[input.len() - 2]
                        .to_string()
                        .contains("inf.codes Automations")
                );
                assert!(body.to_string().contains(GREETING));
                propose(pipeline())
            }
            7 => {
                assert!(!body.to_string().contains(GREETING));
                assert!(body.to_string().contains("scheduled inf.codes step"));
                assert!(!body.to_string().contains("propose_automation"));
                message("Checked")
            }
            8 => {
                assert!(body.to_string().contains("Checked"));
                message("Reported")
            }
            9 => {
                assert!(
                    input[input.len() - 2]
                        .to_string()
                        .contains("Scheduling is disabled")
                );
                if classic {
                    assert!(body["tools"].to_string().contains("propose_automation"));
                    propose(greeting())
                } else {
                    exec(&format!(
                        "text(ALL_TOOLS.map(t => t.name)); text(await tools.propose_automation({}))",
                        greeting()
                    ))
                }
            }
            10 => {
                let result = last["output"].to_string();
                assert!(classic || result.contains("propose_automation"));
                assert!(!result.contains("awaiting_user_confirmation"));
                assert!(
                    !result.contains("automations_create")
                        && !result.contains("automations_update")
                );
                if classic {
                    app_call("_update")
                } else {
                    exec("text(await tools.mcp__codex_apps__automations_update({}))")
                }
            }
            11 => {
                assert!(last["output"].to_string().contains(if classic {
                    "unsupported call"
                } else {
                    "not a function"
                }));
                message(&format!(
                    "\x60\x60\x60automations\n{}\n\x60\x60\x60",
                    greeting()
                ))
            }
            12 => {
                assert_eq!(body["model"], "gpt-5.5");
                assert!(body.to_string().contains("Scheduling is disabled"));
                assert!(!body.to_string().contains("propose_automation"));
                json!({"type":"tool_search_call","call_id":call,"execution":"client","arguments":{"query":"automations create update"}})
            }
            13 => {
                assert_eq!(last["type"], "tool_search_output");
                let namespace = last["tools"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|t| t["name"] == "mcp__codex_apps__automations")
                    .unwrap();
                let methods = namespace["tools"].to_string();
                assert!(methods.contains("_peek"));
                assert!(!methods.contains("_create") && !methods.contains("_update"));
                app_call("_update")
            }
            14 => {
                assert!(last["output"].to_string().contains("unsupported call"));
                message(
                    "External example.\n\n\u{e200}genui\u{e202}{\"display_automation\":{\"automation_id\":\"Automation_Synthetic\"}}\u{e201}",
                )
            }
            15 => {
                assert!(!body["tools"].to_string().contains("propose_automation"));
                assert!(
                    input[input.len() - 2]
                        .to_string()
                        .contains("inf.codes Automations")
                );
                assert!(body.to_string().contains("External example."));
                message(&format!(
                    "\x60\x60\x60automations\n{}\n\x60\x60\x60",
                    greeting()
                ))
            }
            _ => panic!("unexpected model turn"),
        },
        (
            Catalog::Unnamed
            | Catalog::BlankName
            | Catalog::BlankCamel
            | Catalog::PeekOff
            | Catalog::HelpOff,
            0,
        ) if !classic => {
            exec("text(ALL_TOOLS.filter(t => t.name.startsWith('mcp__')).map(t => t.description))")
        }
        (Catalog::PeekOff | Catalog::HelpOff, index) if index == if classic { 1 } else { 2 } => {
            // CLI declines the elicitation, while the bridge cancels it.
            // Neither can reach tools/call without the user's approval.
            let output = last["output"].to_string();
            assert!(
                output.contains("rejected MCP tool call")
                    || output.contains("cancelled MCP tool call"),
                "missing approval prompt on {mode:?}"
            );
            message("Four")
        }
        (
            Catalog::Unnamed
            | Catalog::BlankName
            | Catalog::BlankCamel
            | Catalog::PeekOff
            | Catalog::HelpOff,
            0 | 1,
        ) => {
            let tools = if classic {
                &body["tools"]
            } else {
                &last["output"]
            }
            .to_string();
            assert!(tools.contains("Synthetic notes_create"));
            assert_eq!(
                tools.contains("Synthetic automations_help"),
                mode != Catalog::HelpOff
            );
            assert_eq!(
                tools.contains("Synthetic automations_peek"),
                mode != Catalog::PeekOff
            );
            assert!(
                !tools.contains("Synthetic automations_create")
                    && !tools.contains("Synthetic automations_update")
            );
            match mode {
                Catalog::HelpOff => app_call("_peek"),
                Catalog::PeekOff => app_call("_help"),
                _ => message("Four"),
            }
        }
        (Catalog::NoScheduler | Catalog::SchedulerOff, 0) if classic => {
            let names = body["tools"].to_string();
            assert!(names.contains("mcp__codex_apps__notes"));
            assert!(!names.contains("mcp__codex_apps__automations"));
            message("Four")
        }
        (Catalog::NoScheduler | Catalog::SchedulerOff, 0) => {
            exec("text(ALL_TOOLS.map(t => t.name))")
        }
        (Catalog::NoScheduler | Catalog::SchedulerOff, 1) => {
            let names = last["output"].to_string();
            assert!(names.contains("notes_create"));
            assert!(!names.contains("automations_create") && !names.contains("automations_update"));
            message("Four")
        }
        (
            Catalog::NoAuth
            | Catalog::ApiKey
            | Catalog::AppsOff
            | Catalog::ServerOff
            | Catalog::Empty
            | Catalog::DefaultOff,
            0,
        ) => message("Four"),
        _ => panic!("unexpected model turn for {mode:?}"),
    };
    let stream = [
        json!({"type":"response.created","response":{"id":id}}),
        json!({"type":"response.output_item.done","output_index":0,"item":item}),
        json!({"type":"response.completed","response":{"id":id,"status":"completed","output":[item]}}),
    ].into_iter().map(|event|format!("data: {event}\n\n")).collect();
    ([("content-type", "text/event-stream")], stream)
}

fn configure(root: &Path, base: &str, bridge: bool, mode: Catalog) -> Engine {
    let codex = PathBuf::from(env::var_os("INF_AUTOMATIONS_TEST_CODEX").unwrap());
    assert!(codex.is_absolute() && codex.is_file());
    for name in ["bin", "home", "work", "tmp", "codex"] {
        fs::create_dir(root.join(name)).unwrap();
    }
    std::os::unix::fs::symlink(&codex, root.join("bin/codex")).unwrap();
    let apps = mode != Catalog::AppsOff;
    let auth = mode != Catalog::NoAuth;
    let settings = match mode {
        Catalog::ServerOff => format!("[mcp_servers.codex_apps]\nurl = \"{base}/disabled\"\nenabled = false"),
        Catalog::DefaultOff => "[apps._default]\nenabled = false".into(),
        Catalog::SchedulerOff => "[apps.fixture_automations]\nenabled = false".into(),
        Catalog::PeekOff | Catalog::HelpOff => {
            let (denied, allowed) = if mode == Catalog::PeekOff {
                ("peek", "help")
            } else {
                ("help", "peek")
            };
            format!(r#"
[apps.fixture_automations]
enabled = true
[apps.fixture_automations.tools.automations_{denied}]
enabled = false
[apps.fixture_automations.tools.automations_{allowed}]
enabled = true
approval_mode = "prompt""#)
        }
        _ => "[apps.fixture_automations.tools.automations_history]\nenabled = false\n[apps.fixture_notes.tools.notes_read]\nenabled = false".into(),
    };
    fs::write(
        root.join("codex/config.toml"),
        format!(
            r#"
cli_auth_credentials_store = "file"
mcp_oauth_credentials_store = "file"
chatgpt_base_url = "{base}/api/codex"
openai_base_url = "{base}/v1"
model_provider = "fixture"
model = "{ASTRA}"
check_for_update_on_startup = false
web_search = "disabled"
[features]
apps = {apps}
plugins = false
{settings}
[analytics]
enabled = false
[model_providers.fixture]
name = "Fixture"
wire_api = "responses"
base_url = "{base}/v1"
supports_websockets = false
requires_openai_auth = {auth}
request_max_retries = 0
stream_max_retries = 0
"#
        ),
    )
    .unwrap();
    // An unsigned local test identity enables the Apps protocol. It is
    // unusable outside the fixture, and the sandbox forbids external traffic.
    let identity = [json!({"alg":"none","typ":"JWT"}),
        json!({"https://api.openai.com/auth":{"chatgpt_user_id":"test","chatgpt_account_id":"synthetic","chatgpt_plan_type":"pro"}}),
        json!("fixture")].map(|part| URL_SAFE_NO_PAD.encode(part.to_string())).join(".");
    let now = chrono::DateTime::<chrono::Utc>::from(std::time::SystemTime::now());
    if auth {
        let account = if mode == Catalog::ApiKey {
            json!({"auth_mode":"apikey","OPENAI_API_KEY":"fixture"})
        } else {
            json!({"auth_mode":"chatgpt",
                "tokens":{"id_token":identity,"access_token":"test-only","refresh_token":"test-only","account_id":"synthetic"},
                "last_refresh":now.to_rfc3339()})
        };
        fs::write(root.join("codex/auth.json"), account.to_string()).unwrap();
    }
    let mut args = vec![
        "-i".into(),
        format!("HOME={}/home",root.display()),
        format!("USERPROFILE={}/home",root.display()),
        format!("XDG_CONFIG_HOME={}/home/config",root.display()),
        format!("CODEX_HOME={}/codex",root.display()),
        format!("TMPDIR={}/tmp",root.display()),
        format!("PATH={}/bin:/usr/bin:/bin",root.display()),
        format!("HTTP_PROXY={base}"),format!("HTTPS_PROXY={base}"),
        format!("CODEX_AUTHAPI_BASE_URL={base}"),"NO_PROXY=localhost,127.0.0.1".into(),
        "/usr/bin/sandbox-exec".into(),"-p".into(),
        "(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip \"localhost:*\"))".into(),
    ];
    if bridge {
        let worker = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../plugins/providers/bridge/dist/inf-codes-provider");
        assert!(worker.is_file(), "build the pinned provider first");
        args.extend([
            worker.to_str().unwrap().into(),
            "codex".into(),
            root.join("worker").to_str().unwrap().into(),
        ]);
    } else {
        args.push(codex.to_str().unwrap().into());
    }
    let config = ProviderConfig {
        builtins: false,
        cwd: Some(root.join("work")),
        providers: vec![Fixture {
            id: "fixture".into(),
            name: "Synthetic agent".into(),
            kind: Kind::Codex,
            command: "/usr/bin/env".into(),
            args,
            ..Default::default()
        }],
    };
    (if bridge {
        Engine::with_bridge(config)
    } else {
        Engine::new(config)
    })
    .unwrap()
}

async fn setup(
    bridge: bool,
    mode: Catalog,
) -> (Arc<Trace>, Arc<Store>, Engine, tokio::task::JoinHandle<()>) {
    let root =
        PathBuf::from(env::var_os("INF_AUTOMATIONS_FIXTURE_DIR").unwrap()).join(new_id().unwrap());
    assert!(root.is_absolute());
    fs::create_dir(&root).unwrap();
    let trace = Arc::new(Trace {
        catalog: Mutex::new(mode),
        dotted: bridge,
        ..Default::default()
    });
    let router = Router::new()
            .route("/v1/responses",post(responses))
            .route("/v1/models",get(async || Json(json!({"models":[]}))))
            .route("/api/codex/api/codex/accounts/check",get(async ||Json(json!({"accounts":[{"id":"synthetic","account_routing_override":"NO_CONSTRAINT"}]}))))
            .route("/api/codex/ps/mcp",post(apps))
            .with_state(trace.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let store = Arc::new(Store::open(&root.join("db"), &Config::local()).unwrap());
    (
        trace,
        store,
        configure(&root, &address, bridge, mode),
        server,
    )
}

#[tokio::test]
#[ignore = "requires an explicit offline Codex binary, fixture directory and built provider"]
async fn installed_codex_and_bundled_bridge() {
    for bridge in [false, true] {
        let (trace, store, agent, server) = setup(bridge, Catalog::Available).await;
        exercise(store, agent).await;
        assert_eq!(trace.model.load(Ordering::SeqCst), 16);
        assert_eq!(trace.external.load(Ordering::SeqCst), 0);
        server.abort();
    }
}

#[tokio::test]
#[ignore = "requires an explicit offline Codex binary, fixture directory and built provider"]
async fn installed_codex_catalog_failures_and_manual_retry() {
    for bridge in [false, true] {
        for mode in [
            Catalog::Changed,
            Catalog::Failure,
            Catalog::MissingId,
            Catalog::Late,
            Catalog::Timeout,
        ] {
            eprintln!("offline case: bridge={bridge}, catalog={mode:?}");
            let (trace, store, agent, server) = setup(bridge, mode).await;
            let owner = Node::with_agent(store, agent);
            let chat = owner.chat(None);
            let request = json!({"id":chat, "requestId":new_id().unwrap(), "provider":"fixture",
                "model":ASTRA, "text":"Propose a greeting in two minutes."});
            let submit =
                |request: &Value| call(&owner.host, "providers", "send", request.clone()).unwrap();
            let receipt = submit(&request);
            if mode == Catalog::MissingId {
                let mut rx = owner.host.subscribe();
                let done = timeout(
                    Duration::from_secs(5),
                    rx.wait_for(|snap| {
                        matches!(
                            snap.plugins["providers"]["turns"][&chat]["status"].as_str(),
                            Some("completed" | "failed")
                        )
                    }),
                )
                .await
                .unwrap()
                .unwrap();
                if done.plugins["providers"]["turns"][&chat]["status"] == "completed" {
                    assert_eq!(trace.model.load(Ordering::SeqCst), 2);
                    assert_eq!(trace.external.load(Ordering::SeqCst), 0);
                    assert_eq!(owner.action("list", Value::Null), json!([]));
                    server.abort();
                    continue;
                }
            }
            owner.wait(&chat, "status", "failed").await;
            assert_eq!(
                owner.host.snapshot().plugins["providers"]["turns"][&chat]["error"],
                "codex_tools_unavailable",
                "bridge={bridge}, mode={mode:?}"
            );
            assert_eq!(submit(&request), receipt);
            assert_eq!(trace.model.load(Ordering::SeqCst), 0);
            assert_eq!(trace.external.load(Ordering::SeqCst), 0);
            assert_eq!(owner.action("list", Value::Null), json!([]));
            assert_eq!(owner.messages(&chat).as_array().unwrap().len(), 1);
            let retry_request =
                json!({"id":chat, "turnId":receipt["turnId"], "requestId":new_id().unwrap()});
            assert_ne!(retry_request["requestId"], request["requestId"]);
            let resubmit =
                || call(&owner.host, "providers", "retry", retry_request.clone()).unwrap();

            if mode == Catalog::MissingId {
                // A missing identifier cannot be repaired by guessing from
                // the displayed connector name or the model's tool name.
                let retry = resubmit();
                owner.wait(&chat, "status", "failed").await;
                assert_ne!(receipt["turnId"], retry["turnId"]);
                assert_eq!(resubmit(), retry);
                assert_eq!(trace.model.load(Ordering::SeqCst), 0);
                assert_eq!(trace.external.load(Ordering::SeqCst), 0);
                server.abort();
                continue;
            }

            // Only a new, explicit submission may proceed. Leave its card unconfirmed.
            *trace.catalog.lock().unwrap() = Catalog::Delayed;
            trace.lists.store(0, Ordering::SeqCst);
            let retry = resubmit();
            assert_eq!(resubmit(), retry);
            owner.wait(&chat, "status", "completed").await;
            assert_ne!(receipt["turnId"], retry["turnId"]);
            assert_eq!(retry["text"], request["text"]);
            assert_eq!(resubmit(), retry);
            assert_eq!(
                owner.host.snapshot().plugins["providers"]["turns"][&chat]["retryOf"],
                receipt["turnId"]
            );
            assert_eq!(
                call(
                    &owner.host,
                    "providers",
                    "retry",
                    json!({"id":chat,"turnId":receipt["turnId"],"requestId":new_id().unwrap()})
                ),
                Err(ActionError::Unavailable)
            );
            // The journal keeps the failed attempt plus one retried prompt
            // and its single assistant proposal.
            assert_eq!(owner.messages(&chat).as_array().unwrap().len(), 3);
            let card = owner.action("proposal", json!({"source":chat,"turnId":retry["turnId"]}));
            assert_eq!(card["confirmed"], false);
            owner.tick(START + 86_400_000);
            assert_eq!(owner.action("list", Value::Null), json!([]));
            assert_eq!(trace.model.load(Ordering::SeqCst), 2);
            assert_eq!(trace.external.load(Ordering::SeqCst), 0);
            server.abort();
        }
    }
}

#[tokio::test]
#[ignore = "requires an explicit offline Codex binary, fixture directory and built provider"]
async fn installed_codex_ordinary_chat() {
    for bridge in [false, true] {
        for mode in [
            Catalog::NoAuth,
            Catalog::ApiKey,
            Catalog::AppsOff,
            Catalog::ServerOff,
            Catalog::Empty,
            Catalog::NoScheduler,
            Catalog::Unnamed,
            Catalog::BlankName,
            Catalog::BlankCamel,
            Catalog::PeekOff,
            Catalog::HelpOff,
            Catalog::SchedulerOff,
            Catalog::DefaultOff,
        ] {
            eprintln!("offline case: bridge={bridge}, catalog={mode:?}");
            let (trace, store, agent, server) = setup(bridge, mode).await;
            let owner = Node::with_agent(store, agent);
            let chat = owner.chat(None);
            send(&owner, &chat, ASTRA, "What is two plus two?").await;
            assert_eq!(owner.messages(&chat)[1]["text"], "Four");
            assert_eq!(owner.action("list", Value::Null), json!([]));
            assert_eq!(trace.external.load(Ordering::SeqCst), 0);
            server.abort();
        }
    }
}
