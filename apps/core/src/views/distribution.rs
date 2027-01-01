//! Wake clients that only poll events when the host changes its built-in UI.
//! The file cache is a change detector only. Delivery still verifies each read.
use super::{Views, emit};
use crate::{Error, Result, database::Database};
use rusqlite::OptionalExtension;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
    sync::TryLockError,
    time::{Duration, Instant, SystemTime},
};

const INTERVAL: Duration = Duration::from_secs(2);

#[derive(PartialEq, Eq)]
struct Stamp {
    size: u64,
    modified: Option<SystemTime>,
    #[cfg(unix)]
    inode: u64,
}

#[derive(Default)]
pub(super) struct Watch {
    checked: Option<Instant>,
    files: BTreeMap<PathBuf, (Stamp, Option<String>)>,
}

impl Views {
    pub(crate) fn refresh_distribution(&self, db: &Database) -> Result<()> {
        self.refresh_at(db, Instant::now())
    }

    pub(super) fn refresh_at(&self, db: &Database, now: Instant) -> Result<()> {
        // All connected clients share a single check. Concurrent polls can
        // return immediately and pick up the new sequence on the next poll.
        let mut watch = match self.distribution.try_lock() {
            Ok(watch) => watch,
            Err(TryLockError::WouldBlock) => return Ok(()),
            Err(TryLockError::Poisoned(_)) => {
                return Err(Error::new("internal", "View distribution lock poisoned"));
            }
        };
        if watch
            .checked
            .is_some_and(|last| now.duration_since(last) < INTERVAL)
        {
            return Ok(());
        }

        let mut files = BTreeMap::new();
        for entry in self.catalog_files() {
            let Ok(meta) = entry.metadata() else { continue };
            let stamp = Stamp {
                size: meta.len(),
                modified: meta.modified().ok(),
                #[cfg(unix)]
                inode: std::os::unix::fs::MetadataExt::ino(&meta),
            };
            let path = entry.path();
            let bundled = match watch.files.get(&path) {
                Some((old, id)) if stamp == *old => id.clone(),
                _ => self.read_file(&path).and_then(|release| {
                    let id = release.manifest["id"].as_str()?;
                    let base = self.bundled.get(id)?;
                    (release.manifest["version"] == base.version).then(|| id.to_owned())
                }),
            };
            files.insert(path, (stamp, bundled));
        }

        if watch.checked.is_none() || files != watch.files {
            // Version is the release identity. A fresh signature, duplicate
            // archive or newer candidate must not install or activate anything.
            let available: BTreeSet<_> = self
                .official
                .keys()
                .chain(files.values().filter_map(|(_, id)| id.as_ref()))
                .collect();
            let policy =
                serde_json::to_vec(&(&self.bundled, &self.retired, &self.publisher, available))?;
            let digest = format!("{:x}", Sha256::digest(policy));

            // The latest distribution event persists the comparison across
            // restarts. A pre-upgrade profile has no marker and gets one wakeup.
            // Never hold the database lock while reading or verifying files.
            let conn = db.read()?;
            let previous: Option<String> = conn
                .query_row(
                    "SELECT json_extract(data, '$.distribution') FROM events
                     WHERE kind = 'view.changed' AND json_type(data, '$.distribution') = 'text'
                     ORDER BY seq DESC LIMIT 1",
                    [],
                    |row| row.get(0),
                )
                .optional()?;
            if previous.as_ref() != Some(&digest) {
                emit(&conn, "view.changed", json!({"distribution": digest}))?;
            }
        }
        watch.files = files;
        watch.checked = Some(now);
        Ok(())
    }
}
