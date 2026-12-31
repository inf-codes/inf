#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use inf_core::Core;
use serde_json::Value;
use tauri::Manager;

mod updates;

// Compatibility with clients that predate node-scoped views.* RPCs.
#[tauri::command]
fn view_catalog(core: tauri::State<'_, Core>) -> Result<Vec<String>, inf_core::Error> {
    core.view_catalog()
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
        .manage(updates::Pending::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let profile = std::env::var_os("INF_PROFILE")
                .map(std::path::PathBuf::from)
                .unwrap_or(app.path().app_local_data_dir()?.join("default"));
            let catalog = app.path().resource_dir()?.join("plugins.json");
            let core = Core::open(&profile, std::env::current_exe()?, &catalog)?;
            #[cfg(unix)]
            core.listen(&profile)?;
            app.manage(core);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            call,
            view_catalog,
            updates::desktop_update_info,
            updates::check_desktop_update,
            updates::install_desktop_update,
        ])
        .run(tauri::generate_context!())
        .expect("Could not start desktop host");
}
