use super::{
    Activation, Bundle, Catalog, Entry, Listing, MAX_BUNDLE, Manifest, OFFICIAL, Plugins, community,
};
use inf_codes_sync::{ActionError, Host};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::Read,
    path::{Path, PathBuf},
};

const MAX_SOURCE: u64 = 1024 * 1024;

enum Source {
    Folder {
        directory: PathBuf,
        digest: String,
    },
    Community {
        bundle: Box<Bundle>,
        listing: Box<Listing>,
        url: String,
        sha256: String,
    },
}

/// A selection stays in the native process. The webview can approve it once
/// but cannot supply a path, executable code, a target node or a different ID.
pub struct LocalPlugin {
    source: Source,
    manifest: Manifest,
    previous: Option<Entry>,
    ticket: String,
}

impl LocalPlugin {
    pub fn preview(&self) -> Value {
        let mut preview = json!({
            "ticket": self.ticket,
            "manifest": self.manifest,
            "previous": self.previous.as_ref().map(|old| json!({
                "version": old.manifest.version,
                "status": old.status
            }))
        });
        if let Source::Community { url, sha256, .. } = &self.source {
            preview["package"] = json!({"source":url,"sha256":sha256});
        }
        preview
    }

    pub fn matches(&self, ticket: &str) -> bool {
        self.ticket == ticket
    }
}

