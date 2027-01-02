//! Signed official plugins. Defer replacing a busy worker and its paired view.
//! The application supplies the offline seed and pins the publishing key.
use super::{
    BTreeMap, BTreeSet, Bundled, Connection, Deserialize, Digest, ECDSA_P256_SHA256_FIXED, Engine,
    Error, OptionalExtension, Path, PathBuf, Result, STANDARD, Sha256, UnparsedPublicKey, Value,
    Version, Views, field, fs, json, params, plugins, publisher_point,
};
use crate::Core;
use crate::marketplace::{bounded, download};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicI64, Ordering},
};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const URL: &str =
    "https://raw.githubusercontent.com/inf-codes/inf/main/plugins-marketplace/official";
const LIMIT: usize = 16 * 1024 * 1024;
const INTERVAL: Duration = Duration::from_secs(60);

// Share a cache key across computers for a minute. Only the small signed
// pointer changes. Content-addressed distributions stay cacheable forever.
fn github_url(name: &str, now: SystemTime) -> String {
    if name == "index.json" {
        let seconds = now.duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
        format!("{URL}/{name}?minute={}", seconds / INTERVAL.as_secs())
    } else {
        format!("{URL}/{name}")
    }
}

fn invalid() -> Error {
    Error::new(
        "official_invalid",
        "Invalid or incompatible official plugin distribution",
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Index {
    format: String,
    revision: i64,
    sha256: String,
    size: usize,
}

impl Index {
    fn verify(raw: &str) -> Result<Self> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Signed {
            payload: String,
            signature: String,
        }
        if raw.len() > 4096 {
            return Err(invalid());
        }
        let signed: Signed = serde_json::from_str(raw)?;
        let signature = STANDARD.decode(signed.signature).map_err(|_| invalid())?;
        UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, publisher_point())
            .verify(signed.payload.as_bytes(), &signature)
            .map_err(|_| invalid())?;
        let index: Self = serde_json::from_str(&signed.payload)?;
        if index.format != "inf.codes.plugins.v1"
            || !(1..=9_007_199_254_740_991).contains(&index.revision)
            || !(1..=LIMIT).contains(&index.size)
            || index.sha256.len() != 64
            || !index.sha256.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err(invalid());
        }
        Ok(index)
    }

    fn snapshot(&self, body: &str) -> Result<Snapshot> {
        if self.size != body.len()
            || self.sha256 != format!("{:x}", Sha256::digest(body.as_bytes()))
        {
            return Err(invalid());
        }
        Ok(serde_json::from_str(body)?)
    }

    fn prepare(&self, feed: &Feed, body: &str) -> Result<Plan> {
        self.snapshot(body)?.prepare(feed, self.revision)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Snapshot {
    required: BTreeSet<String>,
    views: Vec<String>,
    servers: Vec<Value>,
    #[serde(default)]
    minimum: BTreeMap<String, String>,
}

struct Plan {
    views: Views,
    prepared: plugins::Prepared,
    servers: BTreeMap<String, Value>,
    blocked: Vec<Value>,
    keep: BTreeSet<i64>,
}

// Read only metadata authenticated by the index here. Code selected below
// must additionally pass the view signature and server admission checks.
fn manifest(file: &str) -> Result<Value> {
    let outer: Value = serde_json::from_str(file)?;
    let envelope: Value = match outer["view"].as_str() {
        Some(view) => serde_json::from_str(view)?,
        None => outer,
    };
    let mut payload: Value =
        serde_json::from_str(envelope["payload"].as_str().ok_or_else(invalid)?)?;
    Ok(payload["manifest"].take())
}

fn supported(minimum: &str) -> Result<bool> {
    let min = Version::parse(minimum).map_err(|_| invalid())?;
    if !min.pre.is_empty() || !min.build.is_empty() {
        return Err(invalid());
    }
    Ok(min <= Version::parse(env!("CARGO_PKG_VERSION")).unwrap())
}

fn optional(m: &Value) -> bool {
    m["optional"] == true || m["provider"]["optional"] == true
}

fn version(m: &Value) -> Result<Version> {
    Version::parse(field(m, "version")?).map_err(|_| invalid())
}

// Incompatible packages are display-only. Keep snapshots small and never
// forward arbitrary fields from a newer manifest to an older client.
pub(super) fn requirement(m: &Value, mut info: Value) -> Value {
    for key in ["name", "description", "author", "category", "icon"] {
        let limit = if key == "description" { 512 } else { 128 };
        if let Some(text) = m[key].as_str()
            && !text.trim().is_empty()
            && text.len() <= limit
        {
            info[key] = json!(text);
        }
    }
    info
}

impl Snapshot {
    // Keep an older verified package for an unsupported update. Pin its
    // signed snapshot until a compatible replacement is available.
    fn select(
        &mut self,
        feed: &Feed,
        revision: i64,
        blocked: &mut Vec<Value>,
        keep: &mut BTreeSet<i64>,
    ) -> Result<()> {
        let mut ids = BTreeSet::new();
        for (id, minimum) in &self.minimum {
            if !id.starts_with("inf.") || !plugins::valid_name(id) {
                return Err(invalid());
            }
            if !supported(minimum)? {
                ids.insert(id.clone());
            }
        }
        if ids.is_empty() {
            return Ok(());
        }
        let mut missing = ids.clone();
        let mut exclude = |m: &Value, kind: &str| -> Result<bool> {
            let id = field(m, "id")?;
            if !ids.contains(id) {
                return Ok(false);
            }
            if !missing.remove(id) {
                return Err(invalid());
            }
            blocked.push(requirement(m, json!({
                "id":id, "version":version(m)?.to_string(), "kind":kind,
                "minimum":self.minimum[id], "target":"computer", "current":env!("CARGO_PKG_VERSION")
            })));
            Ok(true)
        };
        for file in std::mem::take(&mut self.views) {
            let m = manifest(&file)?;
            if !exclude(
                &m,
                if m["unified"] == true {
                    "Interface + Server"
                } else {
                    "Interface"
                },
            )? {
                self.views.push(file);
            }
        }
        for item in std::mem::take(&mut self.servers) {
            if !exclude(&item["manifest"], "Server")? {
                self.servers.push(item);
            }
        }
        if !missing.is_empty() {
            return Err(invalid());
        }
        self.required.retain(|id| !ids.contains(id));
        let cache = feed.cache()?;
        let mut query = cache.prepare(
            "SELECT head,body FROM releases WHERE revision<?
             AND length(CAST(body AS BLOB))<=? ORDER BY revision DESC",
        )?;
        let mut rows = query.query(params![revision, LIMIT as i64])?;
        while let Some(row) = rows.next()? {
            let Ok(index) = Index::verify(&row.get::<_, String>(0)?) else {
                continue;
            };
            let Ok(old) = index.snapshot(&row.get::<_, String>(1)?) else {
                continue;
            };
            let usable = |id: &str| {
                old.minimum
                    .get(id)
                    .is_none_or(|v| supported(v).unwrap_or(false))
            };
            for file in old.views {
                let m = manifest(&file)?;
                let id = field(&m, "id")?;
                if usable(id) && ids.remove(id) {
                    if old.required.contains(id) {
                        self.required.insert(id.to_owned());
                    }
                    self.views.push(file);
                    keep.insert(index.revision);
                }
            }
            for item in old.servers {
                let id = field(&item["manifest"], "id")?;
                if usable(id) && ids.remove(id) {
                    self.servers.push(item);
                    keep.insert(index.revision);
                }
            }
            if ids.is_empty() {
                break;
            }
        }
        // A bundled interface remains available offline when there is no
        // earlier remote release. Its server must use that same seed.
        for item in feed.seed()? {
            if ids.contains(field(&item["manifest"], "id")?) {
                self.servers.push(item);
            }
        }
        Ok(())
    }

    fn prepare(mut self, feed: &Feed, revision: i64) -> Result<Plan> {
        if self.views.len() + self.servers.len() > 128 || self.minimum.len() > 128 {
            return Err(invalid());
        }
        let mut blocked = Vec::new();
        let mut keep = BTreeSet::new();
        self.select(feed, revision, &mut blocked, &mut keep)?;
        let Self {
            required,
            views: releases,
            mut servers,
            ..
        } = self;
        let mut views = Views::new(&feed.profile, &feed.catalog)?;
        let mut missing: BTreeSet<_> = views.bundled.keys().cloned().collect();
        let seed_views = missing.clone();
        for entry in &blocked {
            missing.remove(field(entry, "id")?);
        }
        for file in releases {
            let release = views.decode(file, true).ok_or_else(invalid)?;
            let m = &release.manifest;
            let id = field(m, "id")?.to_owned();
            let base = views.bundled.get(&id);
            if !id.starts_with("inf.")
                || id != id.to_ascii_lowercase()
                || views.official.contains_key(&id)
                || base
                    .is_some_and(|b| Version::parse(&b.version).is_ok_and(|v| release.version < v))
            {
                return Err(invalid());
            }
            missing.remove(&id);
            let locked = required.contains(&id) || base.is_some_and(|b| b.required);
            let unified = release.server.is_some();
            let default_enabled = m["defaultEnabled"] != false;
            if !default_enabled && (locked || unified) {
                return Err(invalid());
            }
            views.bundled.insert(
                id.clone(),
                Bundled {
                    required: locked,
                    default_enabled,
                    unified,
                    permissions: serde_json::from_value(m["permissions"].clone())?,
                    version: release.version.to_string(),
                },
            );
            if let Some(server) = &release.server {
                servers.push(server.clone());
            }
            views.official.insert(id, release);
        }
        if !missing.is_empty() || !required.iter().all(|id| views.official.contains_key(id)) {
            return Err(invalid());
        }
        let mut seed = BTreeMap::new();
        for package in feed.seed()? {
            let m = &package["manifest"];
            seed.insert(field(m, "id")?.to_owned(), m.clone());
        }
        for server in &servers {
            let m = &server["manifest"];
            let id = field(m, "id")?;
            if !id.starts_with("inf.")
                || views.retired.contains(id)
                || views.bundled.get(id).is_some_and(|b| !b.unified)
            {
                return Err(invalid());
            }
            // Native bindings and required host services remain host policy.
            if let Some(old) = seed.remove(id) {
                if views.bundled.contains_key(id) != seed_views.contains(id)
                    || version(m)? < version(&old)?
                    || (!optional(&old) && optional(m))
                    || m["binaries"] != old["binaries"]
                    || m["queuePolicy"] != old["queuePolicy"]
                    || old["migrations"].as_array().is_some_and(|previous| {
                        !m["migrations"]
                            .as_array()
                            .is_some_and(|next| next.starts_with(previous))
                    })
                {
                    return Err(invalid());
                }
            } else if m.get("binaries").is_some() || m.get("queuePolicy").is_some() {
                return Err(invalid());
            }
            if let Some(migrations) = m.get("migrations") {
                crate::plugin_storage::PluginStorage::open(Path::new(":memory:"), migrations)?;
            }
        }
        if !seed.is_empty() {
            return Err(invalid());
        }
        let prepared = plugins::prepare(servers.clone(), &mut views)?;
        let servers = servers
            .into_iter()
            .map(|data| (data["manifest"]["id"].as_str().unwrap().to_owned(), data))
            .collect();
        Ok(Plan {
            views,
            prepared,
            servers,
            blocked,
            keep,
        })
    }
}

enum Source {
    Github,
    Directory(PathBuf),
    Off,
}

#[derive(Default)]
struct State {
    checked: Option<Instant>,
    waiting: Vec<String>,
    retrying: bool,
    blocked: Vec<Value>,
    failed: bool,
}

pub(crate) struct Feed {
    active: AtomicI64,
    profile: PathBuf,
    catalog: PathBuf,
    source: Source,
    checking: Mutex<()>,
    state: Mutex<State>,
}

impl Feed {
    pub(crate) fn open(
        profile: &Path,
        catalog: &Path,
    ) -> Result<(Arc<Self>, Views, plugins::Registry)> {
        let source = match std::env::var_os("INF_OFFICIAL_CATALOG") {
            Some(path) if Path::new(&path).is_absolute() => Source::Directory(path.into()),
            Some(value) if value == "github" => Source::Github,
            None if !cfg!(debug_assertions) => Source::Github,
            _ => Source::Off,
        };
        let feed = Self {
            active: AtomicI64::new(0),
            profile: profile.to_owned(),
            catalog: catalog.to_owned(),
            source,
            checking: Mutex::default(),
            state: Mutex::default(),
        };
        if feed.configured()
            && let Ok((revision, views, plugins)) = feed.restore()
        {
            feed.active.store(revision, Ordering::Release);
            return Ok((Arc::new(feed), views, plugins));
        }
        let mut views = Views::new(profile, catalog)?;
        let plugins = plugins::prepare(feed.seed()?, &mut views)?.open(profile)?;
        Ok((Arc::new(feed), views, plugins))
    }

    // A damaged download or an incompatible cache from another host build
    // must not prevent starting from the previous release or the offline seed.
    fn restore(&self) -> Result<(i64, Views, plugins::Registry)> {
        let db = self.cache()?;
        let mut rows = db.prepare(
            "SELECT revision,head,body FROM releases
             WHERE length(CAST(head AS BLOB))<=4096 AND length(CAST(body AS BLOB))<=?
             ORDER BY revision DESC LIMIT 2",
        )?;
        let read = rows.query_map([LIMIT as i64], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?;
        for (revision, raw, body) in read.flatten() {
            if let Ok(index) = Index::verify(&raw)
                && index.revision == revision
                && let Ok(plan) = index.prepare(self, &body)
                && let Ok(plugins) = plan.prepared.open(&self.profile)
            {
                self.state.lock().unwrap().blocked = plan.blocked;
                return Ok((revision, plan.views, plugins));
            }
        }
        Err(invalid())
    }

    fn seed(&self) -> Result<Vec<Value>> {
        Ok(serde_json::from_slice(&fs::read(&self.catalog)?)?)
    }

    fn cache(&self) -> Result<Connection> {
        use rusqlite::OpenFlags as Flags;
        let db = Connection::open_with_flags(
            self.profile.canonicalize()?.join("official.sqlite"),
            Flags::SQLITE_OPEN_READ_WRITE | Flags::SQLITE_OPEN_CREATE | Flags::SQLITE_OPEN_NOFOLLOW,
        )?;
        db.execute_batch("PRAGMA trusted_schema=OFF;
            CREATE TABLE IF NOT EXISTS releases(revision INTEGER PRIMARY KEY, head TEXT NOT NULL, body TEXT NOT NULL);")?;
        Ok(db)
    }

    pub(crate) fn active(&self) -> i64 {
        self.active.load(Ordering::Acquire)
    }

    pub(crate) fn configured(&self) -> bool {
        !matches!(self.source, Source::Off)
    }

    pub(crate) fn status(&self) -> Value {
        // Inf 1.3.0 uses the presence of this status to negotiate clientVersion
        // for views.list/get. Local signed releases need the same checks, even
        // without a remote feed. A zero interval disables legacy polling.
        if !self.configured() {
            return json!({"active":0,"localOnly":true,"refreshIntervalSeconds":0,
                "pending":null,"waiting":[],"blocked":[],"failed":false});
        }
        let state = self.state.lock().unwrap();
        let active = self.active();
        json!({"active":active,"pending":(!state.waiting.is_empty()).then_some(active),
            "refreshIntervalSeconds":INTERVAL.as_secs(),
            "waiting":state.waiting,"blocked":state.blocked,"failed":state.failed})
    }

    pub(crate) fn schedule(self: &Arc<Self>, core: &Core) {
        if !matches!(self.source, Source::Github) {
            return;
        }
        let mut state = self.state.lock().unwrap();
        if state.checked.is_some_and(|time| time.elapsed() < INTERVAL) {
            return;
        }
        state.checked = Some(Instant::now());
        let feed = Arc::clone(self);
        let owner = Arc::downgrade(&core.0);
        let _ = std::thread::Builder::new()
            .name("official-plugins".into())
            .spawn(move || {
                if let Some(inner) = owner.upgrade() {
                    let _ = feed.refresh(&Core(inner));
                }
            });
    }

    pub(crate) fn refresh(&self, core: &Core) -> Result<Value> {
        let _lock = self.checking.lock().unwrap();
        if !self.configured() {
            core.0
                .views
                .read()
                .unwrap()
                .refresh_distribution(&core.0.db)?;
            return Ok(self.status());
        }
        let result = self.download(core);
        {
            let mut state = self.state.lock().unwrap();
            state.checked = Some(Instant::now());
            state.failed = result.is_err();
        }
        result.map_err(|_| invalid())?;
        Ok(self.status())
    }

    fn read(&self, name: &str, limit: usize) -> Result<String> {
        match &self.source {
            Source::Github => download(&github_url(name, SystemTime::now()), limit),
            Source::Directory(dir) => bounded(fs::File::open(dir.join(name))?, limit),
            Source::Off => Err(invalid()),
        }
    }

    fn download(&self, core: &Core) -> Result<()> {
        let raw = self.read("index.json", 4096)?;
        let index = Index::verify(&raw)?;
        let db = self.cache()?;
        let latest = db
            .query_row(
                "SELECT revision,head FROM releases ORDER BY revision DESC LIMIT 1",
                [],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?;
        if let Some((revision, head)) = latest {
            if index.revision < revision || (index.revision == revision && raw != head) {
                return Err(invalid());
            }
            if index.revision == self.active() {
                let state = self.state.lock().unwrap();
                if !state.waiting.is_empty() && !state.retrying {
                    drop(state);
                    Self::retry_when_idle(core, index.revision)?;
                }
                return Ok(());
            }
        }
        let body = self.read(&format!("{}.json", index.sha256), index.size)?;
        let plan = index.prepare(self, &body)?;
        // Probe the new modules before persisting anything. No plugin grants
        // are available during import, and no database locks cover this work.
        for (id, data) in &plan.servers {
            if self.needs_worker(core, id, data)? {
                inf_plugin_host::invoke(
                    &core.0.worker,
                    data["source"].as_str().ok_or_else(invalid)?,
                    "",
                    json!({}),
                    |_, _| Err(json!({"code":"permission_denied"})),
                )
                .map_err(|_| invalid())?;
            }
        }
        let waiting = self.activate(core, index.revision, plan, Some((&raw, &body)))?;
        if waiting {
            Self::retry_when_idle(core, index.revision)?;
        }
        Ok(())
    }

    fn needs_worker(&self, core: &Core, id: &str, data: &Value) -> Result<bool> {
        let Some(old) = core.0.plugins.get(id) else {
            return Ok(true);
        };
        let current = Version::parse(old.version()).map_err(|_| invalid())?;
        let next = version(&data["manifest"])?;
        if next < current && !old.unified {
            return Err(invalid());
        }
        Ok(next != current)
    }

    // Only keep weak ownership between attempts. Completion does not depend
    // on a UI polling events or on the publisher still being online.
    fn retry_when_idle(core: &Core, revision: i64) -> Result<()> {
        let owner = Arc::downgrade(&core.0);
        std::thread::Builder::new()
            .name("plugin-activation".into())
            .spawn(move || {
                let mut delay = Duration::from_secs(1);
                loop {
                    std::thread::sleep(delay);
                    let Some(inner) = owner.upgrade() else { break };
                    let core = Core(inner);
                    let feed = &core.0.official;
                    let Ok(_lock) = feed.checking.try_lock() else {
                        continue;
                    };
                    if feed.active() != revision {
                        break;
                    }
                    let waiting = feed.state.lock().unwrap().waiting.clone();
                    if waiting.is_empty() {
                        break;
                    }
                    if let Ok(db) = core.0.db.read()
                        && waiting.iter().all(|id| {
                            Core::plugin_busy(&db, id).unwrap_or(false)
                                || core
                                    .0
                                    .plugins
                                    .get(id)
                                    .is_some_and(|p| Arc::strong_count(&p) > 2)
                        })
                    {
                        continue;
                    }
                    let result = (|| -> Result<bool> {
                        let db = feed.cache()?;
                        let (raw, body) = db.query_row(
                            "SELECT head,body FROM releases WHERE revision=?",
                            [revision],
                            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                        )?;
                        let index = Index::verify(&raw)?;
                        if index.revision != revision {
                            return Err(invalid());
                        }
                        feed.activate(&core, revision, index.prepare(feed, &body)?, None)
                    })();
                    match result {
                        Ok(true) => delay = Duration::from_secs(1),
                        Ok(false) => break,
                        Err(_) => {
                            feed.state.lock().unwrap().failed = true;
                            delay = Duration::from_secs(30);
                        }
                    }
                }
            })?;
        core.0.official.state.lock().unwrap().retrying = true;
        Ok(())
    }

    fn activate(
        &self,
        core: &Core,
        revision: i64,
        plan: Plan,
        archive: Option<(&str, &str)>,
    ) -> Result<bool> {
        let Plan {
            mut views,
            servers,
            blocked,
            mut keep,
            ..
        } = plan;
        let _change = core.0.market.changes.lock().unwrap();
        // Readers take locks in this order too. Do not retain a worker Arc
        // while testing for outstanding invocations.
        let mut current = core.0.views.write().unwrap();
        let _gate = core.admission_lock()?;
        let mut db = core.0.db.read()?;
        let mut live = core.0.plugins.active.write().unwrap();
        let mut waiting = Vec::new();
        let mut replace = BTreeMap::new();
        for (id, old) in &current.official {
            if views.official.get(id).is_none_or(|next| {
                next.version < old.version || next.server.is_some() != old.server.is_some()
            }) {
                return Err(invalid());
            }
        }
        if current.reserved.iter().any(|id| !servers.contains_key(id)) {
            return Err(invalid());
        }
        for (id, data) in &servers {
            let unified = views.bases.contains_key(id);
            let old = live.get(id);
            // Keep a separately installed, newer unified release selected.
            let selected = if unified {
                views.selection(&db, id)?.active
            } else {
                None
            };
            let version = selected
                .as_ref()
                .map(|r| &r.manifest["version"])
                .unwrap_or(&data["manifest"]["version"]);
            if let Some(plugin) = old {
                if plugin.unified != unified {
                    return Err(invalid());
                }
                let required = views
                    .bundled
                    .get(id)
                    .map(|b| b.required)
                    .unwrap_or_else(|| !optional(&data["manifest"]));
                if plugin.version() == version && plugin.optional() != required {
                    continue;
                }
                if Arc::strong_count(plugin) > 1 || Core::plugin_busy(&db, id)? {
                    views.retain_previous(&current, id);
                    waiting.push(id.clone());
                    continue;
                }
            }
            if super::pending(&db, id)? || super::market_owns(&db, id)? {
                return Err(invalid());
            }
            let plugin = if unified {
                views
                    .open_server(id, selected.as_ref())?
                    .ok_or_else(invalid)?
            } else {
                plugins::open_fixed(&self.profile, data)?
            };
            replace.insert(id.clone(), Arc::new(plugin));
        }

        let tx = db.transaction()?;
        for (id, plugin) in &replace {
            tx.execute("UPDATE job_schedules SET active=0 WHERE plugin=?", [id])?;
            Core::sync_schedules(&tx, id, plugin.jobs())?;
            if live.get(id).is_some_and(|p| p.manages_lan()) && !plugin.manages_lan() {
                core.stop_lan(&tx, id)?;
            }
        }
        let event = json!({"official":revision,"waiting":waiting});
        super::emit(&tx, "plugin.changed", &event)?;
        super::emit(&tx, "view.changed", &event)?;
        if let Some((head, body)) = archive {
            let mut cache = self.cache()?;
            let store =
                cache.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            keep.insert(self.active());
            keep.insert(revision);
            store.execute(
                "INSERT OR REPLACE INTO releases VALUES(?,?,?)",
                params![revision, head, body],
            )?;
            store.execute(
                "DELETE FROM releases WHERE revision NOT IN (SELECT value FROM json_each(?))",
                [serde_json::to_string(&keep)?],
            )?;
            store.commit()?;
        }
        tx.commit()?;
        for id in replace.keys() {
            core.0.resources.idle.discard_plugin(id);
        }
        live.extend(replace);
        *core.0.plugins.trusted.write().unwrap() = views.reserved.clone();
        *current = views;
        let pending = !waiting.is_empty();
        let mut state = self.state.lock().unwrap();
        if self.active() != revision || !pending {
            state.retrying = false;
        }
        self.active.store(revision, Ordering::Release);
        state.waiting = waiting;
        state.blocked = blocked;
        state.failed = false;
        Ok(pending)
    }
}

impl Views {
    fn retain_previous(&mut self, old: &Views, id: &str) {
        fn restore<T: Clone>(next: &mut BTreeMap<String, T>, old: &BTreeMap<String, T>, id: &str) {
            if let Some(value) = old.get(id) {
                next.insert(id.into(), value.clone());
            } else {
                next.remove(id);
            }
        }
        restore(&mut self.official, &old.official, id);
        restore(&mut self.bundled, &old.bundled, id);
        restore(&mut self.bases, &old.bases, id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_official_pointer_rotates_with_the_refresh_interval() {
        let start = UNIX_EPOCH + INTERVAL;
        let pointer = github_url("index.json", start);
        assert_eq!(pointer, format!("{URL}/index.json?minute=1"));
        assert_eq!(
            pointer,
            github_url("index.json", start + Duration::from_secs(59))
        );
        assert_ne!(pointer, github_url("index.json", start + INTERVAL));
        assert_eq!(github_url("abc.json", start), format!("{URL}/abc.json"));
    }
}
