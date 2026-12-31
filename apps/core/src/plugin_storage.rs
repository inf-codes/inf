//! A plugin sees only its own installation's SQLite file. The host supplies the
//! path. Neither statement text nor the manifest participates in path resolution.
use std::{
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use rusqlite::{
    Batch, Connection, OpenFlags, OptionalExtension, Statement, TransactionBehavior,
    backup::{Backup, StepResult},
    config::DbConfig,
    fallible_iterator::FallibleIterator,
    hooks::{AuthAction, AuthContext, Authorization},
    limits::Limit,
    params, params_from_iter,
    types::{Value as SqlValue, ValueRef},
};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::{Error, Result};

const MAX_BYTES: usize = 1 << 20;
const MAX_ROWS: usize = 1000;
const MAX_STATEMENTS: usize = 128;

pub(crate) struct PluginStorage {
    conn: Mutex<Connection>,
}

impl PluginStorage {
    pub(crate) fn open(path: &Path, migrations: &Value) -> Result<Self> {
        // SQLite's NOFOLLOW checks the entire path, including macOS /var.
        // Resolve only the host-verified parent and never the database file.
        let canonical;
        let path = if path == Path::new(":memory:") {
            path
        } else {
            let parent = path
                .parent()
                .ok_or_else(|| Error::invalid("Expected installation path"))?;
            if parent.is_symlink() {
                return Err(Error::invalid("Invalid installation directory"));
            }
            let name = path
                .file_name()
                .ok_or_else(|| Error::invalid("Expected database file"))?;
            canonical = parent.canonicalize()?.join(name);
            canonical.as_path()
        };
        let flags = OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NOFOLLOW;
        let mut conn = Connection::open_with_flags(path, flags)?;
        conn.busy_timeout(Duration::from_secs(2))?;
        conn.set_db_config(DbConfig::SQLITE_DBCONFIG_DEFENSIVE, true)?;
        conn.set_db_config(DbConfig::SQLITE_DBCONFIG_TRUSTED_SCHEMA, false)?;
        conn.set_db_config(DbConfig::SQLITE_DBCONFIG_ENABLE_TRIGGER, false)?;
        conn.set_db_config(DbConfig::SQLITE_DBCONFIG_ENABLE_VIEW, false)?;
        conn.set_db_config(DbConfig::SQLITE_DBCONFIG_ENABLE_FKEY, true)?;
        for (limit, value) in [
            (Limit::SQLITE_LIMIT_ATTACHED, 0),
            (Limit::SQLITE_LIMIT_LENGTH, MAX_BYTES as i32),
            (Limit::SQLITE_LIMIT_SQL_LENGTH, 65536),
            (Limit::SQLITE_LIMIT_COLUMN, 128),
            (Limit::SQLITE_LIMIT_EXPR_DEPTH, 64),
            (Limit::SQLITE_LIMIT_COMPOUND_SELECT, 16),
            (Limit::SQLITE_LIMIT_VARIABLE_NUMBER, 256),
            (Limit::SQLITE_LIMIT_VDBE_OP, 100000),
            (Limit::SQLITE_LIMIT_LIKE_PATTERN_LENGTH, 512),
        ] {
            conn.set_limit(limit, value)?;
        }
        if !conn.table_exists(None, "_migrations")?
            && conn
                .prepare("SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'")?
                .exists([])?
        {
            return Err(Error::new(
                "migration_mismatch",
                "Unrecognized plugin database",
            ));
        }
        conn.execute_batch(
            "PRAGMA temp_store = MEMORY;
             PRAGMA max_page_count = 65536;
             CREATE TABLE IF NOT EXISTS _migrations (
                 version INTEGER PRIMARY KEY,
                 checksum TEXT NOT NULL,
                 applied_at INTEGER NOT NULL DEFAULT (unixepoch()),
                 package_version TEXT
             );
             CREATE TABLE IF NOT EXISTS _values (
                 scope TEXT NOT NULL, owner TEXT NOT NULL, key TEXT NOT NULL,
                 value TEXT NOT NULL, revision INTEGER NOT NULL,
                 PRIMARY KEY(scope, owner, key)
             ) WITHOUT ROWID;",
        )?;
        migrate(&mut conn, path, migrations)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    pub(crate) fn call(&self, method: &str, params: Value) -> Result<Value> {
        let mut db = self
            .conn
            .lock()
            .map_err(|_| Error::new("db_error", "Storage lock poisoned"))?;
        match method {
            "values.get" | "values.set" => values(&mut db, method, params),
            "db.all" | "db.get" => {
                let query: Query = serde_json::from_value(params)?;
                let sql = RestrictedSql::install(&mut db, false)?;
                sql.run(|| read(&db, query, method == "db.get"))
            }
            "db.batch" | "db.run" => {
                let queries: Vec<Query> = if method == "db.batch" {
                    serde_json::from_value(params["statements"].clone())?
                } else {
                    vec![serde_json::from_value(params)?]
                };
                if queries.is_empty() || queries.len() > MAX_STATEMENTS {
                    return Err(Error::invalid("Expected 1 to 128 write statements"));
                }
                let sql = RestrictedSql::install(&mut db, false)?;
                let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
                let mut results = sql.run(|| {
                    queries
                        .into_iter()
                        .map(|q| write(&tx, q))
                        .collect::<Result<Vec<_>>>()
                })?;
                tx.commit()?;
                Ok(if method == "db.batch" {
                    Value::Array(results)
                } else {
                    results.remove(0)
                })
            }
            _ => Err(Error::new("method_not_found", "Unknown storage method")),
        }
    }
}

// A rusqlite transaction borrows its connection. Install the callbacks before
// borrowing it, then guard *both* prepare and step of every plugin statement.
// The mutex covers this scope. Host statements (including rollback) stay usable
// after a denied statement or an interrupted recursive query.
struct RestrictedSql(Arc<AtomicBool>);

impl RestrictedSql {
    fn install(db: &mut Connection, migration: bool) -> Result<Self> {
        let active = Arc::new(AtomicBool::new(false));
        let check = Arc::clone(&active);
        db.authorizer(Some(move |ctx: AuthContext<'_>| {
            if !check.load(Ordering::Relaxed) || allowed(ctx.action, migration) {
                Authorization::Allow
            } else {
                Authorization::Deny
            }
        }))?;
        let running = Arc::clone(&active);
        let budget = Duration::from_secs(if migration { 10 } else { 2 });
        let start = Instant::now();
        db.progress_handler(
            1000,
            Some(move || running.load(Ordering::Relaxed) && start.elapsed() >= budget),
        )?;
        Ok(Self(active))
    }

    fn run<T>(&self, f: impl FnOnce() -> Result<T>) -> Result<T> {
        self.0.store(true, Ordering::Relaxed);
        let result = f();
        self.0.store(false, Ordering::Relaxed);
        result
    }
}

fn allowed(action: AuthAction<'_>, migration: bool) -> bool {
    use AuthAction::*;
    let plugin_table = |name: &str| {
        let lower = name.to_ascii_lowercase();
        !matches!(lower.as_str(), "_migrations" | "_values" | "dbstat")
            && !lower.starts_with("sqlite_")
            && !lower.starts_with("pragma_")
    };
    match action {
        Select | Recursive => true,
        Read { table_name, .. }
        | Insert { table_name }
        | Update { table_name, .. }
        | Delete { table_name } => {
            plugin_table(table_name)
                || (migration
                    && matches!(
                        table_name,
                        "sqlite_master"
                            | "sqlite_temp_master"
                            | "sqlite_sequence"
                            | "pragma_quick_check"
                    ))
        }
        Function { function_name } => !matches!(
            function_name.to_ascii_lowercase().as_str(),
            "load_extension" | "readfile" | "writefile" | "fts3_tokenizer" | "edit" | "shell"
        ),
        CreateTable { table_name } => {
            migration && (plugin_table(table_name) || table_name == "sqlite_sequence")
        }
        CreateIndex { table_name, .. }
        | DropIndex { table_name, .. }
        | DropTable { table_name }
        | AlterTable { table_name, .. } => migration && plugin_table(table_name),
        Reindex { .. } => migration,
        // SQLite generates this check for ALTER TABLE ADD COLUMN ... CHECK.
        Pragma { pragma_name, .. } => migration && pragma_name == "quick_check",
        _ => false,
    }
}

fn single<'db>(db: &'db Connection, sql: &str) -> Result<Statement<'db>> {
    let mut batch = Batch::new(db, sql);
    let stmt = batch
        .next()?
        .ok_or_else(|| Error::invalid("Missing SQL statement"))?;
    if batch.next()?.is_some() {
        return Err(Error::invalid("Expected a single SQL statement"));
    }
    Ok(stmt)
}

