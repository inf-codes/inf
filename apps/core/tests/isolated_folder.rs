use inf_core::{Core, Result};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};

const ID: &str = "example.notes";

fn profile() -> Result<PathBuf> {
    let path = std::env::temp_dir().join(format!("inf-isolated-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&path)?;
    fs::write(path.join("plugins.json"), "[]")?;
    Ok(path)
}

fn open(path: &Path) -> Result<Core> {
    Core::open(
        path,
        env!("CARGO_BIN_EXE_inf-core").into(),
        &path.join("plugins.json"),
    )
}

fn example(path: &Path) -> Result<String> {
    let output = Command::new("bun")
        .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("../.."))
        .args(["run", "plugin:folder", "examples/notes"])
        .arg(path.join("package"))
        .output()?;
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    Ok(fs::read_to_string(path.join("package/isolated.json"))?)
}

fn row(core: &Core, id: &str) -> Option<Value> {
    core.call("views.list", json!({})).unwrap()["views"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == id)
        .cloned()
}

#[test]
fn install_notes() -> Result<()> {
    let path = profile()?;
    let package = example(&path)?;
    let core = open(&path)?;
    for grant in [
        "turns.write",
        "chats.write",
        "provider.run",
        "rpc:inf.conversation/start",
        "files.read",
        "secrets.read",
    ] {
        let mut bad: Value = serde_json::from_str(&package)?;
        bad["manifest"]["permissions"] = json!(["db.own", grant]);
        assert!(
            core.install_isolated_release(bad.to_string(), |_| panic!("unexpected grant {grant}"))
                .is_err()
        );
    }
    let mut bad: Value = serde_json::from_str(&package)?;
    bad["manifest"]["viewPermissions"] = json!(["rpc:example.notes/missing"]);
    assert!(
        core.install_isolated_release(bad.to_string(), |_| panic!())
            .is_err()
    );
    assert!(
        core.install_local_release(package.clone(), |_| panic!("unsigned publisher package"))
            .is_err()
    );
    let declined = core.install_isolated_release(package.clone(), |manifest| {
        assert_eq!(manifest["serverPermissions"], json!(["db.own"]));
        assert_eq!(
            manifest["permissions"],
            json!(["rpc:example.notes/list", "rpc:example.notes/add"])
        );
        assert_eq!(manifest["requires"]["slots"][0], "workbench.tools/v1");
        false
    })?;
    assert!(declined.is_null() && row(&core, ID).is_none());
    let installed = core.install_isolated_release(package, |_| true)?;
    assert_eq!(installed, json!({"id":ID,"version":"1.0.0"}));
    let entry = row(&core, ID).unwrap();
    assert!(entry["enabled"] == true && entry["unified"] == true && entry["bundled"] == false);
    assert!(entry["version"].is_null() && entry["installed"].is_null());
    assert_eq!(entry["isolated"]["version"], "1.0.0");
    let get = json!({"id":ID,"version":"1.0.0","unified":true});
    assert!(core.call("views.get", get.clone()).is_err());
    let mut get = get;
    get["isolated"] = entry["digest"].clone();
    let result = core.call("views.get", get)?;
    assert!(result["envelope"].is_null());
    let payload: Value = serde_json::from_str(result["isolated"].as_str().unwrap())?;
    assert_eq!(payload["manifest"], entry["isolated"]);
    assert!(!payload.to_string().contains("INSERT INTO notes") && payload["server"].is_null());
    assert!(payload["js"].as_str().unwrap().contains("__infSetup"));
    drop(core);
    // The browser suite opens this fresh profile with the real headless Core.
    println!("APPROVED_PROFILE={}", path.display());
    Ok(())
}

#[test]
fn combined_lifecycle_pins_the_approved_program_and_private_data() -> Result<()> {
    let path = profile()?;
    let package = example(&path)?;
    let core = open(&path)?;
    core.install_isolated_release(package.clone(), |_| true)?;
    let first = row(&core, ID).unwrap();
    let call = |core: &Core, digest: &Value, method: &str| {
        core.call(
            "views.call",
            json!({
                "id":ID,"digest":digest,"method":method,"params":{"body":"Private note"}
            }),
        )
    };
    assert_eq!(
        call(&core, &first["digest"], "add")?[0]["body"],
        "Private note"
    );
    assert!(call(&core, &first["digest"], "notGranted").is_err());
    assert!(call(&core, &json!("random"), "add").is_err());
    let toggle =
        |core: &Core, enabled: bool| core.call("views.enable", json!({"id":ID,"enabled":enabled}));
    toggle(&core, false)?;
    assert!(call(&core, &first["digest"], "list").is_err());
    drop(core);
    let core = open(&path)?;
    assert_eq!(row(&core, ID).unwrap()["enabled"], false);
    toggle(&core, true)?;
    assert_eq!(
        call(&core, &first["digest"], "list")?[0]["body"],
        "Private note"
    );
    let mut upgrade: Value = serde_json::from_str(&package)?;
    upgrade["manifest"]["version"] = json!("2.0.0");
    upgrade["manifest"]["viewPermissions"] = json!(["rpc:example.notes/list"]);
    core.install_isolated_release(upgrade.to_string(), |_| true)?;
    let second = row(&core, ID).unwrap();
    assert_eq!(second["rollback"]["version"], "1.0.0");
    assert!(call(&core, &first["digest"], "list").is_err());
    assert!(call(&core, &second["digest"], "add").is_err());
    assert_eq!(
        call(&core, &second["digest"], "list")?[0]["body"],
        "Private note"
    );
    core.call(
        "views.rollback",
        json!({"id":ID,"version":"1.0.0","unified":true}),
    )?;
    assert_eq!(row(&core, ID).unwrap()["digest"], first["digest"]);
    core.call(
        "views.rollback",
        json!({"id":ID,"version":null,"unified":true}),
    )?;
    assert!(row(&core, ID).is_none() && call(&core, &first["digest"], "list").is_err());
    core.install_isolated_release(package, |_| true)?;
    assert_eq!(
        call(&core, &first["digest"], "list")?
            .as_array()
            .unwrap()
            .len(),
        1
    );
    Ok(())
}

#[test]
fn unsigned_archives_never_enter_a_catalog_or_a_signed_slot() -> Result<()> {
    let path = profile()?;
    let id = "demo.widget";
    let package = json!({"format":"inf.isolated.v1","manifest":{
        "id":id,"version":"1.0.0","entries":{"view":"ui.tsx"},"permissions":[],
        "requires":{"uiApi":"^1.0.0","slots":["workbench.tools/v1"]}},
        "js":"globalThis.__infSetup = () => {}","css":""});
    fs::create_dir(path.join("catalog"))?;
    fs::write(path.join("catalog/unsigned.json"), package.to_string())?;
    let core = open(&path)?;
    assert!(core.view_catalog()?.is_empty() && row(&core, id).is_none());
    assert!(
        core.call("views.install", json!({"id":id,"version":"1.0.0"}))
            .is_err()
    );
    assert!(
        core.call(
            "views.install",
            json!({"id":id,"version":"1.0.0","archive":package})
        )
        .is_err()
    );
    assert!(
        core.call("plugins.installFolder", json!({"path":path}))
            .is_err()
    );
    for (field, value) in [
        ("id", json!("inf.workbench")),
        ("id", json!("inf.new")),
        ("id", json!("../notes")),
        ("icon", json!("https://example.invalid/icon.png")),
        ("version", json!("1.0.0-rc.1")),
        ("unified", json!(true)),
        ("required", json!(true)),
        ("permissions", json!(["secrets.read"])),
        ("permissions", json!(["rpc:inf.conversation/start"])),
        (
            "requires",
            json!({"uiApi":"^1.0.0","slots":["app.root/v1"]}),
        ),
        (
            "requires",
            json!({"uiApi":"^1.0.0","slots":["ui.navigation/v1"]}),
        ),
        (
            "requires",
            json!({"uiApi":"^1.0.0","slots":["workbench.tools/v+1"]}),
        ),
    ] {
        let mut bad = package.clone();
        bad["manifest"][field] = value;
        assert!(
            core.install_isolated_release(bad.to_string(), |_| panic!(
                "prompted for invalid {field}"
            ))
            .is_err()
        );
    }
    core.install_isolated_release(package.to_string(), |_| true)?;
    let installed = row(&core, id).unwrap();
    assert!(
        core.install_isolated_release(package.to_string(), |_| true)
            .is_err()
    );
    core.call("views.enable", json!({"id":id,"enabled":false}))?;
    assert!(
        core.call(
            "views.get",
            json!({"id":id,"version":"1.0.0","isolated":installed["digest"]})
        )
        .is_err()
    );
    assert_eq!(row(&core, id).unwrap()["enabled"], false);
    core.call("views.rollback", json!({"id":id,"version":null}))?;
    assert!(row(&core, id).is_none());
    Ok(())
}
