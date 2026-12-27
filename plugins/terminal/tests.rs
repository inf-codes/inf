use super::*;
use inf_codes_sync::{Action, Config, Network};
use portable_pty::CommandBuilder;
use std::time::Duration;
use tokio::time::timeout;

// Use the actual PTY, never the developer's interactive shell profile.
fn fixture(directory: Option<&Path>) -> CommandBuilder {
    #[cfg(unix)]
    let mut cmd = {
        let mut shell = CommandBuilder::new("/bin/sh");
        shell.arg("-i");
        shell.env_clear();
        shell.env("PATH", "/usr/bin:/bin");
        shell.env("SHELL", "/bin/sh");
        shell.env("HOME", "/");
        shell.env("PS1", "ready> ");
        shell
    };
    #[cfg(windows)]
    let mut cmd = {
        let mut shell = CommandBuilder::new("cmd.exe");
        shell.arg("/D");
        shell.arg("/Q");
        shell.env("PROMPT", "ready$G ");
        shell.env("INF_TEST", "15");
        shell
    };
    if let Some(dir) = directory {
        cmd.cwd(dir);
    }
    cmd
}

fn host() -> Arc<Host> {
    let store = Arc::new(Store::memory().unwrap());
    let mut host = Host::default();
    projects::install(&mut host, store.clone()).unwrap();
    install_with(&mut host, store.clone(), fixture).unwrap();
    plugins::Plugins::new(store, "desktop")
        .register(&mut host)
        .unwrap();
    Arc::new(host)
}

fn action(method: &str, payload: Value) -> Action {
    Action {
        plugin: "terminal".into(),
        action: method.into(),
        payload,
    }
}

async fn until(node: &Network, target: &str, id: &Value, marker: &str) -> String {
    timeout(Duration::from_secs(8), async {
        let mut cursor = 0;
        let mut bytes = vec![];
        loop {
            let frame = node
                .dispatch(
                    target,
                    action(
                        "read",
                        json!({
                            "id":id,"cursor":cursor,"waitMs":400,
                        }),
                    ),
                )
                .await
                .unwrap();
            assert_eq!(frame["reset"], false);
            bytes.extend(
                BASE64_STANDARD
                    .decode(frame["data"].as_str().unwrap())
                    .unwrap(),
            );
            cursor = frame["next"].as_u64().unwrap();
            let text = String::from_utf8_lossy(&bytes);
            if text.contains(marker) {
                return text.into_owned();
            }
            assert!(
                frame["exitCode"].is_null() || frame["more"] == true,
                "missing {marker} in {text:?}"
            );
        }
    })
    .await
    .expect("terminal output timed out")
}

