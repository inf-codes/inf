use super::*;
use flate2::{Compression, write::GzEncoder};
use std::io::Cursor;
use zip::{ZipWriter, write::SimpleFileOptions};

fn fixture(bytes: &[u8], format: Format) -> Artifact {
    Artifact {
        url: "https://example.org/releases/tool".to_owned(),
        format,
        bytes: bytes.len() as u64,
        sha256: digest(bytes),
        prefix: Some("release".to_owned()),
        executable: "bin/tool".to_owned(),
        files: BTreeMap::from([("bin/tool".to_owned(), digest(b"verified"))]),
    }
}

fn tarred(files: &[(&str, &[u8])]) -> Vec<u8> {
    let mut tar = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
    for (name, data) in files {
        let mut header = tar::Header::new_gnu();
        header.set_mode(0o644);
        header.set_size(data.len() as u64);
        header.set_cksum();
        tar.append_data(&mut header, name, *data).unwrap();
    }
    tar.into_inner().unwrap().finish().unwrap()
}

#[test]
fn accepts_only_pinned_portable_files_and_https() {
    let mut pkg = fixture(b"data", Format::TarGz);
    assert!(pkg.valid());
    for name in [
        "",
        ".",
        "..",
        "/abs",
        "C:/tool.exe",
        "bin/../tool",
        "bin\\tool",
        "nested//file",
        "NUL.exe",
        "folder/con",
        "COM1",
        "bin/name.",
        "file:stream",
        "BIN/TOOL",
    ] {
        pkg.files.insert(name.to_owned(), digest(b"payload"));
        assert!(!pkg.valid(), "accepted {name}");
        pkg.files.remove(name);
    }
    for url in [
        "file:///tool",
        "http://example.org/tool",
        "https://127.0.0.1/tool",
        "https://localhost/tool",
        "https://api.localhost/tool",
        "https://private.local/tool",
        "https://*.example.org/tool",
        "https://x@example.org/file",
        "https://example.org:9000/file",
        "https://example.org/file?unsafe",
        "https://example.org/file#extra",
    ] {
        pkg.url = url.to_owned();
        assert!(!pkg.valid(), "accepted {url}");
    }
}

#[test]
fn release_redirects_require_exact_https_hostnames() {
    let mut release = Install {
        version: "1.0.0".into(),
        targets: BTreeMap::from([("example-target".into(), fixture(b"data", Format::Zip))]),
        redirect_hosts: BTreeSet::new(),
    };
    assert!(release.valid());
    for domain in [
        "*",
        "*.example.org",
        "localhost",
        "127.0.0.1",
        "example.org/path",
        "example.org:443",
        "https://cdn.example.org",
        "user@example.org",
        "example.org?token=1",
    ] {
        release.redirect_hosts = BTreeSet::from([domain.into()]);
        assert!(!release.valid(), "accepted {domain}");
    }
    release.redirect_hosts = BTreeSet::from(["cdn.example.org".into()]);
    assert!(release.valid());
    assert!(
        host(&Url::parse("https://cdn.example.org/asset?token=one").unwrap())
            .is_some_and(|h| release.redirect_hosts.contains(h))
    );
    assert!(
        !host(&Url::parse("https://cdn.example.org.evil.test/asset").unwrap())
            .is_some_and(|h| release.redirect_hosts.contains(h))
    );
}

#[test]
fn verifies_archive_and_every_output_before_writing() {
    let bytes = tarred(&[
        ("release/extra", b"unlisted"),
        ("release/bin/tool", b"verified"),
    ]);
    let mut pkg = fixture(&bytes, Format::TarGz);
    let members = archive::verified(&pkg, &bytes).unwrap();
    assert_eq!(members.len(), 1);
    assert_eq!(members["bin/tool"].bytes, b"verified");
    #[cfg(unix)]
    assert!(members["bin/tool"].executable);
    assert!(archive::verified(&pkg, &bytes[1..]).is_err());
    let mut tampered = bytes.clone();
    tampered[0] ^= 1;
    assert!(archive::verified(&pkg, &tampered).is_err());
    pkg.files.insert("helper".into(), digest(b"required"));
    assert!(archive::verified(&pkg, &bytes).is_err());
    let changed = tarred(&[("release/bin/tool", b"wrong")]);
    assert!(archive::verified(&fixture(&changed, Format::TarGz), &changed).is_err());
    let duplicate = tarred(&[
        ("release/bin/tool", b"verified"),
        ("release/bin/tool", b"verified"),
    ]);
    assert!(archive::verified(&fixture(&duplicate, Format::TarGz), &duplicate).is_err());
}

#[test]
fn zip_rejects_symlinks_and_preserves_only_the_declared_paths() {
    for link in [false, true] {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        let options = SimpleFileOptions::default();
        if link {
            zip.add_symlink("release/bin/tool", "verified", options)
                .unwrap();
        } else {
            zip.start_file("release/bin/tool", options).unwrap();
            zip.write_all(b"verified").unwrap();
        }
        let bytes = zip.finish().unwrap().into_inner();
        let result = archive::verified(&fixture(&bytes, Format::Zip), &bytes);
        assert_eq!(result.is_err(), link);
    }
}

// Release maintainers can exercise the exact host extractor on every
// published architecture from a directory of downloaded, unmodified assets.
#[test]
#[ignore = "set INF_BINARY_RELEASE and INF_BINARY_ARCHIVES to local paths"]
fn verify_release_archives() {
    let manifest = std::env::var_os("INF_BINARY_RELEASE").unwrap();
    let dir = PathBuf::from(std::env::var_os("INF_BINARY_ARCHIVES").unwrap());
    let release: Install = serde_json::from_slice(&fs::read(manifest).unwrap()).unwrap();
    assert!(release.valid());
    for (platform, pkg) in &release.targets {
        let name = pkg.url.rsplit('/').next().unwrap();
        assert!(component(name));
        let bytes = fs::read(dir.join(name)).unwrap();
        let members = archive::verified(pkg, &bytes).unwrap();
        assert!(members.contains_key(&pkg.executable));
        eprintln!("{platform} verified {} files", members.len());
    }
}
