use std::{env, path::PathBuf, process::Command};

fn provider_worker() {
    let bridge = "../../../plugins/providers/bridge";
    let dist = PathBuf::from(bridge).join("dist");
    // A standalone Cargo checkout can build without optional provider hosts.
    // Once prepared by build:providers, keep them current entirely offline.
    if !dist.is_dir() {
        println!("cargo:rerun-if-changed={bridge}");
        return;
    }
    // Replacing a binary can preserve its old modification time. The
    // directory entry still changes. Verification never rewrites fresh files.
    println!("cargo:rerun-if-changed={}", dist.display());
    println!("cargo:rerun-if-changed=../../../package.json");
    let status = Command::new("bun")
        .args(["--no-env-file", &format!("{bridge}/build.ts"), "--desktop"])
        .status()
        .expect("Bun is required to verify the desktop provider worker");
    assert!(
        status.success(),
        "Failed to prepare the desktop provider worker"
    );
}

fn main() {
    let entry = "../../../plugins/browser/grab.ts";
    println!("cargo:rerun-if-changed={entry}");
    println!("cargo:rerun-if-changed=../../../bun.lock");
    println!("cargo:rerun-if-changed=../../../plugins/package.json");
    provider_worker();
    let output = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("browser-grab.js");
    let status = Command::new("bun")
        .args([
            "build",
            entry,
            "--target=browser",
            "--format=iife",
            "--minify",
            "--production",
            "--outfile",
        ])
        .arg(output)
        .status()
        .expect("Bun is required to build the desktop browser");
    assert!(status.success(), "Failed to bundle React Grab");
    tauri_build::build()
}
