//! Only the owning node holds Expo addresses. Neither the replicated state nor
//! the return value of an action may contain a full token.
use super::{Hub, ID, now, parse, random_id};
use crate::{devices, plugins, storage::Store};
use inf_codes_sync::{ActionError, Host, Network, Outcome};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;

pub(super) fn init(store: &Store) -> rusqlite::Result<()> {
    store.with_connection(|db| {
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS push_devices (
            id TEXT PRIMARY KEY, phone TEXT UNIQUE, token TEXT UNIQUE NOT NULL,
            platform TEXT NOT NULL, label TEXT NOT NULL, locale TEXT NOT NULL,
            seen INTEGER NOT NULL, generation INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS push_receipts (
            ticket TEXT PRIMARY KEY, device TEXT NOT NULL, generation INTEGER NOT NULL,
            sent INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS push_receipts_sent ON push_receipts(sent);
         CREATE TABLE IF NOT EXISTS push_banners (
            notice TEXT NOT NULL, device TEXT NOT NULL, generation INTEGER NOT NULL,
            sent INTEGER NOT NULL, PRIMARY KEY (notice, device)
         );
         CREATE TRIGGER IF NOT EXISTS push_forget_device AFTER DELETE ON push_devices
            BEGIN
                DELETE FROM push_receipts WHERE device = OLD.id;
                DELETE FROM push_banners WHERE device = OLD.id;
            END;",
        )
    })
}

pub(crate) fn revoke(db: &Connection, phone: &str) -> rusqlite::Result<()> {
    if db.table_exists(None, "push_devices")? {
        db.execute("DELETE FROM push_devices WHERE phone=?1", [phone])?;
    }
    Ok(())
}

pub(super) struct Device {
    pub id: String,
    pub token: String,
    pub locale: String,
    pub generation: i64,
}

// A read may race with the original HTTP request. Claim only the exact
// registrations for which Expo acknowledged a banner, at most once.
pub(super) fn take_banners(store: &Store, id: &str) -> rusqlite::Result<Vec<Device>> {
    store.with_connection(|db| {
        let tx = db.unchecked_transaction()?;
        let devices = tx
            .prepare(
                "SELECT d.id, d.token, d.locale, d.generation
                 FROM push_devices d JOIN push_banners b
                 ON b.device = d.id AND b.generation = d.generation
                 WHERE b.notice = ?1 ORDER BY d.id",
            )?
            .query_map([id], read_device)?
            .collect::<rusqlite::Result<_>>()?;
        tx.execute("DELETE FROM push_banners WHERE notice = ?1", [id])?;
        tx.commit()?;
        Ok(devices)
    })
}

fn read_device(row: &rusqlite::Row<'_>) -> rusqlite::Result<Device> {
    Ok(Device {
        id: row.get(0)?,
        token: row.get(1)?,
        locale: row.get(2)?,
        generation: row.get(3)?,
    })
}

pub(super) fn recipients(store: &Store, phone: Option<&str>) -> Result<Vec<Device>, ActionError> {
    store
        .with_connection(|db| {
            db.prepare(
                "SELECT id,token,locale,generation FROM push_devices
                     WHERE ?1 IS NULL OR phone=?1 ORDER BY id",
            )?
            .query_map([phone], read_device)?
            .collect()
        })
        .map_err(|_| ActionError::Failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Register {
    token: String,
    platform: String,
    locale: Option<String>,
    label: Option<String>,
    // Refreshes are conditional, so a reconnect cannot undo a removal.
    subscription_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Remove {
    id: String,
}

fn valid_token(token: &str) -> bool {
    token.len() <= 256
        && ["ExpoPushToken[", "ExponentPushToken["]
            .iter()
            .any(|prefix| {
                token
                    .strip_prefix(prefix)
                    .and_then(|v| v.strip_suffix(']'))
                    .is_some_and(|v| {
                        !v.is_empty()
                            && v.bytes()
                                .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
                    })
            })
}

fn summary(db: &Connection, phone: Option<&str>) -> rusqlite::Result<Value> {
    let list = db
        .prepare(
            "SELECT id,phone,platform,label,locale,seen,substr(token,-7,6) FROM push_devices
         WHERE ?1 IS NULL OR phone=?1 ORDER BY seen DESC, id",
        )?
        .query_map([phone], |row| {
            Ok(json!({
                "id":row.get::<_,String>(0)?, "phone":row.get::<_,Option<String>>(1)?,
                "platform":row.get::<_,String>(2)?, "label":row.get::<_,String>(3)?,
                "locale":row.get::<_,String>(4)?, "lastSeenAt":row.get::<_,i64>(5)?,
                "tokenSuffix":row.get::<_,String>(6)?
            }))
        })?
        .collect::<rusqlite::Result<Vec<Value>>>()?;
    Ok(if phone.is_some() {
        list.into_iter().next().unwrap_or(Value::Null)
    } else {
        json!(list)
    })
}

impl Hub {
    fn register_device(&self, host: &Host, phone: Option<&str>, input: Value) -> Outcome {
        let registration: Register = parse(input)?;
        let Register {
            token,
            platform,
            locale,
            label,
            subscription_id,
        } = registration;
        let locale = locale.as_deref().unwrap_or("en");
        let label = label.as_deref().or(phone).unwrap_or_default().trim();
        if !valid_token(&token)
            || !matches!(platform.as_str(), "ios" | "android")
            || !matches!(locale, "ru" | "en")
            || !(1..=64).contains(&label.chars().count())
            || label.chars().any(char::is_control)
            || (phone.is_none() && subscription_id.is_some())
        {
            return Err(ActionError::InvalidPayload);
        }
        let fresh = random_id()?;
        self.store
            .with_connection(|db| {
                if plugins::enabled(host, ID).is_err() {
                    return Ok(Err(ActionError::Unavailable));
                }
                if let Some(phone) = phone
                    && !self.configured.contains(phone)
                    && (!db.table_exists(None, "device_phones")?
                        || !db
                            .prepare("SELECT 1 FROM device_phones WHERE number=?1")?
                            .exists([devices::phone_number(phone)])?)
                {
                    return Ok(Err(ActionError::Forbidden));
                }
                let owner = db
                    .query_row(
                        "SELECT phone FROM push_devices WHERE token=?1",
                        [&token],
                        |row| row.get::<_, Option<String>>(0),
                    )
                    .optional()?;
                if owner.is_some_and(|owner| owner.as_deref() != phone) {
                    return Ok(Err(ActionError::Forbidden));
                }
                let existing: Option<String> = db
                    .query_row(
                        "SELECT id FROM push_devices WHERE phone=?1 OR token=?2",
                        params![phone, token],
                        |row| row.get(0),
                    )
                    .optional()?;
                if subscription_id.is_some() && subscription_id != existing {
                    return Ok(Err(ActionError::Unavailable));
                }
                if existing.is_none()
                    && db.query_row("SELECT count(*) FROM push_devices", [], |row| {
                        row.get::<_, i64>(0)
                    })? >= 100
                {
                    return Ok(Err(ActionError::Busy));
                }
                let id = existing.unwrap_or(fresh);
                db.execute(
                    "INSERT INTO push_devices(id,phone,token,platform,label,locale,seen,generation)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,1)
                 ON CONFLICT(id) DO UPDATE SET
                    generation=generation+(token<>excluded.token), token=excluded.token,
                    label=excluded.label, platform=excluded.platform,
                    locale=excluded.locale, seen=excluded.seen",
                    params![id, phone, token, platform, label, locale, now()],
                )?;
                Ok(Ok(json!({"id":id})))
            })
            .map_err(|_| ActionError::Failed)?
    }

    fn remove_device(&self, host: &Host, phone: Option<&str>, input: Value) -> Outcome {
        let Remove { id } = parse(input)?;
        self.store
            .with_connection(|db| {
                if plugins::enabled(host, ID).is_err() {
                    return Ok(Err(ActionError::Unavailable));
                }
                Ok(
                    if db.execute(
                        "DELETE FROM push_devices WHERE id=?1 AND (?2 IS NULL OR phone=?2)",
                        params![id, phone],
                    )? == 1
                    {
                        Ok(json!(true))
                    } else {
                        Err(ActionError::Unavailable)
                    },
                )
            })
            .map_err(|_| ActionError::Failed)?
    }

    pub(super) fn device_actions(self: &Arc<Self>, host: &mut Host) -> anyhow::Result<()> {
        for method in ["subscription", "subscribe", "unsubscribe"] {
            let hub = self.clone();
            host.register(ID, method, move |host, input| {
                plugins::enabled(host, ID)?;
                let phone = Some(host.phone_id().ok_or(ActionError::Forbidden)?);
                match method {
                    "subscription" if input.is_null() => hub
                        .store
                        .with_connection(|db| summary(db, phone))
                        .map_err(|_| ActionError::Failed),
                    "subscribe" => hub.register_device(host, phone, input),
                    "unsubscribe" => hub.remove_device(host, phone, input),
                    _ => Err(ActionError::InvalidPayload),
                }
            })?;
        }
        Ok(())
    }

    // Only the local owner may list all phones or manually provision a token.
    pub(crate) fn local(
        self: &Arc<Self>,
        network: &mut Network,
        host: &Arc<Host>,
    ) -> anyhow::Result<()> {
        for method in ["list", "add", "remove"] {
            let hub = self.clone();
            let host = Arc::downgrade(host);
            network.register_local(ID, method, move |_, input| {
                let host = host.upgrade().ok_or(ActionError::Offline)?;
                plugins::enabled(&host, ID)?;
                match method {
                    "list" if input.is_null() => hub
                        .store
                        .with_connection(|db| summary(db, None))
                        .map_err(|_| ActionError::Failed),
                    "add" => hub.register_device(&host, None, input),
                    "remove" => hub.remove_device(&host, None, input),
                    _ => Err(ActionError::InvalidPayload),
                }
            })?;
        }
        Ok(())
    }
}
