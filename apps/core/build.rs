use serde_json::{Value, json};
use std::{env, fs, path::PathBuf};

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
        assert!(
            default_enabled || (!required && !unified),
            "Only optional UI-only plugins can default to disabled: {id}"
        );
        bundled[id] = json!({
            "required": required,
            "default_enabled": default_enabled,
            "version": manifest["version"],
            "permissions": if unified { &manifest["viewPermissions"] } else { &manifest["permissions"] },
            "unified": unified,
        });
    }
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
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
