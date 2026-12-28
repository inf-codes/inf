//! The URL, sizes, archive hash, member names and file hashes are part of Inf.
//! Neither a relay payload nor an upstream script supplies any install command.
use super::Problem;
use flate2::read::GzDecoder;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    fs::{self, File, OpenOptions},
    io::{Cursor, Read, Write},
    path::{Path, PathBuf},
    sync::LazyLock,
    time::Duration,
};

const MAX_EXPANDED: u64 = 64 * 1024 * 1024;
const MAX_ENTRIES: usize = 32;
const MAX_COPIES: u32 = 32;

#[derive(Deserialize)]
struct Catalog {
    version: String,
    releases: Vec<Release>,
}

static CATALOG: LazyLock<Catalog> =
    LazyLock::new(|| serde_json::from_str(include_str!("driver.json")).expect("driver catalog"));

#[derive(Deserialize)]
pub(super) struct Release {
    platform: String,
    arch: String,
    asset: String,
    bytes: usize,
    digest: String,
    files: Vec<Member>,
}

#[derive(Deserialize)]
struct Member {
    member: String,
    digest: String,
}

impl Member {
    fn name(&self) -> &str {
        // Only a constant from the embedded catalog can become a file name.
        self.member.rsplit('/').next().expect("pinned member")
    }
}

pub(super) fn version() -> &'static str {
    &CATALOG.version
}

#[cfg(any(test, all(target_os = "linux", target_env = "gnu")))]
fn supported_glibc(version: &str) -> bool {
    // Both pinned ELF executables require GLIBC_2.30 in .gnu.version_r.
    let mut parts = version.split('.');
    let mut number = || parts.next()?.parse::<u32>().ok();
    number().zip(number()).is_some_and(|v| v >= (2, 30))
}

pub(super) fn current() -> Option<&'static Release> {
    // Inf itself can run on macOS 13. Cua supports the standalone CLI on 14+.
    #[cfg(target_os = "macos")]
    if !objc2::available!(macos = 14.0) {
        return None;
    }
    if cfg!(all(target_os = "linux", not(target_env = "gnu"))) {
        return None;
    }
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    {
        // SAFETY: GNU libc returns a static, NUL-terminated version string.
        let version = unsafe { std::ffi::CStr::from_ptr(libc::gnu_get_libc_version()) };
        if !supported_glibc(version.to_str().ok()?) {
            return None;
        }
    }
    CATALOG
        .releases
        .iter()
        .find(|r| r.platform == std::env::consts::OS && r.arch == std::env::consts::ARCH)
}

fn trusted(info: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // A junction or another reparse point can redirect a path too.
        info.file_attributes() & 0x400 == 0
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        info.mode() & 0o022 == 0 && (info.is_dir() || info.nlink() == 1)
    }
    #[cfg(not(any(windows, unix)))]
    {
        !info.is_symlink()
    }
}

pub(super) fn directory(path: &Path) -> bool {
    path.symlink_metadata()
        .is_ok_and(|info| info.is_dir() && trusted(&info))
}

pub(super) fn matches_file(path: &Path, expected: &[u8]) -> bool {
    if !path
        .symlink_metadata()
        .is_ok_and(|m| m.is_file() && trusted(&m) && m.len() == expected.len() as u64)
    {
        return false;
    }
    let Ok(file) = File::open(path) else {
        return false;
    };
    #[cfg(windows)]
    if !winapi_util::file::information(&file).is_ok_and(|info| info.number_of_links() == 1) {
        return false;
    }
    let mut bytes = Vec::new();
    file.take(expected.len() as u64 + 1)
        .read_to_end(&mut bytes)
        .is_ok()
        && bytes == expected
}

pub(super) fn create_directory(path: &Path) -> Result<(), Problem> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path).map_err(|_| Problem::Storage)
}

pub(super) fn ensure_root(root: &Path) -> Result<(), Problem> {
    if !root.is_absolute() || !root.parent().is_some_and(directory) {
        return Err(Problem::Storage);
    }
    if !directory(root) {
        create_directory(root)?;
    }
    Ok(())
}

