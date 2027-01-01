//! LaunchServices reads the Dock name and icon from a .app even when the
//! executable embeds its Info.plist. Only wrap direct Cargo launches.
use std::{
    env, fs, io,
    os::unix::{fs::MetadataExt, process::CommandExt},
    path::Path,
    process::Command,
};

// Keep the binary and voice helper next to each other. Tauri rejects symlinked
// executables, and replacing a link lets a running build keep its original inode.
fn link(source: &Path, dest: &Path) -> io::Result<()> {
    let meta = source.symlink_metadata()?;
    if !meta.is_file() {
        return Err(io::Error::other("Expected a regular file"));
    }
    if dest
        .symlink_metadata()
        .is_ok_and(|old| old.ino() == meta.ino() && old.dev() == meta.dev())
    {
        return Ok(());
    }
    let next = dest.with_extension(format!("next-{}", std::process::id()));
    fs::hard_link(source, &next)?;
    fs::rename(next, dest)
}

pub(super) fn launch_local_app() -> io::Result<()> {
    let exe = tauri::utils::platform::current_exe()?;
    let Some(target) = exe.parent().filter(|dir| dir.join(".cargo-lock").is_file()) else {
        return Ok(());
    };
    let contents = target.join("local/inf.codes.app/Contents");
    let bin = contents.join("MacOS");
    let resources = contents.join("Resources");
    fs::create_dir_all(&bin)?;
    fs::create_dir_all(&resources)?;
    fs::write(
        contents.join("Info.plist"),
        tauri::embed_plist::get_info_plist(),
    )?;
    fs::write(
        resources.join("icon.icns"),
        include_bytes!("../icons/icon.icns"),
    )?;
    for name in ["plugins.json", "catalog"] {
        let dest = resources.join(name);
        if !dest.is_symlink() {
            std::os::unix::fs::symlink(target.join(name), dest)?;
        }
    }
    let voice = target.join("inf-voice");
    if voice.is_file() {
        link(&voice, &bin.join("inf-voice"))?;
    }
    let app = bin.join("inf-desktop");
    link(&exe, &app)?;
    // Keep the original PID, standard streams and profile hand-off.
    Err(Command::new(app).args(env::args_os().skip(1)).exec())
}