impl Plugins {
    pub fn review_folder(&self, path: &Path) -> Result<LocalPlugin, &'static str> {
        let directory = dunce::canonicalize(path).map_err(|_| "folder")?;
        let file =
            dunce::canonicalize(directory.join("inf.codes.plugin.json")).map_err(|_| "folder")?;
        if !file.starts_with(&directory) || !file.is_file() {
            return Err("folder");
        }
        let mut bytes = Vec::new();
        File::open(file)
            .and_then(|input| input.take(MAX_SOURCE + 1).read_to_end(&mut bytes))
            .map_err(|_| "folder")?;
        if bytes.len() as u64 > MAX_SOURCE {
            return Err("manifest");
        }
        self.review_source(directory, &bytes)
    }

    fn review_source(&self, directory: PathBuf, bytes: &[u8]) -> Result<LocalPlugin, &'static str> {
        // Strip only the two source paths, just as the compiler does. Parsing
        // the remaining object as Manifest preserves its deny_unknown_fields.
        let mut raw: Value = serde_json::from_slice(bytes).map_err(|_| "manifest")?;
        let fields = raw.as_object_mut().ok_or("manifest")?;
        let mut entry = |key: &str| match fields.remove(key) {
            None => Ok(false),
            Some(Value::String(path)) if !path.trim().is_empty() => Ok(true),
            _ => Err("entry"),
        };
        let app = entry("app")?;
        let server = entry("server")?;
        let manifest: Manifest = serde_json::from_value(raw).map_err(|_| "manifest")?;
        if OFFICIAL.contains_key(&manifest.id) {
            return Err("conflict");
        }
        manifest.validate(app, server).map_err(|_| "manifest")?;
        self.review(
            manifest,
            Source::Folder {
                directory,
                digest: hex::encode(Sha256::digest(bytes)),
            },
        )
    }

    pub(super) fn review_community(
        &self,
        bundle: Bundle,
        listing: Listing,
        url: String,
        sha256: String,
    ) -> Result<LocalPlugin, &'static str> {
        self.review(
            bundle.manifest.clone(),
            Source::Community {
                bundle: Box::new(bundle),
                listing: Box::new(listing),
                url,
                sha256,
            },
        )
    }

    fn review(&self, manifest: Manifest, source: Source) -> Result<LocalPlugin, &'static str> {
        let mut catalog: Catalog = self.store.get("plugins").map_err(|_| "storage")?;
        let previous = catalog.0.remove(&manifest.id);
        if let Some(entry) = &previous {
            let origin = match &source {
                Source::Folder { .. } => None,
                Source::Community { listing, .. } => Some(listing.origin()),
            };
            if entry.required
                || entry.digest.is_none()
                || entry.listing.as_ref().map(Listing::origin) != origin
            {
                return Err("conflict");
            }
            if origin.is_some() && !community::newer(&manifest.version, &entry.manifest.version) {
                return Err("changed");
            }
        }
        let mut ticket = [0; 16];
        getrandom::fill(&mut ticket).map_err(|_| "storage")?;
        Ok(LocalPlugin {
            source,
            manifest,
            previous,
            ticket: hex::encode(ticket),
        })
    }

    pub async fn install_selection(
        &self,
        host: &Host,
        selection: LocalPlugin,
    ) -> Result<(), &'static str> {
        match selection.source {
            Source::Folder {
                ref directory,
                ref digest,
            } => {
                let bytes =
                    inf_codes_providers::build_plugin(directory, digest, MAX_BUNDLE).await?;
                self.install_reviewed(host, selection, &bytes)
            }
            Source::Community {
                bundle, listing, ..
            } => self.activate(host, *bundle, Some(*listing), selection.previous.as_ref()),
        }
    }

    fn install_reviewed(
        &self,
        host: &Host,
        selection: LocalPlugin,
        bytes: &[u8],
    ) -> Result<(), &'static str> {
        let bundle: Bundle = serde_json::from_slice(bytes).map_err(|_| {
            let reply = serde_json::from_slice::<Value>(bytes).unwrap_or_default();
            match reply["error"].as_str() {
                Some("changed") => "changed",
                Some("entry") => "entry",
                Some("size") => "size",
                _ => "build",
            }
        })?;
        if bundle.manifest != selection.manifest {
            return Err("changed");
        }
        self.activate(host, bundle, None, selection.previous.as_ref())
    }

    fn activate(
        &self,
        host: &Host,
        bundle: Bundle,
        listing: Option<Listing>,
        expected: Option<&Entry>,
    ) -> Result<(), &'static str> {
        self.publish(host, bundle, listing, Activation::Install { expected })
            .map(|_| ())
            .map_err(|error| match error {
                ActionError::Unavailable => "changed",
                ActionError::Forbidden | ActionError::Protected => "conflict",
                ActionError::InvalidPayload => "manifest",
                _ => "storage",
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Server, plugins::Import};
    use inf_codes_sync::{Action, Config};

    fn source() -> Value {
        json!({
            "api": 1, "id": "test-folder", "title": "Folder", "version": "1.0",
            "server": "./server.ts", "methods": ["run"], "calls": ["chats.list"]
        })
    }

    fn review(plugins: &Plugins) -> LocalPlugin {
        plugins
            .review_source(PathBuf::from("private"), source().to_string().as_bytes())
            .unwrap()
    }

    fn output(plugin: &LocalPlugin, value: u32) -> Vec<u8> {
        serde_json::to_vec(&json!({
            "manifest": plugin.manifest,
            "app": null,
            "server": format!("module.exports = {{run: () => {value}}}"),
        }))
        .unwrap()
    }

    #[test]
    fn review_rejects_reserved_ids_invalid_sources_and_forbidden_calls_without_writes() {
        let server = Server::in_memory(Config::local()).unwrap();
        let before = server.host.snapshot();
        for (key, value, error) in [
            ("id", json!("chats"), "conflict"),
            ("api", json!(2), "manifest"),
            ("unknown", json!(true), "manifest"),
            ("methods", json!([]), "manifest"),
            ("calls", json!(["plugins.add"]), "manifest"),
            ("server", json!(""), "entry"),
        ] {
            let mut raw = source();
            raw[key] = value;
            assert_eq!(
                server
                    .plugins
                    .review_source(PathBuf::new(), raw.to_string().as_bytes())
                    .err(),
                Some(error),
                "field {key}"
            );
        }
        let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../examples");
        assert_eq!(server.plugins.review_folder(&folder).err(), Some("folder"));
        let preview = server
            .plugins
            .review_folder(&folder.join("chat-count"))
            .unwrap()
            .preview();
        assert_eq!(preview["manifest"]["id"], "chat-count");
        assert_eq!(preview["manifest"]["calls"], json!(["chats.list"]));
        assert!(preview["previous"].is_null());
        assert!(!preview.to_string().contains(".tsx"));
        assert!(!preview.to_string().contains(folder.to_str().unwrap()));
        assert_eq!(server.host.snapshot(), before);
    }

    #[test]
    fn review_cannot_take_over_a_marketplace_id_or_publish_changed_permissions() {
        let server = Server::in_memory(Config::local()).unwrap();
        let plugins = &server.plugins;
        let pending = review(plugins);
        let bundle: Value = serde_json::from_slice(&output(&pending, 1)).unwrap();
        let mut changed = bundle.clone();
        changed["manifest"]["calls"] = json!(["chats.send"]);
        let before = server.host.snapshot();
        for (reply, error) in [
            (changed, "changed"),
            (json!({"error":"entry"}), "entry"),
            (json!({"error":"size"}), "size"),
            (json!({"error":"private path"}), "build"),
        ] {
            assert_eq!(
                plugins.install_reviewed(
                    &server.host,
                    review(plugins),
                    reply.to_string().as_bytes()
                ),
                Err(error)
            );
            assert_eq!(server.host.snapshot(), before);
        }
        let imported: Import = serde_json::from_value(json!({
            "bundle": bundle,
            "listing": {"marketplace":"team", "source":"path:sample", "category":"Test", "description":"Sample", "tags":[]}
        })).unwrap();
        plugins.import(&server.host, imported).unwrap();
        let saved = server.host.snapshot();
        assert_eq!(
            plugins
                .review_source(PathBuf::new(), source().to_string().as_bytes())
                .err(),
            Some("conflict")
        );
        assert_eq!(
            plugins.install_reviewed(&server.host, pending, bundle.to_string().as_bytes()),
            Err("changed")
        );
        assert_eq!(server.host.snapshot(), saved);
    }

    #[test]
    fn one_revision_installs_or_rebuilds_and_a_concurrent_disable_wins() {
        let server = Server::in_memory(Config::local()).unwrap();
        let plugins = &server.plugins;
        let host = &server.host;
        let install = |plugin: LocalPlugin, value| {
            let bytes = output(&plugin, value);
            plugins.install_reviewed(host, plugin, &bytes)
        };
        let run = || {
            host.dispatch(Action {
                plugin: "test-folder".into(),
                action: "run".into(),
                payload: Value::Null,
            })
        };
        let before = host.snapshot().revision;
        install(review(plugins), 1).unwrap();
        assert_eq!(host.snapshot().revision, before + 1);
        assert_eq!(run(), Ok(json!(1)));
        let next = review(plugins);
        assert_eq!(
            next.preview()["previous"],
            json!({"status":"enabled","version":"1.0"})
        );
        install(next, 2).unwrap();
        assert_eq!(run(), Ok(json!(2)));
        assert_eq!(
            host.snapshot().plugins["plugins"]["test-folder"]["revision"],
            2
        );
        let stale = review(plugins);
        plugins.change(host, "test-folder", "disable").unwrap();
        let disabled = host.snapshot();
        assert_eq!(install(stale, 3), Err("changed"));
        assert_eq!(host.snapshot(), disabled);
        assert_eq!(run(), Err(ActionError::Unavailable));
        install(review(plugins), 2).unwrap();
        assert_eq!(run(), Ok(json!(2)));
    }
}
