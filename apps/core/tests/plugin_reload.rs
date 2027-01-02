#![cfg(all(debug_assertions, feature = "plugin-reload"))]

use inf_core::{Core, Result};
use serde_json::{Value, json};
use std::{fs, thread, time::Duration};

fn plugin(id: &str, value: &str) -> Value {
    json!({
        "manifest": {
            "id": id, "version": "1.0.0", "entries": {"server": "server.js"},
            "methods": ["read"], "permissions": [], "optional": true
        },
        "source": format!("export default () => '{value}'")
    })
}

fn read(core: &Core, id: &str) -> Result<Value> {
    core.call(
        "plugin.call",
        json!({"plugin":id,"method":"read","params":{}}),
    )
}

#[test]
fn a_local_view_version_wakes_peers_without_advertising_unsigned_code() -> Result<()> {
    let profile = std::env::temp_dir().join(format!("inf-view-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&profile)?;
    let catalog = profile.join("plugins.json");
    fs::write(&catalog, json!([plugin("inf.memory", "old")]).to_string())?;
    let core = Core::open(&profile, env!("CARGO_BIN_EXE_inf-core").into(), &catalog)?;
    let get = || core.call("views.list", json!({"clientVersion":"1.3.0"}));
    let id = "inf.chat-assist";
    core.call("views.enable", json!({"id":id,"enabled":false}))?;
    let before = get()?;
    let version = "9.0.0";
    for rejected in ["unknown.view", "inf.memory"] {
        assert!(core.reload_bundled_view(rejected, version).is_err());
    }
    assert!(core.reload_bundled_view(id, "invalid").is_err());
    assert_eq!(get()?["revision"], before["revision"]);
    core.reload_bundled_view(id, version)?;
    let current = get()?;
    assert_ne!(current["revision"], before["revision"]);
    let row = current["views"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == id)
        .unwrap();
    assert_eq!(row["bundledVersion"], version);
    assert_eq!(row["enabled"], false);
    assert!(row.get("version").is_none());
    assert_eq!(
        core.call(
            "views.get",
            json!({"id":id,"version":version,"clientVersion":"1.3.0"})
        )
        .unwrap_err()
        .code,
        "view_invalid"
    );
    core.reload_bundled_view(id, version)?;
    assert_eq!(get()?["revision"], current["revision"]);
    Ok(())
}

#[test]
fn replaces_only_bundled_servers_in_memory_and_preserves_selection() -> Result<()> {
    let profile = std::env::temp_dir().join(format!("inf-reload-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&profile)?;
    let catalog = profile.join("plugins.json");
    let fixed = "inf.reload-test";
    let combined = "inf.memory";
    let original = json!([plugin(fixed, "old"), plugin(combined, "old")]).to_string();
    fs::write(&catalog, &original)?;
    let open = || Core::open(&profile, env!("CARGO_BIN_EXE_inf-core").into(), &catalog);
    {
        let core = open()?;
        let cursor = core.call("state.snapshot", json!({}))?["cursor"].clone();
        assert_eq!(
            core.call("plugins.reload", plugin(fixed, "injected"))
                .unwrap_err()
                .code,
            "method_not_found"
        );
        for id in [fixed, combined] {
            assert_eq!(read(&core, id)?, "old");
            let next = plugin(id, "new");
            core.reload_bundled_server(id, &next)?;
            assert_eq!(read(&core, id)?, "new");
            let mut broken = next.clone();
            broken["source"] = json!("throw Error('load failed'); export default () => false");
            assert!(core.reload_bundled_server(id, &broken).is_err());
            let mut expanded = next.clone();
            expanded["manifest"]["permissions"] = json!(["chats.read"]);
            assert!(core.reload_bundled_server(id, &expanded).is_err());
            assert!(
                core.reload_bundled_server(id, &plugin("other", "bad"))
                    .is_err()
            );
            assert_eq!(read(&core, id)?, "new");
        }
        let events = core.call("events.list", json!({"after":cursor}))?;
        for id in [fixed, combined] {
            assert!(
                events
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|e| e["kind"] == "plugin.changed" && e["data"]["plugin"] == id)
            );
        }
        core.call("plugins.enable", json!({"id":combined,"enabled":false}))?;
        core.reload_bundled_server(combined, &plugin(combined, "disabled edit"))?;
        assert_eq!(read(&core, combined).unwrap_err().code, "plugin_disabled");
        core.call("plugins.enable", json!({"id":combined,"enabled":true}))?;
        assert_eq!(read(&core, combined)?, "disabled edit");
    }
    assert_eq!(fs::read_to_string(&catalog)?, original);
    assert_eq!(read(&open()?, fixed)?, "old");
    Ok(())
}

#[test]
fn an_in_flight_call_finishes_on_the_old_code_and_the_new_module_keeps_its_data() -> Result<()> {
    let profile = std::env::temp_dir().join(format!("inf-active-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&profile)?;
    let catalog = profile.join("plugins.json");
    let id = "inf.reload-test";
    let mut first = plugin(id, "old");
    first["manifest"]["permissions"] = json!(["values.own"]);
    first["source"] = json!(
        r#"export default () => {
        __infCall("values.set", JSON.stringify({scope:"profile", key:"state", value:"retained"}));
        const start = Date.now();
        while (Date.now() - start < 500) {}
        return "old";
    }"#
    );
    fs::write(&catalog, json!([first]).to_string())?;
    let core = Core::open(&profile, env!("CARGO_BIN_EXE_inf-core").into(), &catalog)?;
    let mut next = first;
    next["source"] = json!(
        r#"export default () =>
        JSON.parse(__infCall("values.get", JSON.stringify({scope:"profile",key:"state"}))).value.value"#
    );
    let cursor = core.call("state.snapshot", json!({}))?["cursor"].clone();
    let owner = core.clone();
    let active = thread::spawn(move || read(&owner, id));
    // The value write emits the readiness event while the worker holds its generation.
    while !active.is_finished() {
        let events = core.call("events.list", json!({"after":cursor}))?;
        if events
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["data"]["plugin"] == id)
        {
            break;
        }
        thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(
        core.reload_bundled_server(id, &next).unwrap_err().code,
        "plugin_busy"
    );
    assert_eq!(active.join().unwrap()?, "old");
    core.reload_bundled_server(id, &next)?;
    assert_eq!(read(&core, id)?, "retained");
    Ok(())
}
