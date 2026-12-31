use reqwest::{Url, redirect::Policy};
use serde_json::{Value, json};
use std::{path::Path, sync::Arc, time::Duration};
use tauri::{
    Manager, State, WebviewWindow,
    async_runtime::{Mutex, RwLock, spawn_blocking},
    ipc::{Channel, JavaScriptChannelId},
    utils::{config::BundleType, platform::bundle_type},
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_updater::{Config, Error, Update, UpdaterExt};

const MANIFEST: &str = "https://github.com/inf-codes/inf/releases/latest/download/latest.json";
const DOWNLOADS: &str = "https://github.com/inf-codes/inf/releases/download";

struct Verified {
    update: Update,
    bytes: Box<[u8]>,
}

// Keep the verified bytes in the native process. The webview can request a
// version, but cannot supply a URL, key, signature, file or installer data.
#[derive(Default)]
pub(super) struct Pending {
    operation: Mutex<()>,
    ready: RwLock<Option<Arc<Verified>>>,
}

fn app_origin(label: &str, url: &Url) -> bool {
    label == "main"
        && matches!(
            (url.scheme(), url.host_str()),
            ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))
        )
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
}

pub(super) fn local(window: &WebviewWindow) -> Result<(), &'static str> {
    if window
        .url()
        .is_ok_and(|url| app_origin(window.label(), &url))
    {
        Ok(())
    } else {
        Err("unavailable")
    }
}

fn package(
    config: &Config,
    bundle: Option<BundleType>,
    exe: &Path,
    target: &str,
) -> Option<&'static str> {
    if config.pubkey.trim().is_empty()
        || !config.require_signed_version
        || config.allow_downgrades
        || config.dangerous_insecure_transport_protocol
        || config.dangerous_accept_invalid_certs
        || config.dangerous_accept_invalid_hostnames
        || !matches!(config.endpoints.as_slice(), [url] if url.as_str() == MANIFEST)
    {
        return None;
    }
    match (bundle?, target) {
        // On macOS even a bare Cargo executable reports App. Never replace
        // a build directory or a standalone executable.
        (BundleType::App, "darwin-aarch64")
            if exe.parent()?.ends_with("Contents/MacOS")
                && exe.ancestors().nth(3)?.extension()? == "app" =>
        {
            Some("app.tar.gz")
        }
        (BundleType::Nsis, "windows-x86_64") => Some("exe"),
        (BundleType::Deb, "linux-x86_64") => Some("deb"),
        _ => None,
    }
}

fn enabled(window: &WebviewWindow) -> Option<(String, &'static str)> {
    let config = serde_json::from_value(window.config().plugins.0.get("updater")?.clone()).ok()?;
    let target = tauri_plugin_updater::target()?;
    let exe = tauri::utils::platform::current_exe().ok()?;
    let suffix = package(&config, bundle_type(), &exe, &target)?;
    Some((target, suffix))
}

fn asset_url(version: &str, target: &str, suffix: &str) -> String {
    format!("{DOWNLOADS}/v{version}/inf-codes-{version}-{target}.{suffix}")
}

// GitHub resolves latest to a versioned release, then redirects to its asset
// storage. Apply the same restrictions to the manifest and package requests.
fn trusted_redirect(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && match url.host_str() {
            Some("github.com") => url.path().starts_with("/inf-codes/inf/releases/download/"),
            Some("release-assets.githubusercontent.com" | "objects.githubusercontent.com") => {
                url.path().starts_with("/github-production-release-asset")
            }
            _ => false,
        }
}

#[tauri::command]
pub(super) async fn desktop_update_info(
    window: WebviewWindow,
    pending: State<'_, Pending>,
) -> Result<Value, &'static str> {
    local(&window)?;
    let ready = pending.ready.read().await;
    Ok(json!({
        "current": window.package_info().version,
        "enabled": enabled(&window).is_some(),
        "ready": ready.as_ref().map(|item| &item.update.version),
    }))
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
    on_progress: Option<JavaScriptChannelId>,
) -> Result<Option<String>, &'static str> {
    local(&window)?;
    let (target, suffix) = enabled(&window).ok_or("unavailable")?;
    let _operation = pending.operation.try_lock().map_err(|_| "busy")?;
    if let Some(ready) = pending.ready.read().await.as_ref() {
        return Ok(Some(ready.update.version.clone()));
    }
    let updater = window
        .updater_builder()
        .timeout(Duration::from_secs(20))
        .configure_client(|client| {
            client.https_only(true).redirect(Policy::custom(|attempt| {
                if attempt.previous().len() < 5 && trusted_redirect(attempt.url()) {
                    attempt.follow()
                } else {
                    attempt.error("Unexpected release redirect")
                }
            }))
        })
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
    let channel = on_progress.map(|id| id.channel_on(window.as_ref().clone()));
    let verified = download(update, channel).await?;
    let version = verified.update.version.clone();
    *pending.ready.write().await = Some(Arc::new(verified));
    Ok(Some(version))
}

