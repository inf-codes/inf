//! Only the local app can open the OS picker. The renderer cannot provide a
//! path, command, package, signing key or approval. Keep package bytes native.
use inf_core::{Core, Error, Result};
use serde_json::Value;
use std::{
    env, fs,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};
use tauri::WebviewWindow;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

const MAX_BYTES: u64 = 5 * 1024 * 1024;
static PICKING: Mutex<()> = Mutex::new(());

fn invalid() -> Error {
    Error::new(
        "plugin_folder",
        "Choose a folder containing plugin.json or a signed plugin package.",
    )
}

fn confirm(window: &WebviewWindow, text: String, accept: &str) -> bool {
    window
        .dialog()
        .message(text)
        .parent(window)
        .title("Install from folder")
        .buttons(MessageDialogButtons::OkCancelCustom(
            accept.into(),
            "Cancel".into(),
        ))
        .blocking_show()
}

fn package(folder: &Path) -> Result<Option<String>> {
    if !folder.is_absolute() || !folder.symlink_metadata()?.is_dir() {
        return Err(invalid());
    }
    if folder
        .join("plugin.json")
        .symlink_metadata()
        .is_ok_and(|m| m.is_file() && m.len() <= 32768)
    {
        return Ok(None);
    }
    // A packaged desktop does not need Bun or a signing key to import a
    // prepared release. Never guess between multiple signed packages.
    let mut found = None;
    for file in fs::read_dir(folder)?.take(256) {
        let file = file?;
        if file.path().extension().is_none_or(|ext| ext != "json")
            || !file.file_type()?.is_file()
            || file.metadata()?.len() > MAX_BYTES
        {
            continue;
        }
        let mut text = String::new();
        fs::File::open(file.path())?
            .take(MAX_BYTES + 1)
            .read_to_string(&mut text)?;
        if text.len() as u64 > MAX_BYTES {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        if (value["signature"].is_string() && value["payload"].is_string())
            || (value["view"].is_string() && value["server"].is_string())
        {
            if found.is_some() {
                return Err(Error::new(
                    "plugin_folder",
                    "Select a folder with only one signed plugin package.",
                ));
            }
            found = Some(text)
        }
    }
    found.map(Some).ok_or_else(invalid)
}

fn sdk() -> Option<PathBuf> {
    // Resolve only the operator's SDK, never a build script in the plugin.
    let mut root = env::var_os("INF_PLUGIN_SDK_ROOT").map(PathBuf::from);
    #[cfg(debug_assertions)]
    if root.is_none() {
        root = Some(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.."));
    }
    if root.is_none() {
        root = env::var_os("HOME").map(|h| PathBuf::from(h).join(".config/inf/sdk"));
    }
    let root = root
        .filter(|root| root.is_absolute())?
        .canonicalize()
        .ok()?;
    root.join("packages/ui-runtime/build.ts")
        .is_file()
        .then_some(root)
}

fn pack(folder: &Path, root: &Path) -> Result<String> {
    let bun = env::var_os("HOME")
        .map(|home| PathBuf::from(home).join(".bun/bin/bun"))
        .filter(|bun| bun.is_absolute() && bun.is_file())
        .unwrap_or_else(|| PathBuf::from("bun"));
    let failure = || {
        Error::new(
            "plugin_pack",
            "Could not package this plugin. Check its entry points, dependencies, version and local signing key.",
        )
    };
    let mut command = Command::new(bun);
    command.env_clear();
    for name in [
        "HOME",
        "PATH",
        "TMPDIR",
        "TEMP",
        "TMP",
        "USERPROFILE",
        "SystemRoot",
        "LOCALAPPDATA",
        "INF_VIEW_KEY_DIR",
    ] {
        if let Some(value) = env::var_os(name) {
            command.env(name, value);
        }
    }
    let mut child = command
        .current_dir(root)
        .args(["--no-env-file", "--no-install", "--no-macros"])
        .arg(root.join("packages/ui-runtime/build.ts"))
        .arg("--desktop-plugin")
        .arg(folder)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| {
            Error::new(
                "plugin_pack",
                "Install Bun on this computer to build plugins from source.",
            )
        })?;
    let out = child.stdout.take().ok_or_else(failure)?;
    let reader = thread::spawn(move || {
        let mut bytes = String::new();
        out.take(MAX_BYTES + 1).read_to_string(&mut bytes).ok()?;
        (bytes.len() as u64 <= MAX_BYTES).then_some(bytes)
    });
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(exit)) if exit.success() => break,
            Ok(Some(_)) => return Err(failure()),
            Ok(None) if start.elapsed() < Duration::from_secs(60) => {
                thread::sleep(Duration::from_millis(40))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(failure());
            }
        }
    }
    reader.join().ok().flatten().ok_or_else(failure)
}

pub(super) async fn install(window: WebviewWindow, core: Core, params: Value) -> Result<Value> {
    super::updates::local(&window).map_err(|_| {
        Error::new(
            "permission_denied",
            "Only the local desktop can install from a folder.",
        )
    })?;
    if !params.as_object().is_some_and(|p| p.is_empty()) {
        return Err(invalid());
    }
    tauri::async_runtime::spawn_blocking(move || pick(window, core))
        .await
        .map_err(|_| invalid())?
}

fn pick(window: WebviewWindow, core: Core) -> Result<Value> {
    let _guard = PICKING.try_lock().map_err(|_| {
        Error::new(
            "plugin_busy",
            "A plugin installation is already in progress.",
        )
    })?;
    let Some(selection) = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("Choose a plugin folder")
        .blocking_pick_folder()
    else {
        return Ok(Value::Null);
    };
    let folder = selection.into_path().map_err(|_| invalid())?;
    let archive = match package(&folder)? {
        Some(text) => text,
        None => {
            let root = sdk().ok_or_else(|| {
                Error::new(
                    "plugin_sdk",
                    "To build source, install the Inf SDK in ~/.config/inf/sdk or set INF_PLUGIN_SDK_ROOT. \
                     A matching publisher key is required. You can also choose a signed package folder.",
                )
            })?;
            let warning = format!(
                "Build and sign this plugin with your Inf publisher key?\n\n\
                 Only sign code you trust. Other clients using this publisher trust this signature.\n\n{}",
                folder.display()
            );
            if !confirm(&window, warning, "Build and sign") {
                return Ok(Value::Null);
            }
            pack(&folder, &root)?
        }
    };
    core.install_local_release(archive, |manifest| {
        let permissions = |name: &str| {
            manifest[name].as_array()
                .filter(|p| !p.is_empty())
                .map(|p| p.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", "))
                .unwrap_or_else(|| "None".into())
        };
        let details = format!(
            "Install {} {} on this computer?\n\n\
             Plugin UI runs alongside Inf and can access your local data. Only install code you trust.\n\n\
             View permissions\n{}\n\nServer permissions\n{}",
            manifest["id"].as_str().unwrap_or_default(),
            manifest["version"].as_str().unwrap_or_default(),
            permissions("permissions"),
            permissions("serverPermissions")
        );
        confirm(&window, details, "Install")
    })
}
