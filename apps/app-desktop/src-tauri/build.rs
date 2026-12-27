use std::{env, path::PathBuf, process::Command};

fn main() {
    let entry = "../../../plugins/browser/grab.ts";
    println!("cargo:rerun-if-changed={entry}");
    println!("cargo:rerun-if-changed=../../../bun.lock");
    println!("cargo:rerun-if-changed=../../../plugins/package.json");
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
