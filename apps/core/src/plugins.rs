use crate::{Core, Error, Result, database::private_directory, plugin_storage::PluginStorage};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
    sync::{Arc, Mutex, RwLock},
    time::Duration,
};
mod admission;
mod context;
mod skills;
mod tools;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Package {
    manifest: Manifest,
    source: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    id: String,
    version: String,
    name: Option<String>,
    description: Option<String>,
    author: Option<String>,
    category: Option<String>,
    icon: Option<String>,
    usage: Option<String>,
    readme: Option<String>,
    keywords: Option<Vec<String>>,
    screenshots: Option<Screenshots>,
    entries: Entries,
    permissions: Vec<String>,
    methods: Vec<String>,
    #[serde(default)]
    schemas: BTreeMap<String, crate::schema::Input>,
    #[serde(default, deserialize_with = "skills::present")]
    skills: Option<Vec<skills::Definition>>,
    #[serde(default, deserialize_with = "skills::present")]
    admission: Option<admission::Definition>,
    #[serde(default, rename = "queuePolicy", deserialize_with = "skills::present")]
    queue_policy: Option<admission::Definition>,
    #[serde(default, deserialize_with = "skills::present")]
    context: Option<context::Definition>,
    #[serde(default)]
    binaries: crate::resources::Binaries,
    #[serde(default)]
    http: crate::resources::Endpoints,
    #[serde(default)]
    jobs: crate::jobs::Definitions,
    provider: Option<Provider>,
    tool: Option<tools::Definition>,
    #[serde(default)]
    optional: bool,
    #[serde(default)]
    migrations: Vec<Value>,
}

