//! Unsigned code enters only through a native folder confirmation. Its storage
//! tag, delivery format and capabilities are distinct from publisher envelopes.
use super::{
    Core, Error, MAX_ARCHIVE, MAX_RELEASE, Release, Result, Version, Views, invalid, plugins,
};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

const PREFIX: &str = "isolated-v1:";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Package {
    format: String,
    manifest: Value,
    js: String,
    css: String,
    server: Option<String>,
}

fn invalid_source() -> Error {
    Error::new(
        "plugin_folder",
        "Invalid isolated plugin. Check the ID, version, entry points, UI API and declared slots.",
    )
}

fn strings(value: &Value, max: usize, allowed: impl Fn(&str) -> bool) -> Result<Vec<&str>> {
    let list = value.as_array().ok_or_else(invalid_source)?;
    let mut seen = BTreeSet::new();
    if list.len() > max {
        return Err(invalid_source());
    }
    list.iter()
        .map(|value| {
            let s = value.as_str().ok_or_else(invalid_source)?;
            if !allowed(s) || !seen.insert(s) {
                return Err(Error::new(
                    "permission_denied",
                    "Unsupported or duplicate plugin permission, slot or method.",
                ));
            }
            Ok(s)
        })
        .collect()
}

fn slot(s: &str) -> bool {
    s.split_once("/v").is_some_and(|(name, version)| {
        plugins::valid_name(name)
            && !matches!(name, "app.root" | "ui.navigation" | "ui.page")
            && (1..=3).contains(&version.len())
            && !version.starts_with('0')
            && version.bytes().all(|c| c.is_ascii_digit())
    })
}

fn view_permission(permission: &str, id: &str, methods: &[&str]) -> bool {
    matches!(
        permission,
        "identity.read"
            | "chats.read"
            | "messages.read"
            | "projects.read"
            | "workspaces.read"
            | "turns.read"
            | "composer.insertText"
    ) || permission
        .strip_prefix("rpc:")
        .and_then(|rpc| rpc.split_once('/'))
        .is_some_and(|(plugin, method)| plugin == id && methods.contains(&method))
}

