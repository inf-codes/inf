#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use inf_core::Core;
use serde_json::Value;
use std::path::PathBuf;
use tauri::Manager;

struct ViewCatalog(PathBuf);

/// Read a fixed local distribution directory. The client verifies the publisher
/// and package identity before evaluating any of these opaque envelopes.
#[tauri::command]
fn view_catalog(catalog: tauri::State<'_, ViewCatalog>) -> Result<Vec<String>, inf_core::Error> {
    let root = &catalog.0;
    if !root.exists() {
        return Ok(Vec::new());
    }
    if root.is_symlink() || !root.is_dir() {
        return Err(inf_core::Error::new(
            "invalid_catalog",
            "Expected a local catalog directory",
        ));
    }
    let mut packages = Vec::new();
    for entry in std::fs::read_dir(root)? {
        let entry = entry?;
        if !entry.file_type()?.is_file() || entry.path().extension().is_none_or(|s| s != "json") {
            continue;
        }
        if packages.len() >= 32 || entry.metadata()?.len() > 1024 * 1024 {
            return Err(inf_core::Error::new(
                "invalid_catalog",
                "Local catalog exceeds the size limit",
            ));
        }
        packages.push(std::fs::read_to_string(entry.path())?);
    }
    Ok(packages)
}

#[tauri::command]
async fn call(
    core: tauri::State<'_, Core>,
    method: String,
    params: Value,
) -> Result<Value, inf_core::Error> {
    let core = core.inner().clone();
    tauri::async_runtime::spawn_blocking(move || core.call(&method, params))
        .await
        .map_err(|_| inf_core::Error::new("internal", "Core worker stopped"))?
}

fn main() {
    if inf_core::is_worker() {
        inf_core::worker_main().expect("Plugin worker failed");
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let profile = std::env::var_os("INF_PROFILE")
                .map(std::path::PathBuf::from)
                .unwrap_or(app.path().app_local_data_dir()?.join("default"));
            let catalog = app.path().resource_dir()?.join("plugins.json");
            let core = Core::open(&profile, std::env::current_exe()?, &catalog)?;
            #[cfg(unix)]
            core.listen(&profile)?;
            app.manage(ViewCatalog(
                std::env::var_os("INF_VIEW_CATALOG")
                    .map(PathBuf::from)
                    .unwrap_or_else(|| profile.join("catalog")),
            ));
            app.manage(core);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![call, view_catalog])
        .run(tauri::generate_context!())
        .expect("Could not start desktop host");
}
