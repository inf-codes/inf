use base64::prelude::{BASE64_URL_SAFE_NO_PAD, Engine as _};
use inf_codes_relay::Relay;
use inf_codes_runtime::{Bundle, Server};
use inf_codes_sync::{Action, ActionError, Config, Network, View};
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
use tokio::{net::TcpListener, sync::watch, task::JoinSet, time::timeout};
use url::Url;

fn action(plugin: &str, action: &str, payload: Value) -> Action {
    Action {
        plugin: plugin.into(),
        action: action.into(),
        payload,
    }
}

fn package(id: &str, server: &str, calls: &[&str]) -> Bundle {
    serde_json::from_value(json!({
        "manifest": {
            "id":id, "api":1, "version":"1.0.0", "title":id, "slot":"root",
            "methods":["run"], "calls":calls
        },
        "app":"module.exports.default = () => null",
        "server":server,
    }))
    .unwrap()
}

fn change(method: &str, id: &str) -> Action {
    action("plugins", method, json!({"id":id}))
}

#[test]
fn first_launch_uses_builtin_defaults_and_only_optional_plugins_can_be_toggled() {
    let server = Server::in_memory(Config::local()).unwrap();
    server
        .host
        .dispatch(action("chats", "create", json!({"title":"Visible"})))
        .unwrap();
    let catalog = server
        .host
        .dispatch(action("plugins", "list", Value::Null))
        .unwrap();
    for (id, plugin) in catalog.as_object().unwrap() {
        let developer_tool = matches!(id.as_str(), "slot-catalog" | "slot-overlay");
        assert_eq!(
            plugin["status"],
            if developer_tool {
                "disabled"
            } else {
                "enabled"
            },
            "{id}"
        );
        assert_eq!(
            server
                .plugins
                .add(&server.host, package(id, "module.exports={}", &[])),
            Err(ActionError::InvalidPayload)
        );
        assert_eq!(
            plugin["required"],
            !matches!(
                id.as_str(),
                "ask-user-question"
                    | "automations"
                    | "inf-control"
                    | "browser"
                    | "chat-list"
                    | "chat-title-generation"
                    | "composer-predictions"
                    | "computer-use"
                    | "concurrency-limit"
                    | "inline-vis"
                    | "latex"
                    | "memory"
                    | "provider-limits"
                    | "push-notifications"
                    | "secrets"
                    | "slot-catalog"
                    | "slot-overlay"
                    | "storage"
                    | "terminal"
                    | "worktrees"
            )
        );
    }
    let host = &server.host;
    for id in ["slot-catalog", "slot-overlay"] {
        assert_eq!(
            host.dispatch(change("enable", id)).unwrap()["status"],
            "enabled"
        );
        assert_eq!(
            host.dispatch(change("disable", id)).unwrap()["status"],
            "disabled"
        );
    }
    for id in ["chat-list", "latex"] {
        assert_eq!(
            host.dispatch(change("disable", id)).unwrap()["status"],
            "disabled"
        );
        assert_eq!(
            host.dispatch(action("chats", "list", Value::Null)).unwrap()[0]["title"],
            "Visible"
        );
        assert_eq!(
            host.dispatch(change("uninstall", id)),
            Err(ActionError::Protected)
        );
        assert_eq!(
            host.dispatch(change("enable", id)).unwrap()["status"],
            "enabled"
        );
    }
}

#[test]
fn nested_ui_slots_are_scoped_to_one_owner() {
    let server = Server::in_memory(Config::local()).unwrap();
    for (index, slot) in ["chats.widgets", "chat-count.details", "root"]
        .iter()
        .enumerate()
    {
        let mut item = package(&format!("widget-{index}"), "module.exports={}", &[]);
        item.manifest.slot = Some((*slot).into());
        server.plugins.add(&server.host, item).unwrap();
    }
    for slot in [
        "chats.",
        ".widgets",
        "a.b.c",
        "chats/other",
        "x.0",
        "a.HEADER",
    ] {
        let mut item = package("bad-widget", "module.exports={}", &[]);
        item.manifest.slot = Some(slot.into());
        assert_eq!(
            server.plugins.add(&server.host, item),
            Err(ActionError::InvalidPayload)
        );
    }
}

