#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod plugins;

use anyhow::{Context, Result};
use s5_bridge::Bridge;
use s5_sync::{Config, Network};
use std::{env, path::Path, sync::Arc};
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
            let mut host = s5_runtime::host(&config.id)?;
            let window = app
                .get_webview_window("main")
                .context("Missing main window")?;
            plugins::window::register(&mut host, window.clone())?;
            let host = Arc::new(host);
            plugins::window::observe(&host, &window)?;
            app.state::<Bridge>().attach(Network::server(host, config)?);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("failed to run s5.ai");
}
