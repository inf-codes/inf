use super::{Store, pairing};
use anyhow::{Result, anyhow};
use inf_codes_sync::{ActionError, Config, Host, Kind, Network, Outcome};
use rusqlite::{Connection, Transaction, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;

// The empty ID is reserved for the host. Peer IDs are always nonempty.
const COMPUTER: &str = "";
const ICONS: &[&str] = &[
    "monitor",
    "laptop",
    "server",
    "smartphone",
    "tablet",
    "terminal",
    "cpu",
    "cloud",
    "globe",
    "house",
    "briefcase",
    "gamepad",
];

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Profile {
    name: String,
    icon: Option<String>,
}

// Keep in sync with validName in display.ts. Allow emoji joiners but reject
// invisible separators, direction overrides and control characters.
fn invalid_character(c: char) -> bool {
    c.is_control()
        || matches!(
            c,
            '\u{061c}' | '\u{200b}' | '\u{200e}' | '\u{200f}'
                | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}'
        )
}

impl Profile {
    fn parse(input: Value) -> Result<Self, ActionError> {
        let mut profile: Self =
            serde_json::from_value(input).map_err(|_| ActionError::InvalidPayload)?;
        if profile.name.chars().any(invalid_character)
            || profile.name.trim().chars().count() > 48
            || profile
                .icon
                .as_deref()
                .is_some_and(|icon| !ICONS.contains(&icon))
        {
            return Err(ActionError::InvalidPayload);
        }
        profile.name = profile.name.trim().to_owned();
        Ok(profile)
    }
}

fn read(db: &Connection) -> rusqlite::Result<Value> {
    let mut state = json!({ "computer": {}, "phones": {} });
    let mut query = db.prepare("SELECT id, name, icon FROM device_profiles")?;
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let profile =
            json!({ "name": row.get::<_, String>(1)?, "icon": row.get::<_, Option<String>>(2)? });
        if id == COMPUTER {
            state["computer"] = profile;
        } else {
            state["phones"][id] = profile;
        }
    }
    Ok(state)
}

// A revoke and its private profile removal must commit together, even
// when the phone was never customized and the published value is unchanged.
fn change(
    store: &Store,
    host: &Host,
    update: impl FnOnce(&Transaction<'_>) -> rusqlite::Result<bool>,
) -> Outcome {
    store
        .with_connection(|db| {
            let tx = db.unchecked_transaction()?;
            if !update(&tx)? {
                return Ok(Err(ActionError::InvalidPayload));
            }
            let state = read(&tx)?;
            if host.subscribe().borrow().plugins.get("devices") == Some(&state) {
                tx.commit()?;
                return Ok(Ok(()));
            }
            Ok(host.publish_after("devices", state, || {
                tx.commit().map_err(|_| ActionError::Failed)
            }))
        })
        .map_err(|_| ActionError::Failed)??;
    Ok(Value::Null)
}

fn save(store: &Store, host: &Host, id: &str, managed: bool, input: Value) -> Outcome {
    let profile = Profile::parse(input)?;
    change(store, host, |tx| {
        // A queued action must not recreate a profile after the grant is gone.
        if managed
            && !tx
                .prepare("SELECT 1 FROM device_phones WHERE number = ?1")?
                .exists([pairing::number(id)])?
        {
            return Ok(false);
        }
        if profile.name.is_empty() && profile.icon.is_none() {
            tx.execute("DELETE FROM device_profiles WHERE id = ?1", [id])?;
        } else {
            tx.execute(
                "INSERT INTO device_profiles(id, name, icon) VALUES (?1, ?2, ?3)
                 ON CONFLICT(id) DO UPDATE SET name = excluded.name, icon = excluded.icon",
                params![id, profile.name, profile.icon],
            )?;
        }
        Ok(true)
    })
}

pub(super) fn revoke(store: &Store, host: &Host, id: &str, number: i64) -> bool {
    change(store, host, |tx| {
        if tx.execute("DELETE FROM device_phones WHERE number = ?1", [number])? != 1 {
            return Ok(false);
        }
        tx.execute("DELETE FROM device_profiles WHERE id = ?1", [id])?;
        crate::push_notifications::revoke(tx, id)?;
        Ok(true)
    })
    .is_ok()
}

pub(crate) fn register(host: &mut Host, store: Arc<Store>, config: &Config) -> Result<()> {
    let state = store.with_connection(|db| {
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS device_profiles (
            id TEXT PRIMARY KEY, name TEXT NOT NULL, icon TEXT
        )",
        )?;
        read(db)
    })?;
    host.project("devices", |value, phone| {
        // Only this phone's explicitly chosen display details cross its link.
        // Never send the list of phones to a computer or a sibling phone.
        if let Some(phones) = value.get_mut("phones").and_then(Value::as_object_mut) {
            phones.retain(|id, _| Some(id.as_str()) == phone);
        } else {
            *value = Value::Null;
        }
    })?;
    host.publish("devices", state)
        .map_err(|_| anyhow!("Invalid device profiles"))?;
    let data = store.clone();
    host.register("devices", "profile", move |host, input| {
        save(&data, host, COMPUTER, false, input)
    })?;
    let configured = config.configured_phones();
    host.register("devices", "ownPhone", move |host, input| {
        let id = host.phone_id().ok_or(ActionError::Forbidden)?;
        save(&store, host, id, !configured.contains(id), input)
    })
}

pub(super) fn install_local(
    network: &mut Network,
    host: Arc<Host>,
    store: Arc<Store>,
) -> Result<()> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Edit {
        id: String,
        profile: Value,
    }
    network.register_local("devices", "phoneProfile", move |view, input| {
        let Edit { id, profile } =
            serde_json::from_value(input).map_err(|_| ActionError::InvalidPayload)?;
        let device = view
            .devices
            .get(&id)
            .filter(|device| device.kind == Kind::Phone)
            .ok_or(ActionError::InvalidPayload)?;
        save(&store, &host, &id, device.managed, profile)
    })
}
