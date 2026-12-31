use inf_relay::Relay;
use inf_transport::{Config, Error, Node, Role};
use serde_json::{Value, json};
use std::{
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

fn wait(description: &str, mut condition: impl FnMut() -> bool) {
    let start = Instant::now();
    while !condition() {
        assert!(
            start.elapsed() < Duration::from_secs(10),
            "timed out waiting for {description}"
        );
        thread::sleep(Duration::from_millis(20));
    }
}

fn echo(config: Config) -> Node {
    let device = config.device_id.clone();
    Node::start(
        config,
        Arc::new(move |sender, value| json!({"sender":sender,"device":device,"value":value})),
    )
    .unwrap()
}

fn online(node: &Node, count: usize) -> bool {
    node.peers().iter().filter(|p| p.online).count() == count
}

#[test]
fn three_nodes_two_clients_all_pairs_offline_rejoin_and_relay_restart() {
    let relay = Relay::bind("127.0.0.1:0".parse().unwrap()).unwrap();
    let config = Config::mesh(
        &relay.url(),
        &["desktop", "laptop", "runner"],
        &["iphone", "samsung"],
    )
    .unwrap();
    let mut nodes = config.clone().into_iter().map(echo).collect::<Vec<_>>();
    wait("five authenticated devices", || {
        nodes.iter().all(|n| online(n, 4))
    });
    assert_eq!(
        nodes[0]
            .peers()
            .iter()
            .filter(|p| p.role == Role::Client)
            .count(),
        2
    );
    for sender in &nodes {
        for receiver in &nodes {
            if receiver.device_id() == sender.device_id() {
                continue;
            }
            let command = json!({"method":"state.snapshot","params":{"page":2}});
            let response = sender
                .request(receiver.device_id(), command.clone())
                .unwrap();
            assert_eq!(
                response,
                json!({"sender":sender.device_id(),"device":receiver.device_id(),"value":command})
            );
        }
    }

    // A 1.8 MB image sent as base64 fits in a single RPC envelope.
    let content = "🔒".repeat(600_000);
    let response = nodes[3].request("runner", json!(content)).unwrap();
    assert_eq!(response["value"], content);
    assert!(matches!(
        nodes[0].request("runner", json!("a".repeat(4 * 1024 * 1024))),
        Err(Error::TooLarge)
    ));
    assert!(matches!(
        nodes[0].request("untrusted", Value::Null),
        Err(Error::Untrusted)
    ));

    drop(nodes.pop());
    wait("departure", || nodes.iter().all(|n| online(n, 3)));
    assert!(matches!(
        nodes[1].request("samsung", Value::Null),
        Err(Error::Offline)
    ));
    nodes.push(echo(config[4].clone()));
    wait("authenticated rejoin", || {
        nodes.iter().all(|n| online(n, 4))
    });
    let addr = relay.addr();
    drop(relay);
    wait("disconnected clients", || {
        nodes.iter().all(|n| online(n, 0))
    });
    let _next = Relay::bind(addr).unwrap();
    wait("reconnected mesh", || nodes.iter().all(|n| online(n, 4)));
    assert_eq!(
        nodes[4].request("laptop", Value::Null).unwrap()["sender"],
        "samsung"
    );
}

#[test]
fn same_device_names_in_two_networks_and_revoked_peer() {
    let relay = Relay::bind("127.0.0.1:0".parse().unwrap()).unwrap();
    let first = Config::mesh(&relay.url(), &["host"], &["phone"]).unwrap();
    let second = Config::mesh(&relay.url(), &["host"], &["phone"]).unwrap();
    let host_a = echo(first[0].clone());
    let phone_b = echo(second[1].clone());
    let host_b = echo(second[0].clone());
    wait("second mesh", || online(&phone_b, 1) && online(&host_b, 1));
    assert!(matches!(
        host_a.request("phone", Value::Null),
        Err(Error::Offline)
    ));
    let phone_a = echo(first[1].clone());
    wait("both meshes", || online(&host_a, 1) && online(&phone_a, 1));
    host_a.revoke("phone").unwrap();
    wait("first host departure", || online(&phone_a, 0));
    assert!(matches!(
        host_a.request("phone", Value::Null),
        Err(Error::Untrusted)
    ));
    assert_eq!(
        phone_b.request("host", Value::Null).unwrap()["device"],
        "host"
    );
}

#[test]
fn dropped_reply_does_not_repeat_the_operation() {
    let relay = Relay::bind("127.0.0.1:0".parse().unwrap()).unwrap();
    let configs = Config::mesh(&relay.url(), &["host"], &["phone"]).unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let count = calls.clone();
    let host = Node::start(
        configs[0].clone(),
        Arc::new(move |_, _| {
            count.fetch_add(1, Ordering::SeqCst);
            thread::sleep(Duration::from_millis(600));
            Value::Null
        }),
    )
    .unwrap();
    let phone = Arc::new(echo(configs[1].clone()));
    wait("connection", || online(&phone, 1) && online(&host, 1));
    let caller = phone.clone();
    let running = thread::spawn(move || caller.request("host", json!({"operationId":"op-1"})));
    wait("handler invocation", || calls.load(Ordering::SeqCst) > 0);
    let addr = relay.addr();
    drop(relay);
    assert!(matches!(
        running.join().unwrap(),
        Err(Error::OutcomeUnknown)
    ));
    let _next = Relay::bind(addr).unwrap();
    wait("next connection", || online(&phone, 1) && online(&host, 1));
    thread::sleep(Duration::from_millis(650));
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[test]
fn pairing_requires_owner_confirmation_and_revocation_survives_restart() {
    use inf_transport::Pairing;
    let relay = Relay::bind("127.0.0.1:0".parse().unwrap()).unwrap();
    let configs = Config::mesh(&relay.url(), &["owner", "workstation"], &[]).unwrap();
    let root = std::env::temp_dir().join(format!("inf-enroll-{}", configs[0].network_id));
    let local = root.join("owner");
    let other = root.join("workstation");
    configs[0].save(&local).unwrap();
    configs[1].save(&other).unwrap();
    let owner = echo(Config::load(&local).unwrap());
    let workstation = echo(Config::load(&other).unwrap());
    wait("two initial nodes", || {
        online(&owner, 1) && online(&workstation, 1)
    });
    assert!(matches!(
        workstation.invite("x", Role::Client),
        Err(Error::OwnerOnly)
    ));

    let pending = owner.invite("cancelled", Role::Client).unwrap();
    owner.cancel_invite(&pending.id).unwrap();
    assert!(owner.cancel_invite(&pending.id).is_err());
    let invite = owner.invite("guest", Role::Client).unwrap();
    let mut altered = invite.token.clone();
    altered.push('0');
    assert!(Pairing::begin(&altered).is_err());
    let pairing = Pairing::begin(&invite.token).unwrap();
    assert_eq!(owner.pending()[0].fingerprint, pairing.fingerprint());
    assert!(owner.approve(&invite.id, "different phone").is_err());
    assert!(matches!(
        owner.request("guest", Value::Null),
        Err(Error::Untrusted)
    ));
    owner.approve(&invite.id, pairing.fingerprint()).unwrap();
    assert!(owner.pending().is_empty());
    assert!(owner.approve(&invite.id, pairing.fingerprint()).is_err());
    let guest = echo(pairing.finish().unwrap());
    wait("signed roster gossip", || {
        online(&guest, 2) && online(&owner, 2) && online(&workstation, 2)
    });
    assert!(Pairing::begin(&invite.token).is_err());
    assert_eq!(
        guest.request("workstation", Value::Null).unwrap()["sender"],
        "guest"
    );
    assert!(matches!(guest.revoke("owner"), Err(Error::OwnerOnly)));
    owner.revoke("guest").unwrap();
    wait("revocation", || {
        online(&owner, 1)
            && online(&workstation, 1)
            && online(&guest, 0)
            && workstation.peers().len() == 1
    });
    drop(workstation);
    drop(owner);
    let restored = echo(Config::load(&other).unwrap());
    let authority = echo(Config::load(&local).unwrap());
    wait("restored membership", || {
        online(&restored, 1) && online(&authority, 1)
    });
    assert!(matches!(
        restored.request("guest", Value::Null),
        Err(Error::Untrusted)
    ));
    assert!(matches!(
        authority.request("guest", Value::Null),
        Err(Error::Untrusted)
    ));
}

fn mobile(method: &str, params: Value) -> Value {
    use inf_transport::ffi::{inf_transport_call, inf_transport_free};
    use std::ffi::{CStr, CString};
    let json = CString::new(json!({"method":method,"params":params}).to_string()).unwrap();
    // SAFETY: input lives through the blocking call. Copy the reply before releasing it.
    unsafe {
        let result = inf_transport_call(json.as_ptr());
        let reply = serde_json::from_slice(CStr::from_ptr(result).to_bytes()).unwrap();
        inf_transport_free(result);
        reply
    }
}

#[test]
fn native_bridge_accepts_only_client_invites_and_keeps_keys_off_the_bridge() {
    let relay = Relay::bind("127.0.0.1:0".parse().unwrap()).unwrap();
    let config = Config::owner(&relay.url(), "server").unwrap();
    let root = std::env::temp_dir().join(format!("inf-bridge-{}", config.network_id));
    let profile = root.join("mobile");
    config.save(&root).unwrap();
    assert_eq!(
        mobile("open", json!({"profile":profile}))["error"]["code"],
        "not_paired"
    );
    assert_eq!(
        mobile("open", json!({"profile":root}))["error"]["code"],
        "untrusted_device"
    );
    let server = echo(config);
    let node = server.invite("laptop", Role::Node).unwrap();
    assert!(
        mobile("pair.begin", json!({"profile":profile,"token":node.token}))["error"].is_object()
    );
    let phone = server.invite("mobile", Role::Client).unwrap();
    let reply = mobile("pair.begin", json!({"profile":profile,"token":phone.token}));
    let fingerprint = reply["result"]["fingerprint"].as_str().unwrap();
    assert_eq!(server.pending()[0].fingerprint, fingerprint);
    server.approve(&phone.id, fingerprint).unwrap();
    let result = mobile("pair.finish", json!({"profile":profile}));
    assert_eq!(result, json!({"result":{"deviceId":"mobile"}}));
    wait("mobile client", || {
        mobile("peers", json!({"profile":profile}))["result"][0]["online"] == true
    });
    let result = mobile(
        "request",
        json!({"profile":profile,"peer":"server","payload":{"method":"snapshot","params":{}}}),
    );
    assert_eq!(result["result"]["sender"], "mobile");
    assert_eq!(mobile("close", json!({})), json!({"result":null}));
    assert_eq!(
        mobile("open", json!({"profile":profile})),
        json!({"result":{"deviceId":"mobile"}})
    );
    mobile("close", json!({}));
}
