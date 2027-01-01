//! Owner-initiated installation from a trusted server manifest. The WebView
//! selects a release already pinned by the host. It cannot provide a URL,
//! archive member, destination, command line, or script to execute.
use super::{Binding, Core, id, private_directory, program_hash, target, verify};
use crate::{Error, Result, resources::name};
use reqwest::{Url, blocking::Client, redirect::Policy};
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

mod archive;
#[cfg(test)]
mod tests;

#[derive(Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Install {
    version: String,
    #[serde(default, rename = "redirectHosts")]
    redirect_hosts: BTreeSet<String>,
    targets: BTreeMap<String, Artifact>,
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Artifact {
    url: String,
    format: Format,
    bytes: u64,
    sha256: String,
    prefix: Option<String>,
    executable: String,
    files: BTreeMap<String, String>,
}

#[derive(Deserialize, PartialEq, Eq)]
enum Format {
    #[serde(rename = "tar.gz")]
    TarGz,
    #[serde(rename = "zip")]
    Zip,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Request {
    plugin: String,
    binary: String,
    sha256: String,
    expected_revision: i64,
}

fn stale() -> Error {
    Error::new(
        "revision_conflict",
        "The program or plugin changed. Reload its settings.",
    )
}

fn invalid() -> Error {
    Error::new(
        "binary_package",
        "The package did not match the approved release",
    )
}

fn unavailable() -> Error {
    Error::new("binary_download", "Could not download the verified package")
}

pub(super) fn check_revision(db: &Connection, plugin: &str, request: &Value) -> Result<()> {
    if let Some(value) = request.get("expectedRevision")
        && value.as_i64() != Some(Core::binding_revision(db, plugin)?)
    {
        return Err(stale());
    }
    Ok(())
}

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn hash(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}

// Match portable names on case-insensitive filesystems too. In particular,
// drive prefixes, reserved devices, ADS, separators and trailing dots are unsafe.
fn component(s: &str) -> bool {
    let stem = s.split('.').next().unwrap_or("").to_ascii_uppercase();
    name(s)
        && !s.ends_with('.')
        && !matches!(stem.as_str(), "CON" | "NUL" | "AUX" | "PRN")
        && !matches!(
            stem.as_bytes(),
            [b'C', b'O', b'M', b'0'..=b'9'] | [b'L', b'P', b'T', b'0'..=b'9']
        )
}

fn host(url: &Url) -> Option<&str> {
    (url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && url.fragment().is_none())
    .then(|| url.domain())
    .flatten()
    .filter(|h| {
        h.len() <= 253
            && h.contains('.')
            && !h.ends_with(".localhost")
            && !h.ends_with(".local")
            && h.split('.').all(|label| {
                !label.is_empty()
                    && label.len() <= 63
                    && !label.starts_with('-')
                    && !label.ends_with('-')
                    && label
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || c == b'-')
            })
    })
}

impl Install {
    pub(crate) fn valid(&self) -> bool {
        self.version.len() <= 64
            && semver::Version::parse(&self.version).is_ok()
            && self.redirect_hosts.len() <= 4
            && self.redirect_hosts.iter().all(|h| {
                Url::parse(&format!("https://{h}")).is_ok_and(|url| host(&url) == Some(h.as_str()))
            })
            && (1..=16).contains(&self.targets.len())
            && self
                .targets
                .iter()
                .all(|(key, pkg)| name(key) && pkg.valid())
    }

