use inf_codes_runtime::{CommunityCatalog, LocalPlugin, Plugins, Server};
use inf_codes_sync::Host;
use serde_json::Value;
use std::sync::Arc;
use tauri::{State, WebviewWindow, async_runtime::spawn_blocking};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::Mutex;

pub struct LocalInstaller {
    host: Arc<Host>,
    plugins: Plugins,
    pending: Mutex<Option<LocalPlugin>>,
    catalog: Mutex<Option<Arc<CommunityCatalog>>>,
}

impl LocalInstaller {
    pub fn new(server: &Server) -> Self {
        Self {
            host: server.host.clone(),
            plugins: server.plugins.clone(),
            pending: Mutex::new(None),
            catalog: Mutex::new(None),
        }
    }

    async fn catalog(&self) -> Result<Arc<CommunityCatalog>, &'static str> {
        self.catalog.lock().await.clone().ok_or("changed")
    }

    async fn finish(&self, ticket: &str, install: bool) -> Result<(), &'static str> {
        let mut pending = self.pending.try_lock().map_err(|_| "busy")?;
        let selection = pending
            .take_if(|item| item.matches(ticket))
            .ok_or("changed")?;
        if install {
            self.plugins
                .install_selection(&self.host, selection)
                .await?;
        }
        Ok(())
    }
}

#[tauri::command]
pub(super) async fn community_catalog(
    window: WebviewWindow,
    installer: State<'_, LocalInstaller>,
) -> Result<Value, &'static str> {
    if window.label() != "main" {
        return Err("unavailable");
    }
    let catalog = Arc::new(CommunityCatalog::fetch().await?);
    *installer.catalog.lock().await = Some(catalog.clone());
    Ok(catalog.items())
}

#[tauri::command]
pub(super) async fn community_screenshot(
    window: WebviewWindow,
    installer: State<'_, LocalInstaller>,
    id: String,
    sha256: String,
    index: usize,
) -> Result<tauri::ipc::Response, &'static str> {
    if window.label() != "main" {
        return Err("unavailable");
    }
    let catalog = installer.catalog().await?;
    let bytes = catalog.screenshot(&id, &sha256, index).await?;
    super::links::image_extension(&bytes).map_err(|_| "image")?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub(super) async fn review_community_plugin(
    window: WebviewWindow,
    installer: State<'_, LocalInstaller>,
    id: String,
    sha256: String,
) -> Result<Value, &'static str> {
    if window.label() != "main" {
        return Err("unavailable");
    }
    let catalog = installer.catalog().await?;
    let mut pending = installer.pending.try_lock().map_err(|_| "busy")?;
    *pending = None;
    let selection = catalog.review(&installer.plugins, &id, &sha256).await?;
    let preview = selection.preview();
    *pending = Some(selection);
    Ok(preview)
}

#[tauri::command]
pub(super) async fn pick_local_plugin(
    window: WebviewWindow,
    installer: State<'_, LocalInstaller>,
    locale: String,
) -> Result<Option<Value>, &'static str> {
    if window.label() != "main" {
        return Err("unavailable");
    }
    let mut pending = installer.pending.try_lock().map_err(|_| "busy")?;
    *pending = None;
    let plugins = installer.plugins.clone();
    *pending = spawn_blocking(move || {
        let translations: Value = serde_json::from_str(if locale == "ru" {
            include_str!("locales/ru.json")
        } else {
            include_str!("locales/en.json")
        })
        .map_err(|_| "unavailable")?;
        let folder = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title(
                translations["folder"]["pick"]
                    .as_str()
                    .ok_or("unavailable")?,
            )
            .blocking_pick_folder();
        let Some(folder) = folder else {
            return Ok(None);
        };
        let directory = folder.into_path().map_err(|_| "folder")?;
        plugins.review_folder(&directory).map(Some)
    })
    .await
    .map_err(|_| "folder")??;
    Ok(pending.as_ref().map(LocalPlugin::preview))
}

#[tauri::command]
pub(super) async fn finish_local_plugin(
    window: WebviewWindow,
    installer: State<'_, LocalInstaller>,
    ticket: String,
    install: bool,
) -> Result<(), &'static str> {
    if window.label() != "main" {
        return Err("unavailable");
    }
    installer.finish(&ticket, install).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use inf_codes_sync::{Action, Config};
    use std::path::Path;

    fn example(server: &Server) -> LocalPlugin {
        server
            .plugins
            .review_folder(
                &Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../examples/chat-count"),
            )
            .unwrap()
    }

    #[tokio::test]
    async fn cancellation_replacement_and_stale_tickets_cannot_install() {
        let server = Server::in_memory(Config::local()).unwrap();
        let installer = LocalInstaller::new(&server);
        let before = server.host.snapshot();
        let first = example(&server).preview();
        let next = example(&server);
        let preview = next.preview();
        let ticket = preview["ticket"].as_str().unwrap();
        let mut pending = installer.pending.lock().await;
        *pending = Some(next);
        assert_eq!(installer.finish(ticket, true).await, Err("busy"));
        drop(pending);
        assert_eq!(
            installer
                .finish(first["ticket"].as_str().unwrap(), true)
                .await,
            Err("changed")
        );
        assert_eq!(installer.finish(ticket, false).await, Ok(()));
        assert_eq!(installer.finish(ticket, true).await, Err("changed"));
        assert_eq!(server.host.snapshot(), before);
    }

    #[tokio::test]
    #[ignore = "requires bun run build:providers and the example workspace dependencies"]
    async fn packaged_compiler_installs_the_example_on_an_in_memory_node() {
        let server = Server::in_memory(Config::local()).unwrap();
        let installer = LocalInstaller::new(&server);
        let plugin = example(&server);
        let preview = plugin.preview();
        let ticket = preview["ticket"].as_str().unwrap();
        *installer.pending.lock().await = Some(plugin);
        installer.finish(ticket, true).await.unwrap();
        assert_eq!(installer.finish(ticket, true).await, Err("changed"));
        assert_eq!(
            server.host.dispatch(Action {
                plugin: "chat-count".into(),
                action: "count".into(),
                payload: Value::Null
            }),
            Ok(Value::from(0))
        );
    }
}
