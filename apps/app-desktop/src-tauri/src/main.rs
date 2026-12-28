#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod plugins;

use anyhow::{Context, Result};
use inf_codes_bridge::{Bridge, LocalInstaller};
use inf_codes_runtime::Server;
use inf_codes_sync::Config;
use std::{env, path::Path};
use tauri::Manager;

fn config(app: &tauri::App) -> Result<Config> {
    if let Some(path) = env::var_os("INF_CODES_NODE_CONFIG") {
        return Config::load(Path::new(&path));
    }
    let file = app.path().app_config_dir()?.join("node.local.json");
    if file.try_exists()? {
        return Config::load(&file);
    }
    Ok(Config::local())
}

fn main() {
    inf_codes_bridge::builder()
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("browser-grab")
                .js_init_script_on_all_frames(include_str!(concat!(
                    env!("OUT_DIR"),
                    "/browser-grab.js"
                )))
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let config = config(app)?;
            let window = app
                .get_webview_window("main")
                .context("Missing main window")?;
            let server = Server::open(config, |host| {
                plugins::window::register(host, window.clone())
            })?;
            plugins::window::observe(&server.host, &window)?;
            app.manage(LocalInstaller::new(&server));
            app.manage(server.storage.clone());
            app.manage(server.computer_use_folder());
            app.state::<Bridge>().attach(server.network.clone());
            let services = server.services()?;
            tauri::async_runtime::spawn(async move {
                if let Err(error) = services.await {
                    eprintln!("RPC stopped: {error}");
                }
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("failed to run inf.codes");
}
