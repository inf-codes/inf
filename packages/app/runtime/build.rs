use std::{env, fs, path::Path};

fn main() {
    // The separately built speech filter is optional in plain Cargo builds.
    // Bind this runtime to its exact build without linking the filter.
    let engine = Path::new("../../../plugins/voice/engine");
    let target = env::var("TARGET").unwrap();
    let stamp = engine.join(format!("dist/{target}.sha256"));
    let version = engine.join("version.txt");
    // A missing rerun-if-changed file makes every Cargo invocation dirty.
    // Watch its existing ancestor until the optional filter is first built.
    let watch = if stamp.is_file() { &stamp } else { engine };
    println!("cargo:rerun-if-changed={}", watch.display());
    println!("cargo:rerun-if-changed={}", version.display());
    let version = fs::read_to_string(version).expect("speech filter version");
    let stamp = fs::read_to_string(stamp).unwrap_or_default();
    let hash = stamp
        .split_once('\n')
        .filter(|(id, _)| *id == version.trim())
        .map(|(_, hash)| hash.trim())
        .filter(|hash| hash.len() == 64 && hash.bytes().all(|c| c.is_ascii_hexdigit()))
        .unwrap_or_default();
    println!("cargo:rustc-env=INF_TINYASR_SHA256={hash}");
}
