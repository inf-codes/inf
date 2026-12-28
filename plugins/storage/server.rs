//! An on-demand query on the owning node. No storage data is replicated.
#[path = "files.rs"]
mod files;
#[cfg(test)]
#[path = "tests.rs"]
mod tests;

use crate::{plugins, storage::Store};
use inf_codes_sync::{ActionError, Host};
use rusqlite::Connection;
use serde::Serialize;
use serde_json::json;
use std::{
    path::Path,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

/// Only the local native desktop bridge holds this capability.
#[derive(Clone)]
pub struct StorageFolder {
    host: Arc<Host>,
    store: Arc<Store>,
}

impl StorageFolder {
    pub(crate) fn new(host: Arc<Host>, store: Arc<Store>) -> Self {
        Self { host, store }
    }

    pub fn path(&self) -> Result<&Path, ActionError> {
        plugins::enabled(&self.host, "storage")?;
        let (path, lease) = self.store.node().ok_or(ActionError::Unavailable)?;
        files::verify(path, lease).map_err(|_| ActionError::Unavailable)?;
        Ok(path)
    }
}

#[derive(Default, Serialize)]
struct Size {
    bytes: u64,
    count: u64,
    partial: bool,
}

#[derive(Default, Serialize)]
struct Tables {
    history: Size,
    attachments: Size,
    images: Size,
}

// dbstat walks only these B-trees. Never join blobs to their references or
// add page sizes to file lengths. With a live WAL, pages describe the current
// snapshot while the files can contain several versions of the same page.
fn tables(db: &Connection, bytes: u64) -> rusqlite::Result<Option<Tables>> {
    let deadline = Instant::now() + Duration::from_millis(350);
    let mut budget = 500_000;
    let mut result = Tables::default();
    let mut query = db.prepare("SELECT pgsize, ncell, pagetype FROM dbstat WHERE name = ?1")?;
    for name in [
        "chat_messages",
        "chat_attachments",
        "provider_images",
        "provider_turns",
        "provider_ancestry",
        "provider_steers",
        "provider_forks",
    ] {
        let mut rows = query.query([name])?;
        let mut table = Size::default();
        let without_rowid = matches!(
            name,
            "chat_messages" | "chat_attachments" | "provider_images"
        );
        while let Some(row) = rows.next()? {
            if budget == 0 || Instant::now() >= deadline {
                return Ok(None);
            }
            budget -= 1;
            table.bytes += u64::from(row.get::<_, u32>(0)?);
            // WITHOUT ROWID tables also store records on interior pages.
            if without_rowid || row.get_ref(2)?.as_str()? == "leaf" {
                table.count += u64::from(row.get::<_, u32>(1)?);
            }
        }
        if table.bytes == 0 {
            return Ok(None);
        }
        // Empty root pages belong to database overhead.
        if table.count == 0 {
            continue;
        }
        match name {
            "chat_attachments" => result.attachments = table,
            "provider_images" => result.images = table,
            "chat_messages" => result.history = table,
            _ => result.history.bytes += table.bytes,
        }
    }
    let assigned = result.history.bytes + result.attachments.bytes + result.images.bytes;
    Ok((assigned <= bytes).then_some(result))
}

pub(crate) fn install(host: &mut Host, store: Arc<Store>) -> anyhow::Result<()> {
    // Host::execute runs queries on the blocking pool. Limit concurrent work
    // per node and never hold the store mutex during directory traversal.
    let scan = Mutex::new(());
    host.register_query("storage", "usage", move |host, payload| {
        let version = plugins::enabled(host, "storage")?;
        if !payload.is_null() {
            return Err(ActionError::InvalidPayload);
        }
        let _guard = scan.try_lock().map_err(|_| ActionError::Busy)?;
        let (path, lease) = store.node().ok_or(ActionError::Unavailable)?;
        let files = files::measure(path, lease).map_err(|_| ActionError::Unavailable)?;
        let tables = if files.database.partial {
            None
        } else {
            store
                .with_connection(|db| tables(db, files.database.bytes))
                .ok()
                .flatten()
        };
        if plugins::enabled(host, "storage")? != version {
            return Err(ActionError::Unavailable);
        }
        Ok(json!({
            "database": files.database,
            "artifacts": files.artifacts,
            "browser": files.browser,
            "allocated": files.allocated,
            "tables": tables,
        }))
    })
}
