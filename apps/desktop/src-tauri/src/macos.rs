//! LaunchServices reads the Dock name and icon from a .app even when the
//! executable embeds its Info.plist. Only wrap direct Cargo launches.
use std::{
    env, fs, io,
    os::unix::{fs::MetadataExt, process::CommandExt},
    path::Path,
    process::Command,
};

const LOCAL_CONTENTS: &str = "local/inf.codes.app/Contents";

// Cargo puts the seed and signed catalog next to the executable. Keep the
// wrapper for LaunchServices only. Core deliberately ignores symlinked catalogs.
pub(super) fn plugin_resources(resources: &Path) -> &Path {
    if let Some(target) = resources.ancestors().nth(4)
        && resources == target.join(LOCAL_CONTENTS).join("Resources")
        && target.join(".cargo-lock").is_file()
    {
        return target;
    }
    resources
}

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
    let contents = target.join(LOCAL_CONTENTS);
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
    let voice = target.join("inf-voice");
    if voice.is_file() {
        link(&voice, &bin.join("inf-voice"))?;
    }
    let app = bin.join("inf-desktop");
    link(&exe, &app)?;
    // Keep the original PID, standard streams and profile hand-off.
    Err(Command::new(app).args(env::args_os().skip(1)).exec())
}

#[test]
fn only_the_local_cargo_wrapper_uses_the_target_resources() {
    let target = Path::new(env!("OUT_DIR")).join("test-target");
    fs::create_dir_all(&target).unwrap();
    fs::write(target.join(".cargo-lock"), b"").unwrap();
    let local = target.join(LOCAL_CONTENTS).join("Resources");
    assert_eq!(plugin_resources(&local), target);
    let bundled = target.join("bundle/inf.codes.app/Contents/Resources");
    assert_eq!(plugin_resources(&bundled), bundled);
}
