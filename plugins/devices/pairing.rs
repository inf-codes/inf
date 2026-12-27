use super::Store;
use anyhow::Result;
use base64::prelude::{BASE64_URL_SAFE_NO_PAD, Engine as _};
use inf_codes_sync::{ActionError, Endpoint, LocalPhone, Network, Outcome, public_tokens};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use std::sync::Arc;

const PHONE: &str = "mobile";

fn random<const N: usize>() -> Result<[u8; N], ActionError> {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).map_err(|_| ActionError::Failed)?;
    Ok(bytes)
}

// Keep only the desktop side, separately from replicated plugin state.
// The phone bearer is never persisted on the computer.
fn saved(store: &Store, relay: &str) -> Result<Option<Endpoint>> {
    let row = store.with_connection(|db| {
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS device_phone (
                slot INTEGER PRIMARY KEY CHECK (slot = 1),
                token TEXT NOT NULL, noise_key TEXT NOT NULL
            )",
        )?;
        db.query_row(
            "SELECT token, noise_key FROM device_phone WHERE slot = 1",
            [],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()
    })?;
    row.map(|(token, key)| Endpoint::new(relay, &token, &key))
        .transpose()
}

fn invite(
    slot: &LocalPhone,
    store: Arc<Store>,
    desktop: &str,
    relay: &str,
    render: impl FnOnce(&str) -> Outcome,
) -> Outcome {
    let [token, phone] = public_tokens(&random()?, &random()?);
    let key = hex::encode(random::<32>()?);
    let endpoint = Endpoint::new(relay, &token, &key).map_err(|_| ActionError::Failed)?;
    let invitation = json!({
        "id": PHONE, "kind": "phone", "group": hex::encode(random::<16>()?), "relay": relay,
        "peers": [{"id": desktop, "kind": "server", "token": phone, "key": key}]
    });
    let fragment = BASE64_URL_SAFE_NO_PAD.encode(invitation.to_string());
    let qr = render(&format!("inf.codes://pair#{fragment}"))?;
    slot.invite(endpoint, move || {
        store
            .with_connection(|db| {
                db.execute(
                    "INSERT INTO device_phone(slot, token, noise_key) VALUES (1, ?1, ?2)",
                    params![token, key],
                )
            })
            .is_ok_and(|rows| rows == 1)
    })?;
    Ok(qr)
}

pub(super) fn install(
    network: &mut Network,
    store: Arc<Store>,
    desktop: String,
    relay: &str,
    render: impl Fn(&str) -> Outcome + Send + Sync + 'static,
) -> Result<()> {
    let slot = network.register_phone(PHONE, saved(&store, relay)?)?;
    let relay = relay.to_owned();
    let phone = slot.clone();
    let data = store.clone();
    network.register_local("devices", "pair", move |_, input| {
        if !input.is_null() {
            return Err(ActionError::InvalidPayload);
        }
        invite(&phone, data.clone(), &desktop, &relay, &render)
    })?;
    let phone = slot.clone();
    network.register_local("devices", "cancel", move |_, input| {
        if !input.is_null() {
            return Err(ActionError::InvalidPayload);
        }
        phone.cancel();
        Ok(Value::Null)
    })?;
    network.register_local("devices", "revoke", move |_, input| {
        if input.as_str() != Some(PHONE) {
            return Err(ActionError::InvalidPayload);
        }
        slot.revoke(|| {
            store
                .with_connection(|db| db.execute("DELETE FROM device_phone WHERE slot = 1", []))
                .is_ok_and(|rows| rows == 1)
        })?;
        Ok(Value::Null)
    })
}

#[cfg(test)]
#[path = "pairing_tests.rs"]
mod tests;
