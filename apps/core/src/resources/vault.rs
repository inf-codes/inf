//! The ordinary databases and their event logs never see a secret value.
//! Local encryption keys are created only on first use, outside SQLite.
use super::{Secret, name, protected_file};
use crate::{Error, Result, database::private_directory};
use chacha20poly1305::{
    XChaCha20Poly1305, XNonce,
    aead::{Aead, AeadCore, KeyInit, OsRng, Payload, rand_core::RngCore},
};
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    fs::OpenOptions,
    io::{Read, Write},
    path::Path,
};
use zeroize::Zeroizing;

pub(super) struct Vault {
    db: Connection,
    key: Zeroizing<[u8; 32]>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Request {
    set: String,
    key: String,
    expected_revision: Option<i64>,
    revision: Option<i64>,
    value: Option<String>,
}

fn invalid() -> Error {
    Error::invalid("Invalid secret request")
}
fn locked() -> Error {
    Error::new(
        "vault_locked",
        "Secret store unavailable or record authentication failed",
    )
}
fn conflict() -> Error {
    Error::new("revision_conflict", "Secret revision changed")
}

impl Request {
    fn parse(value: Value) -> Result<Self> {
        // Never reflect malformed credential fields in a transport error.
        let input: Self = serde_json::from_value(value).map_err(|_| invalid())?;
        if !name(&input.set)
            || !name(&input.key)
            || input
                .value
                .as_ref()
                .is_some_and(|s| s.is_empty() || s.len() > 16384 || s.contains('\0'))
        {
            return Err(invalid());
        }
        Ok(input)
    }

    fn aad(&self, revision: i64) -> Result<Vec<u8>> {
        Ok(serde_json::to_vec(&(
            "inf.shared-secret.v1",
            &self.set,
            &self.key,
            revision,
        ))?)
    }

    fn status(&self, revision: i64, configured: bool) -> Value {
        json!({"set":self.set, "key":self.key, "revision":revision, "configured":configured})
    }
}

impl Vault {
    #[cfg(not(unix))]
    pub(super) fn open(_: &Path) -> Result<Self> {
        Err(Error::new(
            "unsupported_target",
            "Private key provisioning requires Unix",
        ))
    }

    #[cfg(unix)]
    pub(super) fn open(profile: &Path) -> Result<Self> {
        use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
        let dir = profile.join("secrets");
        private_directory(&dir)?;
        let metadata = dir.symlink_metadata()?;
        // SAFETY: geteuid has no preconditions and returns the effective user ID.
        if metadata.mode() & 0o7777 != 0o700 || metadata.uid() != unsafe { libc::geteuid() } {
            return Err(locked());
        }
        let database = dir.join("vault.sqlite");
        let keyfile = dir.join("master.key");
        let mut key = Zeroizing::new([0u8; 32]);
        if !keyfile.try_exists()? {
            if database.try_exists()? {
                return Err(locked());
            }
            OsRng.try_fill_bytes(key.as_mut()).map_err(|_| locked())?;
            let mut out = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&keyfile)?;
            out.write_all(key.as_ref())?;
            out.sync_all()?;
        }
        let mut input = protected_file(&keyfile)?;
        if input.metadata()?.len() != 32 {
            return Err(locked());
        }
        input.read_exact(key.as_mut())?;
        let db = Connection::open_with_flags(
            database,
            OpenFlags::SQLITE_OPEN_CREATE
                | OpenFlags::SQLITE_OPEN_READ_WRITE
                | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?;
        db.execute_batch(
            "PRAGMA trusted_schema = OFF;
            CREATE TABLE IF NOT EXISTS shared_secrets(
                scope TEXT NOT NULL, name TEXT NOT NULL,
                revision INTEGER NOT NULL CHECK(revision>0), sealed BLOB,
                PRIMARY KEY(scope,name)
            ) STRICT;",
        )?;
        Ok(Self { db, key })
    }