#[derive(Deserialize)]
struct Migration {
    version: i64,
    sql: Vec<String>,
    #[serde(rename = "packageVersion")]
    package_version: Option<String>,
}

fn migrate(db: &mut Connection, path: &Path, migrations: &Value) -> Result<()> {
    let migrations: Vec<Migration> = serde_json::from_value(migrations.clone())?;
    let sql = RestrictedSql::install(db, true)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let applied = tx
        .prepare("SELECT version, checksum FROM _migrations ORDER BY version")?
        .query_map([], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if applied.len() > migrations.len() {
        return Err(Error::new(
            "migration_mismatch",
            "Plugin database is newer than this package",
        ));
    }
    let mut pending = Vec::new();
    for (index, migration) in migrations.iter().enumerate() {
        let version = index as i64 + 1;
        if migration.version != version || migration.sql.is_empty() {
            return Err(Error::new(
                "migration_mismatch",
                format!("Expected non-empty migration {version}"),
            ));
        }
        let checksum = format!("{:x}", Sha256::digest(serde_json::to_vec(&migration.sql)?));
        if let Some((stored_version, hash)) = applied.get(index) {
            if *stored_version != version || hash != &checksum {
                return Err(Error::new(
                    "migration_mismatch",
                    format!("Migration {version} was changed"),
                ));
            }
        } else {
            pending.push((migration, checksum));
        }
    }
    if pending.is_empty() {
        return Ok(tx.commit()?);
    }
    if path != Path::new(":memory:")
        && (!applied.is_empty()
            || tx.query_row("SELECT EXISTS(SELECT 1 FROM _values)", [], |r| {
                r.get::<_, bool>(0)
            })?)
    {
        // BEGIN IMMEDIATE prevents a concurrent writer. A second connection
        // reads the last committed version, including any data still in WAL.
        let flags = OpenFlags::SQLITE_OPEN_NOFOLLOW;
        let src = Connection::open_with_flags(path, flags | OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let dest =
            path.with_added_extension(format!("v{}.{}.bak", applied.len(), uuid::Uuid::new_v4()));
        let mut backup = Connection::open_with_flags(
            dest,
            flags | OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE,
        )?;
        if !matches!(Backup::new(&src, &mut backup)?.step(-1)?, StepResult::Done) {
            return Err(Error::new("db_error", "Could not snapshot plugin database"));
        }
    }
    for (migration, checksum) in pending {
        sql.run(|| {
            for statement in &migration.sql {
                let mut stmt = single(&tx, statement)?;
                if stmt.readonly() || stmt.column_count() != 0 {
                    return Err(Error::invalid("Migrations require DDL or write statements"));
                }
                stmt.execute([])?;
            }
            Ok(())
        })?;
        tx.execute(
            "INSERT INTO _migrations(version, checksum, package_version) VALUES (?1, ?2, ?3)",
            params![migration.version, checksum, migration.package_version],
        )?;
    }
    // Foreign keys could otherwise introduce an implicit dependency on the
    // host's internal tables even when direct reads are denied.
    if tx
        .prepare(
            r#"SELECT 1 FROM sqlite_schema s JOIN pragma_foreign_key_list(s.name) f
           WHERE s.type = 'table' AND f."table" COLLATE NOCASE IN ('_values','_migrations')"#,
        )?
        .exists([])?
    {
        return Err(Error::invalid("Foreign key to a protected table"));
    }
    let check: String = tx.query_row("PRAGMA quick_check", [], |row| row.get(0))?;
    if check != "ok" || tx.prepare("PRAGMA foreign_key_check")?.exists([])? {
        return Err(Error::new(
            "db_error",
            "Plugin database failed integrity checks",
        ));
    }
    tx.commit()?;
    Ok(())
}

#[derive(Deserialize)]
struct Query {
    sql: String,
    #[serde(default)]
    params: Vec<Value>,
}

fn bind(params: Vec<Value>) -> Result<Vec<SqlValue>> {
    params
        .into_iter()
        .map(|v| {
            Ok(match v {
                Value::Null => SqlValue::Null,
                Value::Bool(v) => SqlValue::Integer(i64::from(v)),
                Value::String(v) => SqlValue::Text(v),
                Value::Number(v) if v.is_f64() => SqlValue::Real(v.as_f64().unwrap()),
                Value::Number(v) => SqlValue::Integer(
                    v.as_i64()
                        .ok_or_else(|| Error::invalid("SQLite integer out of range"))?,
                ),
                _ => return Err(Error::invalid("SQL parameters must be JSON scalars")),
            })
        })
        .collect()
}

fn write(db: &Connection, query: Query) -> Result<Value> {
    let mut stmt = single(db, &query.sql)?;
    if stmt.readonly() || stmt.column_count() != 0 {
        return Err(Error::invalid("Expected a write without RETURNING"));
    }
    let changes = stmt.execute(params_from_iter(bind(query.params)?))?;
    Ok(json!({"changes": changes, "lastInsertRowid": db.last_insert_rowid()}))
}

fn read(db: &Connection, query: Query, first: bool) -> Result<Value> {
    let mut stmt = single(db, &query.sql)?;
    if !stmt.readonly() || stmt.column_count() == 0 {
        return Err(Error::invalid("Expected a read-only query"));
    }
    let columns: Vec<String> = stmt.column_names().map(str::to_owned).collect();
    let mut rows = stmt.query(params_from_iter(bind(query.params)?))?;
    let mut result = Vec::new();
    let mut size = 0;
    while let Some(row) = rows.next()? {
        let mut object = serde_json::Map::new();
        for (index, column) in columns.iter().enumerate() {
            let item = match row.get_ref(index)? {
                ValueRef::Null => Value::Null,
                ValueRef::Integer(n) => Value::from(n),
                ValueRef::Real(n) if n.is_finite() => Value::from(n),
                ValueRef::Text(s) => Value::String(
                    std::str::from_utf8(s)
                        .map_err(|_| Error::invalid("Expected UTF-8 text"))?
                        .to_owned(),
                ),
                _ => return Err(Error::invalid("Expected JSON-compatible SQL values")),
            };
            size += column.len() + serde_json::to_vec(&item)?.len() + 4;
            if size > MAX_BYTES || result.len() >= MAX_ROWS {
                return Err(Error::new(
                    "db_limit",
                    "Result exceeds limits. Use LIMIT and pagination",
                ));
            }
            if object.insert(column.clone(), item).is_some() {
                return Err(Error::invalid(
                    "Duplicate column name, use AS to disambiguate",
                ));
            }
        }
        if first {
            return Ok(Value::Object(object));
        }
        result.push(Value::Object(object));
    }
    Ok(if first {
        Value::Null
    } else {
        Value::Array(result)
    })
}

fn values(db: &mut Connection, method: &str, p: Value) -> Result<Value> {
    let scope = p["scope"]
        .as_str()
        .ok_or_else(|| Error::invalid("Missing scope"))?;
    let owner = match scope {
        "profile" if p.get("id").is_none() => "",
        "workspace" | "project" | "chat" => p["id"]
            .as_str()
            .filter(|s| !s.trim().is_empty() && s.len() <= 256)
            .ok_or_else(|| Error::invalid("Expected scope id"))?,
        _ => return Err(Error::invalid("Invalid scope or profile id")),
    };
    let key = p["key"]
        .as_str()
        .filter(|s| !s.trim().is_empty() && s.len() <= 256)
        .ok_or_else(|| Error::invalid("Expected a key"))?;
    if method == "values.get" {
        let row: Option<(String, i64)> = db
            .query_row(
                "SELECT value, revision FROM _values WHERE scope = ?1 AND owner = ?2 AND key = ?3",
                params![scope, owner, key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        return match row {
            Some((value, revision)) => {
                Ok(json!({"value": serde_json::from_str::<Value>(&value)?, "revision": revision}))
            }
            None => Ok(Value::Null),
        };
    }

    let value = p
        .get("value")
        .ok_or_else(|| Error::invalid("Missing value"))?;
    let expected = p
        .get("expectedRevision")
        .map(|revision| {
            revision
                .as_i64()
                .filter(|v| *v >= 0)
                .ok_or_else(|| Error::invalid("Expected a non-negative revision"))
        })
        .transpose()?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let current: i64 = tx
        .query_row(
            "SELECT revision FROM _values WHERE scope = ?1 AND owner = ?2 AND key = ?3",
            params![scope, owner, key],
            |r| r.get(0),
        )
        .optional()?
        .unwrap_or(0);
    if expected.is_some_and(|r| r != current) {
        return Err(Error::new("revision_conflict", "Value was changed"));
    }
    let revision = current + 1;
    tx.execute(
        "INSERT INTO _values(scope, owner, key, value, revision) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(scope, owner, key) DO UPDATE SET value = excluded.value, revision = excluded.revision",
        params![scope, owner, key, serde_json::to_string(value)?, revision],
    )?;
    tx.commit()?;
    Ok(json!({"value": value, "revision": revision}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn memory() -> &'static Path {
        Path::new(":memory:")
    }

    fn schema() -> Value {
        json!([{"version":1,"sql":[
            "CREATE TABLE bindings (external_id TEXT PRIMARY KEY NOT NULL, chat_id TEXT NOT NULL)"
        ]}])
    }

    #[test]
    fn migrations_preserve_rows_and_reject_drift() -> Result<()> {
        let storage = PluginStorage::open(memory(), &schema())?;
        storage.call(
            "db.run",
            json!({
                "sql":"INSERT INTO bindings VALUES (?,?)", "params":["telegram", "chat:1"]
            }),
        )?;
        let mut next = schema();
        next.as_array_mut().unwrap().push(json!({"version":2,"sql":[
            "ALTER TABLE bindings ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1))",
            "CREATE INDEX by_chat ON bindings(chat_id)"
        ]}));
        {
            let mut db = storage.conn.lock().unwrap();
            migrate(&mut db, memory(), &next)?;
            migrate(&mut db, memory(), &next)?;
            let mut changed = next.clone();
            changed[0]["sql"][0] = json!("CREATE TABLE replaced(id INTEGER)");
            for invalid in [
                schema(),
                changed,
                json!([{"version":2, "sql":["CREATE TABLE t(id)"]}]),
            ] {
                assert_eq!(
                    migrate(&mut db, memory(), &invalid).unwrap_err().code,
                    "migration_mismatch"
                );
            }
        }
        let row = storage.call(
            "db.get",
            json!({"sql":"SELECT chat_id, enabled FROM bindings"}),
        )?;
        assert_eq!(row, json!({"chat_id":"chat:1", "enabled":1}));
        Ok(())
    }

    #[test]
    fn migration_failure_rolls_back_ddl_and_versions() -> Result<()> {
        let storage = PluginStorage::open(memory(), &json!([]))?;
        let mut db = storage.conn.lock().unwrap();
        let mut migration = schema();
        migration
            .as_array_mut()
            .unwrap()
            .push(json!({"version":2,"sql":["INSERT INTO unknown VALUES (1)"]}));
        assert!(migrate(&mut db, memory(), &migration).is_err());
        assert!(!db.table_exists(None, "bindings")?);
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM _migrations", [], |r| r
                .get::<_, i64>(0))?,
            0
        );
        migrate(&mut db, memory(), &schema())?;
        Ok(())
    }

    #[test]
    fn disk_snapshot_includes_wal_and_failed_upgrade_reopens_at_old_version() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("inf-storage-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir)?;
        let path = dir.join("data.sqlite");
        let db = PluginStorage::open(&path, &schema())?;
        db.conn
            .lock()
            .unwrap()
            .execute_batch("PRAGMA journal_mode = WAL;")?;
        db.call(
            "db.run",
            json!({"sql":"INSERT INTO bindings VALUES ('channel', 'chat:5')"}),
        )?;
        let key = json!({"scope":"profile", "key":"selected", "value":true});
        db.call("values.set", key.clone())?;
        assert!(dir.join("data.sqlite-wal").metadata()?.len() > 0);

        let mut next = schema();
        next.as_array_mut()
            .unwrap()
            .push(json!({"version":2, "sql":[
                "ALTER TABLE bindings ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1",
                "INSERT INTO missing VALUES (42)"
            ]}));
        assert!(PluginStorage::open(&path, &next).is_err());
        drop(db);
        let backup = std::fs::read_dir(&dir)?
            .filter_map(|entry| entry.ok().map(|e| e.path()))
            .find(|path| path.extension().is_some_and(|ext| ext == "bak"))
            .expect("upgrade should create a snapshot");
        for file in [&path, &backup] {
            let reopened = PluginStorage::open(file, &schema())?;
            let row = reopened.call("db.get", json!({"sql":"SELECT * FROM bindings"}))?;
            assert_eq!(row, json!({"external_id":"channel","chat_id":"chat:5"}));
            assert_eq!(
                reopened.call("values.get", key.clone())?,
                json!({"value":true,"revision":1})
            );
        }

        next[1]["sql"].as_array_mut().unwrap().pop();
        let upgraded = PluginStorage::open(&path, &next)?;
        assert_eq!(
            upgraded.call("db.get", json!({"sql":"SELECT enabled FROM bindings"}))?,
            json!({"enabled":1})
        );
        drop(upgraded);
        assert!(PluginStorage::open(&path, &schema()).is_err());
        PluginStorage::open(&path, &next)?;
        Ok(())
    }

    #[test]
    fn untrusted_sql_cannot_cross_the_storage_boundary() -> Result<()> {
        let storage = PluginStorage::open(memory(), &schema())?;
        for statement in [
            "ATTACH ':memory:' AS other",
            "CREATE TEMP TABLE t(x)",
            "CREATE VIRTUAL TABLE v USING fts5(body)",
            "CREATE TRIGGER t AFTER INSERT ON bindings BEGIN DELETE FROM bindings; END",
            "CREATE VIEW v AS SELECT * FROM _values",
            "UPDATE _MIGRATIONS SET checksum='fake'",
            "ALTER TABLE _values RENAME TO leaked",
            "CREATE TABLE fk(x REFERENCES _Migrations(version))",
            "CREATE TABLE leaked AS SELECT * FROM _values",
            "PRAGMA writable_schema=ON",
            "COMMIT",
        ] {
            let mut migrations = schema();
            migrations
                .as_array_mut()
                .unwrap()
                .push(json!({"version":2, "sql":[statement]}));
            assert!(
                PluginStorage::open(memory(), &migrations).is_err(),
                "{statement}"
            );
        }
        for (method, statement) in [
            ("db.run", "DROP TABLE bindings"),
            (
                "db.run",
                "INSERT INTO bindings VALUES ('a','b'); DELETE FROM bindings",
            ),
            (
                "db.run",
                "INSERT INTO bindings VALUES ('a','b') RETURNING *",
            ),
            (
                "db.get",
                "INSERT INTO bindings VALUES ('a','b') RETURNING *",
            ),
            ("db.all", "SELECT * FROM _Values"),
            ("db.get", "SELECT count(*) FROM _migrations"),
            ("db.all", "SELECT * FROM pragma_database_list"),
            ("db.get", "PRAGMA database_list"),
            ("db.get", "SELECT load_extension('disabled')"),
            ("db.get", "SELECT * FROM sqlite_schema"),
        ] {
            assert!(
                storage.call(method, json!({"sql":statement})).is_err(),
                "{statement}"
            );
        }
        assert_eq!(
            storage.call("db.get", json!({"sql":"SELECT * FROM bindings"}))?,
            Value::Null
        );
        Ok(())
    }

    #[test]
    fn statements_are_bound_and_batches_commit_atomically_per_installation() -> Result<()> {
        let first = PluginStorage::open(memory(), &schema())?;
        let second = PluginStorage::open(memory(), &schema())?;
        let insert =
            json!({"sql":"INSERT INTO bindings VALUES (?, ?)", "params":["x'; --", "chat:1"]});
        let all = json!({"sql":"SELECT * FROM bindings ORDER BY rowid"});
        assert!(
            first
                .call("db.batch", json!({"statements":[insert, insert]}))
                .is_err()
        );
        assert_eq!(first.call("db.all", all.clone())?, json!([]));
        assert_eq!(
            first.call(
                "db.batch",
                json!({"statements":[
                    insert, {"sql":"INSERT INTO bindings VALUES ('two', 'chat:2')"}
                ]})
            )?,
            json!([{"changes":1,"lastInsertRowid":1},{"changes":1,"lastInsertRowid":2}])
        );
        assert_eq!(
            first.call("db.all", all.clone())?,
            json!([
                {"external_id":"x'; --", "chat_id":"chat:1"},
                {"external_id":"two","chat_id":"chat:2"}
            ])
        );
        assert_eq!(second.call("db.all", all)?, json!([]));
        Ok(())
    }

    #[test]
    fn scoped_values_distinguish_missing_from_null_and_reject_stale_writes() -> Result<()> {
        let storage = PluginStorage::open(memory(), &json!([]))?;
        let key = json!({"scope":"workspace","id":"w1","key":"model"});
        assert_eq!(storage.call("values.get", key.clone())?, Value::Null);
        let mut data = key.clone();
        data["value"] = Value::Null;
        data["expectedRevision"] = json!(0);
        assert_eq!(
            storage.call("values.set", data.clone())?,
            json!({"value":null, "revision":1})
        );
        assert_eq!(
            storage.call("values.set", data.clone()).unwrap_err().code,
            "revision_conflict"
        );
        data["value"] = json!({"choices":[1,"two",true]});
        data["expectedRevision"] = json!(1);
        let updated = storage.call("values.set", data)?;
        assert_eq!(updated["revision"], 2);
        assert_eq!(storage.call("values.get", key)?, updated);
        for scope in [
            json!({"scope":"profile","key":"model"}),
            json!({"scope":"chat","id":"w1","key":"model"}),
        ] {
            assert_eq!(storage.call("values.get", scope)?, Value::Null);
        }
        assert!(
            storage
                .call("values.get", json!({"scope":"project","key":"model"}))
                .is_err()
        );
        Ok(())
    }

    #[test]
    fn result_limit_does_not_break_later_queries() -> Result<()> {
        let storage = PluginStorage::open(memory(), &json!([]))?;
        let recursive = json!({"sql":"WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n) SELECT i FROM n"});
        assert_eq!(
            storage.call("db.all", recursive.clone()).unwrap_err().code,
            "db_limit"
        );
        assert_eq!(storage.call("db.get", recursive)?, json!({"i":1}));
        Ok(())
    }
}