#[derive(Deserialize, Serialize)]
#[serde(untagged)]
enum Screenshots {
    Shared(Vec<String>),
    Localized(BTreeMap<String, Vec<String>>),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Entries {
    server: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Provider {
    #[serde(default)]
    optional: bool,
    #[serde(default, rename = "nativeQuestions")]
    native_questions: bool,
    #[serde(default, rename = "configuredKey")]
    configured_key: Option<String>,
    id: String,
    name: String,
}

pub(crate) struct Plugin {
    pub(crate) unified: bool,
    session_id: Mutex<String>,
    manifest: Manifest,
    source: String,
    storage: Option<PluginStorage>,
}

impl Plugin {
    pub(crate) fn manages_lan(&self) -> bool {
        self.manifest.has("lan.manage")
    }

    pub(crate) fn optional(&self) -> bool {
        self.manifest.optional || self.manifest.provider.as_ref().is_some_and(|p| p.optional)
    }
    pub(crate) fn installed_tools(&self) -> Option<&crate::resources::Binaries> {
        (self.manifest.provider.is_some() || self.manifest.has_discoverable_cli())
            .then_some(&self.manifest.binaries)
    }

    // A package declaration makes only that executable configurable. It
    // never opts a plugin into provider discovery or its idle process pool.
    pub(crate) fn bindable_tools(
        &self,
    ) -> impl Iterator<Item = (&String, &crate::resources::Binary)> {
        let provider = self.installed_tools().is_some();
        self.manifest
            .binaries
            .iter()
            .filter(move |(_, b)| provider || b.install.is_some())
    }

    pub(crate) fn session_id(&self) -> String {
        self.session_id.lock().unwrap().clone()
    }

    pub(crate) fn revoke_session(&self) {
        *self.session_id.lock().unwrap() = crate::database::id();
    }

    pub(crate) fn configured_by_plugin(&self) -> Result<bool> {
        let Some(key) = self
            .manifest
            .provider
            .as_ref()
            .and_then(|p| p.configured_key.as_ref())
        else {
            return Ok(true);
        };
        let state = self
            .storage
            .as_ref()
            .ok_or_else(denied)?
            .call("values.get", json!({"scope":"profile","key":key}))?;
        Ok(state["value"] == true)
    }
    pub(crate) fn version(&self) -> &str {
        &self.manifest.version
    }
    pub(crate) fn jobs(&self) -> &crate::jobs::Definitions {
        &self.manifest.jobs
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    plugin: String,
    method: String,
    params: Value,
}

#[derive(Clone, Copy, Default)]
struct RpcScope<'a> {
    worker: Option<&'a str>,
    skill: Option<skills::Scope<'a>>,
    peer: bool,
}

enum Invocation<'a> {
    Rpc(RpcScope<'a>),
    Admission,
    Schedule,
    Worker,
    Peer,
    Context,
    Provider(&'a str),
    Tool {
        turn: &'a str,
        provider: &'a str,
        deadline: std::time::Instant,
    },
}

pub(crate) fn valid_name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 96
        && s.split('.').all(|segment| {
            segment.starts_with(|c: char| c.is_ascii_alphabetic())
                && segment
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
        })
}

fn valid_permission(s: &str) -> bool {
    crate::resources::valid_permission(s)
        || matches!(
            s,
            "projects.read"
                | "projects.write"
                | "files.read"
                | "files.write"
                | "git.read"
                | "lan.manage"
                | "workspaces.read"
                | "workspaces.write"
                | "workspaces.create"
                | "chats.read"
                | "chats.write"
                | "messages.read"
                | "turns.read"
                | "turns.write"
                | "turns.admit"
                | "turns.schedule"
                | "db.own"
                | "values.own"
                | "providers.read"
                | "provider.run"
                | "jobs.run"
                | "http.direct"
                | "companion.request"
                | "companion.interactive"
                | "skills.provide"
                | "context.provide"
                | "peers.read"
                | "peers.call"
                | "peers.receive"
                | "turn.ask"
        )
        || s.strip_prefix("rpc:")
            .and_then(|v| v.split_once('/'))
            .is_some_and(|(id, method)| valid_name(id) && valid_name(method))
}

fn denied() -> Error {
    Error::new(
        "permission_denied",
        "Operation outside declared permissions",
    )
}

impl Manifest {
    fn has_discoverable_cli(&self) -> bool {
        self.binaries.values().any(|b| b.auto_discover)
    }

    fn has(&self, permission: &str) -> bool {
        self.permissions.iter().any(|p| p == permission)
    }

    fn validate(&self) -> Result<()> {
        crate::resources::validate(&self.binaries, &self.permissions)?;
        crate::resources::validate_http(
            &self.http,
            &self.permissions,
            !self.jobs.is_empty() || self.provider.is_some() || self.has("http.direct"),
        )?;
        if self.jobs.len() > 64 || !self.jobs.is_empty() && !self.has("jobs.run") {
            return Err(Error::new(
                "invalid_manifest",
                "Job declarations require jobs.run and a maximum of 64 jobs",
            ));
        }
        for (job, schedule) in &self.jobs {
            if !valid_name(job) || !self.methods.contains(&format!("worker.{job}")) {
                return Err(Error::new("invalid_manifest", "Missing worker method"));
            }
            schedule.validate()?;
        }
        for (name, input) in &self.schemas {
            if !self.methods.contains(name) || !input.valid() {
                return Err(Error::new(
                    "invalid_manifest",
                    format!("Invalid input schema for {name}"),
                ));
            }
        }
        let unique = |items: &[String]| items.iter().collect::<BTreeSet<_>>().len() == items.len();
        if !valid_name(&self.id)
            || self.id != self.id.to_ascii_lowercase()
            || self.entries.server != "server.js"
            || semver::Version::parse(&self.version).is_err()
            || (self.methods.is_empty() && self.skills.is_none())
            || !self.methods.iter().all(|m| valid_name(m))
            || !unique(&self.methods)
            || !unique(&self.permissions)
        {
            return Err(Error::new(
                "invalid_manifest",
                "Invalid plugin identity, version, entry or method list",
            ));
        }
        if let Some(p) = self.permissions.iter().find(|p| !valid_permission(p)) {
            return Err(Error::new(
                "unsupported_permission",
                format!("Unsupported permission: {p}"),
            ));
        }
        if !self.migrations.is_empty() && !self.has("db.own") {
            return Err(denied());
        }
        skills::validate(self)?;
        admission::validate(self)?;
        context::validate(self)?;
        if self.has("peers.receive") != self.methods.iter().any(|name| name == "peer.handle") {
            return Err(Error::new(
                "invalid_manifest",
                "Invalid peer handler registration",
            ));
        }
        if self.tool.is_some() != self.methods.iter().any(|name| name == "tool.run")
            || (self.has("turn.ask") && self.tool.is_none())
            || self
                .tool
                .as_ref()
                .is_some_and(|tool| !tool.valid(self.has("turn.ask")) || self.provider.is_some())
        {
            return Err(Error::new("invalid_manifest", "Invalid tool registration"));
        }
        if self.provider.is_some() != self.has("provider.run")
            || self.provider.as_ref().is_some_and(|p| {
                p.id != self.id
                    || p.name.trim().is_empty()
                    || p.configured_key
                        .as_deref()
                        .is_some_and(|k| !self.has("values.own") || !valid_name(k))
                    || !["provider.run", "provider.respond"]
                        .iter()
                        .all(|m| self.methods.iter().any(|name| name == m))
            })
        {
            return Err(Error::new(
                "invalid_manifest",
                "Provider registration does not match exports",
            ));
        }
        Ok(())
    }
}

// Runtime registration never promotes an installed package to a trusted
// built-in. In-flight RPCs keep their exact generation alive via Arc.
pub(crate) struct Registry {
    pub(crate) trusted: RwLock<BTreeSet<String>>,
    scheduler: Option<(String, String)>,
    pub(crate) active: RwLock<BTreeMap<String, Arc<Plugin>>>,
}

impl Registry {
    pub(crate) fn get(&self, id: &str) -> Option<Arc<Plugin>> {
        self.active.read().unwrap().get(id).cloned()
    }

    pub(crate) fn contains_key(&self, id: &str) -> bool {
        self.trusted.read().unwrap().contains(id)
    }

    pub(crate) fn snapshot(&self) -> BTreeMap<String, Arc<Plugin>> {
        self.active.read().unwrap().clone()
    }
}

pub(crate) struct Prepared {
    names: BTreeSet<String>,
    fixed: Vec<Package>,
    scheduler: Option<(String, String)>,
}

// Admission must not open or migrate live plugin databases during a download.
pub(crate) fn prepare(entries: Vec<Value>, views: &mut crate::views::Views) -> Result<Prepared> {
    let mut names = BTreeSet::new();
    let mut tools = BTreeSet::new();
    let mut fixed = Vec::new();
    let mut scheduler = None;
    for data in entries {
        let package: Package = serde_json::from_value(data.clone())?;
        package.manifest.validate()?;
        if let Some(tool) = &package.manifest.tool
            && !tools.insert(tool.name.clone())
        {
            return Err(Error::new("invalid_manifest", "Duplicate tool name"));
        }
        if !names.insert(package.manifest.id.clone())
            || package.source.trim().is_empty()
            || package.source.len() > 1024 * 1024
        {
            return Err(Error::new(
                "invalid_package",
                "Duplicate plugin, empty or oversized server entry",
            ));
        }
        let unified = views.register_server(&package.manifest.id, data)?;
        if let Some(policy) = &package.manifest.queue_policy {
            if unified || scheduler.is_some() {
                return Err(Error::new(
                    "invalid_manifest",
                    "Queue policy must be a single fixed server plugin",
                ));
            }
            scheduler = Some((package.manifest.id.clone(), policy.method.clone()));
        }
        if !unified {
            fixed.push(package);
        }
    }
    views.finish_registration();
    Ok(Prepared {
        names,
        fixed,
        scheduler,
    })
}

impl Prepared {
    pub(crate) fn open(self, profile: &Path) -> Result<Registry> {
        let Self {
            names,
            fixed,
            scheduler,
        } = self;
        let root = profile.join("plugins");
        private_directory(&root)?;
        let mut plugins = BTreeMap::new();
        for package in fixed {
            plugins.insert(package.manifest.id.clone(), Arc::new(package.open(&root)?));
        }
        Ok(Registry {
            trusted: RwLock::new(names),
            scheduler,
            active: RwLock::new(plugins),
        })
    }
}

impl Package {
    fn open(self, root: &Path) -> Result<Plugin> {
        let Self {
            mut manifest,
            source,
        } = self;
        let storage = if manifest.has("db.own") || manifest.has("values.own") {
            let dir = root.join(&manifest.id);
            private_directory(&dir)?;
            for migration in &mut manifest.migrations {
                let obj = migration
                    .as_object_mut()
                    .ok_or_else(|| Error::invalid("Invalid migration"))?;
                obj.insert("packageVersion".into(), json!(manifest.version));
            }
            Some(PluginStorage::open(
                &dir.join("data.sqlite"),
                &Value::Array(std::mem::take(&mut manifest.migrations)),
            )?)
        } else {
            None
        };
        Ok(Plugin {
            unified: false,
            session_id: Mutex::new(crate::database::id()),
            manifest,
            storage,
            source,
        })
    }
}

pub(crate) fn community(folder: &Path, manifest: &str, source: String) -> Result<Plugin> {
    let manifest: Manifest = serde_json::from_str(manifest)?;
    let package = Package { manifest, source };
    check_community(&package)?;
    let root = folder.join("installations");
    private_directory(&root)?;
    package.open(&root)
}

fn check_community(package: &Package) -> Result<()> {
    let Package { manifest, source } = package;
    manifest.validate()?;
    // Community packages execute in the isolated JS worker. Native code,
    // secret bindings, provider and persistent worker registration are local only.
    if source.trim().is_empty()
        || source.len() > 1024 * 1024
        || manifest.id.starts_with("inf.")
        || manifest.tool.is_some()
        || manifest.optional
        || manifest.permissions.iter().any(|p| {
            !matches!(
                p.as_str(),
                "db.own"
                    | "values.own"
                    | "skills.provide"
                    | "chats.read"
                    | "chats.write"
                    | "messages.read"
                    | "turns.read"
                    | "turns.write"
            ) && !p.starts_with("rpc:")
        })
    {
        return Err(denied());
    }
    Ok(())
}

pub(crate) fn check_unified(data: &Value, base: Option<&Value>) -> Result<()> {
    let package: Package = serde_json::from_value(data.clone())?;
    let Some(base) = base else {
        return check_community(&package);
    };
    package.manifest.validate()?;
    let old = &base["manifest"];
    let new = &data["manifest"];
    if package.source.trim().is_empty()
        || package.source.len() > 1024 * 1024
        || [
            "binaries",
            "provider",
            "http",
            "jobs",
            "optional",
            "context",
            "admission",
            "queuePolicy",
        ]
        .iter()
        .any(|k| new[*k] != old[*k])
        || old["tool"]["name"] != new["tool"]["name"]
        || old["tool"]["fallbackFor"] != new["tool"]["fallbackFor"]
        || new["permissions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| !old["permissions"].as_array().unwrap().contains(p))
    {
        return Err(denied());
    }
    Ok(())
}

pub(crate) fn open_fixed(profile: &Path, data: &Value) -> Result<Plugin> {
    let package: Package = serde_json::from_value(data.clone())?;
    package.open(&profile.join("plugins"))
}

pub(crate) fn open_unified(root: &Path, data: &Value, required: bool) -> Result<Plugin> {
    let mut package: Package = serde_json::from_value(data.clone())?;
    package.manifest.optional = !required;
    if let Some(provider) = &mut package.manifest.provider {
        provider.optional = !required;
    }
    let mut plugin = package.open(root)?;
    plugin.unified = true;
    Ok(plugin)
}

impl Core {
    pub(crate) fn plugin_info(&self, c: &rusqlite::Connection) -> Result<Vec<Value>> {
        let extra = self.0.market.packages();
        self.0
            .plugins
            .snapshot()
            .values()
            .map(AsRef::as_ref)
            .chain(extra.iter().map(AsRef::as_ref))
            .map(|plugin| {
                let m = &plugin.manifest;
                let required = !plugin.optional();
                let enabled = required || Self::enabled(c, &m.id)?;
                let configured =
                    m.provider.is_none() || self.provider_configured(c, &m.id, plugin)?;
                let binding_revision = if !m.binaries.is_empty() {
                    Self::binding_revision(c, &m.id)?
                } else {
                    0
                };
                let methods = m
                    .methods
                    .iter()
                    .filter(|name| {
                        !name.starts_with("provider.")
                            && !name.starts_with("worker.")
                            && *name != "tool.run"
                            && *name != "peer.handle"
                            && !m.is_admission(name)
                            && !m.is_scheduler(name)
                            && !m.is_context_method(name)
                    })
                    .collect::<Vec<_>>();
                let provider = m
                    .provider
                    .as_ref()
                    .map(|p| json!({"id": p.id, "name": p.name}));
                let mut info = json!({
                    "id": m.id,
                    "version": m.version,
                    "permissions": m.permissions,
                    "schemas": m.schemas,
                    "jobs": m.jobs,
                    "http": m.http,
                    "enabled": enabled,
                    "required": required,
                    "configured": configured,
                    "bindingRevision": binding_revision,
                    "methods": methods,
                    "provider": provider,
                });
                if self.0.official.active() > 0 && m.id.starts_with("inf.") {
                    info["official"] = json!(true);
                }
                if plugin.unified {
                    info["unified"] = json!(true);
                }
                if enabled && let Some(skills) = &m.skills {
                    info["skills"] = json!(
                        skills
                            .iter()
                            .map(skills::Definition::summary)
                            .collect::<Vec<_>>()
                    );
                }
                // Forward only declared presentation fields. Runtime state and
                // permissions always come from the loaded package and Core.
                for (field, value) in [
                    ("name", json!(m.name)),
                    ("description", json!(m.description)),
                    ("author", json!(m.author)),
                    ("category", json!(m.category)),
                    ("icon", json!(m.icon)),
                    ("usage", json!(m.usage)),
                    ("readme", json!(m.readme)),
                    ("keywords", json!(m.keywords)),
                    ("screenshots", json!(m.screenshots)),
                ] {
                    if !value.is_null() {
                        info[field] = value;
                    }
                }
                Ok(info)
            })
            .collect()
    }

    pub(crate) fn enabled(c: &rusqlite::Connection, id: &str) -> Result<bool> {
        Ok(!c
            .prepare_cached("SELECT 1 FROM disabled_plugins WHERE id=?")?
            .exists([id])?)
    }

    pub(crate) fn require_enabled(&self, c: &rusqlite::Connection, id: &str) -> Result<()> {
        if self.0.plugins.get(id).is_some_and(|p| p.optional()) && !Self::enabled(c, id)? {
            return Err(Error::new(
                "plugin_disabled",
                "Enable this plugin in Plugins first",
            ));
        }
        Ok(())
    }

    pub(crate) fn enable_plugin(&self, p: &Value) -> Result<Value> {
        let id = crate::entities::field(p, "id")?;
        let enabled = p["enabled"]
            .as_bool()
            .ok_or_else(|| Error::invalid("Expected enabled flag"))?;
        let plugin = self
            .0
            .plugins
            .get(id)
            .ok_or_else(|| Error::new("plugin_not_found", "Unknown plugin"))?;
        if !plugin.optional() {
            return Err(Error::new("plugin_required", "This plugin is required"));
        }
        let admission = plugin.manifest.admission.is_some();
        let gate = admission.then(|| self.admission_lock()).transpose()?;
        let result = self.0.db.write(|c| {
            let result = json!({"id": id, "enabled": enabled});
            if Self::enabled(c, id)? == enabled {
                return Ok(result);
            }
            if enabled {
                c.execute("DELETE FROM disabled_plugins WHERE id=?", [id])?;
            } else {
                Self::check_plugin_idle(c, id)?;
                if plugin.unified && Arc::strong_count(&plugin) > 2 {
                    return Err(Error::new("plugin_busy", "In-flight RPC"));
                }
                c.execute("INSERT INTO disabled_plugins(id) VALUES(?)", [id])?;
                self.stop_lan(c, id)?;
                // Invalidate pending decisions and in-flight callbacks before re-enabling.
                plugin.revoke_session();
            }
            if plugin.unified {
                c.execute(
                    "INSERT INTO view_packages(id,enabled) VALUES(?,?)
                           ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled",
                    rusqlite::params![id, enabled],
                )?;
                crate::database::emit(c, "view.changed", &result)?;
            }
            crate::database::emit(c, "plugin.changed", &result)?;
            Ok(result)
        })?;
        drop(gate);
        if !enabled {
            self.0.resources.idle.discard_plugin(id);
        }
        if admission {
            self.wake_turns();
        }
        Ok(result)
    }

    pub(crate) fn plugin_busy(c: &rusqlite::Connection, id: &str) -> Result<bool> {
        let mut active_work = c.prepare(
            "SELECT 1 FROM turns
               WHERE provider_id=?1 AND status IN ('running','waiting_for_input')
             UNION ALL SELECT 1 FROM pending_turns WHERE provider_id=?1
             UNION ALL SELECT 1 FROM job_runs WHERE plugin=?1 AND status IN ('running','transferring','staged')
             UNION ALL SELECT 1 FROM job_runs r JOIN job_transfers t ON t.run_id=r.id
                WHERE r.plugin=?1 AND r.status='transferred' AND t.direction='out' AND t.acknowledged=0",
        )?;
        Ok(active_work.exists([id])?)
    }

    pub(crate) fn check_plugin_idle(c: &rusqlite::Connection, id: &str) -> Result<()> {
        if Self::plugin_busy(c, id)? {
            return Err(Error::new(
                "plugin_busy",
                "Finish active work and remove queued messages before disabling this plugin",
            ));
        }
        Ok(())
    }

    pub(crate) fn require_provider(&self, c: &rusqlite::Connection, id: &str) -> Result<()> {
        self.require_enabled(c, id)?;

        if self
            .0
            .plugins
            .get(id)
            .is_some_and(|p| p.manifest.provider.is_some())
        {
            Ok(())
        } else {
            Err(Error::new(
                "provider_unavailable",
                "Provider is not registered",
            ))
        }
    }

    pub(crate) fn provider_call(
        &self,
        provider: &str,
        turn_id: &str,
        method: &str,
        mut params: Value,
    ) -> Result<Value> {
        self.require_provider(&*self.0.db.read()?, provider)?;
        self.add_turn_context(turn_id, provider, &mut params)?;
        self.invoke_method(
            Request {
                plugin: provider.into(),
                method: method.into(),
                params,
            },
            &[],
            Invocation::Provider(turn_id),
        )
    }

    pub(crate) fn invoke(&self, request: Request, ancestors: &[String]) -> Result<Value> {
        self.invoke_method(request, ancestors, Invocation::Rpc(RpcScope::default()))
    }

    pub(crate) fn receive_plugin_call(
        &self,
        peer: &inf_transport::Peer,
        plugin: &str,
        params: Value,
    ) -> Result<Value> {
        if !self.0.plugins.contains_key(plugin) || !params.is_object() {
            return Err(denied());
        }
        self.invoke_method(
            Request {
                plugin: plugin.into(),
                method: "peer.handle".into(),
                params: json!({"peer":peer,"params":params}),
            },
            &[format!("device:{}", peer.device_id)],
            Invocation::Peer,
        )
    }

    pub(crate) fn worker_call(&self, plugin: &str, job: &str, params: Value) -> Result<Value> {
        self.require_job(plugin, job)?;
        self.invoke_method(
            Request {
                plugin: plugin.into(),
                method: format!("worker.{job}"),
                params,
            },
            &[],
            Invocation::Worker,
        )
    }

    fn invoke_method(
        &self,
        request: Request,
        ancestors: &[String],
        invocation: Invocation<'_>,
    ) -> Result<Value> {
        let Request {
            plugin: id,
            method,
            params,
        } = request;
        if !params.is_object() {
            return Err(Error::invalid("Expected plugin params object"));
        }
        if ancestors.len() >= 8 || ancestors.contains(&id) {
            return Err(Error::new("rpc_cycle", "RPC cycle or depth limit"));
        }
        let worker = matches!(invocation, Invocation::Worker);
        let turn_id = match invocation {
            Invocation::Provider(turn) => Some(turn),
            _ => None,
        };
        if method.starts_with("provider.") != turn_id.is_some()
            || method.starts_with("worker.") != worker
            || (method == "tool.run") != matches!(invocation, Invocation::Tool { .. })
            || (method == "peer.handle") != matches!(invocation, Invocation::Peer)
        {
            return Err(denied());
        }
        let plugin = self
            .0
            .plugins
            .get(&id)
            .or_else(|| self.0.market.plugin(&id))
            .ok_or_else(|| Error::new("plugin_not_found", "Unknown plugin"))?;
        let context = matches!(invocation, Invocation::Context);
        let admission = matches!(invocation, Invocation::Admission);
        let schedule = matches!(invocation, Invocation::Schedule);
        if plugin.manifest.is_context_method(&method) != context
            || plugin.manifest.is_admission(&method) != admission
            || plugin.manifest.is_scheduler(&method) != schedule
        {
            return Err(denied());
        }
        // A tool's public controls belong to clients, including paired devices.
        // A nested plugin call cannot stand in for the user making a decision.
        if plugin.manifest.tool.is_some()
            && matches!(invocation, Invocation::Rpc(_))
            && ancestors.iter().any(|id| !id.starts_with("device:"))
        {
            return Err(denied());
        }
        let session_id = {
            let c = self.0.db.read()?;
            self.require_enabled(&c, &id)?;
            plugin.session_id()
        };
        if !plugin.manifest.methods.contains(&method) {
            return Err(Error::new("method_not_found", "Method is not exported"));
        }
        if let Some(schema) = plugin.manifest.schemas.get(&method) {
            schema.check(&params)?;
        }
        let m = &plugin.manifest;
        let mut res = self.0.resources.session(
            self,
            &m.id,
            &m.version,
            &m.binaries,
            &m.permissions,
            turn_id.map(|turn| (turn, session_id.as_str())),
        );
        let timeout = if turn_id.is_some() {
            inf_plugin_host::PROVIDER_WATCHDOG
        } else if context || admission || schedule {
            Duration::from_secs(2)
        } else if matches!(invocation, Invocation::Tool { .. }) && m.has("turn.ask") {
            inf_plugin_host::TOOL_WATCHDOG
        } else if m.binaries.is_empty()
            && m.tool.is_none()
            && m.http.is_empty()
            && !m.has("companion.request")
        {
            Duration::from_secs(5)
        } else {
            Duration::from_secs(35)
        };
        let mut chain = ancestors.to_vec();
        chain.push(id);
        let scope = match invocation {
            Invocation::Worker | Invocation::Peer => RpcScope {
                worker: Some(&m.id),
                skill: None,
                peer: matches!(invocation, Invocation::Peer),
            },
            Invocation::Rpc(scope) => scope,
            _ => RpcScope::default(),
        };
        if let Some(skill) = scope.skill {
            skill.check(self)?;
        }
        let mut tools = turn_id.map(|turn| {
            tools::Session::new(
                turn,
                &m.id,
                m.provider.as_ref().is_some_and(|p| p.native_questions),
                res.deadline(),
            )
        });
        let output = inf_plugin_host::invoke_with_timeout(
            &self.0.worker,
            &plugin.source,
            &method,
            params,
            timeout,
            |op, args| {
                // Scheduling is a pure function of an immutable host snapshot.
                if schedule {
                    return Err(json!(denied()));
                }
                if let Some(skill) = scope.skill {
                    skill.check(self).map_err(|e| json!(e))?;
                }
                if plugin.optional() && session_id != *plugin.session_id.lock().unwrap() {
                    return Err(json!(denied()));
                }
                if op == "runtime.sessionId" {
                    return Ok(json!(session_id));
                }
                if matches!(op, "lan.status" | "lan.configure") {
                    // A remote device can inspect status, but neither a phone
                    // nor nested RPC, job, provider or tool may expose a port.
                    let local = ancestors.is_empty();
                    let phone = matches!(ancestors, [origin] if origin.starts_with("device:"));
                    if !plugin.manages_lan()
                        || !matches!(invocation, Invocation::Rpc(_))
                        || scope.skill.is_some()
                        || scope.worker.is_some()
                        || !(local || phone && op == "lan.status")
                    {
                        return Err(json!(denied()));
                    }
                    return self.lan(&m.id, op, args, local).map_err(|e| json!(e));
                }
                // Admission runs under the scheduler lock. Never let a policy
                // re-enter scheduling or change state while deciding.
                if (context || admission) && !matches!(op, "db.get" | "db.all" | "values.get") {
                    return Err(json!(denied()));
                }
                if matches!(op, "turn.tools" | "turn.callTool" | "turn.skills") {
                    return tools
                        .as_mut()
                        .ok_or_else(denied)
                        .and_then(|session| session.call(self, op, args, &chain))
                        .map_err(|e| json!(e));
                }
                if let Invocation::Tool { turn, provider, .. } = invocation {
                    tools::active_chat(self, turn, provider, Some(&m.id)).map_err(|e| json!(e))?;
                }
                if op == "turn.ask" {
                    let (turn, deadline) = match invocation {
                        Invocation::Provider(turn) => (turn, res.deadline()),
                        Invocation::Tool { turn, deadline, .. } if m.has("turn.ask") => {
                            (turn, deadline)
                        }
                        _ => return Err(json!(denied())),
                    };
                    return self
                        .ask_until(turn, &args, deadline, || {
                            session_id == *plugin.session_id.lock().unwrap()
                        })
                        .map_err(|e| json!(e));
                }
                let direct = matches!(invocation, Invocation::Rpc(_))
                    && ancestors.iter().all(|id| id.starts_with("device:"))
                    && scope.skill.is_none()
                    && scope.worker.is_none();
                if op.starts_with("peers.") {
                    if !(direct || worker || matches!(invocation, Invocation::Tool { .. })) {
                        return Err(json!(denied()));
                    }
                    return match op {
                        "peers.list" if m.has("peers.read") => self.plugin_peers(),
                        "peers.call" if m.has("peers.call") => self.plugin_peer_call(&m.id, &args),
                        _ => Err(denied()),
                    }
                    .map_err(|e| json!(e));
                }
                if op.starts_with("companion.") {
                    if !m.has("companion.request")
                        || !(direct || turn_id.is_some())
                        || (op != "companion.request"
                            && !(direct && ancestors.is_empty() && m.has("companion.interactive")))
                    {
                        return Err(json!(denied()));
                    }
                    return res
                        .companion(&method, &session_id, op, args)
                        .map_err(|e| json!(e));
                }
                if op == "http.request"
                    && (worker || turn_id.is_some() || (direct && m.has("http.direct")))
                {
                    return res.http(&m.http, args).map_err(|e| json!(e));
                }
                // A CLI bound to the local account for a client action
                // cannot be used indirectly by a tool, job or nested RPC.
                if op.starts_with("process.")
                    && !direct
                    && turn_id.is_none()
                    && (plugin.unified || m.provider.is_none())
                    && m.has_discoverable_cli()
                {
                    return Err(json!(denied()));
                }
                if op.starts_with("process.") || op.starts_with("secrets.") {
                    return res.call(op, args).map_err(|e| json!(e));
                }
                let mut args = args;
                if op == "turn.image" && args["data"].is_object() {
                    res.expand_image(&mut args).map_err(|e| json!(e))?;
                }
                self.callback(&plugin, op, args, &chain, turn_id, scope)
                    .map_err(|e| json!(e))
            },
        )
        .map_err(|e| {
            Error::new(
                e["code"].as_str().unwrap_or("plugin_error"),
                e["message"].as_str().unwrap_or("Plugin failed"),
            )
        })?;
        // A pure JS method may finish without another host callback. Do not
        // release its result if the turn closed or the skill was revoked.
        if let Some(skill) = scope.skill {
            skill.check(self)?;
        }
        if matches!(invocation, Invocation::Tool { .. })
            && session_id != *plugin.session_id.lock().unwrap()
        {
            return Err(denied());
        }
        if turn_id.is_some() && output["status"] == "completed" {
            res.keep_alive();
        }
        Ok(output)
    }

    fn callback(
        &self,
        plugin: &Plugin,
        method: &str,
        params: Value,
        chain: &[String],
        turn_id: Option<&str>,
        scope: RpcScope<'_>,
    ) -> Result<Value> {
        let permission = match method {
            "providers.list" => "providers.read",
            "files.list" | "files.read" => "files.read",
            "files.write" => "files.write",
            "git.branch" | "git.origin" | "git.status" | "git.diff" | "git.history" => "git.read",
            "projects.list" => "projects.read",
            "projects.create" | "projects.scratch" => "projects.write",
            "workspaces.list" => "workspaces.read",
            "workspaces.create" => "workspaces.create",
            "workspaces.attach" => "workspaces.write",
            "chats.create" | "chats.rename" | "chats.update" | "chats.fork" => "chats.write",
            "chats.createChild" if plugin.manifest.has("chats.read") => "chats.write",
            "chats.get" | "chats.list" => "chats.read",
            "messages.page" | "messages.list" | "turns.attachments" | "messages.forward" => {
                "messages.read"
            }
            "turns.steer"
            | "turns.retry"
            | "turns.start"
            | "turns.queue"
            | "turns.stageAttachment"
            | "turns.dequeue"
            | "turns.cancel"
            | "turns.respond" => "turns.write",
            "turns.get" | "turns.queued" | "turns.last" => "turns.read",
            "turn.steered" | "turn.delta" | "turn.report" | "turn.image" | "turn.history" => {
                "provider.run"
            }
            "jobs.list" | "jobs.next" | "jobs.pause" | "jobs.run" | "jobs.enqueue"
            | "jobs.cancel" => "jobs.run",
            "db.run" | "db.batch" | "db.get" | "db.all" => "db.own",
            "values.set" | "values.get" => "values.own",
            "rpc.call" => {
                let call: Request = serde_json::from_value(params)?;
                if !plugin
                    .manifest
                    .has(&format!("rpc:{}/{}", call.plugin, call.method))
                {
                    return Err(denied());
                }
                return self.invoke_method(call, chain, Invocation::Rpc(scope));
            }
            _ => return Err(denied()),
        };
        if !plugin.manifest.has(permission) {
            return Err(denied());
        }
        // Community and model-initiated calls cannot elevate a native session's
        // access or approve prompts by going through a trusted plugin.
        let untrusted = chain
            .iter()
            .find(|id| !id.starts_with("device:") && !self.0.plugins.contains_key(id));
        if (untrusted.is_some() || scope.skill.is_some() || scope.peer)
            && ((matches!(method, "turns.start" | "turns.queue")
                && params.get("permission").is_some_and(|v| v != "read-only"))
                || matches!(method, "turns.respond" | "turns.steer" | "turns.retry"))
        {
            return Err(denied());
        }
        // Descendant turns are restricted to the originating plugin's tools.
        let tool_owner = untrusted
            .map(String::as_str)
            .or(scope.worker)
            .or_else(|| scope.skill.as_ref().map(skills::Scope::plugin));
        match method {
            _ if matches!(permission, "files.read" | "files.write" | "git.read") => {
                self.workspace_files(method, &params)
            }
            "providers.list" => {
                let c = self.0.db.read()?;
                let mut providers = vec![];
                for plugin in self.0.plugins.snapshot().values() {
                    if let Some(p) = &plugin.manifest.provider {
                        providers.push(json!({
                            "id": p.id, "name": p.name,
                            "enabled": !plugin.optional() || Self::enabled(&c, &p.id)?,
                            "configured": self.provider_configured(&c, &p.id, plugin)?,
                        }));
                    }
                }
                Ok(Value::Array(providers))
            }
            "messages.page" if !plugin.manifest.has("turns.read") => Err(denied()),
            "messages.forward"
                if plugin.manifest.has("turns.write") && plugin.manifest.has("chats.read") =>
            {
                self.forward(&params, &chain.join("/"))
            }
            "messages.forward" => Err(denied()),
            "chats.fork"
                if !plugin.manifest.has("messages.read") || !plugin.manifest.has("turns.read") =>
            {
                Err(denied())
            }
            "chats.fork" => self.fork(&params, &chain.join("/")),
            "turns.stageAttachment" => self.stage_attachment(&params, &chain.join("/")),
            "turns.start" | "turns.queue" => self.start(
                &params,
                &chain.join("/"),
                method == "turns.queue",
                tool_owner,
            ),
            "chats.create" | "chats.createChild" => {
                let mut args = params;
                args["initiator"] = json!(chain.join("/"));
                self.entity(method, &args)
            }
            "turns.steer" => self.steer(&params, &chain.join("/")),
            "turns.retry"
                if plugin.manifest.has("messages.read") && plugin.manifest.has("turns.read") =>
            {
                self.retry(&params, &chain.join("/"), tool_owner)
            }
            "turns.retry" => Err(denied()),
            "turn.history" => {
                let turn = turn_id.ok_or_else(denied)?;
                if !params.as_object().is_some_and(|p| p.is_empty()) {
                    return Err(Error::invalid("turn.history takes no arguments"));
                }
                self.provider_history(turn, &plugin.manifest.id)
            }
            "turn.steered" => self.steered(turn_id.ok_or_else(denied)?, &params),
            "turn.report" => self.report(turn_id.ok_or_else(denied)?, &params),
            "turn.image" => self.image(turn_id.ok_or_else(denied)?, &params),
            "turns.cancel" => self.cancel(&params),
            "turns.respond" => self.respond(&params),
            "turn.delta" => self.delta(turn_id.ok_or_else(denied)?, &params),
            _ if permission == "jobs.run" => self.jobs(method, params, Some(&plugin.manifest.id)),
            _ if matches!(permission, "db.own" | "values.own") => {
                let write = matches!(method, "db.run" | "db.batch" | "values.set");
                let admission = write && plugin.manifest.admission.is_some();
                let gate = admission.then(|| self.admission_lock()).transpose()?;
                let result = plugin
                    .storage
                    .as_ref()
                    .ok_or_else(denied)?
                    .call(method, params)?;
                if write {
                    self.0.db.write(|conn| {
                        crate::database::emit(
                            conn,
                            "plugin.changed",
                            json!({"plugin":plugin.manifest.id}),
                        )
                    })?;
                }
                drop(gate);
                if admission {
                    self.wake_turns();
                }
                Ok(result)
            }
            _ => self.entity(method, &params),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest(id: &str) -> Value {
        json!({
            "id": id, "version": "1.0.0", "entries": {"server": "server.js"},
            "permissions": [], "methods": ["run"],
        })
    }

    #[test]
    fn plugin_metadata_survives_snapshot_and_list() -> Result<()> {
        let metadata = json!({
            "name": "Reader", "description": "Read notes", "author": "Alice",
            "category": "Tools", "icon": "icon.svg", "usage": "Select a note.",
            "readme": "README.md", "keywords": ["notes", "reader"],
            "screenshots": { "en": ["en.png"], "ru": ["ru.png"] },
        });
        let mut localized = manifest("alice.reader");
        localized
            .as_object_mut()
            .unwrap()
            .extend(metadata.as_object().unwrap().clone());
        let mut shared = manifest("alice.shared");
        shared["screenshots"] = json!(["preview.png"]);
        let packages = [localized, shared, manifest("alice.legacy")]
            .map(|manifest| json!({"manifest": manifest, "source": "export default () => null"}));
        let profile = std::env::temp_dir().join(format!("inf-plugins-{}", crate::database::id()));
        private_directory(&profile)?;
        let catalog = profile.join("plugins.json");
        std::fs::write(&catalog, serde_json::to_vec(&packages)?)?;
        let core = Core::open(&profile, std::env::current_exe()?, &catalog)?;
        let list = core.call("plugins.list", json!({}))?;
        assert_eq!(list, core.call("state.snapshot", json!({}))?["plugins"]);
        let by_id = |id: &str| {
            list.as_array()
                .unwrap()
                .iter()
                .find(|p| p["id"] == id)
                .unwrap()
        };
        for (key, value) in metadata.as_object().unwrap() {
            assert_eq!(by_id("alice.reader").get(key), Some(value));
            assert_eq!(by_id("alice.legacy").get(key), None);
        }
        assert_eq!(by_id("alice.shared")["screenshots"], json!(["preview.png"]));
        Ok(())
    }

    #[test]
    fn metadata_does_not_allow_unknown_or_mistyped_fields() {
        for (key, value) in [
            ("enabled", json!(false)),
            ("name", json!(123)),
            ("keywords", json!("reader")),
            ("screenshots", json!({"en":"preview.png"})),
        ] {
            let mut input = manifest("alice.example");
            input[key] = value;
            assert!(serde_json::from_value::<Manifest>(input).is_err(), "{key}");
        }
    }
}
