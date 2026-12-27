use super::Store;
use anyhow::Result;
use base64::prelude::{BASE64_URL_SAFE_NO_PAD, Engine as _};
use inf_codes_sync::{ActionError, Endpoint, LocalPhones, Network, Outcome, public_tokens};
use rusqlite::params;
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    sync::{
        Arc,
        atomic::{AtomicI64, Ordering},
    },
};

fn random<const N: usize>() -> Result<[u8; N], ActionError> {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).map_err(|_| ActionError::Failed)?;
    Ok(bytes)
}

fn phone_id(number: i64) -> String {
    if number == 1 {
        "mobile".to_owned()
    } else {
        format!("mobile-{number}")
    }
}

// Keep only the server side, separately from replicated plugin state.
// A previously paired phone retains both its keys and its Noise initiator ID.
fn saved(store: &Store, relay: &str) -> Result<(BTreeMap<String, Endpoint>, i64)> {
    let (rows, last) = store.with_connection(|db| {
        let tx = db.unchecked_transaction()?;
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS device_phones (
                number INTEGER PRIMARY KEY AUTOINCREMENT CHECK (number > 0),
                token TEXT NOT NULL, noise_key TEXT NOT NULL
            )",
        )?;
        if tx.table_exists(None, "device_phone")? {
            tx.execute_batch(
                "INSERT INTO device_phones(number, token, noise_key)
                    SELECT slot, token, noise_key FROM device_phone WHERE slot = 1;
                 DELETE FROM device_phone WHERE slot = 1;",
            )?;
        }
        let rows = tx
            .prepare("SELECT number, token, noise_key FROM device_phones")?
            .query_map([], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let last = tx.query_row(
            "SELECT COALESCE(MAX(seq), 0) FROM sqlite_sequence WHERE name = 'device_phones'",
            [],
            |row| row.get(0),
        )?;
        tx.commit()?;
        Ok((rows, last))
    })?;
    let phones = rows
        .into_iter()
        .map(|(number, token, key)| Ok((phone_id(number), Endpoint::new(relay, &token, &key)?)))
        .collect::<Result<_>>()?;
    Ok((phones, last))
}

fn invite(
    phones: &LocalPhones,
    number: i64,
    store: Arc<Store>,
    server: &str,
    relay: &str,
    render: impl FnOnce(&str) -> Outcome,
) -> Outcome {
    let id = phone_id(number);
    let [token, phone] = public_tokens(&random()?, &random()?);
    let key = hex::encode(random::<32>()?);
    let endpoint = Endpoint::new(relay, &token, &key).map_err(|_| ActionError::Failed)?;
    let invitation = json!({
        "id": id, "kind": "phone", "group": hex::encode(random::<16>()?), "relay": relay,
        "peers": [{"id": server, "kind": "server", "token": phone, "key": key}]
    });
    let fragment = BASE64_URL_SAFE_NO_PAD.encode(invitation.to_string());
    let qr = render(&format!("inf.codes://pair#{fragment}"))?;
    phones.invite(&id, endpoint, move || {
        store
            .with_connection(|db| {
                db.execute(
                    "INSERT INTO device_phones(number, token, noise_key) VALUES (?1, ?2, ?3)",
                    params![number, token, key],
                )
            })
            .is_ok_and(|rows| rows == 1)
    })?;
    Ok(json!({ "id": id, "qr": qr }))
}

pub(super) fn install(
    network: &mut Network,
    store: Arc<Store>,
    server: String,
    relay: &str,
    render: impl Fn(&str) -> Outcome + Send + Sync + 'static,
) -> Result<()> {
    let (saved, last) = saved(&store, relay)?;
    let phones = network.register_phones(saved)?;
    let relay = relay.to_owned();
    let grants = phones.clone();
    let data = store.clone();
    // Never reuse a grant ID while a stale dialog or revoke confirmation can
    // still reference it. Skip IDs belonging to configured group members.
    let serial = AtomicI64::new(last);
    network.register_local("devices", "pair", move |view, input| {
        if !input.is_null() {
            return Err(ActionError::InvalidPayload);
        }
        loop {
            let number = serial
                .try_update(Ordering::Relaxed, Ordering::Relaxed, |n| n.checked_add(1))
                .map_err(|_| ActionError::Failed)?
                + 1;
            let id = phone_id(number);
            if id != server && !view.devices.contains_key(&id) {
                return invite(&grants, number, data.clone(), &server, &relay, &render);
            }
        }
    })?;
    let grants = phones.clone();
    network.register_local("devices", "cancel", move |_, input| {
        let id = input.as_str().ok_or(ActionError::InvalidPayload)?;
        grants.cancel(id);
        Ok(Value::Null)
    })?;
    network.register_local("devices", "revoke", move |_, input| {
        let id = input.as_str().ok_or(ActionError::InvalidPayload)?;
        let number = if id == "mobile" {
            1
        } else {
            id.strip_prefix("mobile-")
                .and_then(|n| n.parse::<i64>().ok())
                .filter(|&n| n > 1 && phone_id(n) == id)
                .ok_or(ActionError::InvalidPayload)?
        };
        phones.revoke(id, || {
            store
                .with_connection(|db| {
                    db.execute("DELETE FROM device_phones WHERE number = ?1", [number])
                })
                .is_ok_and(|rows| rows == 1)
        })?;
        Ok(Value::Null)
    })
}

#[cfg(test)]
#[path = "pairing_tests.rs"]
mod tests;