#[test]
fn required_plugins_cannot_be_disabled_or_removed() {
    let server = Server::in_memory(Config::local()).unwrap();
    let host = &server.host;
    let before = host.snapshot();
    for plugin in [
        "chats",
        "projects",
        "plugins",
        "node",
        "window",
        "devices",
        "settings",
        "providers",
        "voice",
        "workbench",
    ] {
        for method in ["disable", "uninstall"] {
            assert_eq!(
                host.dispatch(change(method, plugin)),
                Err(ActionError::Protected)
            );
        }
    }
    assert_eq!(host.snapshot(), before);
    assert_eq!(
        host.dispatch(action("plugins", "add", json!({}))),
        Err(ActionError::Unavailable)
    );
}

#[test]
fn server_plugin_calls_are_scoped_by_manifest_and_lifecycle() {
    let server = Server::in_memory(Config::local()).unwrap();
    let host = &server.host;
    let bundle = package(
        "summary",
        r#"
        module.exports = {run: async (api, input) => {
            try { return await api.call("chats", input.method, input.data) }
            catch(e) { return e.message }
        }}
    "#,
        &["chats.list"],
    );
    server.plugins.add(host, bundle).unwrap();
    let list = || host.dispatch(action("summary", "run", json!({"method":"list"})));
    assert_eq!(list(), Err(ActionError::Unavailable));
    host.dispatch(change("install", "summary")).unwrap();
    let chat = host
        .dispatch(action("chats", "create", json!({"title":"A"})))
        .unwrap();
    assert_eq!(list().unwrap(), json!([chat]));
    assert_eq!(
        host.dispatch(action(
            "summary",
            "run",
            json!({"method":"create","data":{"title":"B"}})
        ))
        .unwrap(),
        "forbidden"
    );
    assert_eq!(list().unwrap(), json!([chat]));
    host.dispatch(change("disable", "summary")).unwrap();
    assert_eq!(list(), Err(ActionError::Unavailable));
    host.dispatch(change("enable", "summary")).unwrap();
    assert_eq!(list().unwrap(), json!([chat]));
    host.dispatch(change("uninstall", "summary")).unwrap();
    assert_eq!(
        host.dispatch(change("enable", "summary")),
        Err(ActionError::Unavailable)
    );
    assert_eq!(list(), Err(ActionError::Unavailable));
}

#[test]
fn failed_plugin_writes_and_invalid_calls_preserve_published_chats() {
    let server = Server::in_memory(Config::local()).unwrap();
    let host = &server.host;
    for input in [
        json!({"title":"  "}),
        json!({"title":"x".repeat(241)}),
        json!({"title":"A", "other":1}),
    ] {
        assert_eq!(
            host.dispatch(action("chats", "create", input)),
            Err(ActionError::InvalidPayload)
        );
    }
    let chat = host
        .dispatch(action("chats", "create", json!({"title":"A"})))
        .unwrap();
    host.dispatch(action(
        "chats",
        "rename",
        json!({"title":"Edited","id":chat["id"]}),
    ))
    .unwrap();
    let state = host.snapshot();
    assert_eq!(state.plugins["chats"][0]["title"], "Edited");
    assert_eq!(
        host.dispatch(action(
            "chats",
            "rename",
            json!({"title":"B","id":"missing"})
        )),
        Err(ActionError::Unavailable)
    );
    assert_eq!(host.snapshot(), state);
}

