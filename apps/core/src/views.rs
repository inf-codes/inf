//! UI distribution for desktop and headless nodes. An enrolled client may
//! select a release by id and version. Only the host chooses files and keys.
use crate::{Core, Error, Result, database::emit, entities::field, plugins};
use base64::{Engine, engine::general_purpose::STANDARD};
use ring::signature::{ECDSA_P256_SHA256_FIXED, UnparsedPublicKey};
use rusqlite::{Connection, OptionalExtension, params};
use semver::Version;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, OpenOptions},
    io::Read,
    path::{Path, PathBuf},
};

const MAX_RELEASE: usize = 1024 * 1024;
// Includes two separately JSON-escaped strings. Only the UI payload
// (still limited to 1 MiB) can leave the host.
const MAX_ARCHIVE: usize = 5 * MAX_RELEASE;
const MAX_FILES: usize = 32;
const POLICY: &str = include_str!(concat!(env!("OUT_DIR"), "/bundled-views.json"));
const PUBLISHER: &str = include_str!(concat!(env!("OUT_DIR"), "/publisher.pub"));

#[derive(Clone, Deserialize, serde::Serialize)]
struct Bundled {
    required: bool,
    default_enabled: bool,
    unified: bool,
    version: String,
    permissions: Vec<String>,
}

pub(crate) struct Views {
    official: BTreeMap<String, Release>,
    folders: Vec<PathBuf>,
    bundled: BTreeMap<String, Bundled>,
    retired: BTreeSet<String>,
    publisher: Vec<u8>,
    profile: PathBuf,
    bases: BTreeMap<String, Value>,
    reserved: BTreeSet<String>,
    #[cfg(all(debug_assertions, feature = "plugin-reload"))]
    startup: BTreeMap<String, Value>,
    distribution: std::sync::Mutex<distribution::Watch>,
}

#[derive(Clone)]
struct Release {
    isolated: bool,
    version: Version,
    manifest: Value,
    envelope: String,
    server: Option<Value>,
    archive: Option<String>,
}

impl Release {
    fn digest(&self) -> String {
        format!("{:x}", Sha256::digest(self.envelope.as_bytes()))
    }

    fn stored(&self) -> &str {
        self.archive.as_deref().unwrap_or(&self.envelope)
    }

    fn supports(&self, client: Option<&Version>) -> bool {
        self.manifest["requires"]["uiApi"] == "^1.0.0"
            && self.manifest.get("minAppVersion").is_none_or(|value| {
                value
                    .as_str()
                    .and_then(|s| Version::parse(s).ok())
                    .is_some_and(|min| client.is_some_and(|v| v >= &min))
            })
    }

    fn check_client(&self, params: &Value) -> Result<()> {
        if self.server.is_some() != (params["unified"] == true) {
            return Err(invalid());
        }
        Ok(())
    }
}

struct Selection {
    enabled: bool,
    active: Option<Release>,
    previous: Option<Release>,
}

fn invalid() -> Error {
    Error::new("view_invalid", "Unknown, stale or incompatible UI release")
}

pub(crate) fn revision(db: &Connection) -> Result<i64> {
    Ok(db.query_row(
        "SELECT coalesce(max(seq),0) FROM events WHERE kind='view.changed'",
        [],
        |row| row.get(0),
    )?)
}

fn publisher_point() -> Vec<u8> {
    // WebCrypto imports the publisher's DER SubjectPublicKeyInfo. ring
    // consumes the uncompressed SEC1 point after the P-256 algorithm header.
    const HEADER: &[u8] = &[
        0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08,
        0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
    ];
    STANDARD
        .decode(PUBLISHER.trim())
        .ok()
        .and_then(|key| key.strip_prefix(HEADER).map(Vec::from))
        .filter(|key| key.len() == 65 && key[0] == 4)
        .unwrap_or_default()
}

impl Views {
    pub fn new(profile: &Path, plugins: &Path) -> Result<Self> {
        let local = std::env::var_os("INF_VIEW_CATALOG")
            .map(PathBuf::from)
            .unwrap_or_else(|| profile.join("catalog"));
        let mut folders = vec![plugins.with_file_name("catalog")];
        if local != folders[0] {
            folders.push(local);
        }
        let (bundled, retired) = serde_json::from_str(POLICY)?;
        Ok(Self {
            official: BTreeMap::new(),
            folders,
            bundled,
            retired,
            publisher: publisher_point(),
            profile: profile.to_owned(),
            bases: BTreeMap::new(),
            reserved: BTreeSet::new(),
            #[cfg(all(debug_assertions, feature = "plugin-reload"))]
            startup: BTreeMap::new(),
            distribution: Default::default(),
        })
    }

    // Load unified server code only after checking the active release. An
    // upgraded plugin database may be newer than the bundled migrations.
    pub(crate) fn register_server(&mut self, id: &str, data: Value) -> Result<bool> {
        self.reserved.insert(id.into());
        // Pin the original grants even if a concurrent build rewrites plugins.json.
        #[cfg(all(debug_assertions, feature = "plugin-reload"))]
        self.startup
            .entry(id.into())
            .or_insert_with(|| json!({"manifest": data["manifest"]}));
        let Some(base) = self.bundled.get_mut(id).filter(|base| base.unified) else {
            return Ok(false);
        };
        base.version = field(&data["manifest"], "version")?.to_owned();
        base.required |= data["manifest"]["optional"] != true
            && data["manifest"]["provider"]["optional"] != true;
        self.bases.insert(id.into(), data);
        Ok(true)
    }

