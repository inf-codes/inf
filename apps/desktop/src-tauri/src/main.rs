#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use inf_core::Core;
use serde_json::Value;
use std::path::{Path, PathBuf};
use tauri::Manager;

mod local_plugins;
mod local_settings;
#[cfg(all(target_os = "macos", dev))]
mod macos;
mod notifications;
mod profiles;
#[cfg(all(dev, debug_assertions, feature = "plugin-reload"))]
mod reload;
mod updates;

fn plugin_catalog(resources: &Path) -> PathBuf {
    // The local compiler and views:publish update the checkout after Tauri
    // copies its resources. Read both halves from the same directory.
    #[cfg(all(dev, debug_assertions, feature = "plugin-reload"))]
    {
        let seed = Path::new(env!("CARGO_MANIFEST_DIR")).join("../dist/plugins.json");
        if seed.is_file() {
            return seed;
        }
    }
    #[cfg(all(target_os = "macos", dev))]
    let resources = macos::plugin_resources(resources);
    resources.join("plugins.json")
}

// Compatibility with clients that predate node-scoped views.* RPCs.
#[tauri::command]
fn view_catalog(core: tauri::State<'_, Core>) -> Result<Vec<String>, inf_core::Error> {
    core.view_catalog()
}

#[tauri::command]
async fn call(
    window: tauri::WebviewWindow,
    core: tauri::State<'_, Core>,
    profiles: tauri::State<'_, profiles::Profiles>,
    method: String,
    params: Value,
) -> Result<Value, inf_core::Error> {
    if method.starts_with("binaries.") || method == "privacy.open" {
        updates::local(&window).map_err(|_| {
            inf_core::Error::new(
                "permission_denied",
                "Only the desktop can manage local software",
            )
        })?;
        if matches!(method.as_str(), "binaries.pick" | "privacy.open") {
            return tauri::async_runtime::spawn_blocking(move || {
                local_settings::call(&window, &method, params)
            })
            .await
            .map_err(|_| inf_core::Error::new("internal", "Settings worker stopped"))?;
        }
    }
    if method == "plugins.installFolder" {
        return local_plugins::install(window, core.inner().clone(), params).await;
    }
    if method.starts_with("notifications.") {
        return notifications::call(&window, &method, params);
    }
    if matches!(method.as_str(), "network.openProfile" | "network.profiles") {
        updates::local(&window).map_err(|_| {
            inf_core::Error::new(
                "permission_denied",
                "Only the desktop can open network profiles.",
            )
        })?;
    }
    let core = core.inner().clone();
    let profiles = profiles.inner().clone();
    tauri::async_runtime::spawn_blocking(move || profiles.call(&core, &method, params))
        .await
        .map_err(|_| inf_core::Error::new("internal", "Core worker stopped"))?
}

fn main() {
    if inf_core::is_worker() {
        inf_core::worker_main().expect("Plugin worker failed");
        return;
    }
    #[cfg(all(target_os = "macos", dev))]
    macos::launch_local_app().expect("Could not start the local macOS app");
    let mut context = tauri::generate_context!();
    if profiles::separate_window() {
        context.config_mut().app.windows[0].create = false;
    }
    let builder = tauri::Builder::default();
    #[cfg(all(dev, debug_assertions, feature = "plugin-reload"))]
    let builder = builder.append_invoke_initialization_script(
        ";window.__INF_PLUGIN_RELOAD__ = receive => window.__TAURI__.core.invoke('watch_plugins', {
            onUpdate: new window.__TAURI__.core.Channel(receive)
        });",
    );
    builder
        .manage(updates::Pending::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            notifications::setup(app)?;
            let profile = std::env::var_os("INF_PROFILE")
                .map(std::path::PathBuf::from)
                .unwrap_or(app.path().app_local_data_dir()?.join("default"));
            let catalog = plugin_catalog(&app.path().resource_dir()?);
            let profiles = profiles::Profiles::from_environment(&profile)?;
            let core = Core::open(&profile, std::env::current_exe()?, &catalog)?;
            #[cfg(unix)]
            core.listen(&profile)?;
            #[cfg(all(dev, debug_assertions, feature = "plugin-reload"))]
            app.manage(reload::start(core.clone(), &catalog)?);
            app.manage(core);
            app.manage(profiles.clone());
            profiles.ready(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            call,
            view_catalog,
            #[cfg(all(dev, debug_assertions, feature = "plugin-reload"))]
            reload::watch_plugins,
            updates::desktop_update_info,
            updates::check_desktop_update,
            updates::install_desktop_update,
        ])
        .run(context)
        .expect("Could not start desktop host");
}