    pub(super) fn describe(
        &self,
        row: &mut Value,
        core: &Core,
        plugin: &str,
        binary: &str,
        binding: Option<&Binding>,
        inspect: bool,
    ) {
        let platform = target();
        let mut info = json!({"target": platform, "version": self.version, "supported": false});
        if let Some(pkg) = self.targets.get(&platform) {
            let path = pkg.root(core, plugin, binary).join(&pkg.executable);
            let managed = binding.is_some_and(|b| b.path == path);
            info = json!({
                "target":platform, "version":self.version, "supported":true,
                "bytes":pkg.bytes, "sha256":pkg.sha256, "managed":managed,
                "host": Url::parse(&pkg.url).ok().and_then(|u| u.domain().map(str::to_owned)),
                "cached": path.is_file()
            });
        }
        if inspect
            && let Some(binding) = binding
            && (verify(&binding.path, &binding.sha256).is_err()
                || self
                    .verify_companions(core, plugin, binary, binding)
                    .is_err())
        {
            row["configured"] = json!(false);
            if info["managed"] == true {
                info["cached"] = json!(false);
            }
        }
        row["install"] = info;
    }

    // A companion executable (e.g. a UI Automation helper) is just as
    // sensitive as the entry point. Revalidate it before launching the CLI.
    pub(super) fn verify_companions(
        &self,
        core: &Core,
        plugin: &str,
        binary: &str,
        binding: &Binding,
    ) -> Result<()> {
        if let Some(pkg) = self.targets.get(&target()) {
            let root = pkg.root(core, plugin, binary);
            if binding.path == root.join(&pkg.executable) {
                if binding.sha256 != pkg.files[&pkg.executable] {
                    return Err(invalid());
                }
                pkg.verify_files(&root, true)?;
            }
        }
        Ok(())
    }
}

impl Artifact {
    fn valid(&self) -> bool {
        let mut normalized = BTreeSet::new();
        self.url.len() <= 2048
            && Url::parse(&self.url).is_ok_and(|url| host(&url).is_some() && url.query().is_none())
            && (1..=128 * 1024 * 1024).contains(&self.bytes)
            && hash(&self.sha256)
            && self.prefix.as_deref().is_none_or(component)
            && self.files.len() <= 128
            && self.files.contains_key(&self.executable)
            && self.files.iter().all(|(path, sha)| {
                hash(sha)
                    && path.len() <= 240
                    && path.split('/').all(component)
                    && normalized.insert(path.to_ascii_lowercase())
            })
    }

    fn root(&self, core: &Core, plugin: &str, binary: &str) -> PathBuf {
        core.0
            .resources
            .profile
            .join("native-packages")
            .join(plugin)
            .join(binary)
            .join(&self.sha256)
    }

