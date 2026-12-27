use inf_codes_bridge::Bridge;
use inf_codes_sync::Network;
use tauri::{AppHandle, Manager, Url};
use tauri_plugin_deep_link::DeepLinkExt;

fn pair(app: &AppHandle, links: Vec<Url>) {
    if let Some(network) = links.iter().find_map(|link| Network::mobile(link).ok()) {
        app.state::<Bridge>().attach(network);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    inf_codes_bridge::builder()
        .plugin(tauri_plugin_deep_link::init())
        .setup(|app| {
            let handle = app.handle().clone();
            app.deep_link()
                .on_open_url(move |event| pair(&handle, event.urls()));
            if let Some(links) = app.deep_link().get_current()? {
                pair(app.handle(), links);
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("failed to run inf.codes");
}
