#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod plugins;

use anyhow::{Context, Result};
use s5_bridge::Bridge;
use s5_runtime::Server;
use s5_sync::Config;
use std::{env, path::Path};
use tauri::Manager;

fn config(app: &tauri::App) -> Result<Config> {
    if let Some(path) = env::var_os("S5_NODE_CONFIG") {
        return Config::load(Path::new(&path));
    }
    let file = app.path().app_config_dir()?.join("node.local.json");
    if file.try_exists()? {
        return Config::load(&file);
    }
    Ok(Config::local())
}

fn main() {
    s5_bridge::builder()
        .setup(|app| {
            let config = config(app)?;
            let window = app
                .get_webview_window("main")
                .context("Missing main window")?;
            let server = Server::open(config, |host| {
                plugins::window::register(host, window.clone())
            })?;
            plugins::window::observe(&server.host, &window)?;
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
        .expect("failed to run s5.ai");
}
