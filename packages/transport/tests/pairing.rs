//! Exercise the real relay and native ABI without a circular crate dependency.
//! The relay is compiled here only for this test and binds an ephemeral loopback port.
#[path = "../../../apps/relay/src/lib.rs"]
mod relay;

use inf_transport::{
    Config, Error, Node, Role,
    ffi::{inf_transport_call, inf_transport_free},
};
use relay::Relay;
use serde_json::{Value, json};
use std::{
    ffi::{CStr, CString},
    path::Path,
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

// The native bridge owns one client per process.
static NATIVE: Mutex<()> = Mutex::new(());

fn wait(mut condition: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(8);
    while !condition() {
        assert!(
            Instant::now() < deadline,
            "transport state did not converge"
        );
        thread::sleep(Duration::from_millis(20));
    }
}

fn native(profile: &Path, method: &str, mut params: Value) -> Value {
    // Both native modules own this argument, including when reopening after a restart.
    params["profile"] = json!(profile);
    let frame = CString::new(json!({"method":method,"params":params}).to_string()).unwrap();
    // SAFETY: Own the NUL-terminated input until the call returns, copy and
    // release exactly one response as in the Swift and Kotlin modules.
    let bytes = unsafe {
        let ptr = inf_transport_call(frame.as_ptr());
        let reply = CStr::from_ptr(ptr).to_bytes().to_vec();
        inf_transport_free(ptr);
        reply
    };
    serde_json::from_slice(&bytes).unwrap()
}

fn cancelled(profile: &Path) {
    assert!(!profile.join("mesh.json").exists());
    assert_eq!(
        native(profile, "open", json!({}))["error"]["code"],
        "not_paired"
    );
}

#[test]
fn mobile_qr_invitation_cancellation_restart_and_revocation() {
    let _guard = NATIVE.lock().unwrap();
    // Re-enter this test in a fresh process, with no inherited Rust globals.
    // Only the native sandbox path is supplied, never a ticket or key.
    const COLD_START: &str = "INF_TEST_NATIVE_QR_COLD_START";
    if let Some(path) = std::env::var_os(COLD_START) {
        let profile = Path::new(&path);
        assert_eq!(
            native(profile, "open", json!({})),
            json!({"result":{"deviceId":"mobile"}})
        );
        wait(|| native(profile, "peers", json!({}))["result"][0]["online"] == true);
        assert_eq!(
            native(
                profile,
                "request",
                json!({"peer":"workstation","payload":{"method":"snapshot"}})
            )["result"]["sender"],
            "mobile"
        );
        native(profile, "close", json!({}));
        return;
    }
    let relay = Relay::bind("127.0.0.1:0".parse().unwrap()).unwrap();
    assert!(relay.addr().ip().is_loopback());
    let config = Config::owner(&relay.url(), "workstation").unwrap();
    let root = std::env::temp_dir().join(format!("inf-qr-{}", config.network_id));
    let profile = root.join("mobile");
    let owner = Node::start(config, Arc::new(|sender, _| json!({"sender":sender}))).unwrap();
    cancelled(&profile);
    let laptop = owner.invite("laptop", Role::Node).unwrap();
    for token in [
        &laptop.qr_token,
        &laptop.token,
        "inf-pair-v1.invalid.payload",
        "",
    ] {
        let reply = native(&profile, "pair.begin", json!({"token":token}));
        assert_eq!(reply["error"]["code"], "invalid_invitation");
        assert!(token.is_empty() || !reply.to_string().contains(token));
    }
    assert!(owner.pending().is_empty());
    owner.cancel_invite(&laptop.id).unwrap();

    // An issuer disappearing after a successful scan must never create a profile.
    let cancelled_ticket = owner.invite("cancelled", Role::Client).unwrap();
    let scan = native(
        &profile,
        "pair.begin",
        json!({"token":cancelled_ticket.qr_token}),
    );
    assert!(scan["result"]["fingerprint"].is_string());
    owner.cancel_invite(&cancelled_ticket.id).unwrap();
    assert!(native(&profile, "pair.finish", json!({}))["error"].is_object());
    cancelled(&profile);

    // Cancel a pending confirmation before scanning the next invitation.
    let discarded = owner.invite("discarded", Role::Client).unwrap();
    let scan = native(&profile, "pair.begin", json!({"token":discarded.qr_token}));
    assert!(scan["result"]["fingerprint"].is_string());
    let path = profile.clone();
    let worker = thread::spawn(move || native(&path, "pair.finish", json!({})));
    thread::sleep(Duration::from_millis(60));
    assert_eq!(
        native(&profile, "pair.cancel", json!({})),
        json!({"result":null})
    );
    assert_eq!(
        worker.join().unwrap()["error"]["code"],
        "invalid_invitation"
    );
    owner.cancel_invite(&discarded.id).unwrap();
    cancelled(&profile);

    let phone = owner.invite("mobile", Role::Client).unwrap();
    let encoded = serde_json::to_value(&phone).unwrap();
    assert!(
        encoded["qrToken"]
            .as_str()
            .unwrap()
            .starts_with("inf-pair-v1.")
    );
    let scan = native(&profile, "pair.begin", json!({"token":encoded["qrToken"]}));
    let fingerprint = scan["result"]["fingerprint"].as_str().unwrap();
    assert_eq!(scan["result"].as_object().unwrap().len(), 1);
    assert_eq!(owner.pending()[0].fingerprint, fingerprint);
    assert_eq!(
        native(&profile, "pair.begin", json!({"token":phone.token}))["error"]["code"],
        "transport_busy"
    );
    assert_eq!(
        native(&root.join("other"), "pair.finish", json!({}))["error"]["code"],
        "invalid_invitation"
    );
    assert!(owner.approve(&phone.id, "another client").is_err());
    assert!(!profile.join("mesh.json").exists());
    owner.approve(&phone.id, fingerprint).unwrap();
    assert_eq!(
        native(&profile, "pair.finish", json!({})),
        json!({"result":{"deviceId":"mobile"}})
    );
    assert!(owner.approve(&phone.id, fingerprint).is_err());
    let saved = Config::load(&profile).unwrap();
    assert_eq!(saved.role, Role::Client);
    assert_eq!(saved.identity().fingerprint(), fingerprint);
    assert_eq!(saved.relay_url, relay.url());
    let online = || native(&profile, "peers", json!({}))["result"][0]["online"] == true;
    let call = || {
        native(
            &profile,
            "request",
            json!({"peer":"workstation","payload":{"method":"snapshot"}}),
        )
    };
    wait(online);
    assert_eq!(call()["result"]["sender"], "mobile");
    native(&profile, "close", json!({}));
    wait(|| !owner.peers()[0].online);
    let child = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "mobile_qr_invitation_cancellation_restart_and_revocation",
        ])
        .env(COLD_START, &profile)
        .status()
        .unwrap();
    assert!(child.success());
    wait(|| !owner.peers()[0].online);
    assert_eq!(
        native(&profile, "open", json!({})),
        json!({"result":{"deviceId":"mobile"}})
    );
    wait(online);
    assert_eq!(call()["result"]["sender"], "mobile");
    owner.revoke("mobile").unwrap();
    wait(|| !online());
    assert!(matches!(
        owner.request("mobile", Value::Null),
        Err(Error::Untrusted)
    ));
    assert!(call()["error"].is_object());
    native(&profile, "close", json!({}));
    // Revocation severs trust at the owner; it cannot erase a remote profile.
    assert_eq!(
        native(&profile, "open", json!({}))["result"]["deviceId"],
        "mobile"
    );
    assert!(call()["error"].is_object());
    // The revoked phone keeps its identity until the user completes another
    // approval. A normal scan must never replace a saved profile.
    let before = saved.identity();
    let declined = owner.invite("mobile", Role::Client).unwrap();
    let ticket = json!({"token":declined.qr_token});
    assert_eq!(
        native(&profile, "pair.begin", ticket.clone())["error"]["code"],
        "transport_busy"
    );
    assert!(native(&root.join("other"), "pair.replace", ticket.clone())["error"].is_object());
    assert!(native(&profile, "pair.replace", ticket)["result"]["fingerprint"].is_string());
    owner.cancel_invite(&declined.id).unwrap();
    assert!(native(&profile, "pair.finish", json!({}))["error"].is_object());
    assert_eq!(Config::load(&profile).unwrap().identity(), before);
    let retry = owner.invite("mobile", Role::Client).unwrap();
    let request = json!({"token":retry.qr_token});
    let scan = native(&profile, "pair.replace", request);
    let replacement = scan["result"]["fingerprint"].as_str().unwrap();
    assert_ne!(replacement, fingerprint);
    assert_eq!(Config::load(&profile).unwrap().identity(), before);
    owner.approve(&retry.id, replacement).unwrap();
    assert_eq!(
        native(&profile, "pair.finish", json!({}))["result"]["deviceId"],
        "mobile"
    );
    assert_eq!(
        Config::load(&profile).unwrap().identity().fingerprint(),
        replacement
    );
    wait(online);
    assert_eq!(call()["result"]["sender"], "mobile");
    native(&profile, "close", json!({}));
    assert_eq!(
        native(&profile, "open", json!({}))["result"]["deviceId"],
        "mobile"
    );
    wait(online);
    assert_eq!(call()["result"]["sender"], "mobile");
    native(&profile, "close", json!({}));
}

