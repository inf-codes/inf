use crate::{Error, Result};
use rusqlite::{Connection, TransactionBehavior, params};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs::{File, OpenOptions};
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

const MIGRATIONS: &[&str] = &[
    include_str!("../migrations/001_initial.sql"),
    include_str!("../migrations/002_network.sql"),
    include_str!("../migrations/003_jobs.sql"),
    include_str!("../migrations/004_transfers.sql"),
    include_str!("../migrations/005_marketplace.sql"),
    include_str!("../migrations/006_bindings.sql"),
    include_str!("../migrations/007_chat.sql"),
    include_str!("../migrations/008_live.sql"),
    include_str!("../migrations/009_plugin_state.sql"),
    include_str!("../migrations/010_binding_revisions.sql"),
    include_str!("../migrations/011_plugin_delivery.sql"),
    include_str!("../migrations/012_unified_releases.sql"),
    include_str!("../migrations/013_linked_worktrees.sql"),
    include_str!("../migrations/014_shared_secret_sources.sql"),
    include_str!("../migrations/015_device_names.sql"),
    include_str!("../migrations/016_lan.sql"),
    include_str!("../migrations/017_queue_receipts.sql"),
    include_str!("../migrations/018_chat_parents.sql"),
    include_str!("../migrations/019_turn_uploads.sql"),
];

pub(crate) struct Database {
    conn: Mutex<Connection>,
    _profile_lock: File,
}

pub(crate) fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}

pub(crate) fn private_directory(path: &Path) -> Result<()> {
    let mut builder = std::fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.recursive(true).create(path)?;
    if path.symlink_metadata()?.file_type().is_symlink() {
        return Err(Error::invalid("Profile directories cannot be symlinks"));
    }
    Ok(())
}

pub(crate) fn emit(conn: &Connection, kind: &str, data: impl Serialize) -> Result<()> {
    conn.execute(
        "INSERT INTO events(kind,data) VALUES(?,?)",
        params![kind, serde_json::to_string(&data)?],
    )?;
    Ok(())
}

impl Database {
    pub fn open(dir: &Path) -> Result<Self> {
        private_directory(dir)?;
        let lock_path = dir.join("profile.lock");
        if lock_path.is_symlink() {
            return Err(Error::invalid("Invalid profile lock"));
        }
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(lock_path)?;
        lock.try_lock()
            .map_err(|e| Error::new("profile_busy", format!("Profile lock unavailable: {e}")))?;
        let path = dir.join("core.sqlite");
        if path.is_symlink() {
            return Err(Error::invalid("Invalid database path"));
        }
        let mut conn = Connection::open(path)?;
        conn.execute_batch("PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;")?;
        migrate(&mut conn, dir, MIGRATIONS)?;
        let tx = conn.transaction()?;
        tx.execute(
            "INSERT INTO identity VALUES(1,?,?,?) ON CONFLICT(singleton) DO NOTHING",
            params![id(), id(), id()],
        )?;
        // Never replay a turn after losing ownership of its worker.
        let interrupted=tx.prepare("UPDATE turns SET status='interrupted', interaction_id=NULL, question=NULL,live_question=0,report=json_remove(report,'$.choices','$.questions','$.canSteer') WHERE status IN ('running','waiting_for_input') RETURNING id")?
            .query_map([],|row| row.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        for turn_id in interrupted {
            emit(
                &tx,
                "turn.interrupted",
                serde_json::json!({"turnId":turn_id}),
            )?;
        }
        crate::turns::interrupt_queue(&tx)?;
        tx.commit()?;
        Ok(Self {
            conn: Mutex::new(conn),
            _profile_lock: lock,
        })
    }

    pub fn read(&self) -> Result<MutexGuard<'_, Connection>> {
        self.conn
            .lock()
            .map_err(|_| Error::new("internal", "Database lock poisoned"))
    }