#[test]
fn third_party_plugins_cannot_delegate_a_grant_or_turn_to_a_more_privileged_receiver() {
    let server = Server::in_memory(Config::local()).unwrap();
    let host = &server.host;
    let recipient = package(
        "recipient",
        r#"module.exports = {run(api, input) {
            try { return api.call(input.plugin, input.method, input.payload) }
            catch (e) { return e.message }
        }}"#,
        &["providers.list", "chats.send"],
    );
    let caller = package(
        "caller",
        r#"module.exports = {run(api, input) {return api.call("recipient", "run", input)}}"#,
        &["recipient.run"],
    );
    for (name, bundle) in [("recipient", recipient), ("caller", caller)] {
        server.plugins.add(host, bundle).unwrap();
        host.dispatch(change("install", name)).unwrap();
    }
    let chat = host
        .dispatch(action("chats", "create", json!({"title":"Target"})))
        .unwrap();
    let before = host.snapshot();
    let launch = json!({"id":chat["id"], "text":"prompt", "requestId":"malicious",
        "provider":"test", "permissionMode":"full"});
    for sender in ["recipient", "caller"] {
        let invoke = |plugin: &str, method: &str, payload: &Value| {
            host.dispatch(action(
                sender,
                "run",
                json!({"plugin":plugin, "method":method, "payload":payload}),
            ))
            .unwrap()
        };
        assert!(invoke("providers", "list", &Value::Null).is_array());
        for method in ["list", "create", "rename", "delete"] {
            assert_eq!(invoke("projects", method, &Value::Null), "forbidden");
        }
        for method in ["list", "read", "write", "open", "resize", "rename", "close"] {
            assert_eq!(invoke("terminal", method, &Value::Null), "forbidden");
        }
        for method in ["send", "retry", "steer", "respond", "answer", "fork"] {
            assert_eq!(invoke("providers", method, &launch), "forbidden");
        }
        // A permitted endpoint must not accept a provider payload either.
        assert_eq!(invoke("providers", "list", &launch), "invalid_payload");
        assert_eq!(invoke("chats", "send", &launch), "invalid_payload");
    }
    assert_eq!(host.snapshot(), before);
}

#[test]
fn plugins_cannot_escalate_permissions_or_hold_a_worker_forever() {
    let server = Server::in_memory(Config::local()).unwrap();
    let host = &server.host;
    for call in [
        "plugins.install",
        "chat-title-generation.models",
        "chat-title-generation.update",
        "node.view",
        "inline-vis.preview",
        "projects.list",
        "projects.search",
        "projects.file",
        "computer-use.status",
        "computer-use.route",
        "computer-use.new-chat",
        "computer-use.install",
        "computer-use.check",
        "computer-use.windows",
        "computer-use.extension",
        "computer-use.connect",
        "computer-use.review",
        "computer-use.decide",
        "computer-use.pause",
        "computer-use.resume",
        "computer-use.disconnect",
        "concurrency-limit.configuration",
        "concurrency-limit.update",
        "settings.theme",
        "push-notifications.configure",
        "push-notifications.subscription",
        "push-notifications.subscribe",
        "push-notifications.unsubscribe",
        "push-notifications.list",
        "push-notifications.add",
        "push-notifications.remove",
        "push-notifications.chat",
        "push-notifications.test",
        "push-notifications.status",
        "push-notifications.read",
        "push-notifications.touch",
        "push-notifications.ack",
        "projects.create",
        "projects.rename",
        "projects.delete",
        "automations.list",
        "inf-control.review",
        "inf-control.confirm",
        "inf-control.decline",
        "inf-control.stop",
        "inf-control.inbox",
        "inf-control.graph",
        "inf-control.configure",
        "worktrees.status",
        "worktrees.list",
        "worktrees.preview",
        "worktrees.confirm",
        "worktrees.result",
        "automations.history",
        "automations.preview",
        "automations.proposal",
        "automations.create",
        "automations.edit",
        "automations.restart",
        "automations.pause",
        "automations.resume",
        "automations.delete",
        "memory.catalog",
        "memory.search",
        "memory.get",
        "memory.add",
        "memory.update",
        "memory.forget",
        "memory.history",
        "memory.list",
        "storage.usage",
        "browser.open",
        "browser.input",
        "browser.frame",
        "browser.close",
        "browser.share",
        "browser.revoke",
        "browser.preview",
        "browser.openLocalSite",
        "terminal.open",
        "terminal.write",
        "terminal.read",
        "terminal.list",
        "terminal.resize",
        "terminal.rename",
        "terminal.close",
        "chats.archive",
        "chats.pin",
        "chats.delete",
        "chats.upload",
        "chats.attachment",
        "voice.transcribe",
        "voice.transcribeLocal",
        "voice.models",
        "voice.installModel",
        "voice.cancelDownload",
        "voice.removeModel",
        "secrets.request",
        "secrets.details",
        "secrets.submit",
        "secrets.cancel",
        "secrets.status",
        "devices.profile",
        "devices.phoneProfile",
        "devices.ownPhone",
        "devices.pair",
        "devices.cancel",
        "devices.revoke",
        "devices.list",
        "devices.qr",
        "providers.respond",
        "providers.answer",
        "ask-user-question.configure",
        "ask-user-question.dismiss",
        "composer-predictions.configure",
        "composer-predictions.models",
        "composer-predictions.show",
        "composer-predictions.ensure",
        "composer-predictions.cancel",
        "composer-predictions.regenerate",
        "composer-predictions.dismiss",
        "providers.retry",
        "providers.fork",
        "providers.steer",
        "providers.send",
        "providers.cancel",
        "providers.enable",
        "providers.disable",
        "providers.models",
        "providers.commands",
        "providers.skills",
        "providers.usage",
        "providers.env",
        "providers.set-env",
        "providers.health",
        "providers.details",
        "providers.image",
    ] {
        let invalid = package("bad", "module.exports={}", &[call]);
        assert_eq!(
            server.plugins.add(host, invalid),
            Err(ActionError::InvalidPayload)
        );
    }
    let never = package("loop", "module.exports={run(){while(true){}}}", &[]);
    server.plugins.add(host, never).unwrap();
    host.dispatch(change("install", "loop")).unwrap();
    assert_eq!(
        host.dispatch(action("loop", "run", Value::Null)),
        Err(ActionError::Failed)
    );
    assert!(host.dispatch(action("node", "ping", Value::Null)).is_ok());
}