#[test]
fn owner_scoped_lan_pairing_and_shutdown() {
    let _guard = NATIVE.lock().unwrap();
    let primary = Relay::bind("127.0.0.1:0".parse().unwrap()).unwrap();
    let mut configs = Config::mesh(&primary.url(), &["desktop", "laptop"], &[]).unwrap();
    let desktop = configs.remove(0);
    let profile = std::env::temp_dir().join(format!("inf-phone-{}", desktop.network_id));
    let owner = Arc::new(Node::start(desktop, Arc::new(|id, _| json!(id))).unwrap());
    let laptop = Node::start(configs.remove(0), Arc::new(|_, _| json!(true))).unwrap();
    assert!(primary.lan().is_none());
    for bad in ["0.0.0.0:0", "127.0.0.1:0", "203.0.113.1:0"] {
        assert!(Relay::bind_lan(bad.parse().unwrap(), owner.clone()).is_err());
    }

    // Exposing a socket on an actual LAN is explicitly opt-in for test runs.
    let Ok(ip) = std::env::var("INF_TEST_LAN_IP") else {
        return;
    };
    let lan = Relay::bind_lan(format!("{ip}:0").parse().unwrap(), owner.clone()).unwrap();
    let addr = lan.addr();
    let stranger = Config::owner(&primary.url(), "other").unwrap();
    assert!(
        !lan.lan()
            .unwrap()
            .accepts(&stranger.network_id, &stranger.identity().route)
    );
    let invite = lan.lan().unwrap().invite("phone", Role::Client).unwrap();
    let scan = native(&profile, "pair.begin", json!({"token":invite.qr_token}));
    let fingerprint = scan["result"]["fingerprint"]
        .as_str()
        .expect("QR fingerprint");
    assert!(owner.peers().iter().all(|p| p.device_id != "phone"));
    assert!(owner.approve(&invite.id, "wrong fingerprint").is_err());
    owner.approve(&invite.id, fingerprint).unwrap();
    assert_eq!(
        native(&profile, "pair.finish", json!({}))["result"]["deviceId"],
        "phone"
    );
    let phone = Config::load(&profile).unwrap();
    assert!(
        lan.lan()
            .unwrap()
            .accepts(&phone.network_id, &phone.identity().route)
    );
    assert!(
        !lan.lan()
            .unwrap()
            .accepts(&phone.network_id, &stranger.identity().route)
    );
    let phone_online = || {
        owner
            .peers()
            .iter()
            .any(|p| p.device_id == "phone" && p.online)
    };
    wait(|| phone_online() && owner.peers().iter().all(|p| p.online));
    assert_eq!(
        native(&profile, "request", json!({"peer":"desktop","payload":{}}))["result"],
        "phone"
    );
    assert_eq!(laptop.request("desktop", json!({})).unwrap(), "laptop");
    drop(primary);
    wait(|| !owner.relay_connected());
    assert_eq!(
        native(&profile, "request", json!({"peer":"desktop","payload":{}}))["result"],
        "phone"
    );
    drop(lan);
    wait(|| !phone_online());
    assert!(std::net::TcpStream::connect(addr).is_err());
    let restarted = Relay::bind_lan(
        format!("{ip}:{}", addr.port()).parse().unwrap(),
        owner.clone(),
    )
    .unwrap();
    wait(phone_online);
    owner.revoke("phone").unwrap();
    assert!(
        !restarted
            .lan()
            .unwrap()
            .accepts(&phone.network_id, &phone.identity().route)
    );
    wait(|| {
        !native(&profile, "peers", json!({}))["result"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p["online"] == true)
    });
    assert!(
        native(&profile, "request", json!({"peer":"desktop","payload":{}}))["error"].is_object()
    );
    native(&profile, "close", json!({}));
}
