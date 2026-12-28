use std::{
    env,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{io::AsyncReadExt, process::Command, time::timeout};

/// The worker is part of the application. Never resolve a bridge executable
/// from the working directory, a project manifest or a remote RPC argument.
pub(crate) fn executable() -> Option<PathBuf> {
    let binary = format!("inf-codes-provider{}", env::consts::EXE_SUFFIX);
    let sibling = env::current_exe().ok()?.parent()?.join(&binary);
    // Cargo verifies the workspace worker when rebuilding the desktop. An
    // older Tauri build may have left an unrelated copy next to the binary.
    #[cfg(debug_assertions)]
    let workspace = Some(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../bridge/dist")
            .join(binary),
    );
    #[cfg(not(debug_assertions))]
    let workspace = None;
    select_worker(workspace, sibling)
}

fn select_worker(workspace: Option<PathBuf>, sibling: PathBuf) -> Option<PathBuf> {
    workspace
        .filter(|path| path.is_file())
        .or_else(|| sibling.is_file().then_some(sibling))
}

#[test]
fn debug_prefers_the_workspace_worker_and_packages_only_use_the_sibling() {
    // Two existing files stand in for the executables. Never run either one.
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let workspace = root.join("src/sidecar.rs");
    let sibling = root.join("Cargo.toml");
    assert_eq!(
        select_worker(Some(workspace.clone()), sibling.clone()),
        Some(workspace)
    );
    assert_eq!(select_worker(None, sibling.clone()), Some(sibling.clone()));
    assert_eq!(
        select_worker(Some(root.into()), sibling.clone()),
        Some(sibling)
    );
    assert_eq!(select_worker(None, root.into()), None);
}

pub(crate) fn command(provider: &str, home: &Path) -> Option<Command> {
    if !home.is_absolute() {
        return None;
    }
    let mut command = Command::new(executable()?);
    command.arg(provider).arg(home.join("provider-data"));
    Some(command)
}

/// Run only the packaged Bun compiler, without the provider's environment,
/// stdin, working directory or credentials. Never forward compiler logs.
pub async fn build_plugin(
    directory: &Path,
    digest: &str,
    limit: usize,
) -> Result<Vec<u8>, &'static str> {
    let worker = executable().ok_or("builder")?;
    let mut command = Command::new(&worker);
    command
        .arg("--build-plugin")
        .arg(directory)
        .arg(digest)
        .current_dir(worker.parent().ok_or("builder")?)
        .env_clear()
        .env("PATH", "")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        command.creation_flags(0x08000000);
        if let Some(root) = env::var_os("SystemRoot") {
            command.env("SystemRoot", root);
        }
    }
    let mut child = command.spawn().map_err(|_| "builder")?;
    timeout(Duration::from_secs(30), async {
        let mut bytes = Vec::new();
        child
            .stdout
            .take()
            .ok_or("build")?
            .take(limit as u64 + 1)
            .read_to_end(&mut bytes)
            .await
            .map_err(|_| "build")?;
        if bytes.len() > limit {
            return Err("size");
        }
        if !child.wait().await.is_ok_and(|status| status.success()) {
            return Err("build");
        }
        Ok(bytes)
    })
    .await
    .map_err(|_| "timeout")?
}
