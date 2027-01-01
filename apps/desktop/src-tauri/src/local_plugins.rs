//! Only the local app can open the OS picker. The renderer cannot provide a
//! path, command, package, signing key or approval. Keep package bytes native.
use inf_core::{Core, Error, Result};
use serde_json::{Value, json};
use std::{
    env, fs,
    io::{Read, Write},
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
        "Choose a folder containing plugin.json or a single plugin package.",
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

enum Folder {
    Source,
    Signed(String),
    Isolated(String),
}

fn package(folder: &Path) -> Result<Folder> {
    if !folder.is_absolute() || !folder.symlink_metadata()?.is_dir() {
        return Err(invalid());
    }
    match folder.join("plugin.json").symlink_metadata() {
        Ok(meta) if meta.is_file() && meta.len() <= 32768 => return Ok(Folder::Source),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        _ => return Err(invalid()),
    }
    // Never auto-downgrade a broken publisher signature to an isolated install.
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
        let signed = (value["signature"].is_string() && value["payload"].is_string())
            || (value["view"].is_string() && value["server"].is_string());
        if signed || value["format"] == "inf.isolated.v1" {
            if found.is_some() {
                return Err(Error::new(
                    "plugin_folder",
                    "Select a folder with only one plugin package.",
                ));
            }
            found = Some(if signed {
                Folder::Signed(text)
            } else {
                Folder::Isolated(text)
            });
        }
    }
    found.ok_or_else(invalid)
}

// The compiler and SDK are app resources. Neither a checkout nor a private
// key is needed. The child sees only a path argument and trusted SDK text.
const COMPILER: &str = concat!(
    include_str!("../../../../packages/ui-runtime/isolated-pack.ts"),
    "\nawait Bun.write(Bun.stdout, await packIsolated(Bun.argv[1], await Bun.stdin.json()));"
);

fn pack(folder: &Path) -> Result<String> {
    let bun = env::var_os("HOME")
        .map(|home| PathBuf::from(home).join(".bun/bin/bun"))
        .filter(|bun| bun.is_absolute() && bun.is_file())
        .unwrap_or_else(|| PathBuf::from("bun"));
    let failure = || {
        Error::new(
            "plugin_pack",
            "Could not package this plugin. Check plugin.json, the source files and imports. Use relative modules inside the folder.",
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
    ] {
        if let Some(value) = env::var_os(name) {
            command.env(name, value);
        }
    }
    let mut child = command
        .current_dir(env::current_exe()?.parent().ok_or_else(failure)?)
        .args(["--no-env-file", "--no-install", "--no-macros"])
        .arg("--eval")
        .arg(COMPILER)
        .arg(folder)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| {
            Error::new(
                "plugin_pack",
                "Install Bun on this computer to build from source or choose a folder with a prebuilt package.",
            )
        })?;
    let mut stdin = child.stdin.take().ok_or_else(failure)?;
    let writer = thread::spawn(move || {
        let sdk = json!({
            "server":include_str!("../../../../packages/plugin-sdk/src/server.ts"),
            "files":include_str!("../../../../packages/plugin-sdk/src/files.ts"),
            "resources":include_str!("../../../../packages/plugin-sdk/src/resources.ts")
        });
        stdin.write_all(sdk.to_string().as_bytes())
    });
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
    writer.join().map_err(|_| failure())??;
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
    let (archive, isolated) = match package(&folder)? {
        Folder::Signed(text) => (text, false),
        Folder::Isolated(text) => (text, true),
        Folder::Source => (pack(&folder)?, true),
    };
    let approve = |manifest: &Value| {
        let list = |value: &Value| {
            value
                .as_array()
                .filter(|p| !p.is_empty())
                .map(|p| {
                    p.iter()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>()
                        .join(", ")
                })
                .unwrap_or_else(|| "None".into())
        };
        let warning = if isolated {
            "Unsigned folder plugin. Its interface runs in isolation on this computer and paired clients. Approve only the access you trust."
        } else {
            "Publisher-signed interface. It runs alongside inf.codes and can access your local data. Only install code you trust."
        };
        let details = format!(
            "Install {} {} on this computer?\n\n{}\n\nInterface permissions\n{}\n\nServer permissions\n{}\n\nInterface slots\n{}",
            manifest["id"].as_str().unwrap_or_default(),
            manifest["version"].as_str().unwrap_or_default(),
            warning,
            list(&manifest["permissions"]),
            list(&manifest["serverPermissions"]),
            list(&manifest["requires"]["slots"])
        );
        confirm(
            &window,
            details,
            if isolated {
                "Install isolated"
            } else {
                "Install"
            },
        )
    };
    if isolated {
        core.install_isolated_release(archive, approve)
    } else {
        core.install_local_release(archive, approve)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn embedded_compiler_handles_sources_without_an_sdk_or_publisher() -> Result<()> {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../examples/notes");
        assert!(matches!(package(&root)?, Folder::Source));
        let archive = pack(&root)?;
        let value: Value = serde_json::from_str(&archive)?;
        assert_eq!(value["format"], "inf.isolated.v1");
        assert!(value["js"].as_str().unwrap().contains("__infSetup"));
        assert!(
            value["server"]
                .as_str()
                .unwrap()
                .contains("INSERT INTO notes")
        );
        assert_eq!(value["manifest"]["migrations"][0]["version"], 1);
        assert!(value.get("signature").is_none());

        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let folder = env::temp_dir().join(format!("inf-pack-{stamp}"));
        fs::create_dir(&folder)?;
        fs::write(folder.join("isolated.json"), &archive)?;
        assert!(matches!(package(&folder)?, Folder::Isolated(text) if text == archive));
        fs::write(
            folder.join("signed.json"),
            r#"{"payload":"bad","signature":""}"#,
        )?;
        assert!(package(&folder).is_err());
        Ok(())
    }
}