    pub fn write<T>(&self, f: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        let mut conn = self.read()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let result = f(&tx)?;
        tx.commit()?;
        Ok(result)
    }

    pub fn events(&self, after: i64) -> Result<Vec<Value>> {
        if after < 0 {
            return Err(Error::invalid("Invalid cursor"));
        }
        let conn = self.read()?;
        let mut stmt =
            conn.prepare("SELECT seq,kind,data FROM events WHERE seq>? ORDER BY seq LIMIT 512")?;
        let mut rows = stmt.query([after])?;
        let mut events = vec![];
        let mut bytes = 0;
        while let Some(row) = rows.next()? {
            let raw: String = row.get(2)?;
            bytes += raw.len() + 128;
            if !events.is_empty() && bytes > 2 * 1024 * 1024 {
                break;
            }
            let data: Value = serde_json::from_str(&raw)?;
            events.push(serde_json::json!({"seq":row.get::<_,i64>(0)?,"kind":row.get::<_,String>(1)?,"data":data}));
        }
        Ok(events)
    }
}

fn migrate(conn: &mut Connection, dir: &Path, steps: &[&str]) -> Result<()> {
    let has_history = conn.table_exists(None, "_migrations")?;
    let mut current = 0;
    let checksum = |sql: &str| format!("{:x}", Sha256::digest(sql.as_bytes()));
    if has_history {
        let mut stmt =
            conn.prepare("SELECT version, checksum FROM _migrations ORDER BY version")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            if current >= steps.len()
                || row.get::<_, i64>(0)? != current as i64 + 1
                || row.get::<_, String>(1)? != checksum(steps[current])
            {
                return Err(Error::new(
                    "migration_mismatch",
                    "Unsupported or modified Core schema",
                ));
            }
            current += 1;
        }
    } else if conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%')",
        [],
        |r| r.get::<_, bool>(0),
    )? {
        return Err(Error::new(
            "migration_mismatch",
            "Unrecognized database, refusing to initialize over it",
        ));
    }
    if current == steps.len() {
        return Ok(());
    }
    if has_history {
        let snapshot = dir.join(format!("core-v{current}-{}.sqlite", id()));
        conn.backup(rusqlite::MAIN_DB, snapshot, rusqlite::backup::NO_PROGRESS)?;
    }
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    tx.execute_batch("CREATE TABLE IF NOT EXISTS _migrations(version INTEGER PRIMARY KEY, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL, package_version TEXT NOT NULL) STRICT;")?;
    for (i, step) in steps.iter().enumerate().skip(current) {
        tx.execute_batch(step)?;
        tx.execute(
            "INSERT INTO _migrations VALUES(?,?,unixepoch(),?)",
            params![i as i64 + 1, checksum(step), env!("CARGO_PKG_VERSION")],
        )?;
    }
    if tx.query_row("PRAGMA quick_check", [], |row| row.get::<_, String>(0))? != "ok"
        || tx.prepare("PRAGMA foreign_key_check")?.exists([])?
    {
        return Err(Error::new("migration_failed", "Integrity check failed"));
    }
    tx.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn existing_workspaces_keep_ids_and_gain_worktree_status() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("inf-workspaces-{}", id()));
        private_directory(&dir)?;
        let mut db = Connection::open(dir.join("core.sqlite"))?;
        migrate(&mut db, &dir, &MIGRATIONS[..12])?;
        db.execute_batch(
            "INSERT INTO identity VALUES(1,'network','device','node');
             INSERT INTO projects VALUES('p','project','/repo','/repo/.git');
             INSERT INTO workspaces VALUES('main','p','node','/repo'),('linked','p','node','/repo-demo');",
        )?;
        migrate(&mut db, &dir, MIGRATIONS)?;
        for (key, linked) in [("main", false), ("linked", true)] {
            let actual: bool = db.query_row(
                "SELECT is_worktree FROM workspaces WHERE id=? AND project_id='p'",
                [key],
                |r| r.get(0),
            )?;
            assert_eq!(actual, linked);
        }
        Ok(())
    }

    #[test]
    fn existing_chats_keep_their_creation_receipts_and_start_as_roots() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("inf-chat-parents-{}", id()));
        private_directory(&dir)?;
        let mut db = Connection::open(dir.join("core.sqlite"))?;
        migrate(&mut db, &dir, &MIGRATIONS[..17])?;
        db.execute_batch(
            "INSERT INTO identity VALUES(1,'network','device','node');
             INSERT INTO projects VALUES('p','project','/repo','/repo/.git');
             INSERT INTO workspaces(id,project_id,node_id,path) VALUES('w','p','node','/repo');
             INSERT INTO chats(id,workspace_id,title) VALUES('c','w','Renamed');
             INSERT INTO chat_creations VALUES('user','op','c','Original');",
        )?;
        migrate(&mut db, &dir, MIGRATIONS)?;
        assert!(
            db.prepare(
                "SELECT 1 FROM chats c JOIN chat_creations r ON r.chat_id=c.id
                 WHERE c.parent_chat_id IS NULL AND c.title='Renamed' AND r.title='Original'
                 AND r.initiator='user' AND r.operation_id='op'",
            )?
            .exists([])?
        );
        assert!(
            db.execute("UPDATE chats SET parent_chat_id=id WHERE id='c'", [])
                .is_err()
        );
        Ok(())
    }

    #[test]
    fn existing_bindings_survive_revision_migration() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("inf-bindings-{}", id()));
        private_directory(&dir)?;
        let mut db = Connection::open(dir.join("core.sqlite"))?;
        migrate(&mut db, &dir, &MIGRATIONS[..9])?;
        db.execute(
            "INSERT INTO native_bindings(plugin,binary,version,path,sha256,operations)
             VALUES('example','tool','1.0','/local/tool','digest','{}')",
            [],
        )?;
        migrate(&mut db, &dir, MIGRATIONS)?;
        assert_eq!(crate::Core::binding_revision(&db, "example")?, 0);
        assert!(
            db.prepare(
                "SELECT 1 FROM native_bindings WHERE plugin='example' AND binary='tool'
             AND version='1.0' AND path='/local/tool' AND sha256='digest' AND operations='{}'",
            )?
            .exists([])?
        );
        Ok(())
    }

    #[test]
    fn backup_rollback_and_checksum_guard() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("inf-schema-{}", id()));
        private_directory(&dir)?;
        let mut db = Connection::open(dir.join("db.sqlite"))?;
        let initial = "CREATE TABLE item(v TEXT);";
        migrate(&mut db, &dir, &[initial])?;
        db.execute("INSERT INTO item VALUES ('kept')", [])?;
        let broken = "UPDATE item SET v='wrong'; INSERT INTO missing VALUES(1);";
        assert!(migrate(&mut db, &dir, &[initial, broken]).is_err());
        let value = |conn: &Connection| {
            conn.query_row("SELECT v FROM item", [], |row| row.get::<_, String>(0))
        };
        assert_eq!(value(&db)?, "kept");
        let backup = std::fs::read_dir(&dir)?
            .flatten()
            .find(|f| f.file_name().to_string_lossy().starts_with("core-v1-"))
            .expect("backup");
        assert_eq!(value(&Connection::open(backup.path())?)?, "kept");
        let steps = [
            initial,
            "ALTER TABLE item ADD COLUMN revision INTEGER DEFAULT 1;",
        ];
        migrate(&mut db, &dir, &steps)?;
        migrate(&mut db, &dir, &steps)?;
        assert_eq!(value(&db)?, "kept");
        for invalid in [vec![initial], vec![initial, "SELECT 1;"]] {
            assert_eq!(
                migrate(&mut db, &dir, &invalid).unwrap_err().code,
                "migration_mismatch"
            );
        }
        Ok(())
    }
}