    fn row(&self, request: &Request) -> Result<(i64, Option<Vec<u8>>)> {
        Ok(self
            .db
            .query_row(
                "SELECT revision,sealed FROM shared_secrets WHERE scope=? AND name=?",
                params![request.set, request.key],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?
            .unwrap_or((0, None)))
    }

    fn seal(&self, request: &Request, revision: i64, value: &str) -> Result<Vec<u8>> {
        let cipher = XChaCha20Poly1305::new((&*self.key).into());
        let nonce = XChaCha20Poly1305::generate_nonce(&mut OsRng);
        let mut sealed = nonce.to_vec();
        let data = Payload {
            msg: value.as_bytes(),
            aad: &request.aad(revision)?,
        };
        sealed.extend(cipher.encrypt(&nonce, data).map_err(|_| locked())?);
        Ok(sealed)
    }

    fn reveal(&self, request: &Request, revision: i64, sealed: &[u8]) -> Result<Zeroizing<String>> {
        let (nonce, body) = sealed.split_at_checked(24).ok_or_else(locked)?;
        let cipher = XChaCha20Poly1305::new((&*self.key).into());
        let data = Payload {
            msg: body,
            aad: &request.aad(revision)?,
        };
        let plain = cipher
            .decrypt(XNonce::from_slice(nonce), data)
            .map_err(|_| locked())?;
        Ok(Zeroizing::new(
            String::from_utf8(plain).map_err(|_| locked())?,
        ))
    }

    fn write(&self, mut request: Request, revision: i64) -> Result<Value> {
        if revision <= 0 || revision > 9_007_199_254_740_991 {
            return Err(invalid());
        }
        let secret = request.value.take().map(Zeroizing::new);
        let sealed = secret
            .as_ref()
            .map(|s| self.seal(&request, revision, s))
            .transpose()?;
        let n = self.db.execute(
            "INSERT INTO shared_secrets(scope,name,revision,sealed) VALUES(?,?,?,?)
            ON CONFLICT(scope,name) DO UPDATE SET revision=excluded.revision,sealed=excluded.sealed
            WHERE excluded.revision>shared_secrets.revision",
            params![request.set, request.key, revision, sealed],
        )?;
        if n != 1 {
            return Err(conflict());
        }
        Ok(request.status(revision, secret.is_some()))
    }

    pub(super) fn manage(&self, method: &str, params: Value) -> Result<Value> {
        if method == "secrets.list" {
            if params != json!({}) {
                return Err(invalid());
            }
            // Only metadata is projected. Ciphertexts and tombstones stay here.
            let rows = self.db.prepare_cached(
                "SELECT scope,name,revision FROM shared_secrets WHERE sealed IS NOT NULL ORDER BY scope,name"
            )?.query_map([], |row| Ok(json!({
                "set": row.get::<_, String>(0)?, "key": row.get::<_, String>(1)?,
                "revision": row.get::<_, i64>(2)?, "configured": true
            })))?.collect::<rusqlite::Result<Vec<_>>>()?;
            return Ok(Value::Array(rows));
        }
        let request = Request::parse(params)?;
        if request.revision.is_some() {
            return Err(invalid());
        }
        let (revision, sealed) = self.row(&request)?;
        if request.expected_revision.is_some_and(|r| r != revision) {
            return Err(conflict());
        }
        match method {
            "secrets.status" if request.value.is_none() => {
                Ok(request.status(revision, sealed.is_some()))
            }
            "secrets.set" if request.value.is_some() => self.write(request, revision + 1),
            "secrets.remove" if request.value.is_none() => self.write(request, revision + 1),
            _ => Err(invalid()),
        }
    }

    pub(super) fn secret(&self, binding: &Secret) -> Result<Zeroizing<String>> {
        let request = Request {
            set: binding.set.clone(),
            key: binding.key.clone(),
            expected_revision: None,
            revision: None,
            value: None,
        };
        let (revision, sealed) = self.row(&request)?;
        let body = sealed.ok_or_else(|| {
            Error::new("secret_missing", "Required secret has not been configured")
        })?;
        self.reveal(&request, revision, &body)
    }

    pub(super) fn export(&self, params: Value) -> Result<Value> {
        let request = Request::parse(params)?;
        if request.value.is_some() || request.revision.is_some() {
            return Err(invalid());
        }
        let (revision, sealed) = self.row(&request)?;
        if revision == 0 {
            return Err(Error::new("secret_missing", "Unknown secret"));
        }
        if request.expected_revision.is_some_and(|r| r != revision) {
            return Err(conflict());
        }
        let secret = sealed
            .map(|body| self.reveal(&request, revision, &body))
            .transpose()?;
        Ok(json!({"set":request.set,"key":request.key,
            "value":secret.as_ref().map(|s| s.as_str()),"revision":revision}))
    }

    pub(super) fn install(&self, params: Value) -> Result<Value> {
        if params.get("value").is_none() {
            return Err(invalid());
        }
        let request = Request::parse(params)?;
        let revision = request.revision.ok_or_else(invalid)?;
        if request.expected_revision.is_some() {
            return Err(invalid());
        }
        let (local, sealed) = self.row(&request)?;
        if local == revision && local > 0 {
            let previous = sealed
                .map(|body| self.reveal(&request, local, &body))
                .transpose()?;
            if previous.as_ref().map(|s| s.as_str()) == request.value.as_deref() {
                return Ok(request.status(revision, previous.is_some()));
            }
            return Err(conflict());
        }
        self.write(request, revision)
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn open() -> Vault {
        // Match Core's canonical profile root when macOS TMPDIR starts with /var.
        let dir = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("inf-vault-{}", crate::database::id()));
        Vault::open(&dir).unwrap()
    }

    #[test]
    fn transfer_is_idempotent_and_a_revoked_value_cannot_be_replayed() -> Result<()> {
        let from = open();
        let to = open();
        let reference = json!({"set":"ci","key":"token"});
        let mut input = reference.clone();
        input["value"] = json!("synthetic");
        from.manage("secrets.set", input)?;
        let payload = from.export(reference.clone())?;
        let status = to.install(payload.clone())?;
        assert!(status.get("value").is_none());
        assert_eq!(to.install(payload.clone())?, status);
        assert_eq!(to.export(reference.clone())?, payload);
        from.manage("secrets.remove", reference.clone())?;
        assert_eq!(to.install(from.export(reference)?)?["configured"], false);
        assert_eq!(to.install(payload).unwrap_err().code, "revision_conflict");
        Ok(())
    }

    #[test]
    fn ciphertext_is_bound_to_the_secret_identity_and_revision() -> Result<()> {
        let vault = open();
        vault.manage(
            "secrets.set",
            json!({"set":"ci","key":"a","value":"synthetic"}),
        )?;
        vault.db.execute("UPDATE shared_secrets SET name='b'", [])?;
        let swapped = vault.export(json!({"set":"ci","key":"b"}));
        assert_eq!(swapped.unwrap_err().code, "vault_locked");
        vault
            .db
            .execute("UPDATE shared_secrets SET name='a',revision=2", [])?;
        let changed = vault.export(json!({"set":"ci","key":"a"}));
        assert_eq!(changed.unwrap_err().code, "vault_locked");
        Ok(())
    }
}
