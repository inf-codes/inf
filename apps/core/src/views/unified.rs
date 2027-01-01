//! A single release selects both the verified WebView payload and the JS worker.
//! The catalog never supplies the path of a plugin's private SQLite database.
use super::{
    Core, Error, Release, Result, Views, emit, field, invalid, json, market_owns, params, plugins,
};
use crate::database::private_directory;
use serde_json::Value;
use std::{collections::BTreeSet, sync::Arc};

impl Views {
    pub(super) fn open_server(
        &self,
        id: &str,
        release: Option<&Release>,
    ) -> Result<Option<plugins::Plugin>> {
        let base = self.bases.get(id);
        let Some(data) = release.and_then(|r| r.server.as_ref()).or(base) else {
            return Ok(None);
        };
        let root = self.profile.join(if base.is_some() {
            "plugins"
        } else if release.is_some_and(|r| r.isolated) {
            "isolated"
        } else {
            "unified"
        });
        private_directory(&root)?;
        let required = self.bundled.get(id).is_some_and(|b| b.required);
        plugins::open_unified(&root, data, required).map(Some)
    }
}

impl Core {
    pub(super) fn switch_unified(
        &self,
        views: &Views,
        method: &str,
        params: &Value,
        candidate: Option<&Release>,
        recovering: bool,
    ) -> Result<Value> {
        let id = field(params, "id")?;
        if let Some(release) = candidate {
            let server = release.server.as_ref().ok_or_else(invalid)?;
            if release.manifest["id"] != id
                || release.manifest["version"] != params["version"]
                || params["digest"] != release.digest()
            {
                return Err(invalid());
            }
            // Probe module initialization without granting any host capabilities.
            inf_plugin_host::invoke(
                &self.0.worker,
                server["source"].as_str().ok_or_else(invalid)?,
                "",
                json!({}),
                |_, _| Err(json!({"code":"permission_denied"})),
            )
            .map_err(|_| invalid())?;
        }
        // Always take the database lock before the registry write lock. Existing
        // invocations retain an Arc, so we never migrate under a running worker.
        let mut db = self.0.db.read()?;
        let mut entries = self.0.plugins.active.write().unwrap();
        if !recovering {
            Self::check_plugin_idle(&db, id)?;
        }
        if entries
            .get(id)
            .is_some_and(|p| !p.unified || Arc::strong_count(p) > 1)
        {
            return Err(Error::new(
                "plugin_busy",
                "In-flight RPC or conflicting package",
            ));
        }
        if market_owns(&db, id)? {
            return Err(invalid());
        }
        // Persist intent before touching a second SQLite file. The previous
        // activation remains authoritative until the migration commits.
        if let Some(release) = candidate {
            db.execute(
                "INSERT INTO view_packages(id,pending) VALUES(?,?)
                ON CONFLICT(id) DO UPDATE SET pending=excluded.pending",
                params![id, release.stored()],
            )?;
        }
        let mut migrated = false;
        let mut activate = || -> Result<_> {
            let tx = db.transaction()?;
            let result = views.change(&tx, method, params, candidate)?;
            let target = views.selection(&tx, id)?.active;
            if candidate.is_some() && target.is_none() {
                return Err(invalid());
            }
            let remove = target.is_none() && !views.bases.contains_key(id);
            if remove {
                tx.execute("DELETE FROM disabled_plugins WHERE id=?", [id])?;
            }
            tx.execute("UPDATE view_packages SET pending=NULL WHERE id=?", [id])?;
            emit(&tx, "plugin.changed", &result)?;
            let plugin = views.open_server(id, target.as_ref())?;
            if entries.get(id).is_some_and(|p| p.manages_lan())
                && !plugin.as_ref().is_some_and(|p| p.manages_lan())
            {
                self.stop_lan(&tx, id)?;
            }
            migrated = candidate.is_some();
            tx.commit()?;
            Ok((result, plugin))
        };
        let (result, plugin) = match activate() {
            Ok(activation) => activation,
            Err(_) if migrated => {
                // The plugin commit succeeded but the Core commit failed.
                // Keep the durable intent and stop dispatching the old schema.
                entries.remove(id);
                return Err(super::recovery_required());
            }
            Err(error) => {
                if candidate.is_some() {
                    db.execute("UPDATE view_packages SET pending=NULL WHERE id=?", [id])?;
                }
                return Err(error);
            }
        };
        if let Some(plugin) = plugin {
            entries.insert(id.into(), Arc::new(plugin));
        } else {
            entries.remove(id);
        }
        Ok(result)
    }

    pub(crate) fn restore_unified(&self) -> Result<()> {
        let views = self.0.views.read().unwrap();
        let mut ids = views.bases.keys().cloned().collect::<BTreeSet<_>>();
        let pending = {
            let db = self.0.db.read()?;
            let mut rows = db.prepare("SELECT id,pending FROM view_packages WHERE active IS NOT NULL OR pending IS NOT NULL")?;
            rows.query_map([], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?
        };
        for (id, intent) in pending {
            ids.insert(id.clone());
            let Some(data) = intent else { continue };
            if let Some(release) = views.restore(data) {
                let args = json!({"id":id,"version":release.manifest["version"],"digest":release.digest(),"unified":true});
                match self.switch_unified(&views, "views.install", &args, Some(&release), true) {
                    Ok(_) => {
                        ids.remove(&id);
                        continue;
                    }
                    Err(error) if error.code == "recovery_required" => return Err(error),
                    Err(_) => {}
                }
            }
            self.0
                .db
                .read()?
                .execute("UPDATE view_packages SET pending=NULL WHERE id=?", [id])?;
        }
        for id in ids {
            let state = {
                let db = self.0.db.read()?;
                if market_owns(&db, &id)? {
                    continue;
                }
                views.selection(&db, &id)?
            };
            if let Some(plugin) = views.open_server(&id, state.active.as_ref())? {
                self.0
                    .plugins
                    .active
                    .write()
                    .unwrap()
                    .insert(id, Arc::new(plugin));
            }
        }
        Ok(())
    }
}
