use crate::{Core, Error, Result, database::private_directory, plugin_storage::PluginStorage};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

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
    entries: Entries,
    permissions: Vec<String>,
    methods: Vec<String>,
    provider: Option<Provider>,
    #[serde(default)]
    migrations: Vec<Value>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Entries {
    server: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Provider {
    id: String,
    name: String,
}

pub(crate) struct Plugin {
    manifest: Manifest,
    source: String,
    storage: Option<PluginStorage>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    plugin: String,
    method: String,
    params: Value,
}

fn valid_name(s: &str) -> bool {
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
    matches!(
        s,
        "projects.write"
            | "workspaces.write"
            | "chats.read"
            | "chats.write"
            | "messages.read"
            | "turns.read"
            | "turns.write"
            | "db.own"
            | "values.own"
            | "provider.run"
    ) || s
        .strip_prefix("rpc:")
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
    fn has(&self, permission: &str) -> bool {
        self.permissions.iter().any(|p| p == permission)
    }

    fn validate(&self) -> Result<()> {
        let unique = |items: &[String]| items.iter().collect::<BTreeSet<_>>().len() == items.len();
        if !valid_name(&self.id)
            || self.id != self.id.to_ascii_lowercase()
            || self.entries.server != "server.js"
            || semver::Version::parse(&self.version).is_err()
            || self.methods.is_empty()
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
        if self.provider.is_some() != self.has("provider.run")
            || self.provider.as_ref().is_some_and(|p| {
                p.id != self.id
                    || p.name.trim().is_empty()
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

pub(crate) type Registry = BTreeMap<String, Plugin>;

pub(crate) fn load(profile: &Path, catalog: &Path) -> Result<Registry> {
    let mut entries: Vec<Package> = serde_json::from_slice(&std::fs::read(catalog)?)?;
    let mut names = BTreeSet::new();
    for package in &entries {
        package.manifest.validate()?;
        if !names.insert(&package.manifest.id)
            || package.source.trim().is_empty()
            || package.source.len() > 1024 * 1024
        {
            return Err(Error::new(
                "invalid_package",
                "Duplicate plugin, empty or oversized server entry",
            ));
        }
    }
    let root = profile.join("plugins");
    private_directory(&root)?;
    let mut plugins = Registry::new();
    for Package {
        mut manifest,
        source,
    } in entries.drain(..)
    {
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
        plugins.insert(
            manifest.id.clone(),
            Plugin {
                manifest,
                storage,
                source,
            },
        );
    }
    Ok(plugins)
}

impl Core {
    pub(crate) fn plugin_info(&self) -> Vec<Value> {
        self.0.plugins.values().map(|plugin|{
            let m=&plugin.manifest;
            json!({"id":m.id,"version":m.version,"permissions":m.permissions,
                   "methods":m.methods.iter().filter(|name| !name.starts_with("provider.")).collect::<Vec<_>>(),
                   "provider":m.provider.as_ref().map(|p|json!({"id":p.id,"name":p.name}))})
        }).collect()
    }

    pub(crate) fn require_provider(&self, id: &str) -> Result<()> {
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
        params: Value,
    ) -> Result<Value> {
        self.require_provider(provider)?;
        self.invoke(
            Request {
                plugin: provider.into(),
                method: method.into(),
                params,
            },
            &[],
            Some(turn_id),
        )
    }

    pub(crate) fn invoke(
        &self,
        request: Request,
        ancestors: &[String],
        turn_id: Option<&str>,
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
        if method.starts_with("provider.") && turn_id.is_none() {
            return Err(denied());
        }
        let plugin = self
            .0
            .plugins
            .get(&id)
            .ok_or_else(|| Error::new("plugin_not_found", "Unknown plugin"))?;
        if !plugin.manifest.methods.contains(&method) {
            return Err(Error::new("method_not_found", "Method is not exported"));
        }
        let mut chain = ancestors.to_vec();
        chain.push(id);
        inf_plugin_host::invoke(
            &self.0.worker,
            &plugin.source,
            &method,
            params,
            |op, args| {
                self.callback(plugin, op, args, &chain, turn_id)
                    .map_err(|e| json!(e))
            },
        )
        .map_err(|e| {
            Error::new(
                e["code"].as_str().unwrap_or("plugin_error"),
                e["message"].as_str().unwrap_or("Plugin failed"),
            )
        })
    }

    fn callback(
        &self,
        plugin: &Plugin,
        method: &str,
        params: Value,
        chain: &[String],
        turn_id: Option<&str>,
    ) -> Result<Value> {
        let permission = match method {
            "projects.create" => "projects.write",
            "workspaces.attach" => "workspaces.write",
            "chats.create" | "chats.rename" => "chats.write",
            "chats.get" | "chats.list" => "chats.read",
            "messages.list" => "messages.read",
            "turns.start" | "turns.cancel" | "turns.respond" => "turns.write",
            "turns.get" => "turns.read",
            "turn.delta" => "provider.run",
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
                return self.invoke(call, chain, None);
            }
            _ => return Err(denied()),
        };
        if !plugin.manifest.has(permission) {
            return Err(denied());
        }
        match method {
            "turns.start" => self.start(&params, &chain.join("/")),
            "turns.cancel" => self.cancel(&params),
            "turns.respond" => self.respond(&params),
            "turn.delta" => self.delta(turn_id.ok_or_else(denied)?, &params),
            _ if matches!(permission, "db.own" | "values.own") => plugin
                .storage
                .as_ref()
                .ok_or_else(denied)?
                .call(method, params),
            _ => self.entity(method, &params),
        }
    }
}
