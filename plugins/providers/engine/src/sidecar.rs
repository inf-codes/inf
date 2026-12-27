use std::{
    env,
    path::{Path, PathBuf},
};
use tokio::process::Command;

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
