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
        verified_node(&self.store)
    }
}

pub(crate) fn verified_node(store: &Store) -> Result<&Path, ActionError> {
    let (path, lease) = store.node().ok_or(ActionError::Unavailable)?;
    files::verify(path, lease).map_err(|_| ActionError::Unavailable)?;
    Ok(path)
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
fn tables(db: &Connection, bytes: u64, mut budget: usize) -> rusqlite::Result<Option<Tables>> {
    let deadline = Instant::now() + Duration::from_millis(100);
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

// dbstat follows overflow chains. For large databases, use octet_length on
// bare columns so SQLite can read the length from the record header without
// loading the BLOB or decoding text. Give each category its own short turn
// under the mutex, so one large table cannot hide the other two.
fn payloads(store: &Store, limit: u64) -> Tables {
    let measure = |sql: &str| {
        let mut size = Size::default();
        let result = store.with_connection(|db| {
            let deadline = Instant::now() + Duration::from_millis(60);
            let mut query = db.prepare(sql)?;
            let mut rows = query.query([])?;
            while let Some(row) = rows.next()? {
                if size.count == limit || Instant::now() >= deadline {
                    size.partial = true;
                    break;
                }
                size.bytes += u64::from(row.get::<_, u32>(0)?);
                size.count += 1;
            }
            Ok(())
        });
        size.partial |= result.is_err();
        size
    };
    Tables {
        history: measure("SELECT octet_length(text) FROM chat_messages"),
        attachments: measure("SELECT octet_length(data) FROM chat_attachments"),
        images: measure("SELECT octet_length(data) FROM provider_images"),
    }
}

fn breakdown(
    store: &Store,
    database: &Size,
    page_budget: usize,
) -> (Option<Tables>, Option<Tables>) {
    if database.partial {
        return (None, None);
    }
    if database.bytes <= 64 * 1024 * 1024
        && let Ok(Some(pages)) = store.with_connection(|db| tables(db, database.bytes, page_budget))
    {
        return (Some(pages), None);
    }
    (None, Some(payloads(store, 100_000)))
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
        let (tables, payloads) = breakdown(&store, &files.database, 16_384);
        if plugins::enabled(host, "storage")? != version {
            return Err(ActionError::Unavailable);
        }
        Ok(json!({
            "database": files.database,
            "artifacts": files.artifacts,
            "browser": files.browser,
            "allocated": files.allocated,
            "tables": tables,
            "payloads": payloads,
        }))
    })
}
