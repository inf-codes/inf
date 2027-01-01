use crate::{Core, Error, Result, plugins::Plugin};
use crate::{database::emit, entities::field, plugins};
use base64::{Engine, engine::general_purpose::STANDARD};
use ed25519_dalek::{Signature, VerifyingKey};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{Arc, RwLock},
};
use std::{io::Read, sync::Mutex, time::Duration};

pub(crate) struct Marketplace {
    folder: PathBuf,
    installed: RwLock<BTreeMap<String, Arc<Plugin>>>,
    pub(crate) changes: Mutex<()>,
}
impl Marketplace {
    pub fn new(profile: &Path) -> Self {
        Self {
            folder: profile.join("marketplace"),
            installed: RwLock::default(),
            changes: Mutex::new(()),
        }
    }
    pub fn plugin(&self, id: &str) -> Option<Arc<Plugin>> {
        self.installed.read().unwrap().get(id).cloned()
    }
    pub fn packages(&self) -> Vec<Arc<Plugin>> {
        self.installed.read().unwrap().values().cloned().collect()
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Trust {
    public_key: String,
    url: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Signed {
    index: String,
    signature: String,
}

#[derive(Serialize, Deserialize)]
struct Release {
    signed: Signed,
    manifest: String,
    source: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Index {
    schema_version: u32,
    revision: i64,
    plugins: Vec<Entry>,
}

#[derive(Serialize, Deserialize)]
struct Entry {
    id: String,
    name: String,
    version: String,
    publisher: String,
    description: String,
    source: String,
    kind: String,
    repository: String,
    commit: Option<String>,
    permissions: Vec<String>,
    artifacts: Vec<Artifact>,
}

#[derive(Serialize, Deserialize)]
struct Artifact {
    kind: String,
    url: String,
    bytes: usize,
    sha256: String,
}

fn invalid() -> Error {
    Error::new(
        "market_invalid",
        "Untrusted or incompatible marketplace data",
    )
}
fn digest(data: &str) -> String {
    format!("{:x}", Sha256::digest(data.as_bytes()))
}
pub(crate) fn bounded(reader: impl Read, limit: usize) -> Result<String> {
    let mut body = String::new();
    reader.take(limit as u64 + 1).read_to_string(&mut body)?;
    if body.len() > limit {
        return Err(invalid());
    }
    Ok(body)
}

pub(crate) fn download(url: &str, limit: usize) -> Result<String> {
    if !url.starts_with("https://raw.githubusercontent.com/") {
        return Err(invalid());
    }
    let request = reqwest::blocking::Client::builder()
        .https_only(true)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(8))
        .build()
        .and_then(|client| client.get(url).send())
        .map_err(|_| Error::new("market_offline", "Cannot load marketplace"))?;
    if request.status() != reqwest::StatusCode::OK {
        return Err(invalid());
    }
    bounded(request, limit)
}

impl Signed {
    fn verify(&self, trust: &Trust) -> Result<Index> {
        let raw: [u8; 32] = STANDARD
            .decode(&trust.public_key)
            .map_err(|_| invalid())?
            .try_into()
            .map_err(|_| invalid())?;
        let key = VerifyingKey::from_bytes(&raw).map_err(|_| invalid())?;
        let sig = Signature::from_slice(
            &STANDARD
                .decode(self.signature.trim())
                .map_err(|_| invalid())?,
        )
        .map_err(|_| invalid())?;
        key.verify_strict(self.index.as_bytes(), &sig)
            .map_err(|_| invalid())?;
        let index: Index = serde_json::from_str(&self.index)?;
        let mut ids = std::collections::BTreeSet::new();
        if index.schema_version != 1
            || index.revision < 1
            || index.plugins.iter().any(|entry| !ids.insert(&entry.id))
        {
            return Err(invalid());
        }
        Ok(index)
    }
}

impl Entry {
    fn artifact(&self, kind: &str) -> Result<&Artifact> {
        let item = self
            .artifacts
            .iter()
            .find(|a| a.kind == kind)
            .ok_or_else(invalid)?;
        if item.sha256.len() != 64
            || !item.sha256.bytes().all(|b| b.is_ascii_hexdigit())
            || !(1..=1024 * 1024).contains(&item.bytes)
        {
            return Err(invalid());
        }
        Ok(item)
    }
    fn server(&self) -> Result<()> {
        let repo = self
            .repository
            .strip_prefix("https://github.com/")
            .ok_or_else(invalid)?;
        let commit = self.commit.as_ref().ok_or_else(invalid)?;
        let prefix = format!("https://raw.githubusercontent.com/{repo}/{commit}/");
        if self.source != "community"
            || self.kind != "server"
            || self.publisher == "inf"
            || !repo.starts_with(&format!("{}/", self.publisher))
            || !self.id.starts_with(&format!("{}.", self.publisher))
            || commit.len() != 40
            || !commit.bytes().all(|b| b.is_ascii_hexdigit())
            || self.artifacts.len() != 2
            || self
                .artifacts
                .iter()
                .any(|a| !a.url.starts_with(&prefix) || a.url.contains(".."))
        {
            return Err(invalid());
        }
        Ok(())
    }
}

impl Artifact {
    fn check(&self, text: &str) -> Result<()> {
        if text.len() != self.bytes || digest(text) != self.sha256 {
            return Err(invalid());
        }
        Ok(())
    }
    fn read(&self, market: &Marketplace, trust: &Trust) -> Result<String> {
        let text = if trust.url.is_some() {
            download(&self.url, self.bytes)?
        } else {
            bounded(
                std::fs::File::open(market.folder.join("artifacts").join(&self.sha256))?,
                self.bytes,
            )?
        };
        self.check(&text)?;
        Ok(text)
    }
}

impl Marketplace {
    fn trust(&self) -> Result<Option<Trust>> {
        let path = self.folder.join("trust.json");
        if !path.try_exists()? {
            return Ok(None);
        }
        if self.folder.is_symlink() || path.is_symlink() {
            return Err(invalid());
        }
        Ok(Some(serde_json::from_str(&bounded(
            std::fs::File::open(path)?,
            4096,
        )?)?))
    }
    fn scan(&self, trust: &Trust) -> Result<Signed> {
        let read = |suffix: &str, limit: usize| match &trust.url {
            Some(url) => download(&format!("{url}{suffix}"), limit),
            None => bounded(
                std::fs::File::open(self.folder.join(format!("marketplace.json{suffix}")))?,
                limit,
            ),
        };
        Ok(Signed {
            index: read("", 1024 * 1024)?,
            signature: read(".sig", 256)?,
        })
    }
}

impl Release {
    fn verified_manifest(&self, trust: &Trust, id: &str) -> Result<Value> {
        let index = self.signed.verify(trust)?;
        let entry = index
            .plugins
            .iter()
            .find(|e| e.id == id)
            .ok_or_else(invalid)?;
        entry.server()?;
        entry.artifact("manifest")?.check(&self.manifest)?;
        entry.artifact("server")?.check(&self.source)?;
        let manifest: Value = serde_json::from_str(&self.manifest)?;
        if manifest["id"] != id
            || manifest["version"] != entry.version
            || manifest["permissions"] != json!(entry.permissions)
        {
            return Err(invalid());
        }
        Ok(manifest)
    }
}

// Rollback is a one-step selection of a previously installed signed package,
// never a rollback of the trusted index or the user's SQLite database.
fn rollback_candidate(
    db: &rusqlite::Connection,
    trust: &Trust,
    id: &str,
) -> Result<Option<(String, Value)>> {
    let Some((manifest, data)) = db
        .query_row(
            "SELECT json_extract(active,'$.manifest'), previous FROM market_packages
         WHERE id=? AND enabled=1 AND active IS NOT NULL AND previous IS NOT NULL",
            [id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()?
    else {
        return Ok(None);
    };
    let current: Value = serde_json::from_str(&manifest)?;
    let Some(old) = serde_json::from_str::<Release>(&data)
        .ok()
        .and_then(|r| r.verified_manifest(trust, id).ok())
    else {
        return Ok(None);
    };
    let version = |manifest: &Value| {
        semver::Version::parse(manifest["version"].as_str().unwrap_or_default())
            .map_err(|_| invalid())
    };
    if current["migrations"] != old["migrations"] || version(&old)? >= version(&current)? {
        return Ok(None);
    }
    Ok(Some((
        data,
        json!({"version":old["version"],"permissions":old["permissions"]}),
    )))
}

impl Core {
    fn activate(&self, trust: &Trust, id: &str, data: &str, validate: bool) -> Result<Plugin> {
        if self.0.plugins.contains_key(id) {
            return Err(invalid());
        }
        let release: Release = serde_json::from_str(data)?;
        release.verified_manifest(trust, id)?;
        if validate {
            inf_plugin_host::invoke(&self.0.worker, &release.source, "", json!({}), |_, _| {
                Err(json!({"code":"permission_denied"}))
            })
            .map_err(|_| invalid())?;
        }
        plugins::community(&self.0.market.folder, &release.manifest, release.source)
    }

    // Pending bytes are durable before migrations start. After a crash recheck
    // the same signed release, including the migration history, before dispatch.
    pub(crate) fn restore_marketplace(&self) -> Result<()> {
        let market = &self.0.market;
        let Some(trust) = market.trust()? else {
            return Ok(());
        };
        let rows = self
            .0
            .db
            .read()?
            .prepare("SELECT id,active,pending FROM market_packages WHERE enabled=1")?
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (id, active, pending) in rows {
            let mut loaded = None;
            if let Some(data) = pending {
                loaded = self.activate(&trust, &id, &data, true).ok();
                self.commit_release(&id, loaded.is_some())?;
            }
            if loaded.is_none()
                && let Some(data) = active
            {
                loaded = self.activate(&trust, &id, &data, false).ok();
            }
            if let Some(plugin) = loaded {
                market
                    .installed
                    .write()
                    .unwrap()
                    .insert(id, Arc::new(plugin));
            }
        }
        Ok(())
    }

    fn commit_release(&self, id: &str, success: bool) -> Result<()> {
        self.0.db.write(|db| {
            db.execute(
                "UPDATE market_packages SET previous=CASE WHEN ?1 THEN active ELSE previous END,
                 active=CASE WHEN ?1 THEN pending ELSE active END,pending=NULL WHERE id=?2",
                params![success, id],
            )?;
            if success {
                emit(db, "plugin.installed", json!({"plugin":id}))?;
            }
            Ok(())
        })
    }

    pub(crate) fn marketplace(&self, method: &str, params: Value) -> Result<Value> {
        let market = &self.0.market;
        // The default profile has no third-party feed. Its empty listing
        // needs no package lock while official plugins switch in the background.
        let Some(trust) = market.trust()? else {
            return match method {
                "market.list" => Ok(json!({"configured":false,"plugins":[]})),
                _ => Err(invalid()),
            };
        };
        let _guard = market.changes.try_lock().map_err(|_| {
            Error::new(
                "market_busy",
                "Another marketplace operation is in progress",
            )
        })?;
        if method == "market.enable" {
            let id = field(&params, "id")?;
            let enabled = params["enabled"].as_bool().ok_or_else(invalid)?;
            let data: String = self.0.db.read()?.query_row(
                "SELECT active FROM market_packages WHERE id=? AND active IS NOT NULL",
                [id],
                |row| row.get(0),
            )?;
            let plugin = if enabled {
                Some(Arc::new(self.activate(&trust, id, &data, false)?))
            } else {
                None
            };
            self.0.db.write(|db| {
                let mut entries = market.installed.write().unwrap();
                if entries.get(id).is_some_and(|p| Arc::strong_count(p) > 1) {
                    return Err(Error::new("plugin_busy", "In-flight RPC"));
                }
                db.execute(
                    "UPDATE market_packages SET enabled=? WHERE id=?",
                    params![enabled, id],
                )?;
                emit(db, "plugin.enabled", json!({"plugin":id,"enabled":enabled}))?;
                if let Some(plugin) = plugin {
                    entries.insert(id.to_owned(), plugin);
                } else {
                    entries.remove(id);
                }
                Ok(())
            })?;
            return Ok(json!({"enabled":enabled}));
        }
        if method == "market.rollback" {
            let id = field(&params, "id")?;
            let version = field(&params, "version")?;
            let (data, previous) =
                rollback_candidate(&*self.0.db.read()?, &trust, id)?.ok_or_else(invalid)?;
            if previous["version"] != version {
                return Err(invalid());
            }
            return self.replace_release(&trust, id, version, data);
        }
        let signed = market.scan(&trust)?;
        let index = signed.verify(&trust)?;
        let db = self.0.db.read()?;
        let hash = digest(&signed.index);
        if db.execute("INSERT INTO market_revisions VALUES(?,?,?) ON CONFLICT(publisher) DO UPDATE SET revision=excluded.revision,digest=excluded.digest WHERE revision<excluded.revision OR (revision=excluded.revision AND digest=excluded.digest)",params![trust.public_key,index.revision,hash])?!=1{return Err(invalid());}
        let installed = |id: &str| -> Result<Option<(String, bool)>> {
            Ok(db.query_row("SELECT json_extract(json_extract(active,'$.manifest'),'$.version'),enabled FROM market_packages WHERE id=? AND active IS NOT NULL",[id],|r|Ok((r.get(0)?,r.get(1)?))).optional()?)
        };
        if method == "market.list" {
            let mut plugins = vec![];
            for entry in &index.plugins {
                let local = installed(&entry.id)?;
                let mut data = json!(entry);
                data["installed"] = json!(local.as_ref().map(|(v, _)| v));
                data["enabled"] = json!(market.plugin(&entry.id).is_some());
                data["rollback"] =
                    json!(rollback_candidate(&db, &trust, &entry.id)?.map(|(_, info)| info));
                plugins.push(data);
            }
            return Ok(json!({"configured":true,"revision":index.revision,"plugins":plugins}));
        }
        let id = field(&params, "id")?;
        if self.0.plugins.get(id).is_some() || db.prepare(
            "SELECT 1 FROM view_packages WHERE id=? AND (active IS NOT NULL OR pending IS NOT NULL)"
        )?.exists([id])? {
            return Err(invalid());
        }
        let entry = index
            .plugins
            .iter()
            .find(|e| e.id == id)
            .ok_or_else(invalid)?;
        entry.server()?;
        if params["revision"] != index.revision || params["version"] != entry.version {
            return Err(invalid());
        }
        if let Some((version, enabled)) = installed(id)?
            && (!enabled
                || semver::Version::parse(&version).map_err(|_| invalid())?
                    >= semver::Version::parse(&entry.version).map_err(|_| invalid())?)
        {
            return Err(invalid());
        }
        drop(db);
        let data = serde_json::to_string(&Release {
            manifest: entry.artifact("manifest")?.read(market, &trust)?,
            source: entry.artifact("server")?.read(market, &trust)?,
            signed,
        })?;
        self.replace_release(&trust, id, &entry.version, data)
    }

    fn replace_release(
        &self,
        trust: &Trust,
        id: &str,
        version: &str,
        data: String,
    ) -> Result<Value> {
        let market = &self.0.market;
        let previous = {
            let mut entries = market.installed.write().unwrap();
            if entries.get(id).is_some_and(|p| Arc::strong_count(p) > 1) {
                return Err(Error::new("plugin_busy", "In-flight RPC"));
            }
            entries.remove(id)
        };
        let result = (|| -> Result<Plugin> {
            self.0.db.read()?.execute("INSERT INTO market_packages(id,pending) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET pending=excluded.pending",params![id,data])?;
            let plugin = self.activate(trust, id, &data, true);
            self.commit_release(id, plugin.is_ok())?;
            plugin
        })();
        let mut entries = market.installed.write().unwrap();
        match result {
            Ok(plugin) => {
                entries.insert(id.to_owned(), Arc::new(plugin));
                Ok(json!({"id":id,"version":version}))
            }
            Err(error) => {
                if let Some(old) = previous {
                    entries.insert(id.to_owned(), old);
                }
                Err(error)
            }
        }
    }
}
