use serde_json::{Value, json};
use std::{path::Path, sync::Arc, time::Duration};
use tauri::{
    Manager, State, WebviewWindow,
    async_runtime::spawn_blocking,
    ipc::Channel,
    utils::{config::BundleType, platform::bundle_type},
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_updater::{Error, Update, UpdaterBuilder, UpdaterExt};
use tokio::sync::Mutex;

struct Verified {
    update: Update,
    bytes: Box<[u8]>,
}

// Keep exactly one verified package in the native process. The webview never
// supplies a URL, a key, a path or installer bytes.
#[derive(Default)]
pub(super) struct Pending(Mutex<Option<Arc<Verified>>>);

fn package(
    label: &str,
    config: &Value,
    bundle: Option<BundleType>,
    exe: &Path,
) -> Option<&'static str> {
    if label != "main"
        || config["pubkey"].as_str()?.trim().is_empty()
        || config["requireSignedVersion"] != true
    {
        return None;
    }
    match bundle? {
        // On macOS Tauri also reports App for a bare Cargo executable. Only
        // allow replacement of a real .app, never the executable's directory.
        BundleType::App
            if exe.parent()?.ends_with("Contents/MacOS")
                && exe.ancestors().nth(3)?.extension()? == "app" =>
        {
            Some("app.tar.gz")
        }
        BundleType::Nsis => Some("exe"),
        BundleType::Deb => Some("deb"),
        _ => None,
    }
}

fn enabled(window: &WebviewWindow) -> Option<&'static str> {
    let config = window.config().plugins.0.get("updater")?;
    let exe = tauri::utils::platform::current_exe().ok()?;
    package(window.label(), config, bundle_type(), &exe)
}

fn asset_url(version: &str, target: &str, suffix: &str) -> String {
    format!(
        "https://github.com/inf-codes/inf/releases/download/v{version}/inf-codes-{version}-{target}.{suffix}"
    )
}

#[tauri::command]
pub(super) async fn desktop_update_info(
    window: WebviewWindow,
    pending: State<'_, Pending>,
) -> Result<Option<Value>, ()> {
    if enabled(&window).is_none() {
        return Ok(None);
    }
    let ready = pending.0.lock().await;
    Ok(Some(json!({
        "current": window.package_info().version,
        "ready": ready.as_ref().map(|item| &item.update.version)
    })))
}

fn download_error(error: Error) -> &'static str {
    match error {
        Error::Minisign(_)
        | Error::Base64(_)
        | Error::SignatureUtf8(_)
        | Error::SignedVersionMismatch { .. }
        | Error::MissingSignedVersion => "signature",
        _ => "download",
    }
}

#[tauri::command]
pub(super) async fn check_desktop_update(
    window: WebviewWindow,
    pending: State<'_, Pending>,
    on_progress: Channel<Option<u64>>,
) -> Result<Option<String>, &'static str> {
    let suffix = enabled(&window).ok_or("unavailable")?;
    let mut slot = pending.0.try_lock().map_err(|_| "busy")?;
    if let Some(ready) = &*slot {
        return Ok(Some(ready.update.version.clone()));
    }

    let Some(update) = next_update(window.updater_builder(), suffix).await? else {
        return Ok(None);
    };
    let verified = download(update, on_progress).await?;
    let version = verified.update.version.clone();
    *slot = Some(Arc::new(verified));
    Ok(Some(version))
}

async fn next_update(
    builder: UpdaterBuilder,
    suffix: &str,
) -> Result<Option<Update>, &'static str> {
    let target = tauri_plugin_updater::target().ok_or("unavailable")?;
    let updater = builder
        .timeout(Duration::from_secs(20))
        .version_comparator(|current, release| {
            release.version.pre.is_empty()
                && release.version.build.is_empty()
                && release.version > current
        })
        .build()
        .map_err(|_| "check")?;
    let Some(update) = updater.check().await.map_err(|_| "check")? else {
        return Ok(None);
    };
    if update.download_url.as_str() != asset_url(&update.version, &target, suffix) {
        return Err("signature");
    }

    Ok(Some(update))
}