    pub(crate) fn finish_registration(&mut self) {
        self.bundled
            .retain(|id, base| !base.unified || self.bases.contains_key(id));
    }

    fn verify(&self, file: String) -> Option<Release> {
        self.decode(file, false)
    }

    // Only the signed official index can authorize a new first-party server.
    fn decode(&self, file: String, official: bool) -> Option<Release> {
        if file.len() > MAX_ARCHIVE {
            return None;
        }
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Archive {
            view: String,
            server: String,
        }
        let (envelope, server, archive) = match serde_json::from_str::<Archive>(&file) {
            Ok(package) => (package.view, Some(package.server), Some(file)),
            Err(_) => (file, None, None),
        };
        if envelope.len() > MAX_RELEASE {
            return None;
        }
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Envelope {
            payload: String,
            signature: String,
        }
        let signed: Envelope = serde_json::from_str(&envelope).ok()?;
        let signature = STANDARD.decode(signed.signature).ok()?;
        UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, &self.publisher)
            .verify(signed.payload.as_bytes(), &signature)
            .ok()?;
        let mut payload: Value = serde_json::from_str(&signed.payload).ok()?;
        let manifest = payload.get_mut("manifest")?.take();
        let id = manifest["id"].as_str()?;
        let version = Version::parse(manifest["version"].as_str()?).ok()?;
        if !crate::plugins::valid_name(id)
            || !id.contains('.')
            || !version.pre.is_empty()
            || !version.build.is_empty()
            || version.major.max(version.minor).max(version.patch) > 99_999_999
            || payload["js"].as_str()?.is_empty()
            || !payload["css"].is_string()
            || (!official && manifest["requires"]["uiApi"] != "^1.0.0")
            || !manifest["requires"]["uiApi"].is_string()
            || manifest.get("minAppVersion").is_some_and(|v| {
                v.as_str()
                    .and_then(|s| Version::parse(s).ok())
                    .is_none_or(|min| !min.pre.is_empty() || !min.build.is_empty())
            })
            || !manifest["requires"]["slots"]
                .as_array()?
                .iter()
                .all(Value::is_string)
            || !manifest["permissions"]
                .as_array()?
                .iter()
                .all(Value::is_string)
            || manifest.to_string().len() > 32 * 1024
        {
            return None;
        }
        if self.retired.contains(id)
            || self.reserved.contains(id) && !self.bases.contains_key(id)
            || self
                .bundled
                .get(id)
                .is_some_and(|b| b.unified != server.is_some())
        {
            return None;
        }
        let server = if let Some(raw) = server {
            if manifest["unified"] != true
                || payload["serverDigest"] != format!("{:x}", Sha256::digest(raw.as_bytes()))
            {
                return None;
            }
            let package: Value = serde_json::from_str(&raw).ok()?;
            let server = &package["manifest"];
            if server["id"] != id
                || server["version"] != manifest["version"]
                || server["permissions"] != manifest["serverPermissions"]
                || self.bundled.get(id).is_some_and(|base| {
                    manifest["permissions"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|p| !base.permissions.iter().any(|allowed| p == allowed))
                })
            {
                return None;
            }
            if !official {
                plugins::check_unified(&package, self.bases.get(id)).ok()?;
            }
            Some(package)
        } else {
            if manifest.get("unified").is_some()
                || manifest.get("serverPermissions").is_some()
                || payload.get("serverDigest").is_some()
            {
                return None;
            }
            None
        };
        Some(Release {
            isolated: false,
            envelope,
            manifest,
            version,
            server,
            archive,
        })
    }

    fn read_file(&self, path: &Path) -> Option<Release> {
        let mut options = OpenOptions::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        }
        let file = options.read(true).open(path).ok()?;
        let metadata = file.metadata().ok()?;
        if !metadata.is_file() || metadata.len() > MAX_ARCHIVE as u64 {
            return None;
        }
        let mut text = String::new();
        file.take(MAX_ARCHIVE as u64 + 1)
            .read_to_string(&mut text)
            .ok()?;
        self.verify(text)
    }

    fn catalog_files(&self) -> impl Iterator<Item = fs::DirEntry> {
        self.folders
            .iter()
            .filter(|folder| !folder.is_symlink() && folder.is_dir())
            .filter_map(|folder| fs::read_dir(folder).ok())
            .flat_map(|entries| {
                entries
                    .flatten()
                    .filter(|entry| {
                        entry.path().extension().is_some_and(|ext| ext == "json")
                            && entry.file_type().is_ok_and(|kind| kind.is_file())
                    })
                    .take(MAX_FILES)
            })
    }

    // Scan outside the SQLite lock. A malformed artifact cannot disable the
    // bundled policy or prevent use of an already installed release.
    fn catalog(&self, exact: Option<(&str, &str)>) -> BTreeMap<String, Release> {
        let mut catalog: BTreeMap<String, Release> = self
            .official
            .iter()
            .filter(|(id, r)| {
                exact.is_none_or(|(wanted, v)| *id == wanted && r.manifest["version"] == v)
            })
            .map(|(id, r)| (id.clone(), r.clone()))
            .collect();
        for entry in self.catalog_files() {
            let Some(release) = self.read_file(&entry.path()) else {
                continue;
            };
            let id = release.manifest["id"].as_str().unwrap();
            if let Some((wanted, version)) = exact
                && (id != wanted || release.manifest["version"] != version)
            {
                continue;
            }
            if self.bundled.get(id).is_some_and(|base| {
                Version::parse(&base.version).is_ok_and(|version| release.version < version)
            }) {
                continue;
            }
            if catalog
                .get(id)
                .is_none_or(|old| old.version < release.version)
            {
                catalog.insert(id.to_owned(), release);
            }
        }
        catalog
    }

    fn selection(&self, db: &Connection, id: &str) -> Result<Selection> {
        let bundled = self.bundled.get(id);
        let (mut enabled, active, previous) = db
            .query_row(
                "SELECT enabled,active,previous FROM view_packages WHERE id=?",
                [id],
                |row| {
                    Ok((
                        row.get::<_, bool>(0)?,
                        row.get::<_, Option<String>>(1)?,
                        row.get::<_, Option<String>>(2)?,
                    ))
                },
            )
            .optional()?
            .unwrap_or((bundled.is_some_and(|base| base.default_enabled), None, None));
        // Revalidate disk contents on every read, including the id binding.
        let restore = |data: String| {
            self.restore(data).filter(|r| {
                r.manifest["id"] == id
                    && bundled.is_none_or(|base| {
                        Version::parse(&base.version).is_ok_and(|version| r.version > version)
                    })
            })
        };
        let active = active.and_then(restore);
        if self.bases.contains_key(id)
            || active
                .as_ref()
                .is_some_and(|release| release.server.is_some())
        {
            enabled = Core::enabled(db, id)?;
        }
        let previous = previous.and_then(restore).filter(|r| {
            active.as_ref().is_some_and(|current| {
                r.version < current.version
                    && r.server.is_some() == current.server.is_some()
                    && r.isolated == current.isolated
            })
        });
        Ok(Selection {
            enabled: bundled.is_some_and(|entry| entry.required)
                || (enabled && (active.is_some() || bundled.is_some())),
            active,
            previous,
        })
    }

    fn rollback_allowed(&self, id: &str, state: &Selection) -> bool {
        let Some(server) = state.active.as_ref().and_then(|r| r.server.as_ref()) else {
            return true;
        };
        let previous = state
            .previous
            .as_ref()
            .and_then(|r| r.server.as_ref())
            .or_else(|| self.bases.get(id));
        previous.is_none_or(|old| old["manifest"]["migrations"] == server["manifest"]["migrations"])
    }

    fn list(
        &self,
        db: &Connection,
        catalog: &BTreeMap<String, Release>,
        client: Option<&Version>,
    ) -> Result<Value> {
        let mut ids = self
            .bundled
            .keys()
            .chain(&self.retired)
            .chain(catalog.keys())
            .cloned()
            .collect::<BTreeSet<_>>();
        let mut query = db.prepare("SELECT id FROM view_packages WHERE active IS NOT NULL")?;
        for id in query.query_map([], |row| row.get::<_, String>(0))? {
            ids.insert(id?);
        }
        let mut views = Vec::new();
        for id in ids {
            // Older clients keep their local copy when a view is simply
            // absent. An explicit disabled row retires it without an app update.
            if self.retired.contains(&id) {
                views.push(json!({"id":id,"enabled":false,"required":false,"bundled":false}));
                continue;
            }
            if market_owns(db, &id)? || pending(db, &id)? {
                continue;
            }
            let state = self.selection(db, &id)?;
            let base = self.bundled.get(&id);
            let latest = catalog
                .get(&id)
                .filter(|candidate| {
                    state.active.as_ref().is_none_or(|a| {
                        !a.isolated && a.server.is_some() == candidate.server.is_some()
                    })
                })
                .into_iter()
                .chain(state.active.as_ref())
                .max_by_key(|r| &r.version);
            if latest.is_none() && base.is_none() {
                continue;
            }
            let mut item = json!({
                "id": id, "bundled": base.is_some(), "enabled": state.enabled,
                "required": base.is_some_and(|v| v.required)
            });
            let official = self.official.get(&id);
            if official.is_some() {
                item["official"] = json!(true);
            }
            // A local signed copy of the bundled version is also an automatic
            // download. A newer offer must not block a compatible running UI.
            let bundled = catalog
                .get(&id)
                .filter(|r| base.is_some_and(|b| r.manifest["version"] == b.version));
            if let Some(release) = official.or(bundled)
                && state.active.is_none()
                && !release.supports(client)
            {
                let m = &release.manifest;
                // Do not advertise executable code to legacy clients. A UI-only
                // local copy can remain in use. A unified UI must match its worker.
                item["blocked"] = official::requirement(
                    m,
                    json!({"id":id,"version":m["version"],
                    "target":"client","current":client.map(ToString::to_string),
                    "minimum":m["minAppVersion"],"kind":if release.server.is_some() {"Interface + Server"} else {"Interface"}}),
                );
                item["bundled"] = json!(false);
                if release.server.is_some() {
                    item["enabled"] = json!(false);
                    item["unified"] = json!(true);
                }
                views.push(item);
                continue;
            }
            if let Some(base) = base {
                item["bundledVersion"] = json!(base.version);
                item["bundledPermissions"] = json!(base.permissions);
            }
            if let Some(base) = self.bases.get(&id) {
                item["unified"] = json!(true);
                item["bundledServerPermissions"] = base["manifest"]["permissions"].clone();
                item["serverPermissions"] = base["manifest"]["permissions"].clone();
            }
            if let Some(release) = latest.filter(|r| !r.isolated) {
                if release.server.is_some() {
                    item["unified"] = json!(true);
                    item["serverPermissions"] = release.manifest["serverPermissions"].clone();
                }
                for key in [
                    "name",
                    "description",
                    "author",
                    "category",
                    "icon",
                    "usage",
                    "readme",
                    "keywords",
                    "screenshots",
                    "requires",
                    "permissions",
                    "version",
                ] {
                    if let Some(value) = release.manifest.get(key) {
                        item[key] = value.clone();
                    }
                }
                item["digest"] = json!(release.digest());
            }
            if let Some(active) = &state.active {
                if active.isolated {
                    // Legacy clients must not attempt a signed script install.
                    item["isolated"] = active.manifest.clone();
                    item["digest"] = json!(active.digest());
                    item["unified"] = json!(active.server.is_some());
                } else {
                    item["installed"] = active.manifest["version"].clone();
                }
                if self.rollback_allowed(&id, &state) {
                    item["rollback"] = match &state.previous {
                        Some(old) => {
                            json!({"version": old.manifest["version"],"permissions": old.manifest["permissions"]})
                        }
                        None => {
                            json!({"version":null,"permissions":base.map(|v| &v.permissions).cloned().unwrap_or_default()})
                        }
                    };
                    if active.server.is_some() {
                        item["rollback"]["serverPermissions"] = state
                            .previous
                            .as_ref()
                            .map(|r| r.manifest["serverPermissions"].clone())
                            .or_else(|| item.get("bundledServerPermissions").cloned())
                            .unwrap_or_else(|| json!([]));
                    }
                }
            }
            views.push(item);
        }
        let reply = json!({"views":views,"revision":revision(db)?});
        if reply.to_string().len() > 2 * 1024 * 1024 {
            return Err(invalid());
        }
        Ok(reply)
    }

    fn change(
        &self,
        db: &Connection,
        method: &str,
        params: &Value,
        candidate: Option<&Release>,
    ) -> Result<Value> {
        let id = field(params, "id")?;
        let base = self.bundled.get(id);
        let state = self.selection(db, id)?;
        if market_owns(db, id)? {
            return Err(invalid());
        }
        let result = if method == "views.enable" {
            if base.is_some_and(|v| v.required) {
                return Err(Error::new("plugin_required", "This plugin is required"));
            }
            if base.is_none() && state.active.is_none() {
                return Err(invalid());
            }
            let enabled = params["enabled"].as_bool().ok_or_else(invalid)?;
            let result = json!({"id":id,"enabled":enabled});
            if state.enabled == enabled {
                return Ok(result);
            }
            db.execute("INSERT INTO view_packages(id,enabled) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled",params![id,enabled])?;
            result
        } else {
            let version = params.get("version").ok_or_else(invalid)?;
            if method == "views.install" {
                let release = candidate.ok_or_else(invalid)?;
                release.check_client(params)?;
                if release.manifest["version"] != *version
                    || release.manifest["id"] != id
                    || release.server.is_some() && params.get("digest").is_none()
                    || state.active.as_ref().is_some_and(|r| {
                        r.server.is_some() != release.server.is_some()
                            || r.isolated != release.isolated
                    })
                    || params
                        .get("digest")
                        .is_some_and(|digest| *digest != release.digest())
                    || base.is_some_and(|v| v.version == *version)
                    || state
                        .active
                        .as_ref()
                        .is_some_and(|r| release.version <= r.version)
                {
                    return Err(invalid());
                }
                let enabled = state.enabled || (base.is_none() && state.active.is_none());
                db.execute(
                    "INSERT INTO view_packages(id,enabled,active) VALUES(?,?,?)
                     ON CONFLICT(id) DO UPDATE SET previous=active,active=excluded.active,enabled=excluded.enabled",
                    params![id, enabled, release.stored()],
                )?;
            } else {
                state
                    .active
                    .as_ref()
                    .ok_or_else(invalid)?
                    .check_client(params)?;
                if !self.rollback_allowed(id, &state)
                    || state
                        .previous
                        .as_ref()
                        .map_or(&Value::Null, |v| &v.manifest["version"])
                        != version
                {
                    return Err(invalid());
                }
                db.execute(
                    "UPDATE view_packages SET active=?,previous=NULL WHERE id=?",
                    params![state.previous.as_ref().map(Release::stored), id],
                )?;
            }
            json!({"id":id,"version":version})
        };
        emit(db, "view.changed", &result)?;
        Ok(result)
    }
}

