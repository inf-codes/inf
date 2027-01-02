use serde_json::{Value, json};
use std::{collections::HashSet, env, fs, path::PathBuf};

fn speech_name(value: &Value) -> &str {
    let name = value.as_str().expect("Invalid speech asset name");
    assert!(
        !name.starts_with('.')
            && !name.is_empty()
            && !name.contains("..")
            && name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c)),
        "Unsafe speech asset name {name}"
    );
    name
}

// The node's built-in UI policy must work headlessly, without any signed
// releases or an installed web frontend. Only compile the small manifests.
fn main() {
    let read = |file: &str| -> Value {
        println!("cargo:rerun-if-changed={file}");
        serde_json::from_slice(&fs::read(file).expect(file)).expect(file)
    };
    let policy = read("../../packages/ui-runtime/distribution.json");
    let required_views = policy["required"].as_array().unwrap();
    let mut bundled = json!({});
    let mut speech = Vec::new();
    let mut speech_ids = HashSet::new();
    for (id, folder) in policy["views"].as_object().unwrap() {
        let manifest = read(&format!(
            "../../plugins/{}/plugin.json",
            folder.as_str().unwrap()
        ));
        assert_eq!(manifest["id"], id.as_str());
        let unified = manifest["entries"]["server"].is_string();
        let required = policy["root"] == *id
            || required_views.iter().any(|entry| entry == id)
            || (unified
                && manifest["optional"] != true
                && manifest["provider"]["optional"] != true);
        let default_enabled = manifest["defaultEnabled"] != false;
        let permissions = if unified {
            &manifest["viewPermissions"]
        } else {
            &manifest["permissions"]
        };
        assert!(
            default_enabled || (!required && !unified),
            "Only optional UI-only plugins can default to disabled: {id}"
        );
        bundled[id] = json!({
            "required": required,
            "default_enabled": default_enabled,
            "version": manifest["version"],
            "permissions": permissions,
            "unified": unified,
        });
        // Only a bundled view with download permission can contribute pins
        // at build time. Installed plugins and RPCs cannot supply URLs.
        let pins = format!(
            "../../plugins/{}/speech-models.json",
            folder.as_str().unwrap()
        );
        if permissions
            .as_array()
            .is_some_and(|p| p.iter().any(|v| v == "voice.download"))
            && std::path::Path::new(&pins).is_file()
        {
            let catalog = read(&pins);
            for mut model in catalog["models"].as_array().unwrap().iter().cloned() {
                let id = speech_name(&model["id"]);
                assert!(
                    speech_ids.insert(id.to_owned()),
                    "Duplicate speech model {id}"
                );
                let entries = model["files"].as_array_mut().unwrap();
                assert!(!entries.is_empty(), "Missing speech assets");
                for entry in entries {
                    let name = speech_name(entry);
                    let mut asset = catalog["files"][name].clone();
                    assert!(asset.is_object(), "Missing speech asset {name}");
                    asset["name"] = json!(name);
                    *entry = asset;
                }
                speech.push(model);
            }
        }
    }
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    fs::write(out.join("speech-models.json"), json!(speech).to_string()).unwrap();
    let retired = policy["retired"].as_array().unwrap();
    for id in retired {
        assert!(
            bundled.get(id.as_str().unwrap()).is_none(),
            "Retired view is still bundled: {id}"
        );
    }
    fs::write(
        out.join("bundled-views.json"),
        json!([bundled, retired]).to_string(),
    )
    .unwrap();

    // Pin discovery to the installed CLI and operation policy shipped with
    // this host. Runtime catalogs and downloaded plugins cannot opt themselves in.
    let mut discovery = json!({});
    for folder in fs::read_dir("../../plugins").unwrap() {
        let folder = folder.unwrap();
        if !folder.file_type().unwrap().is_dir() {
            continue;
        }
        let file = folder.path().join("plugin.json");
        if !file.is_file() {
            continue;
        }
        let manifest = read(file.to_str().unwrap());
        if let Some(tools) = manifest["binaries"].as_object()
            && tools.values().any(|tool| tool["autoDiscover"] == true)
        {
            discovery[manifest["id"].as_str().unwrap()] =
                json!([manifest["version"], manifest["binaries"]]);
        }
    }
    fs::write(out.join("provider-discovery.json"), discovery.to_string()).unwrap();

    // Keep the host and the client pinned to the same build-time key.
    // No runtime input, including a remote peer, can replace this key.
    println!("cargo:rerun-if-env-changed=INF_VIEW_KEY_DIR");
    let publisher = env::var_os("INF_VIEW_KEY_DIR")
        .map(|dir| PathBuf::from("../..").join(dir))
        .unwrap_or_else(|| PathBuf::from("../../packages/ui-runtime"))
        .join("publisher.pub");
    println!("cargo:rerun-if-changed={}", publisher.display());
    fs::copy(publisher, out.join("publisher.pub")).expect("UI publisher public key");
}
