use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

pub(crate) fn invocations() -> usize {
    super::git::INVOCATIONS.load(std::sync::atomic::Ordering::Relaxed)
}

pub(crate) fn git(dir: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .current_dir(dir)
        .env_clear()
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .args([
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=test@example.invalid",
        ])
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap().trim().to_owned()
}

pub(crate) fn repository(name: &str) -> PathBuf {
    let mut suffix = [0; 6];
    getrandom::fill(&mut suffix).unwrap();
    let base = Path::new("/tmp")
        .canonicalize()
        .unwrap()
        .join(format!("inf-{}", hex::encode(suffix)));
    fs::create_dir(&base).unwrap();
    let dir = base.join(name);
    fs::create_dir(&dir).unwrap();
    git(&dir, &["init", "-b", "main"]);
    fs::write(dir.join("notes"), "base").unwrap();
    git(&dir, &["add", "notes"]);
    git(&dir, &["commit", "-m", "Fixture base"]);
    dir
}