impl Core {
    pub fn view_catalog(&self) -> Result<Vec<String>> {
        Ok(self
            .0
            .views
            .read()
            .unwrap()
            .catalog(None)
            .into_values()
            .filter(|r| r.server.is_none())
            .map(|r| r.envelope)
            .collect())
    }

    // Native desktop entry only. The caller must display the verified manifest
    // and receive local consent. Peers and RPC callers cannot supply archives.
    pub fn install_local_release(
        &self,
        archive: String,
        confirm: impl FnOnce(&Value) -> bool,
    ) -> Result<Value> {
        let views = self.0.views.read().unwrap();
        let release = views.verify(archive).ok_or_else(|| {
            Error::new(
                "view_invalid",
                "The plugin is incompatible or its signature does not match this app.",
            )
        })?;
        drop(views);
        self.confirm_release(release, confirm)
    }

    fn confirm_release(
        &self,
        release: Release,
        confirm: impl FnOnce(&Value) -> bool,
    ) -> Result<Value> {
        let views = self.0.views.read().unwrap();
        let id = field(&release.manifest, "id")?;
        if id.starts_with("inf.") || views.bundled.contains_key(id) || views.reserved.contains(id) {
            return Err(Error::new(
                "view_reserved",
                "Choose a community plugin with its own ID.",
            ));
        }
        let params = json!({"id":id, "version":release.version.to_string(),
            "digest":release.digest(), "unified":release.server.is_some()});
        if views
            .selection(&*self.0.db.read()?, id)?
            .active
            .is_some_and(|old| {
                old.isolated != release.isolated || old.server.is_some() != release.server.is_some()
            })
            || (release.isolated && views.catalog(None).contains_key(id))
        {
            return Err(Error::new(
                "view_reserved",
                "Choose a different ID. This ID belongs to another kind of plugin.",
            ));
        }
        drop(views);
        if !confirm(&release.manifest) {
            return Ok(Value::Null);
        }
        let _guard =
            self.0.market.changes.try_lock().map_err(|_| {
                Error::new("market_busy", "Another package operation is in progress")
            })?;
        let views = self.0.views.read().unwrap();
        let db = &self.0.db;
        if pending(&*db.read()?, id)? {
            return Err(recovery_required());
        }
        if views
            .selection(&*db.read()?, id)?
            .active
            .is_some_and(|old| old.version >= release.version)
        {
            return Err(Error::new(
                "view_version",
                "A matching or newer version is already installed. Increase the plugin version to update it.",
            ));
        }
        if release.server.is_some() {
            self.switch_unified(&views, "views.install", &params, Some(&release), false)
        } else {
            db.write(|db| views.change(db, "views.install", &params, Some(&release)))
        }
    }