    fn download(&self, spec: &Install) -> Result<Vec<u8>> {
        let url = Url::parse(&self.url).map_err(|_| invalid())?;
        // Only a host-pinned release and its declared mirrors may receive
        // a request. Keep the system's HTTPS transport and proxy settings.
        let mut allowed = spec.redirect_hosts.clone();
        allowed.insert(host(&url).ok_or_else(invalid)?.to_owned());
        let client = Client::builder()
            .https_only(true)
            .redirect(Policy::custom(move |attempt| {
                if attempt.previous().len() < 5
                    && host(attempt.url()).is_some_and(|h| allowed.contains(h))
                {
                    attempt.follow()
                } else {
                    attempt.stop()
                }
            }))
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(180))
            .build()
            .map_err(|_| unavailable())?;
        let response = client.get(url).send().map_err(|_| unavailable())?;
        if response.status() != reqwest::StatusCode::OK {
            return Err(unavailable());
        }
        if response.content_length().is_some_and(|n| n != self.bytes) {
            return Err(invalid());
        }
        let mut bytes = Vec::new();
        response
            .take(self.bytes + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| unavailable())?;
        Ok(bytes)
    }

    fn verify_files(&self, root: &Path, skip_primary: bool) -> Result<()> {
        let mut remaining = 256 * 1024 * 1024_u64;
        for (name, sha) in &self.files {
            if skip_primary && name == &self.executable {
                continue;
            }
            let path = root.join(name);
            if path.canonicalize()? != path || !path.symlink_metadata()?.is_file() {
                return Err(invalid());
            }
            let file = File::open(path)?;
            let mut hasher = Sha256::new();
            let bytes = std::io::copy(&mut file.take(remaining + 1), &mut hasher)?;
            if bytes > remaining || format!("{:x}", hasher.finalize()) != *sha {
                return Err(invalid());
            }
            remaining -= bytes;
        }
        Ok(())
    }

    fn install(&self, root: &Path, spec: &Install) -> Result<PathBuf> {
        let parent = root.parent().ok_or_else(invalid)?;
        for dir in parent
            .ancestors()
            .take(3)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
        {
            private_directory(dir)?;
            if dir.canonicalize()? != dir {
                return Err(invalid());
            }
            #[cfg(unix)]
            super::trusted_ancestors(dir)?;
        }
        let lock = parent.join("install.lock");
        if lock.is_symlink() {
            return Err(invalid());
        }
        let guard = File::options()
            .write(true)
            .create(true)
            .truncate(false)
            .open(lock)?;
        guard
            .try_lock()
            .map_err(|_| Error::new("binary_busy", "Installation already in progress"))?;
        let path = root.join(&self.executable);
        if root.exists()
            && self.verify_files(root, false).is_ok()
            && program_hash(&path).is_ok_and(|sha| sha == self.files[&self.executable])
        {
            return Ok(path);
        }
        let files = archive::verified(self, &self.download(spec)?)?;
        let stage = parent.join(id());
        fs::create_dir(&stage)?;
        for (name, file) in files {
            let output = stage.join(name);
            private_directory(output.parent().ok_or_else(invalid)?)?;
            let mut options = File::options();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(if file.executable { 0o700 } else { 0o600 });
            }
            let mut out = options.open(output)?;
            out.write_all(&file.bytes)?;
            out.sync_all()?;
        }
        self.verify_files(&stage, false)?;
        if root.symlink_metadata().is_ok() {
            // Preserve a damaged cache for inspection. Never follow it.
            fs::rename(root, parent.join(format!("unverified-{}", id())))?;
        }
        fs::rename(stage, root)?;
        Ok(path)
    }
}

impl Core {
    pub(crate) fn install_binary(&self, params: Value) -> Result<Value> {
        let request: Request = serde_json::from_value(params)?;
        let (id, name) = (&request.plugin, &request.binary);
        let plugin = self.0.plugins.get(id).ok_or_else(super::denied)?;
        let tool = plugin
            .bindable_tools()
            .find_map(|(key, tool)| (key == name).then_some(tool))
            .ok_or_else(super::denied)?;
        let spec = tool.install.as_ref().ok_or_else(super::denied)?;
        let pkg = spec
            .targets
            .get(&target())
            .ok_or_else(|| Error::new("unsupported_target", "No package for this platform"))?;
        if !component(name) || !component(id) || request.sha256 != pkg.sha256 {
            return Err(stale());
        }
        let session = plugin.session_id();
        let check = |db: &Connection| -> Result<()> {
            self.require_enabled(db, id)?;
            if !self
                .0
                .plugins
                .get(id)
                .is_some_and(|p| Arc::ptr_eq(&p, &plugin))
                || plugin.session_id() != session
                || Self::binding_revision(db, id)? != request.expected_revision
            {
                return Err(stale());
            }
            Ok(())
        };
        check(&*self.0.db.read()?)?;
        // Network and filesystem work never holds SQLite or a plugin worker.
        let path = pkg.install(&pkg.root(self, id, name), spec)?;
        let binding = Binding::prepare(plugin.version(), path, tool)?;
        if binding.sha256 != pkg.files[&pkg.executable] {
            return Err(invalid());
        }
        let revision = self.0.db.write(|db| {
            check(db)?;
            let revision = binding.store(db, id, name)?;
            plugin.revoke_session();
            Ok(revision)
        })?;
        self.0.resources.idle.discard_plugin(id);
        Ok(
            json!({"path":binding.path, "configured":true, "sha256":binding.sha256, "bindingRevision":revision}),
        )
    }
}
