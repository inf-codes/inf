use super::*;
use crate::Server;
use inf_codes_sync::{Action, Config};

const SOURCE: &str = "https://raw.githubusercontent.com/example/reports/1111111111111111111111111111111111111111/dist/plugin.json";

fn package(version: &str) -> Vec<u8> {
    serde_json::to_vec(&json!({
        "manifest": {"api":1, "id":"reports", "title":"Reports", "version":version, "methods":["run"]},
        "app": null, "server":"module.exports = {run: () => 42}",
    })).unwrap()
}

fn offer(version: &str) -> Value {
    json!({
        "id":"reports", "version":version, "title":"Reports", "category":"Tools",
        "description":"Sample reports", "tags":["samples"], "source":SOURCE,
        "sha256":hex::encode(Sha256::digest(package(version))),
        "screenshots":[{"path":"images/results.webp", "alt":"Sample results"}]
    })
}

fn parse(plugins: Value) -> Result<CommunityCatalog, &'static str> {
    CommunityCatalog::parse(
        json!({"name":NAME,"plugins":plugins})
            .to_string()
            .as_bytes(),
    )
}

#[test]
fn published_catalog_and_screenshots_use_only_pinned_public_metadata() {
    CommunityCatalog::parse(include_bytes!("../../plugin-marketplace/community.json")).unwrap();
    let card = offer("1.2.3");
    let catalog = parse(json!([card])).unwrap();
    assert_eq!(catalog.items(), json!([card]));
    let item = &catalog.0[0];
    assert_eq!(
        item.image_source(0).unwrap(),
        SOURCE.replace("dist/plugin.json", "images/results.webp")
    );
    assert_eq!(item.image_source(1), Err("changed"));
    assert_eq!(catalog.offer("reports", "different").err(), Some("changed"));
    assert_eq!(parse(json!([card, card])).err(), Some("catalog"));
    for (key, value) in [
        ("id", json!("chats")),
        ("source", json!("https://example.org/plugin.json")),
        (
            "source",
            json!(SOURCE.replace("example/reports", "inf-codes/inf")),
        ),
        ("source", json!(SOURCE.replace(&"1".repeat(40), "main"))),
        ("source", json!(SOURCE.replace("/dist/", "/../"))),
        ("source", json!(format!("{SOURCE}?token=foo"))),
        ("sha256", json!("A".repeat(64))),
        ("version", json!("01.0.0")),
        ("category", json!("")),
        ("server", json!("code")),
        (
            "screenshots",
            json!([{"path":"https://example.org/a.png","alt":"Test"}]),
        ),
        ("screenshots", json!([{"path":"../a.png","alt":"Test"}])),
        ("screenshots", json!([{"path":"a.svg","alt":"Test"}])),
        ("screenshots", json!([{"path":"a.webp","alt":""}])),
        (
            "screenshots",
            json!([card["screenshots"][0], card["screenshots"][0]]),
        ),
    ] {
        let mut bad = card.clone();
        bad[key] = value;
        assert_eq!(parse(json!([bad])).err(), Some("catalog"), "field {key}");
    }
}

#[test]
fn tampered_mismatched_and_overprivileged_packages_never_reach_approval() {
    let server = Server::in_memory(Config::local()).unwrap();
    let before = server.host.snapshot();
    let mut item = parse(json!([offer("1.0.0")])).unwrap().0.pop().unwrap();
    assert_eq!(
        item.review(&server.plugins, b"not JSON").err(),
        Some("integrity")
    );
    for (key, value, reason) in [
        ("id", json!("other"), "integrity"),
        ("version", json!("1.0.1"), "integrity"),
        ("title", json!("Different"), "integrity"),
        ("calls", json!(["plugins.add"]), "manifest"),
    ] {
        let mut pkg: Value = serde_json::from_slice(&package("1.0.0")).unwrap();
        pkg["manifest"][key] = value;
        let bytes = serde_json::to_vec(&pkg).unwrap();
        item.sha256 = hex::encode(Sha256::digest(&bytes));
        assert_eq!(item.review(&server.plugins, &bytes).err(), Some(reason));
    }
    assert_eq!(server.host.snapshot(), before);
}

#[tokio::test]
async fn review_keeps_code_native_and_pins_owner_across_explicit_updates() {
    let server = Server::in_memory(Config::local()).unwrap();
    let plugins = &server.plugins;
    let host = &server.host;
    let before = host.snapshot();
    let review = |version: &str, repo: &str, commit: &str| {
        let mut card = offer(version);
        card["source"] = json!(
            SOURCE
                .replace("example/reports", repo)
                .replace(&"1".repeat(40), &commit.repeat(40))
        );
        let catalog = parse(json!([card])).unwrap();
        catalog.0[0].review(plugins, &package(version))
    };
    let approved = review("1.2.0", "example/reports", "1").unwrap();
    let preview = approved.preview();
    assert_eq!(preview["package"]["source"], SOURCE);
    assert_eq!(preview["manifest"]["methods"], json!(["run"]));
    assert!(!preview.to_string().contains("module.exports"));
    assert_eq!(before, host.snapshot());
    plugins.install_selection(host, approved).await.unwrap();
    let installed = &host.snapshot().plugins["plugins"]["reports"];
    assert_eq!(
        installed["listing"]["source"],
        "https://github.com/example/reports"
    );
    assert_eq!(installed["listing"]["marketplace"], NAME);
    assert_eq!(
        host.dispatch(Action {
            plugin: "reports".into(),
            action: "run".into(),
            payload: Value::Null
        }),
        Ok(json!(42))
    );
    assert_eq!(
        review("1.3.0", "other/reports", "2").err(),
        Some("conflict")
    );
    for version in ["1.2.0", "1.1.9"] {
        assert_eq!(
            review(version, "example/reports", "2").err(),
            Some("changed")
        );
    }
    let next = || review("1.10.0", "example/reports", "2").unwrap();
    let stale = next();
    plugins.change(host, "reports", "disable").unwrap();
    let disabled = host.snapshot();
    assert_eq!(plugins.install_selection(host, stale).await, Err("changed"));
    assert_eq!(disabled, host.snapshot());
    let update = next();
    assert_eq!(update.preview()["previous"]["version"], "1.2.0");
    plugins.install_selection(host, update).await.unwrap();
    let installed = &host.snapshot().plugins["plugins"]["reports"];
    assert_eq!(installed["manifest"]["version"], "1.10.0");
    assert_eq!(installed["status"], "enabled");
}