    pub(crate) fn views(&self, method: &str, params: Value) -> Result<Value> {
        let views = self.0.views.read().unwrap();
        let db = &self.0.db;
        let client = params
            .get("clientVersion")
            .map(|v| {
                v.as_str()
                    .and_then(|s| Version::parse(s).ok())
                    .ok_or_else(invalid)
            })
            .transpose()?;
        if method == "views.list" {
            let catalog = views.catalog(None);
            return views.list(&*db.read()?, &catalog, client.as_ref());
        }
        let id = field(&params, "id")?;
        if views.retired.contains(id) {
            return Err(invalid());
        }
        if method == "views.call" {
            drop(views);
            return self.call_isolated(id, &params);
        }
        if method == "views.get" {
            let version = field(&params, "version")?;
            let active = {
                let db = db.read()?;
                if market_owns(&db, id)? || pending(&db, id)? {
                    return Err(invalid());
                }
                let selection = views.selection(&db, id)?;
                if let Some(active) = selection.active.as_ref().filter(|r| r.isolated) {
                    active.check_client(&params)?;
                    if !selection.enabled
                        || active.manifest["version"] != version
                        || params["isolated"] != active.digest()
                    {
                        return Err(invalid());
                    }
                    return Ok(json!({"isolated":active.envelope}));
                }
                if params.get("isolated").is_some() {
                    return Err(invalid());
                }
                selection.active
            };
            let exact = views
                .bundled
                .get(id)
                .filter(|base| base.version == version)
                .map(|_| (id, version));
            let release = active
                .filter(|r| r.manifest["version"] == version)
                .or_else(|| {
                    views
                        .catalog(exact)
                        .remove(id)
                        .filter(|r| r.manifest["version"] == version)
                })
                .ok_or_else(invalid)?;
            if !release.supports(client.as_ref()) {
                return Err(Error::new(
                    "client_update_required",
                    "Update Inf to use this plugin",
                ));
            }
            release.check_client(&params)?;
            return Ok(json!({"envelope":release.envelope}));
        }
        let _guard =
            self.0.market.changes.try_lock().map_err(|_| {
                Error::new("market_busy", "Another package operation is in progress")
            })?;
        if pending(&*db.read()?, id)? {
            return Err(recovery_required());
        }
        if method == "views.enable" && self.0.plugins.get(id).is_some_and(|p| p.unified) {
            return self.enable_plugin(&params);
        }
        let release = if method == "views.install" {
            views.catalog(None).remove(id)
        } else {
            None
        };
        if params["unified"] == true && method != "views.enable" {
            return self.switch_unified(&views, method, &params, release.as_ref(), false);
        }
        db.write(|db| views.change(db, method, &params, release.as_ref()))
    }
}

