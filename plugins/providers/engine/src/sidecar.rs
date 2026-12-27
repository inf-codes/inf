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

    #[cfg(debug_assertions)]
    let sibling = if sibling.is_file() {
        sibling
    } else {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../bridge/dist")
            .join(&binary)
    };
    sibling.is_file().then_some(sibling)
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
