use anyhow::{Result, ensure};
use inf_codes_sync::{ActionError, Config, Host, Outcome};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::Value;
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

pub fn move_to_trash(path: &Path) -> Result<()> {
    ensure!(path.is_absolute() && !path.symlink_metadata()?.is_symlink());
    #[cfg(target_os = "macos")]
    ensure!(
        std::process::Command::new("/usr/bin/trash")
            .arg(path)
            .output()?
            .status
            .success()
    );
    #[cfg(any(windows, target_os = "linux"))]
    trash::delete(path)?;
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    anyhow::bail!("no system trash");
    Ok(())
}

pub struct Store {
    connection: Mutex<Connection>,
    node: Option<(PathBuf, fs::File)>,
}

impl Store {
    pub fn open(home: &Path, config: &Config) -> Result<Self> {
        config.validate()?;
        let path = home.join("groups").join(&config.group).join(&config.id);
        private_dir(&path)?;
        // Recovery marks persisted in-flight turns as interrupted. A second
        // process must not recover a database still owned by a running server.
        let lease = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(path.join("server.lock"))?;
        lease
            .try_lock()
            .map_err(|_| anyhow::anyhow!("Node storage in use"))?;
        Self::init(
            Connection::open(path.join("state.sqlite3"))?,
            Some((path, lease)),
        )
    }

    pub fn memory() -> Result<Self> {
        Self::init(Connection::open_in_memory()?, None)
    }

    pub(crate) fn node(&self) -> Option<(&Path, &fs::File)> {
        self.node
            .as_ref()
            .map(|(path, lease)| (path.as_path(), lease))
    }

    fn init(connection: Connection, node: Option<(PathBuf, fs::File)>) -> Result<Self> {
        connection.execute_batch(
            "CREATE TABLE IF NOT EXISTS state (plugin TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS bundles (digest TEXT PRIMARY KEY, content TEXT NOT NULL);",
        )?;
        Ok(Self {
            connection: Mutex::new(connection),
            node,
        })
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
        Self::read(&self.connection.lock().expect("plugin store"), plugin)
    }

    pub(crate) fn with_connection<T>(
        &self,
        query: impl FnOnce(&Connection) -> rusqlite::Result<T>,
    ) -> rusqlite::Result<T> {
        query(&self.connection.lock().expect("plugin store"))
    }

    pub fn update<T: DeserializeOwned + Default + Serialize>(
        &self,
        host: &Host,
        plugin: &str,
        change: impl FnOnce(&mut T) -> Outcome,
    ) -> Outcome {
        self.update_with_tx(host, plugin, |value, _| change(value))
    }

    // Keep private rows and their published summary in one transaction. A
    // rejected snapshot must leave neither a new row nor a new revision.
    pub(crate) fn update_with_tx<T: DeserializeOwned + Default + Serialize>(
        &self,
        host: &Host,
        plugin: &str,
        change: impl FnOnce(&mut T, &Transaction<'_>) -> Outcome,
    ) -> Outcome {
        self.update_related(host, plugin, None, change)
    }

    pub(crate) fn update_related<T: DeserializeOwned + Default + Serialize>(
        &self,
        host: &Host,
        plugin: &str,
        related: Option<(&str, Value)>,
        change: impl FnOnce(&mut T, &Transaction<'_>) -> Outcome,
    ) -> Outcome {
        let mut connection = self.connection.lock().expect("plugin store");
        let tx = connection.transaction().map_err(|_| ActionError::Failed)?;
        let mut value = Self::read(&tx, plugin).map_err(|_| ActionError::Failed)?;
        let result = change(&mut value, &tx)?;
        let state = serde_json::to_value(&value).map_err(|_| ActionError::Failed)?;
        let json = serde_json::to_string(&state).map_err(|_| ActionError::Failed)?;
        let commit = move || {
            tx.execute(
                "INSERT INTO state(plugin, value) VALUES (?1, ?2)
                 ON CONFLICT(plugin) DO UPDATE SET value = excluded.value",
                params![plugin, json],
            )
            .map_err(|_| ActionError::Failed)?;
            tx.commit().map_err(|_| ActionError::Failed)
        };
        match related {
            Some(other) => host.publish_batch_after([(plugin, state), other], commit)?,
            None => host.publish_after(plugin, state, commit)?,
        }
        Ok(result)
    }

    pub(crate) fn stage_bundle(
        tx: &Transaction<'_>,
        digest: &str,
        content: &str,
    ) -> Result<(), ActionError> {
        tx.execute(
            "INSERT OR IGNORE INTO bundles(digest, content) VALUES (?1, ?2)",
            [digest, content],
        )
        .map_err(|_| ActionError::Failed)?;
        Ok(())
    }

    pub fn bundle(&self, digest: &str) -> Result<Option<String>> {
        Ok(self
            .connection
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