#[test]
fn rejects_commands_paths_bad_dimensions_and_oversize_input() {
    let host = host();
    for (method, invalid) in [
        ("open", json!({"command":"custom"})),
        ("open", json!({"cwd":"/"})),
        ("open", json!({"chatId":"chat"})),
        ("open", json!({"rows":0})),
        ("open", json!({"cols":1001})),
        (
            "write",
            json!({"id":"missing","text":"z".repeat(MAX_INPUT+1)}),
        ),
        ("write", json!({"id":"missing","text":"","data":"YQ=="})),
        ("write", json!({"id":"missing","data":"wrong%"})),
        ("resize", json!({"id":"missing","cols":0,"rows":10})),
        ("rename", json!({"id":"missing","title":"a\nb"})),
        ("close", json!({"id":"missing","all":true})),
    ] {
        assert_eq!(
            host.dispatch(action(method, invalid)),
            Err(ActionError::InvalidPayload)
        );
    }
    assert_eq!(
        host.dispatch(action("open", json!({"projectId":"absent"}))),
        Err(ActionError::Unavailable)
    );
    assert_eq!(host.snapshot().plugins["terminal"]["count"], 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn disabling_blocks_every_method_and_preserves_live_sessions() {
    let host = host();
    let change = |method: &str| {
        host.dispatch(Action {
            plugin: "plugins".into(),
            action: method.into(),
            payload: json!({"id": "terminal"}),
        })
    };
    let session = host.dispatch(action("open", Value::Null)).unwrap();
    let id = &session["id"];
    assert_eq!(change("disable").unwrap()["status"], "disabled");
    assert_eq!(change("uninstall"), Err(ActionError::Protected));
    for (method, payload) in [
        ("list", Value::Null),
        ("open", Value::Null),
        ("read", json!({"id": id})),
        ("write", json!({"id": id, "text": "echo hidden\r"})),
        ("resize", json!({"id": id, "cols": 90, "rows": 30})),
        ("rename", json!({"id": id, "title": "Changed"})),
        ("close", json!({"id": id})),
    ] {
        assert_eq!(
            host.dispatch(action(method, payload)),
            Err(ActionError::Unavailable),
            "{method}"
        );
    }
    assert_eq!(change("enable").unwrap()["status"], "enabled");
    let list = host.dispatch(action("list", Value::Null)).unwrap();
    assert_eq!(list["items"], json!([session]));
    host.dispatch(action("close", json!({"id": id}))).unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shell_lifecycle() {
    let host = host();
    let node = Network::server(host.clone(), Config::local()).unwrap();
    let open = || host.dispatch(action("open", Value::Null)).unwrap()["id"].clone();
    let first = open();
    let second = open();
    assert_ne!(first, second);
    assert_eq!(host.snapshot().plugins["terminal"]["count"], 2);
    let list = host
        .dispatch(action("list", json!({"after":first})))
        .unwrap();
    assert_eq!(list["items"][0]["id"], second);
    host.dispatch(action("rename", json!({"id":first,"title":"Compile"})))
        .unwrap();
    let snapshot = host.snapshot();
    assert!(!json!(snapshot).to_string().contains("Compile"));
    until(&node, "desktop", &first, "ready>").await;
    let cmd = if cfg!(windows) {
        "echo output-%INF_TEST%\r"
    } else {
        "printf 'output-%s\\n' $((10 + 5))\r"
    };
    host.dispatch(action("write", json!({"id":first,"text":cmd})))
        .unwrap();
    until(&node, "desktop", &first, "output-15").await;
    assert_eq!(host.snapshot(), snapshot);
    let quit = "exit 7\r";
    host.dispatch(action(
        "write",
        json!({"id":first,"data":BASE64_STANDARD.encode(quit)}),
    ))
    .unwrap();
    timeout(Duration::from_secs(6), async {
        loop {
            let list = host.dispatch(action("list", Value::Null)).unwrap();
            if list["items"][0]["exitCode"] == 7 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .unwrap();
    let out = host.dispatch(action("read", json!({"id":first}))).unwrap();
    assert_eq!(out["exitCode"], 7);
    assert_eq!(
        host.dispatch(action("write", json!({"id":first,"text":"x"}))),
        Err(ActionError::Unavailable)
    );
    for id in [first, second] {
        host.dispatch(action("close", json!({"id":id}))).unwrap();
        assert_eq!(
            host.dispatch(action("read", json!({"id":id}))),
            Err(ActionError::Unavailable)
        );
    }
    assert_eq!(host.snapshot().plugins["terminal"]["count"], 0);
}

#[test]
fn answers_only_the_initial_conpty_cursor_query() {
    use std::io::Read;
    for (first, rest, expected, retained) in [
        ("\x1b[", "6n\x1b[cHi", "\x1b[1;1R\x1b[?1;2c", "Hi"),
        ("\x1b[6n", "", "\x1b[1;1R", ""),
        ("\x1b[6nHi\x1b[6n", "", "\x1b[1;1R", "Hi\x1b[6n"),
        ("\x1b[2J\x1b[H", "", "", "\x1b[2J\x1b[H"),
    ] {
        let reader = first.as_bytes().chain(rest.as_bytes());
        let mut reply = vec![];
        let output = Output::default();
        process::conpty_start(reader, &mut reply, &output).unwrap();
        assert_eq!(reply, expected.as_bytes());
        assert_eq!(
            output.read(0, 0).unwrap()["data"],
            BASE64_STANDARD.encode(retained)
        );
    }
}

#[cfg(unix)]
#[tokio::test]
async fn project_and_resize_are_independent_of_chats() {
    let host = host();
    let node = Network::server(host.clone(), Config::local()).unwrap();
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests");
    let project = host
        .dispatch(Action {
            plugin: "projects".into(),
            action: "create".into(),
            payload: json!({"path":path}),
        })
        .unwrap();
    let session = host
        .dispatch(action("open", json!({"projectId":project["id"]})))
        .unwrap();
    host.dispatch(Action {
        plugin: "projects".into(),
        action: "delete".into(),
        payload: json!({"id":project["id"]}),
    })
    .unwrap();
    assert_eq!(
        host.dispatch(action("open", json!({"projectId":project["id"]}))),
        Err(ActionError::Unavailable)
    );
    let id = &session["id"];
    host.dispatch(action("resize", json!({"id":id,"rows":37,"cols":105})))
        .unwrap();
    host.dispatch(action(
        "write",
        json!({"id":id,"text":"pwd -P; stty size\r"}),
    ))
    .unwrap();
    let text = until(&node, "desktop", id, "37 105").await;
    assert!(text.contains(path.canonicalize().unwrap().to_str().unwrap()));
    let tail = host
        .dispatch(action("read", json!({"id":id,"cursor":text.len()})))
        .unwrap();
    assert_eq!(tail["cols"], 105);
    assert_eq!(tail["rows"], 37);
    assert!(!json!(host.snapshot()).to_string().contains("37 105"));
    host.dispatch(action("close", json!({"id":id}))).unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn two_phones_share_one_shell_and_keep_independent_read_cursors() {
    use base64::prelude::BASE64_URL_SAFE_NO_PAD;
    use inf_codes_relay::Relay;
    use tokio::{net::TcpListener, task::JoinSet};
    use url::Url;

    let mut tasks = JoinSet::new();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let relay = format!("ws://{}/v1/state", listener.local_addr().unwrap());
    let tokens = json!([
        {"left":"1".repeat(64),"right":"2".repeat(64)},
        {"left":"3".repeat(64),"right":"4".repeat(64)},
    ]);
    let router = Relay::new(&tokens.to_string()).unwrap();
    tasks.spawn(async move { router.serve(listener).await.unwrap() });
    let config = json!({
        "id":"mac","kind":"server","group":"a".repeat(32),"relay":relay,
        "peers":[
            {"id":"iphone","kind":"phone","token":"1".repeat(64),"key":"b".repeat(64)},
            {"id":"pixel","kind":"phone","token":"3".repeat(64),"key":"c".repeat(64)}
        ]
    });
    let host = host();
    let mac =
        Arc::new(Network::server(host.clone(), serde_json::from_value(config).unwrap()).unwrap());
    tasks.spawn(mac.clone().run());
    let phone = |id: &str, token: &str, key: &str| {
        let config = json!({
            "id":id,"kind":"phone","group":"a".repeat(32),"relay":relay,
            "peers":[{"id":"mac","kind":"server","token":token.repeat(64),"key":key.repeat(64)}]
        });
        let link = BASE64_URL_SAFE_NO_PAD.encode(config.to_string());
        Arc::new(
            Network::mobile(&Url::parse(&format!("inf.codes://pair#{link}")).unwrap()).unwrap(),
        )
    };
    let a = phone("iphone", "2", "b");
    let b = phone("pixel", "4", "c");
    for phone in [&a, &b] {
        tasks.spawn(phone.clone().run());
        timeout(
            Duration::from_secs(5),
            phone.subscribe().wait_for(|view| view.nodes["mac"].online),
        )
        .await
        .unwrap()
        .unwrap();
    }
    let id = a.dispatch("mac", action("open", json!({}))).await.unwrap()["id"].clone();
    assert_eq!(
        b.dispatch("mac", action("list", Value::Null))
            .await
            .unwrap()["items"][0]["id"],
        id
    );
    a.dispatch("mac", action("write", json!({"id":id,"text":"v=701\r"})))
        .await
        .unwrap();
    b.dispatch(
        "mac",
        action("write", json!({"id":id,"text":"echo across-$v\r"})),
    )
    .await
    .unwrap();
    let a_output = until(&a, "mac", &id, "across-701").await;
    let b_output = until(&b, "mac", &id, "across-701").await;
    assert!(a_output.contains("v=701") && b_output.contains("v=701"));
    assert!(!json!(host.snapshot()).to_string().contains("across-701"));

    // A long-poll reader must not block an input event on the same connection.
    let cursor = b
        .dispatch("mac", action("read", json!({"id":id})))
        .await
        .unwrap()["next"]
        .clone();
    let pending = b.dispatch(
        "mac",
        action("read", json!({"id":id,"cursor":cursor,"waitMs":2000})),
    );
    let input = async {
        tokio::time::sleep(Duration::from_millis(30)).await;
        b.dispatch(
            "mac",
            action("write", json!({"id":id,"text":"echo another-$v\r"})),
        )
        .await
        .unwrap()
    };
    let (read, _) = timeout(Duration::from_millis(1500), async {
        tokio::join!(pending, input)
    })
    .await
    .unwrap();
    assert!(read.unwrap()["next"].as_u64() > cursor.as_u64());
    until(&mac, "mac", &id, "another-701").await;
    b.dispatch("mac", action("close", json!({"id":id})))
        .await
        .unwrap();
    assert_eq!(
        a.dispatch("mac", action("write", json!({"id":id,"text":"stale"})))
            .await,
        Err(ActionError::Unavailable)
    );
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "needs a private Linux container with at least 500 free PTYs"]
async fn five_hundred_live_shells() {
    let host = host();
    let node = Network::server(host.clone(), Config::local()).unwrap();
    let ids: Vec<_> = (0..500)
        .map(|_| host.dispatch(action("open", Value::Null)).unwrap()["id"].clone())
        .collect();
    let rows = host.dispatch(action("list", Value::Null)).unwrap();
    assert_eq!(rows["items"].as_array().unwrap().len(), 500);
    assert!(
        serde_json::to_vec(&host.snapshot().plugins["terminal"])
            .unwrap()
            .len()
            < 100
    );
    for (index, id) in ids.iter().enumerate() {
        let text = format!("echo shell-$(({index} + 1))\r");
        host.dispatch(action("write", json!({"id":id,"text":text})))
            .unwrap();
    }
    for (index, id) in ids.iter().enumerate() {
        until(&node, "desktop", id, &format!("shell-{}\r", index + 1)).await;
    }
    for id in ids {
        host.dispatch(action("close", json!({"id":id}))).unwrap();
    }
    assert_eq!(host.snapshot().plugins["terminal"]["count"], 0);
}