async fn download(
    mut update: Update,
    channel: Option<Channel<Option<u64>>>,
) -> Result<Verified, &'static str> {
    update.timeout = Some(Duration::from_secs(15 * 60));
    let send = |value| {
        if let Some(channel) = &channel {
            let _ = channel.send(value);
        }
    };
    send(None);
    let mut received = 0u64;
    let mut progress = 0;
    // Tauri verifies both the archive and its signed version before returning.
    let bytes = update
        .download(
            |size, total| {
                received += size as u64;
                if let Some(total) = total.filter(|&n| n > 0) {
                    let percent = (received.saturating_mul(100) / total).min(100);
                    if percent > progress {
                        progress = percent;
                        send(Some(percent));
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
    locale: Option<String>,
) -> Result<(), &'static str> {
    local(&window)?;
    enabled(&window).ok_or("unavailable")?;
    let _operation = pending.operation.try_lock().map_err(|_| "busy")?;
    let ready = pending
        .ready
        .read()
        .await
        .as_ref()
        .filter(|item| item.update.version == version)
        .ok_or("unavailable")?
        .clone();
    // A native confirmation remains mandatory even for a direct IPC call.
    spawn_blocking(move || {
        let (prompt, restart, later) = if locale.as_deref() == Some("ru") {
            (
                format!(
                    "Установить inf.codes {version} и перезапустить приложение? \
                    Сохраните черновики и дождитесь завершения задач. \
                    Перезапуск прервёт работу локальных агентов."
                ),
                "Перезапустить",
                "Позже",
            )
        } else {
            (
                format!(
                    "Install inf.codes {version} and restart the app? \
                    Save your drafts and let tasks finish first. \
                    Restarting will interrupt local agents."
                ),
                "Restart",
                "Later",
            )
        };
        let confirmed = window
            .dialog()
            .message(prompt)
            .parent(&window)
            .title("inf.codes")
            .buttons(MessageDialogButtons::OkCancelCustom(
                restart.into(),
                later.into(),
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
    fn only_the_main_app_can_request_updates() {
        let allowed = |label, url| app_origin(label, &Url::parse(url).unwrap());
        assert!(allowed("main", "tauri://localhost/index.html"));
        assert!(allowed("main", "http://tauri.localhost/"));
        assert!(allowed("main", "https://tauri.localhost/"));
        assert!(!allowed("main", "https://example.com/"));
        assert!(!allowed("main", "http://tauri.localhost:4000/"));
        assert!(!allowed("other", "tauri://localhost/"));
        // The generic updater IPC would bypass our URL and confirmation checks.
        let capability = include_str!("../capabilities/window.json");
        assert!(!capability.contains("updater:"));
    }

    #[test]
    fn release_updates_require_a_pinned_manifest_key_and_supported_package() {
        let config: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(config["version"], env!("CARGO_PKG_VERSION"));
        let mut updater: Config =
            serde_json::from_value(config["plugins"]["updater"].clone()).unwrap();
        let exe = Path::new("inf.codes.app/Contents/MacOS/inf-desktop");
        let mac = |config: &Config| package(config, Some(BundleType::App), exe, "darwin-aarch64");
        assert_eq!(mac(&updater), None);
        updater.pubkey = "release-configured".to_owned();
        assert_eq!(mac(&updater), Some("app.tar.gz"));
        let raw = Path::new("target/release/inf-desktop");
        assert_eq!(
            package(&updater, Some(BundleType::App), raw, "darwin-aarch64"),
            None
        );
        assert_eq!(
            package(&updater, Some(BundleType::Nsis), raw, "windows-x86_64"),
            Some("exe")
        );
        assert_eq!(
            package(&updater, Some(BundleType::Deb), raw, "linux-x86_64"),
            Some("deb")
        );
        assert_eq!(
            package(&updater, Some(BundleType::AppImage), raw, "linux-x86_64"),
            None
        );
        assert_eq!(
            package(&updater, Some(BundleType::Deb), raw, "linux-aarch64"),
            None
        );
        assert_eq!(package(&updater, None, raw, "linux-x86_64"), None);
        updater.require_signed_version = false;
        assert_eq!(mac(&updater), None);
        updater.require_signed_version = true;
        updater.dangerous_accept_invalid_certs = true;
        assert_eq!(mac(&updater), None);
        updater.dangerous_accept_invalid_certs = false;
        updater
            .endpoints
            .push(Url::parse("https://example.com/").unwrap());
        assert_eq!(mac(&updater), None);
    }

    #[test]
    fn redirects_stay_on_github_release_hosts() {
        let allowed = |url| trusted_redirect(&Url::parse(url).unwrap());
        assert!(allowed(
            "https://github.com/inf-codes/inf/releases/download/v1.3.0/latest.json"
        ));
        assert!(allowed(
            "https://release-assets.githubusercontent.com/github-production-release-asset/1/2?signature=x"
        ));
        assert!(!allowed(
            "https://github.com/another/project/releases/download/v1.3.0/latest.json"
        ));
        assert!(!allowed(
            "https://github.com.example.com/inf-codes/inf/releases/download/"
        ));
        assert!(!allowed(
            "http://github.com/inf-codes/inf/releases/download/"
        ));
        assert!(!allowed(
            "https://github.com:1234/inf-codes/inf/releases/download/"
        ));
        assert!(!allowed(
            "https://example.org@github.com/inf-codes/inf/releases/download/"
        ));
    }

    #[test]
    fn only_versioned_release_assets_are_accepted() {
        assert_eq!(
            asset_url("1.2.3", "darwin-aarch64", "app.tar.gz"),
            "https://github.com/inf-codes/inf/releases/download/v1.2.3/inf-codes-1.2.3-darwin-aarch64.app.tar.gz"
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