fn market_owns(db: &Connection, id: &str) -> Result<bool> {
    Ok(db.prepare_cached("SELECT 1 FROM market_packages WHERE id=? AND (active IS NOT NULL OR pending IS NOT NULL)")?.exists([id])?)
}

fn pending(db: &Connection, id: &str) -> Result<bool> {
    Ok(db
        .prepare_cached("SELECT 1 FROM view_packages WHERE id=? AND pending IS NOT NULL")?
        .exists([id])?)
}

fn recovery_required() -> Error {
    Error::new(
        "recovery_required",
        "Restart this node to recover the plugin update",
    )
}

mod distribution;
mod isolated;
pub(crate) mod official;
#[cfg(all(debug_assertions, feature = "plugin-reload"))]
mod reload;
mod unified;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::{Database, id, private_directory};
    use ring::{
        rand::SystemRandom,
        signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair},
    };

    fn signer() -> EcdsaKeyPair {
        let random = SystemRandom::new();
        let algorithm = &ECDSA_P256_SHA256_FIXED_SIGNING;
        let key = EcdsaKeyPair::generate_pkcs8(algorithm, &random).unwrap();
        EcdsaKeyPair::from_pkcs8(algorithm, key.as_ref(), &random).unwrap()
    }

    fn envelope(key: &EcdsaKeyPair, id: &str, version: &str) -> String {
        let payload = json!({
            "manifest":{"id":id,"version":version,"name":"Example","permissions":["rpc:demo/list"],
                "requires":{"uiApi":"^1.0.0","slots":[]},
                "required": true, "enabled": true, "installed": "forged"},
            "js":"example()", "css":""
        })
        .to_string();
        let signature = key.sign(&SystemRandom::new(), payload.as_bytes()).unwrap();
        json!({"payload":payload,"signature":STANDARD.encode(signature.as_ref())}).to_string()
    }

    #[test]
    fn local_release_requires_a_verified_community_plugin_and_native_consent() -> Result<()> {
        let profile = std::env::temp_dir().join(id());
        private_directory(&profile)?;
        let catalog = profile.join("plugins.json");
        fs::write(&catalog, "[]")?;
        let mut core = Core::open(&profile, std::env::current_exe()?, &catalog)?;
        let key = signer();
        let views = std::sync::Arc::get_mut(&mut core.0)
            .unwrap()
            .views
            .get_mut()
            .unwrap();
        views.publisher = key.public_key().as_ref().to_vec();
        views.folders.clear();

        let plugin = "example.local";
        let archive = envelope(&key, plugin, "1.0.0");
        let signed: Value = serde_json::from_str(&archive)?;
        let unsigned = signed["payload"].as_str().unwrap();
        let payload: Value = serde_json::from_str(unsigned)?;
        let before = revision(&*core.0.db.read()?)?;
        for (invalid, code) in [
            (unsigned.to_owned(), "view_invalid"),
            (archive.replace("example()", "tampered()"), "view_invalid"),
            (envelope(&signer(), plugin, "1.0.0"), "view_invalid"),
            (envelope(&key, "inf.local-test", "1.0.0"), "view_reserved"),
        ] {
            let err = core
                .install_local_release(invalid, |_| panic!("Unexpected confirmation"))
                .unwrap_err();
            assert_eq!(err.code, code);
        }

        let declined = core.install_local_release(archive.clone(), |manifest| {
            assert_eq!(manifest, &payload["manifest"]);
            false
        })?;
        assert_eq!(declined, Value::Null);
        let selection = || {
            core.0
                .views
                .read()
                .unwrap()
                .selection(&*core.0.db.read()?, plugin)
        };
        assert!(selection()?.active.is_none());
        assert_eq!(revision(&*core.0.db.read()?)?, before);

        let accepted = core.install_local_release(archive.clone(), |manifest| {
            assert_eq!(manifest, &payload["manifest"]);
            true
        })?;
        assert_eq!(accepted, json!({"id":plugin,"version":"1.0.0"}));
        let installed = revision(&*core.0.db.read()?)?;
        assert!(installed > before);
        let duplicate = core
            .install_local_release(envelope(&key, plugin, "1.0.0"), |_| true)
            .unwrap_err();
        assert_eq!(duplicate.code, "view_version");
        let current = selection()?;
        assert!(current.enabled && current.previous.is_none());
        assert_eq!(current.active.unwrap().envelope, archive);
        assert_eq!(revision(&*core.0.db.read()?)?, installed);
        Ok(())
    }

    #[test]
    fn signed_and_isolated_ownership_cannot_be_swapped_by_an_update() -> Result<()> {
        let profile = std::env::temp_dir().join(id());
        private_directory(&profile)?;
        let catalog = profile.join("plugins.json");
        fs::write(&catalog, "[]")?;
        let mut core = Core::open(&profile, std::env::current_exe()?, &catalog)?;
        let key = signer();
        let views = std::sync::Arc::get_mut(&mut core.0)
            .unwrap()
            .views
            .get_mut()
            .unwrap();
        views.publisher = key.public_key().as_ref().to_vec();
        views.folders.clear();

        let isolated = |id, version| {
            json!({"format":"inf.isolated.v1", "js":"example()", "css":"",
                "manifest":{"id":id,"version":version,"permissions":[],"entries":{"view":"ui.tsx"},
                    "requires":{"uiApi":"^1.0.0","slots":[]}}})
            .to_string()
        };
        let signed_id = "demo.signed";
        let folder_id = "demo.folder";
        core.install_local_release(envelope(&key, signed_id, "1.0.0"), |_| true)?;
        core.install_isolated_release(isolated(folder_id, "1.0.0"), |_| true)?;
        let before = revision(&*core.0.db.read()?)?;
        for error in [
            core.install_local_release(envelope(&key, folder_id, "2.0.0"), |_| panic!()),
            core.install_isolated_release(isolated(signed_id, "2.0.0"), |_| panic!()),
        ] {
            assert_eq!(error.unwrap_err().code, "view_reserved");
        }
        let db = core.0.db.read()?;
        assert_eq!(revision(&db)?, before);
        let active = core
            .0
            .views
            .read()
            .unwrap()
            .selection(&db, folder_id)?
            .active
            .unwrap();
        assert!(active.isolated);
        assert!(
            core.0
                .views
                .read()
                .unwrap()
                .restore(active.stored().replace("example()", "changed()"))
                .is_none()
        );
        Ok(())
    }

    #[test]
    fn upgrades_and_policy_changes_wake_connected_clients_once() -> Result<()> {
        let profile = std::env::temp_dir().join(id());
        let host = |version: &str| -> Result<Views> {
            let mut views = Views::new(&profile, &profile.join("plugins.json"))?;
            views.folders.clear();
            views.bundled.get_mut("inf.chat-view").unwrap().version = version.into();
            Ok(views)
        };
        let db = Database::open(&profile)?;
        let original = host("1.0.0")?;
        // Simulate an existing profile from before distribution tracking.
        db.write(|db| {
            original.change(
                db,
                "views.enable",
                &json!({"id":"inf.chat-assist","enabled":false}),
                None,
            )
        })?;
        let old = revision(&*db.read()?)?;
        original.refresh_distribution(&db)?;
        let initial = revision(&*db.read()?)?;
        assert_eq!(initial, old + 1);
        drop(db);

        let db = Database::open(&profile)?;
        host("1.0.0")?.refresh_distribution(&db)?;
        assert!(db.events(initial)?.is_empty());
        let updated = host("1.1.0")?;
        updated.refresh_distribution(&db)?;
        let changed = db.events(initial)?;
        assert_eq!(changed.len(), 1);
        assert_eq!(changed[0]["kind"], "view.changed");
        assert_eq!(
            changed[0]["seq"],
            updated.list(&*db.read()?, &BTreeMap::new(), None)?["revision"]
        );
        assert!(!updated.selection(&*db.read()?, "inf.chat-assist")?.enabled);
        let mut retired = host("1.1.0")?;
        retired.bundled.remove("inf.chat-assist");
        retired.retired.insert("inf.chat-assist".to_owned());
        retired.refresh_distribution(&db)?;
        assert_eq!(revision(&*db.read()?)?, initial + 2);
        Ok(())
    }

    #[test]
    fn only_a_verified_matching_ui_published_late_wakes_pollers() -> Result<()> {
        use std::time::{Duration, Instant};
        let profile = std::env::temp_dir().join(id());
        let db = Database::open(&profile)?;
        let folder = profile.join("catalog");
        let key = signer();
        let mut views = Views::new(&profile, &profile.join("plugins.json"))?;
        views.folders = vec![folder.clone()];
        views.publisher = key.public_key().as_ref().to_vec();
        let plugin = "inf.chat-assist";
        let version = &views.bundled[plugin].version;
        let now = Instant::now();
        let poll = |seconds| views.refresh_at(&db, now + Duration::from_secs(seconds));
        poll(0)?;
        db.write(|db| {
            views.change(
                db,
                "views.enable",
                &json!({"id":plugin,"enabled":false}),
                None,
            )
        })?;
        let cursor = revision(&*db.read()?)?;

        private_directory(&folder)?;
        let file = folder.join("package.json");
        fs::write(&file, envelope(&signer(), plugin, version))?;
        fs::write(
            folder.join("candidate.json"),
            envelope(&key, plugin, "999.0.0"),
        )?;
        poll(3)?;
        assert!(db.events(cursor)?.is_empty());
        fs::write(&file, "{}")?;
        poll(6)?;
        assert!(db.events(cursor)?.is_empty());
        fs::write(&file, envelope(&key, plugin, version))?;
        poll(6)?;
        assert!(db.events(cursor)?.is_empty());
        poll(9)?;
        assert_eq!(db.events(cursor)?[0]["kind"], "view.changed");
        fs::write(&file, envelope(&key, plugin, version))?;
        poll(12)?;
        poll(15)?;
        assert_eq!(db.events(cursor)?.len(), 1);
        assert_eq!(revision(&*db.read()?)?, cursor + 1);
        let selected = views.selection(&*db.read()?, plugin)?;
        assert!(!selected.enabled && selected.active.is_none());
        assert!(views.catalog(Some((plugin, version))).contains_key(plugin));
        Ok(())
    }

    #[test]
    fn fresh_install_without_releases_still_enforces_local_policy() -> Result<()> {
        let folder = std::env::temp_dir().join(id());
        let db = Database::open(&folder)?;
        let mut views = Views::new(&folder, &folder.join("plugins.json"))?;
        views.folders = vec![folder.join("catalog")];
        assert_eq!(views.publisher.len(), 65);
        let list = views.list(&*db.read()?, &views.catalog(None), None)?;
        let rows = list["views"].as_array().unwrap();
        assert_eq!(rows.len(), views.bundled.len() + views.retired.len());
        for row in rows {
            let id = row["id"].as_str().unwrap();
            assert!(row.get("version").is_none());
            if views.retired.contains(id) {
                assert_eq!(row["enabled"], false);
                assert_eq!(row["bundled"], false);
            } else {
                assert_eq!(row["bundled"], true);
                assert!(views.bundled.contains_key(id));
            }
        }
        let disable = |id: &str| {
            db.write(|db| views.change(db, "views.enable", &json!({"id":id,"enabled":false}), None))
        };
        assert_eq!(
            disable("inf.workbench").unwrap_err().code,
            "plugin_required"
        );
        assert_eq!(disable("example.unknown").unwrap_err().code, "view_invalid");
        disable("inf.chat-assist")?;
        assert!(!views.selection(&*db.read()?, "inf.chat-assist")?.enabled);
        Ok(())
    }

    #[test]
    fn signed_views_require_opt_in_bind_to_identity_and_survive_catalog_changes() -> Result<()> {
        let folder = std::env::temp_dir().join(id());
        let catalog = folder.join("catalog");
        private_directory(&catalog)?;
        let db = Database::open(&folder)?;
        let mut views = Views::new(&folder, &folder.join("plugins.json"))?;
        views.folders = vec![catalog.clone()];
        let key = signer();
        views.publisher = key.public_key().as_ref().to_vec();
        let plugin = "example.new";
        let initial = envelope(&key, plugin, "1.0.0");
        views.retired.insert("example.old".to_owned());
        assert!(
            views
                .verify(envelope(&key, "example.old", "1.0.0"))
                .is_none()
        );
        assert!(views.verify(envelope(&signer(), plugin, "1.0.0")).is_none());
        assert!(
            views
                .verify(initial.replace("example()", "injected()"))
                .is_none()
        );
        assert!(views.verify(envelope(&key, plugin, "1.0.0-beta")).is_none());
        assert!(views.verify(envelope(&key, "../bad", "1.0.0")).is_none());
        fs::write(catalog.join("a.json"), &initial)?;
        fs::write(catalog.join("b.json"), "{}")?;
        fs::write(catalog.join("c.json"), envelope(&signer(), plugin, "3.0.0"))?;
        let candidates = views.catalog(None);
        assert_eq!(candidates.len(), 1);
        let list = views.list(&*db.read()?, &candidates, None)?;
        let entry = list["views"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["id"] == plugin)
            .unwrap();
        for field in ["enabled", "required", "bundled"] {
            assert_eq!(entry[field], false);
        }
        assert!(entry.get("installed").is_none());
        let first = &candidates[plugin];
        let install = |release: &Release, digest: &str| {
            db.write(|db| {
                views.change(
                    db,
                    "views.install",
                    &json!({"id":plugin,"version":release.version.to_string(),"digest":digest}),
                    Some(release),
                )
            })
        };
        assert!(install(first, "mismatched").is_err());
        install(first, &first.digest())?;
        assert!(install(first, &first.digest()).is_err());
        assert!(views.selection(&*db.read()?, plugin)?.enabled);
        let upgraded = views.verify(envelope(&key, plugin, "2.0.0")).unwrap();
        install(&upgraded, &upgraded.digest())?;
        fs::write(catalog.join("a.json"), "replaced")?;
        drop(db);
        let db = Database::open(&folder)?;
        let state = views.selection(&*db.read()?, plugin)?;
        assert_eq!(state.active.unwrap().envelope, upgraded.envelope);
        assert_eq!(state.previous.unwrap().envelope, initial);
        let rollback = |version: Value| {
            db.write(|db| {
                views.change(
                    db,
                    "views.rollback",
                    &json!({"id":plugin,"version":version}),
                    None,
                )
            })
        };
        assert!(rollback(Value::Null).is_err());
        rollback(json!("1.0.0"))?;
        assert_eq!(
            views
                .selection(&*db.read()?, plugin)?
                .active
                .unwrap()
                .envelope,
            initial
        );
        rollback(Value::Null)?;
        assert!(!views.selection(&*db.read()?, plugin)?.enabled);
        assert_eq!(revision(&*db.read()?)?, 4);
        db.read()?.execute(
            "UPDATE view_packages SET active=? WHERE id=?",
            params![envelope(&key, "example.other", "1.0.0"), plugin],
        )?;
        assert!(views.selection(&*db.read()?, plugin)?.active.is_none());
        Ok(())
    }
}
