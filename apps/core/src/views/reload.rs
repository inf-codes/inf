//! Development only. The desktop's child compiler supplies the package.
//! Neither the webview nor the RPC dispatcher accepts source code.
use super::{Core, Error, Result, emit, market_owns, pending, plugins};
use serde_json::{Value, json};
use std::sync::Arc;

impl Core {
    // The local compiler can change a UI-only version without rebuilding
    // the offline seed. Peers still need a separately signed, matching file.
    pub fn reload_bundled_view(&self, id: &str, version: &str) -> Result<()> {
        if self.0.official.configured() {
            return Ok(());
        }
        let next = semver::Version::parse(version).map_err(|_| super::invalid())?;
        if !next.pre.is_empty() || !next.build.is_empty() {
            return Err(super::invalid());
        }
        let mut views = self.0.views.write().unwrap();
        let base = views
            .bundled
            .get(id)
            .filter(|b| !b.unified)
            .ok_or_else(super::invalid)?;
        if base.version == version {
            return Ok(());
        }
        let db = self.0.db.read()?;
        if market_owns(&db, id)? || pending(&db, id)? || views.selection(&db, id)?.active.is_some()
        {
            return Ok(());
        }
        emit(&db, "view.changed", json!({"id":id}))?;
        views.bundled.get_mut(id).unwrap().version = version.to_owned();
        Ok(())
    }

    pub fn reload_bundled_server(&self, id: &str, data: &Value) -> Result<()> {
        let busy = || Error::new("plugin_busy", "Waiting for active plugin work");
        let restart = || {
            Error::new(
                "plugin_restart",
                "Rebuild the desktop for this manifest change",
            )
        };
        if self.0.official.configured() {
            return Err(Error::new(
                "official_plugins",
                "Set INF_OFFICIAL_CATALOG=off for local server edits",
            ));
        }
        if data["manifest"]["id"] != id {
            return Err(restart());
        }
        // Avoid re-probing a long-running provider on every retry. The check
        // under the registry write lock below is authoritative.
        if Self::plugin_busy(&*self.0.db.read()?, id)?
            || self
                .0
                .plugins
                .get(id)
                .is_some_and(|p| Arc::strong_count(&p) > 2)
        {
            return Err(busy());
        }
        // Reuse admission for bundled upgrades. A save cannot grant new
        // native access, change schedules or migrate the user's database.
        {
            let views = self.0.views.read().unwrap();
            let seed = views.startup.get(id).ok_or_else(restart)?;
            if seed["manifest"]["migrations"] != data["manifest"]["migrations"] {
                return Err(restart());
            }
            plugins::check_unified(data, Some(seed))?;
        }
        inf_plugin_host::invoke(
            &self.0.worker,
            data["source"].as_str().ok_or_else(restart)?,
            "",
            json!({}),
            |_, _| Err(json!({"code":"permission_denied"})),
        )
        .map_err(|_| {
            Error::new(
                "invalid_package",
                "Could not initialize the new server module",
            )
        })?;

        let _change = self.0.market.changes.lock().unwrap();
        let mut views = self.0.views.write().unwrap();
        let _gate = self.admission_lock()?;
        let mut db = self.0.db.read()?;
        let mut live = self.0.plugins.active.write().unwrap();
        let old = live.get(id).ok_or_else(restart)?;
        if !views.reserved.contains(id)
            || market_owns(&db, id)?
            || pending(&db, id)?
            || views.selection(&db, id)?.active.is_some()
        {
            return Err(Error::new(
                "plugin_installed",
                "The bundled version is not selected",
            ));
        }
        if Arc::strong_count(old) > 1 || Self::plugin_busy(&db, id)? {
            return Err(busy());
        }
        let next = if old.unified {
            plugins::open_unified(&views.profile.join("plugins"), data, !old.optional())?
        } else {
            plugins::open_fixed(&views.profile, data)?
        };
        let tx = db.transaction()?;
        emit(&tx, "plugin.changed", json!({"plugin": id}))?;
        if old.unified && old.version() != next.version() {
            emit(&tx, "view.changed", json!({"id": id}))?;
        }
        tx.commit()?;
        if old.unified {
            views.register_server(id, data.clone())?;
        }
        self.0.resources.idle.discard_plugin(id);
        live.insert(id.into(), Arc::new(next));
        Ok(())
    }
}