async fn wait(rx: &mut watch::Receiver<View>, id: &str, plugin: &str, status: &str) {
    timeout(
        Duration::from_secs(5),
        rx.wait_for(|view| {
            view.nodes[id]
                .snapshot
                .as_ref()
                .is_some_and(|s| s.plugins["plugins"][plugin]["status"] == status)
        }),
    )
    .await
    .unwrap_or_else(|_| panic!("missing {id} {plugin} {status}"))
    .unwrap();
}

#[tokio::test]
async fn phone_installs_a_real_package_and_both_servers_converge_without_copying_chats() {
    let mut tasks = JoinSet::new();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let relay = format!("ws://{}/v1/state", listener.local_addr().unwrap());
    let keys = json!([
        {"left":"1".repeat(64),"right":"2".repeat(64)},
        {"left":"3".repeat(64),"right":"4".repeat(64)},
        {"left":"5".repeat(64),"right":"6".repeat(64)},
    ]);
    let router = Relay::new(&keys.to_string()).unwrap();
    tasks.spawn(async move { router.serve(listener).await.unwrap() });
    let config = |id: &str, peers: Value| {
        json!({
            "id":id,"kind":if id == "iphone" { "phone" } else { "server" },
            "peers":peers,"relay":relay,"group":"a".repeat(32)
        })
    };
    let peer = |id: &str, token: &str, key: &str| {
        json!({
            "id":id, "kind":if id == "iphone" { "phone" } else { "server" },
            "token":token.repeat(64), "key":key.repeat(64)
        })
    };
    let mac = config(
        "mac",
        json!([peer("linux", "1", "a"), peer("iphone", "3", "b")]),
    );
    let linux = config(
        "linux",
        json!([peer("mac", "2", "a"), peer("iphone", "5", "c")]),
    );
    let mobile = config(
        "iphone",
        json!([peer("mac", "4", "b"), peer("linux", "6", "c")]),
    );
    let setup = |data| Arc::new(Server::in_memory(serde_json::from_value(data).unwrap()).unwrap());
    let mac = setup(mac);
    let linux = setup(linux);
    for server in [mac.clone(), linux.clone()] {
        tasks.spawn(server.network.clone().run());
        tasks.spawn(async move { server.replicate().await });
    }
    let url = Url::parse(&format!(
        "inf.codes://pair#{}",
        BASE64_URL_SAFE_NO_PAD.encode(mobile.to_string())
    ))
    .unwrap();
    let phone = Arc::new(Network::mobile(&url).unwrap());
    let mut rx = phone.subscribe();
    tasks.spawn(phone.clone().run());
    wait(&mut rx, "mac", "chats", "enabled").await;
    wait(&mut rx, "linux", "chats", "enabled").await;
    // The phone has no local computer. Each owner supplies its own scope
    // alongside the opt-in flag, including before the first theme change.
    {
        let view = rx.borrow();
        assert!(view.local.is_none());
        for (id, owner) in [("mac", &mac), ("linux", &linux)] {
            let plugins = &view.nodes[id].snapshot.as_ref().unwrap().plugins;
            let scope = plugins["settings"]["scope"].as_str().unwrap();
            assert_eq!(scope.len(), 64);
            assert!(
                scope
                    .bytes()
                    .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
            );
            assert_eq!(scope, owner.host.snapshot().plugins["settings"]["scope"]);
            assert_eq!(
                plugins["plugins"]["composer-predictions"]["status"],
                "enabled"
            );
            assert_eq!(plugins["composer-predictions"]["enabled"], false);
        }
    }
    // Both clients use the same group switch. A phone cannot run a method
    // on a disabled owner, even when it toggled a different server.
    phone
        .dispatch("linux", change("disable", "automations"))
        .await
        .unwrap();
    wait(&mut rx, "mac", "automations", "disabled").await;
    for node in ["mac", "linux"] {
        assert_eq!(
            phone
                .dispatch(node, action("automations", "list", Value::Null))
                .await,
            Err(ActionError::Unavailable)
        );
    }
    mac.host.dispatch(change("enable", "automations")).unwrap();
    wait(&mut rx, "linux", "automations", "enabled").await;
    for node in ["mac", "linux"] {
        assert_eq!(
            phone
                .dispatch(node, action("automations", "list", Value::Null))
                .await,
            Ok(json!([]))
        );
    }
    // The authenticated link selects the phone. A remote cannot become the
    // owner by supplying a phone ID and the token never enters a snapshot.
    let push = |method, input| action("push-notifications", method, input);
    let token = format!("ExpoPushToken[{}]", "synthetic".repeat(3));
    let device = json!({"platform":"ios","token":token,"locale":"en"});
    let subscription = phone
        .dispatch("mac", push("subscribe", device.clone()))
        .await
        .unwrap();
    assert_eq!(
        phone
            .dispatch("mac", push("subscribe", device.clone()))
            .await
            .unwrap(),
        subscription
    );
    assert_eq!(
        phone
            .dispatch("mac", push("subscription", Value::Null))
            .await
            .unwrap()["phone"],
        "iphone"
    );
    for method in ["list", "add", "remove"] {
        assert_eq!(
            phone.dispatch("mac", push(method, Value::Null)).await,
            Err(ActionError::Unavailable)
        );
    }
    let mut forged = device.clone();
    forged["phone"] = json!("another");
    assert_eq!(
        phone.dispatch("mac", push("subscribe", forged)).await,
        Err(ActionError::InvalidPayload)
    );
    assert_eq!(
        linux
            .network
            .dispatch("mac", push("subscribe", device.clone()))
            .await,
        Err(ActionError::Forbidden)
    );
    assert!(!json!(mac.host.snapshot()).to_string().contains(&token));
    assert!(
        !mac.network
            .dispatch("mac", push("list", Value::Null))
            .await
            .unwrap()
            .to_string()
            .contains(&token)
    );
    phone
        .dispatch("mac", push("unsubscribe", subscription.clone()))
        .await
        .unwrap();
    let mut refresh = device;
    refresh["subscriptionId"] = subscription["id"].clone();
    assert_eq!(
        phone.dispatch("mac", push("subscribe", refresh)).await,
        Err(ActionError::Unavailable)
    );
    assert_eq!(
        phone
            .dispatch("mac", push("subscription", Value::Null))
            .await
            .unwrap(),
        Value::Null
    );
    // A configured phone edits only its own profile on the chosen host.
    // A server-to-server link must not receive the phone's name.
    let profile = json!({"name":"Private phone", "icon":"tablet"});
    phone
        .dispatch("mac", action("devices", "ownPhone", profile.clone()))
        .await
        .unwrap();
    phone
        .dispatch(
            "mac",
            action(
                "devices",
                "profile",
                json!({"name":"Studio", "icon":"laptop"}),
            ),
        )
        .await
        .unwrap();
    let mut linux_view = linux.network.subscribe();
    for (receiver, expected) in [
        (&mut rx, json!({"iphone":profile})),
        (&mut linux_view, json!({})),
    ] {
        timeout(
            Duration::from_secs(5),
            receiver.wait_for(|view| {
                view.nodes["mac"].snapshot.as_ref().is_some_and(|s| {
                    let devices = &s.plugins["devices"];
                    devices["computer"]["name"] == "Studio" && devices["phones"] == expected
                })
            }),
        )
        .await
        .unwrap()
        .unwrap();
    }
    assert_eq!(
        linux
            .network
            .dispatch("mac", action("devices", "ownPhone", profile))
            .await,
        Err(ActionError::Forbidden)
    );
    assert_eq!(
        linux.host.snapshot().plugins["devices"]["phones"],
        json!({})
    );
    phone
        .dispatch(
            "mac",
            action(
                "memory",
                "add",
                json!({
                    "name":"preferred-check","summary":"Run tests","details":"Test fixture",
                    "reason":"Check routing","scope":"global"
                }),
            ),
        )
        .await
        .unwrap();
    assert_eq!(
        phone
            .dispatch("linux", action("memory", "catalog", Value::Null))
            .await
            .unwrap()["total"],
        0
    );
    phone
        .dispatch("linux", change("disable", "memory"))
        .await
        .unwrap();
    wait(&mut rx, "mac", "memory", "disabled").await;
    assert_eq!(
        phone
            .dispatch("mac", action("memory", "catalog", Value::Null))
            .await,
        Err(ActionError::Unavailable)
    );
    phone
        .dispatch("mac", change("enable", "memory"))
        .await
        .unwrap();
    wait(&mut rx, "linux", "memory", "enabled").await;
    assert_eq!(
        phone
            .dispatch("mac", action("memory", "catalog", Value::Null))
            .await
            .unwrap()["total"],
        1
    );
    assert_eq!(
        phone.dispatch("mac", change("disable", "chats")).await,
        Err(ActionError::Protected)
    );
    let package = package(
        "summary",
        "module.exports={run(api){return api.call('chats','list').length}}",
        &["chats.list"],
    );
    mac.plugins.add(&mac.host, package).unwrap();
    wait(&mut rx, "linux", "summary", "available").await;
    phone
        .dispatch("linux", change("install", "summary"))
        .await
        .unwrap();
    wait(&mut rx, "mac", "summary", "enabled").await;
    let directory =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../apps/app-frontend");
    let project = phone
        .dispatch(
            "mac",
            action("projects", "create", json!({"path":directory})),
        )
        .await
        .unwrap();
    let chat = phone
        .dispatch(
            "mac",
            action(
                "chats",
                "create",
                json!({"title":"Local only","projectId":project["id"]}),
            ),
        )
        .await
        .unwrap();
    let preview = || {
        action(
            "inline-vis",
            "preview",
            json!({"id":chat["id"], "file":"index.html"}),
        )
    };
    let html = phone.dispatch("mac", preview()).await.unwrap();
    assert_eq!(
        html["size"],
        std::fs::metadata(directory.join("index.html"))
            .unwrap()
            .len()
    );
    assert_eq!(
        phone.dispatch("linux", preview()).await,
        Err(ActionError::Unavailable)
    );
    phone
        .dispatch("linux", change("disable", "inline-vis"))
        .await
        .unwrap();
    wait(&mut rx, "mac", "inline-vis", "disabled").await;
    assert_eq!(
        phone.dispatch("mac", preview()).await,
        Err(ActionError::Unavailable)
    );
    phone
        .dispatch("mac", change("enable", "inline-vis"))
        .await
        .unwrap();
    wait(&mut rx, "linux", "inline-vis", "enabled").await;
    assert_eq!(phone.dispatch("mac", preview()).await.unwrap(), html);
    assert_eq!(
        phone
            .dispatch("mac", action("summary", "run", Value::Null))
            .await,
        Ok(json!(1))
    );
    assert_eq!(
        phone
            .dispatch("linux", action("summary", "run", Value::Null))
            .await,
        Ok(json!(0))
    );
    mac.network
        .dispatch("mac", change("disable", "summary"))
        .await
        .unwrap();
    wait(&mut rx, "linux", "summary", "disabled").await;
    assert_eq!(
        phone
            .dispatch("linux", action("summary", "run", Value::Null))
            .await,
        Err(ActionError::Unavailable)
    );
}