pub(super) fn write_new(path: &Path, bytes: &[u8], executable: bool) -> Result<(), Problem> {
    let mut options = OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(if executable { 0o700 } else { 0o600 });
    }
    #[cfg(not(unix))]
    let _ = executable;
    let mut file = options.open(path).map_err(|_| Problem::Storage)?;
    file.write_all(bytes)
        .and_then(|_| file.sync_all())
        .map_err(|_| Problem::Storage)
}

fn digest(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

fn asset_redirect(url: &url::Url) -> bool {
    url.scheme() == "https"
        && url.host_str() == Some("release-assets.githubusercontent.com")
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url
            .path()
            .starts_with("/github-production-release-asset/925270205/")
}

impl Release {
    async fn receive(&self, mut progress: impl FnMut(u8)) -> Result<Vec<u8>, reqwest::Error> {
        #[expect(deprecated, reason = "Use the same rustls provider as the relay")]
        let _ = rustls::crypto::ring::default_provider().install_default();
        let client = reqwest::Client::builder()
            .https_only(true)
            .no_proxy()
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                if attempt.previous().len() == 1 && asset_redirect(attempt.url()) {
                    attempt.follow()
                } else {
                    attempt.stop()
                }
            }))
            .connect_timeout(Duration::from_secs(12))
            .read_timeout(Duration::from_secs(25))
            .timeout(Duration::from_secs(180))
            .build()?;
        let url = format!(
            "https://github.com/trycua/cua/releases/download/cua-driver-rs-v{}/{}",
            version(),
            self.asset
        );
        let mut response = client.get(url).send().await?.error_for_status()?;
        let mut data = Vec::with_capacity(self.bytes);
        if response.status() != reqwest::StatusCode::OK
            || response
                .content_length()
                .is_some_and(|n| n != self.bytes as u64)
        {
            return Ok(data);
        }
        let mut reported = 0;
        while let Some(chunk) = response.chunk().await? {
            if chunk.len() > self.bytes - data.len() {
                return Ok(Vec::new());
            }
            data.extend_from_slice(&chunk);
            let percent = (data.len() * 100 / self.bytes) as u8;
            if percent >= reported + 5 || percent == 100 {
                reported = percent;
                progress(percent);
            }
        }
        Ok(data)
    }

    pub(super) async fn download(&self, progress: impl FnMut(u8)) -> Result<Vec<u8>, Problem> {
        self.receive(progress).await.map_err(|_| Problem::Download)
    }

    fn folder(&self, root: &Path, n: u32) -> PathBuf {
        root.join(format!("{}-{}-{}-{n}", version(), self.platform, self.arch))
    }

    // Only completed installs are candidates. A failed install or a damaged
    // prior copy never requires replacing another executable.
    pub(super) fn installed(&self, root: &Path) -> Option<PathBuf> {
        if !root.is_absolute() || !root.parent().is_some_and(directory) || !directory(root) {
            return None;
        }
        (0..MAX_COPIES)
            .rev()
            .map(|n| self.folder(root, n))
            .find(|path| {
                directory(path)
                    && path
                        .join("complete")
                        .symlink_metadata()
                        .is_ok_and(|m| m.is_file())
            })
    }

    pub(super) fn verify(&self, root: &Path) -> Result<PathBuf, Problem> {
        let path = self.installed(root).ok_or(Problem::Changed)?;
        // Reject unlisted files next to an executable, including DLLs the OS
        // could load before the process has handled its first MCP message.
        let entries = fs::read_dir(&path).map_err(|_| Problem::Changed)?;
        if entries.take(self.files.len() + 2).count() != self.files.len() + 1
            || !matches_file(&path.join("complete"), self.digest.as_bytes())
        {
            return Err(Problem::Changed);
        }
        let mut total = 0;
        for member in &self.files {
            let file = path.join(member.name());
            let metadata = file.symlink_metadata().map_err(|_| Problem::Changed)?;
            if !metadata.is_file() || !trusted(&metadata) || metadata.len() > MAX_EXPANDED - total {
                return Err(Problem::Changed);
            }
            total += metadata.len();
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                if member.name().starts_with("cua-driver") && metadata.mode() & 0o100 == 0 {
                    return Err(Problem::Changed);
                }
            }
            let mut input = File::open(file)
                .map_err(|_| Problem::Changed)?
                .take(metadata.len() + 1);
            let mut hash = Sha256::new();
            let mut buffer = [0; 32 * 1024];
            let mut count = 0;
            loop {
                let read = input.read(&mut buffer).map_err(|_| Problem::Changed)?;
                if read == 0 {
                    break;
                }
                count += read as u64;
                hash.update(&buffer[..read]);
            }
            if count != metadata.len() || hex::encode(hash.finalize()) != member.digest {
                return Err(Problem::Changed);
            }
        }
        Ok(path.join(if self.platform == "windows" {
            "cua-driver.exe"
        } else {
            "cua-driver"
        }))
    }

    pub(super) fn install(
        &self,
        root: &Path,
        data: &[u8],
        allowed: impl Fn() -> bool,
    ) -> Result<(), Problem> {
        if data.len() != self.bytes || digest(data) != self.digest {
            return Err(Problem::Checksum);
        }
        let files = self.unpack(data)?;
        if !allowed() {
            return Err(Problem::Cancelled);
        }
        ensure_root(root)?;
        let n = (0..MAX_COPIES)
            .rev()
            .find(|&n| self.folder(root, n).symlink_metadata().is_ok())
            .map_or(0, |n| n + 1);
        if n == MAX_COPIES {
            return Err(Problem::Storage);
        }
        let path = self.folder(root, n);
        create_directory(&path)?;
        for (name, bytes) in files {
            if !allowed() || !directory(root) || !directory(&path) {
                return Err(Problem::Cancelled);
            }
            write_new(&path.join(name), &bytes, name.starts_with("cua-driver"))?;
        }
        if !allowed() || !directory(root) || !directory(&path) {
            return Err(Problem::Cancelled);
        }
        write_new(&path.join("complete"), self.digest.as_bytes(), false)?;
        Ok(())
    }

    // Archive names are only compared with the embedded allowlist. No entry
    // is extracted to a path derived from the archive or allowed to set a mode.
    fn unpack(&self, data: &[u8]) -> Result<Vec<(&str, Vec<u8>)>, Problem> {
        let mut files = Vec::new();
        let mut seen = BTreeSet::new();
        let mut remaining = MAX_EXPANDED;
        let mut read = |name: &[u8], size: u64, directory: bool, input: &mut dyn Read| {
            let name = std::str::from_utf8(name).map_err(|_| Problem::Archive)?;
            let clean = name.trim_end_matches('/');
            if name.len() > 220
                || name.contains(['\\', ':', '\0'])
                || clean.split('/').any(|p| matches!(p, "" | "." | ".."))
                || !seen.insert(clean.to_owned())
                || seen.len() > MAX_ENTRIES
                || size > remaining
            {
                return Err(Problem::Archive);
            }
            remaining -= size;
            if let Some(item) = self.files.iter().find(|f| f.member == name) {
                if directory {
                    return Err(Problem::Archive);
                }
                let mut bytes = Vec::with_capacity(size as usize);
                input
                    .take(size + 1)
                    .read_to_end(&mut bytes)
                    .map_err(|_| Problem::Archive)?;
                if bytes.len() as u64 != size || digest(&bytes) != item.digest {
                    return Err(Problem::Checksum);
                }
                files.push((item.name(), bytes));
            }
            Ok(())
        };
        if self.asset.ends_with(".zip") {
            let mut archive =
                zip::ZipArchive::new(Cursor::new(data)).map_err(|_| Problem::Archive)?;
            if archive.len() > MAX_ENTRIES {
                return Err(Problem::Archive);
            }
            for index in 0..archive.len() {
                let mut entry = archive.by_index(index).map_err(|_| Problem::Archive)?;
                if !entry.is_file() || entry.encrypted() || entry.enclosed_name().is_none() {
                    return Err(Problem::Archive);
                }
                let name = entry.name_raw().to_vec();
                read(&name, entry.size(), false, &mut entry)?;
            }
        } else {
            let mut archive =
                tar::Archive::new(GzDecoder::new(data).take(MAX_EXPANDED + 128 * 1024));
            for entry in archive.entries().map_err(|_| Problem::Archive)?.raw(true) {
                let mut entry = entry.map_err(|_| Problem::Archive)?;
                let kind = entry.header().entry_type();
                if !kind.is_file() && !kind.is_dir() {
                    return Err(Problem::Archive);
                }
                let name = entry.path_bytes().into_owned();
                read(&name, entry.size(), kind.is_dir(), &mut entry)?;
            }
        }
        if files.len() != self.files.len() {
            return Err(Problem::Archive);
        }
        Ok(files)
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use flate2::{Compression, write::GzEncoder};

    fn test_directory() -> PathBuf {
        let path =
            std::env::temp_dir().join(format!("inf-driver-{}", super::super::random_id().unwrap()));
        create_directory(&path).unwrap();
        path
    }

    fn archive(entry_type: tar::EntryType, copies: usize) -> Vec<u8> {
        pack(entry_type, copies, b"test")
    }

    fn pack(entry_type: tar::EntryType, copies: usize, contents: &[u8]) -> Vec<u8> {
        let mut archive = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
        for _ in 0..copies {
            let mut header = tar::Header::new_gnu();
            header.set_entry_type(entry_type);
            header.set_size(contents.len() as u64);
            header.set_mode(0o777);
            header.set_cksum();
            archive
                .append_data(&mut header, "cua-driver", contents)
                .unwrap();
        }
        archive.into_inner().unwrap().finish().unwrap()
    }

    fn fixture(data: &[u8]) -> Release {
        Release {
            platform: "linux".into(),
            arch: "x86_64".into(),
            asset: "fixture.tar.gz".into(),
            bytes: data.len(),
            digest: digest(data),
            files: vec![Member {
                member: "cua-driver".into(),
                digest: digest(b"test"),
            }],
        }
    }

    // Only the synthetic, locally authored MCP process is ever launched.
    #[cfg(unix)]
    pub(in super::super) fn install_fixture(script: &[u8]) -> (PathBuf, PathBuf) {
        let root = test_directory().join("computer-use");
        let archive = pack(tar::EntryType::Regular, 1, script);
        let mut release = fixture(&archive);
        release.files[0].digest = digest(script);
        release.install(&root, &archive, || true).unwrap();
        let executable = release.verify(&root).unwrap();
        (root, executable)
    }

    #[test]
    fn linux_requires_the_symbol_versions_in_both_pinned_binaries() {
        for version in ["", "2", "2.3", "2.29", "unknown", "2.x"] {
            assert!(!supported_glibc(version));
        }
        for version in ["2.30", "2.31.1", "2.40", "3.0"] {
            assert!(supported_glibc(version));
        }
    }

    #[test]
    fn only_the_pinned_release_redirect_is_trusted() {
        let path = "/github-production-release-asset/925270205/file";
        for (host, valid) in [
            ("https://release-assets.githubusercontent.com", true),
            ("http://release-assets.githubusercontent.com", false),
            (
                "https://release-assets.githubusercontent.com.example.org",
                false,
            ),
            ("https://other@release-assets.githubusercontent.com", false),
            ("https://release-assets.githubusercontent.com:8443", false),
            ("https://release-assets.githubusercontent.com/other", false),
        ] {
            assert_eq!(
                asset_redirect(&format!("{host}{path}").parse().unwrap()),
                valid
            );
        }
        let mut targets = BTreeSet::new();
        for release in &CATALOG.releases {
            assert!(targets.insert((&release.platform, &release.arch)));
            assert!(matches!(release.arch.as_str(), "x86_64" | "aarch64"));
            assert!(release.asset.contains(version()) && !release.asset.contains('/'));
            assert!((1_000_000..32_000_000).contains(&release.bytes));
            assert_eq!(hex::decode(&release.digest).unwrap().len(), 32);
            assert!(release.files.iter().any(|f| f.name() == "LICENSE"));
            assert!(
                release
                    .files
                    .iter()
                    .any(|f| f.name() == "THIRD_PARTY_NOTICES.md")
            );
        }
        assert_eq!(targets.len(), 6);
    }

    #[test]
    fn verified_install_is_private_immutable_and_repairable_without_overwrites() {
        let root = test_directory().join("computer-use");
        let data = archive(tar::EntryType::Regular, 1);
        let release = fixture(&data);
        assert_eq!(
            release.install(&root, &data, || false),
            Err(Problem::Cancelled)
        );
        assert!(!root.exists());
        let mut changed = data.clone();
        changed[0] ^= 1;
        assert_eq!(
            release.install(&root, &changed, || true),
            Err(Problem::Checksum)
        );
        assert_eq!(
            release.install(&root, &data[1..], || true),
            Err(Problem::Checksum)
        );
        assert!(!root.exists());
        release.install(&root, &data, || true).unwrap();
        let executable = release.verify(&root).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                executable.metadata().unwrap().permissions().mode() & 0o777,
                0o700
            );
        }
        OpenOptions::new()
            .write(true)
            .open(&executable)
            .unwrap()
            .write_all(b"X")
            .unwrap();
        assert_eq!(release.verify(&root), Err(Problem::Changed));
        release.install(&root, &data, || true).unwrap();
        assert_ne!(release.verify(&root).unwrap(), executable);
        assert_eq!(fs::read(executable).unwrap(), b"Xest");
    }

    #[test]
    fn a_changed_marker_or_an_extra_library_invalidates_the_private_copy() {
        let root = test_directory().join("computer-use");
        let data = archive(tar::EntryType::Regular, 1);
        let release = fixture(&data);
        release.install(&root, &data, || true).unwrap();
        let folder = release.installed(&root).unwrap();
        write_new(&folder.join("extra.dll"), b"fixture", false).unwrap();
        assert_eq!(release.verify(&root), Err(Problem::Changed));
        release.install(&root, &data, || true).unwrap();
        let folder = release.installed(&root).unwrap();
        OpenOptions::new()
            .append(true)
            .open(folder.join("complete"))
            .unwrap()
            .write_all(b"X")
            .unwrap();
        assert_eq!(release.verify(&root), Err(Problem::Changed));
    }

    #[test]
    fn links_duplicates_and_changed_members_never_land_on_disk() {
        let root = test_directory().join("computer-use");
        for (kind, copies) in [
            (tar::EntryType::Symlink, 1),
            (tar::EntryType::Link, 1),
            (tar::EntryType::Regular, 2),
        ] {
            let bytes = archive(kind, copies);
            assert_eq!(
                fixture(&bytes).install(&root, &bytes, || true),
                Err(Problem::Archive)
            );
        }
        let bytes = archive(tar::EntryType::Regular, 1);
        let mut release = fixture(&bytes);
        release.files[0].digest = digest(b"other");
        assert_eq!(
            release.install(&root, &bytes, || true),
            Err(Problem::Checksum)
        );
        assert!(!root.exists());
    }

    #[cfg(unix)]
    #[test]
    fn never_install_through_a_link() {
        let dir = test_directory();
        let root = dir.join("link");
        std::os::unix::fs::symlink(&dir, &root).unwrap();
        let bytes = archive(tar::EntryType::Regular, 1);
        assert_eq!(
            fixture(&bytes).install(&root, &bytes, || true),
            Err(Problem::Storage)
        );
    }

    #[test]
    #[ignore = "requires all pinned release archives in INF_COMPUTER_USE_TEST_RELEASES"]
    fn verify_release_archives_offline_without_launching_them() {
        let cache = PathBuf::from(std::env::var_os("INF_COMPUTER_USE_TEST_RELEASES").unwrap());
        let root = test_directory().join("computer-use");
        for release in &CATALOG.releases {
            let mut data = fs::read(cache.join(&release.asset)).unwrap();
            release
                .install(&root, &data, || true)
                .unwrap_or_else(|e| panic!("{} {e:?}", release.asset));
            let exe = release.verify(&root).unwrap();
            assert!(exe.starts_with(&root));
            data[0] ^= 1;
            assert_eq!(
                release.install(&root, &data, || true),
                Err(Problem::Checksum)
            );
            OpenOptions::new()
                .append(true)
                .open(&exe)
                .unwrap()
                .write_all(&[0])
                .unwrap();
            assert_eq!(release.verify(&root), Err(Problem::Changed));
            println!("Verified and rejected tampering for {}", release.asset);
        }
    }

    #[tokio::test]
    #[ignore = "contacts only the pinned public GitHub release, never launches the executable"]
    async fn download_a_release_with_the_production_client() {
        let release = current().unwrap();
        let mut progress = Vec::new();
        let data = release.download(|n| progress.push(n)).await.unwrap();
        assert_eq!(progress.last(), Some(&100));
        assert!(progress.windows(2).all(|p| p[0] < p[1]));
        let root = test_directory().join("computer-use");
        release.install(&root, &data, || true).unwrap();
        assert!(release.verify(&root).is_ok());
    }
}