async fn download(
    mut update: Update,
    on_progress: Channel<Option<u64>>,
) -> Result<Verified, &'static str> {
    update.timeout = Some(Duration::from_secs(15 * 60));
    let _ = on_progress.send(None);
    let mut received = 0u64;
    let mut progress = 0;
    let bytes = update
        .download(
            |size, total| {
                received += size as u64;
                if let Some(total) = total.filter(|&n| n > 0) {
                    let percent = (received.saturating_mul(100) / total).min(100);
                    if percent > progress {
                        progress = percent;
                        let _ = on_progress.send(Some(percent));
                    }
                }
            },
            || {},
        )
        .await
        .map_err(download_error)?;
    Ok(Verified {
        update,
        bytes: bytes.into_boxed_slice(),
    })
}

#[tauri::command]
pub(super) async fn install_desktop_update(
    window: WebviewWindow,
    pending: State<'_, Pending>,
    version: String,
    locale: String,
) -> Result<(), &'static str> {
    enabled(&window).ok_or("unavailable")?;
    let slot = pending.0.try_lock().map_err(|_| "busy")?;
    let ready = slot
        .as_ref()
        .filter(|item| item.update.version == version)
        .ok_or("unavailable")?
        .clone();

    // A native confirmation remains mandatory even for a direct IPC call.
    // Keep the lock until the dialog and installer finish to prevent double installs.
    spawn_blocking(move || {
        let translations: Value = serde_json::from_str(if locale == "ru" {
            include_str!("locales/ru.json")
        } else {
            include_str!("locales/en.json")
        })
        .map_err(|_| "install")?;
        let text = |key: &str| translations["updates"][key].as_str().ok_or("install");
        let confirmed = window
            .dialog()
            .message(text("confirm")?.replace("{{version}}", &version))
            .parent(&window)
            .title("inf.codes")
            .buttons(MessageDialogButtons::OkCancelCustom(
                text("restart")?.into(),
                text("later")?.into(),
            ))
            .blocking_show();
        if confirmed {
            ready.update.install(&ready.bytes).map_err(|_| "install")?;
            // NSIS exits on success and relaunches the application itself.
            window.app_handle().restart();
        }
        Ok(())
    })
    .await
    .map_err(|_| "install")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_supported_installations_with_a_verification_key_enable_updates() {
        let config: Value = serde_json::from_str(include_str!(
            "../../apps/app-desktop/src-tauri/tauri.conf.json"
        ))
        .unwrap();
        let mut updater = config["plugins"]["updater"].clone();
        let exe = Path::new("inf.codes.app/Contents/MacOS/inf-codes-desktop");
        let enabled = |config: &Value, bundle| package("main", config, Some(bundle), exe);
        assert_eq!(
            updater["endpoints"],
            json!(["https://github.com/inf-codes/inf/releases/latest/download/latest.json"])
        );
        assert_eq!(enabled(&updater, BundleType::App), None);
        updater["pubkey"] = json!("configured");
        assert_eq!(enabled(&updater, BundleType::App), Some("app.tar.gz"));
        assert_eq!(enabled(&updater, BundleType::Nsis), Some("exe"));
        assert_eq!(enabled(&updater, BundleType::Deb), Some("deb"));
        assert_eq!(enabled(&updater, BundleType::AppImage), None);
        assert_eq!(package("main", &updater, None, exe), None);
        assert_eq!(package("other", &updater, Some(BundleType::App), exe), None);
        let raw = Path::new("target/release/inf-codes-desktop");
        assert_eq!(package("main", &updater, Some(BundleType::App), raw), None);
        updater["requireSignedVersion"] = json!(false);
        assert_eq!(enabled(&updater, BundleType::Deb), None);
    }

    #[test]
    fn release_assets_are_bound_to_repo_version_architecture_and_package() {
        assert_eq!(
            asset_url("0.1.10", "darwin-aarch64", "app.tar.gz"),
            "https://github.com/inf-codes/inf/releases/download/v0.1.10/inf-codes-0.1.10-darwin-aarch64.app.tar.gz",
        );
        assert_eq!(download_error(Error::MissingSignedVersion), "signature");
        assert_eq!(
            download_error(Error::SignedVersionMismatch {
                announced: "1.2.3".into(),
                signed: "1.2.2".into(),
            }),
            "signature"
        );
        assert_eq!(download_error(Error::Network("offline".into())), "download");
    }
}
