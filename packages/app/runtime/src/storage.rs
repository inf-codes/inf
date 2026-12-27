use anyhow::{Result, ensure};
use inf_codes_sync::{ActionError, Config, Host, Outcome};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Serialize, de::DeserializeOwned};
use std::{
    env, fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

pub fn home() -> Result<PathBuf> {
    let path = env::var_os("INF_CODES_HOME")
        .map(PathBuf::from)
        .or_else(|| env::home_dir().map(|dir| dir.join(".inf.codes")))
        .ok_or_else(|| anyhow::anyhow!("Set INF_CODES_HOME to a private directory"))?;
    ensure!(path.is_absolute(), "INF_CODES_HOME must be absolute");
    private_dir(&path)?;
    Ok(path)
}

pub fn private_dir(path: &Path) -> Result<()> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.recursive(true).create(path)?;
    Ok(())
}

pub struct Store(Mutex<Connection>);

impl Store {
    pub fn open(home: &Path, config: &Config) -> Result<Self> {
        config.validate()?;
        let path = home.join("groups").join(&config.group).join(&config.id);
        private_dir(&path)?;
        Self::init(Connection::open(path.join("state.sqlite3"))?)
    }

    pub fn memory() -> Result<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(connection: Connection) -> Result<Self> {
        connection.execute_batch(
            "CREATE TABLE IF NOT EXISTS state (plugin TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS bundles (digest TEXT PRIMARY KEY, content TEXT NOT NULL);",
        )?;
        Ok(Self(Mutex::new(connection)))
    }

    fn read<T: DeserializeOwned + Default>(connection: &Connection, plugin: &str) -> Result<T> {
        let data: Option<String> = connection
            .query_row(
                "SELECT value FROM state WHERE plugin = ?1",
                [plugin],
                |row| row.get(0),
            )
            .optional()?;
        Ok(match data {
            Some(data) => serde_json::from_str(&data)?,
            None => T::default(),
        })
    }

    pub fn get<T: DeserializeOwned + Default>(&self, plugin: &str) -> Result<T> {
        Self::read(&self.0.lock().expect("plugin store"), plugin)
    }

    // Serialize writes per host. A rejected snapshot or failed transaction must
    // leave both the DB and the state observed by connected devices unchanged.
    pub fn update<T: DeserializeOwned + Default + Serialize>(
        &self,
        host: &Host,
        plugin: &str,
        change: impl FnOnce(&mut T) -> Outcome,
    ) -> Outcome {
        let mut connection = self.0.lock().expect("plugin store");
        let tx = connection.transaction().map_err(|_| ActionError::Failed)?;
        let mut value = Self::read(&tx, plugin).map_err(|_| ActionError::Failed)?;
        let result = change(&mut value)?;
        let state = serde_json::to_value(&value).map_err(|_| ActionError::Failed)?;
        let json = serde_json::to_string(&state).map_err(|_| ActionError::Failed)?;
        host.publish_after(plugin, state, move || {
            tx.execute(
                "INSERT INTO state(plugin, value) VALUES (?1, ?2)
                 ON CONFLICT(plugin) DO UPDATE SET value = excluded.value",
                params![plugin, json],
            )
            .map_err(|_| ActionError::Failed)?;
            tx.commit().map_err(|_| ActionError::Failed)
        })?;
        Ok(result)
    }

    pub fn put_bundle(&self, digest: &str, content: &str) -> Result<()> {
        self.0.lock().expect("plugin store").execute(
            "INSERT OR IGNORE INTO bundles(digest, content) VALUES (?1, ?2)",
            [digest, content],
        )?;
        Ok(())
    }

    pub fn bundle(&self, digest: &str) -> Result<Option<String>> {
        Ok(self
            .0
            .lock()
            .expect("plugin store")
            .query_row(
                "SELECT content FROM bundles WHERE digest = ?1",
                [digest],
                |row| row.get(0),
            )
            .optional()?)
    }
}