impl Views {
    // Only the native installer and persisted selections call this. In
    // particular, catalog files always go through the publisher verifier.
    fn isolated(&self, raw: &str) -> Result<Release> {
        if raw.len() > MAX_ARCHIVE {
            return Err(invalid_source());
        }
        let Package {
            format,
            manifest: source,
            js,
            css,
            server,
        } = serde_json::from_str(raw).map_err(|_| invalid_source())?;
        let id = source["id"].as_str().ok_or_else(invalid_source)?;
        if id.starts_with("inf.")
            || self.reserved.contains(id)
            || self.bundled.contains_key(id)
            || self.retired.contains(id)
        {
            return Err(Error::new(
                "view_reserved",
                "Choose a community plugin with its own ID.",
            ));
        }
        let version = Version::parse(source["version"].as_str().ok_or_else(invalid_source)?)
            .map_err(|_| invalid_source())?;
        let requires = &source["requires"];
        let entries = &source["entries"];
        if format != "inf.isolated.v1"
            || js.trim().is_empty()
            || source.to_string().len() > 32768
            || !plugins::valid_name(id)
            || !id.contains('.')
            || id != id.to_ascii_lowercase()
            || !version.pre.is_empty()
            || !version.build.is_empty()
            || version.major.max(version.minor).max(version.patch) > 99_999_999
            || requires["uiApi"] != "^1.0.0"
            || requires.as_object().is_none_or(|o| o.len() != 2)
            || !entries["view"].is_string()
            || entries.as_object().is_none_or(|o| {
                o.iter().any(|(key, value)| {
                    !matches!(key.as_str(), "view" | "style" | "server") || !value.is_string()
                })
            })
            || entries.get("server").is_some() != server.is_some()
            || server.is_some() != source.get("viewPermissions").is_some()
        {
            return Err(invalid_source());
        }
        strings(&requires["slots"], 32, slot)?;
        // Reconstruct rather than merging untrusted fields into a catalog
        // entry. Author-supplied flags cannot affect lifecycle or ownership.
        let mut metadata = json!({"id": id, "version": version.to_string()});
        for (key, value) in source.as_object().ok_or_else(invalid_source)? {
            match key.as_str() {
                "id" | "version" | "entries" | "requires" | "permissions" => {}
                "methods" | "viewPermissions" | "schemas" | "migrations" if server.is_some() => {}
                "icon"
                    if value
                        .as_str()
                        .and_then(|s| s.strip_prefix("ph:"))
                        .is_some_and(|s| {
                            (1..=80).contains(&s.len())
                                && s.bytes().all(|c| {
                                    c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-'
                                })
                        }) =>
                {
                    metadata[key] = value.clone();
                }
                "name" | "description" | "author" | "usage" | "category"
                    if value.as_str().is_some_and(|s| s.len() <= 2048) =>
                {
                    metadata[key] = value.clone();
                }
                "keywords" => {
                    strings(value, 32, |s| s.len() <= 80)?;
                    metadata[key] = value.clone();
                }
                _ => return Err(invalid_source()),
            }
        }
        let mut manifest = metadata.clone();
        manifest["requires"] = requires.clone();
        let mut payload = json!({"js":js,"css":css});
        let backend = if let Some(program) = server {
            let methods = strings(&source["methods"], 32, plugins::valid_name)?;
            // A write to a turn can start a provider with access to the
            // user's working directory. Folder code only writes its own data.
            strings(&source["permissions"], 16, |s| {
                matches!(
                    s,
                    "db.own" | "values.own" | "chats.read" | "messages.read" | "turns.read"
                )
            })?;
            strings(&source["viewPermissions"], 32, |s| {
                view_permission(s, id, &methods)
            })?;
            manifest["permissions"] = source["viewPermissions"].clone();
            manifest["serverPermissions"] = source["permissions"].clone();
            manifest["unified"] = json!(true);
            let mut backend = metadata;
            backend["entries"] = json!({"server": "server.js"});
            for key in ["methods", "permissions", "schemas", "migrations"] {
                if let Some(value) = source.get(key) {
                    backend[key] = value.clone();
                }
            }
            let package = json!({"manifest":backend,"source":program});
            plugins::check_unified(&package, None)?;
            payload["serverDigest"] = json!(format!(
                "{:x}",
                Sha256::digest(serde_json::to_vec(&package)?)
            ));
            Some(package)
        } else {
            strings(&source["permissions"], 32, |s| view_permission(s, id, &[]))?;
            manifest["permissions"] = source["permissions"].clone();
            None
        };
        payload["manifest"] = manifest.clone();
        let envelope = payload.to_string();
        if envelope.len() > MAX_RELEASE {
            return Err(Error::new(
                "plugin_folder",
                "The isolated interface exceeds 1 MiB.",
            ));
        }
        Ok(Release {
            manifest,
            version,
            envelope,
            server: backend,
            isolated: true,
            archive: Some(format!(
                "{PREFIX}{:x}:{raw}",
                Sha256::digest(raw.as_bytes())
            )),
        })
    }

    pub(super) fn restore(&self, data: String) -> Option<Release> {
        if let Some(stored) = data.strip_prefix(PREFIX) {
            let (digest, raw) = stored.split_once(':')?;
            if digest != format!("{:x}", Sha256::digest(raw.as_bytes())) {
                return None;
            }
            return self.isolated(raw).ok();
        }
        self.verify(data)
    }
}

impl Core {
    /// Native desktop picker only. No path, package bytes or consent flag
    /// is accepted by the public Core or transport dispatchers.
    pub fn install_isolated_release(
        &self,
        archive: String,
        confirm: impl FnOnce(&Value) -> bool,
    ) -> Result<Value> {
        let release = self.0.views.read().unwrap().isolated(&archive)?;
        self.confirm_release(release, confirm)
    }

    // Keep an Arc to this worker until the call completes so a concurrent
    // update can't substitute different code after the capability check.
    pub(super) fn call_isolated(&self, id: &str, params: &Value) -> Result<Value> {
        let method = super::field(params, "method")?;
        let _worker = {
            let views = self.0.views.read().unwrap();
            let db = self.0.db.read()?;
            let state = views.selection(&db, id)?;
            let active = state.active.ok_or_else(invalid)?;
            let grant = json!(format!("rpc:{id}/{method}"));
            if !state.enabled
                || !active.isolated
                || active.server.is_none()
                || params["digest"] != active.digest()
                || !active.manifest["permissions"]
                    .as_array()
                    .is_some_and(|p| p.contains(&grant))
                || super::pending(&db, id)?
            {
                return Err(invalid());
            }
            self.0
                .plugins
                .get(id)
                .filter(|p| p.unified)
                .ok_or_else(invalid)?
        };
        self.invoke(
            serde_json::from_value(json!({
                "plugin":id,"method":method,"params":params["params"]
            }))?,
            &[],
        )
    }
}
