#[path = "pairing.rs"]
mod pairing;
#[path = "profiles.rs"]
mod profiles;
pub(crate) use pairing::number as phone_number;
pub(crate) use profiles::register;

use crate::storage::Store;
use anyhow::Result;
use inf_codes_sync::{ActionError, Config, Host, Kind, Network, PRODUCTION_RELAY, View};
use qrcode::{Color, EcLevel, QrCode};
use serde_json::{Value, json};
use std::sync::Arc;

pub fn connected(view: &View) -> Value {
    Value::Array(
        view.connected_devices()
            .map(|(id, device)| {
                json!({
                    "id": id, "kind": device.kind, "connectedAt": device.connected_at
                })
            })
            .collect(),
    )
}

// QR data is a bearer credential. Return it only on an explicit local request,
// never from a replicated handler, and never cache it in the device list.
pub(crate) fn install(
    network: &mut Network,
    host: Arc<Host>,
    config: Config,
    store: Arc<Store>,
) -> Result<()> {
    profiles::install_local(network, host.clone(), store.clone())?;
    if config.can_pair_phone() {
        pairing::install(
            network,
            host,
            store,
            config.id.clone(),
            PRODUCTION_RELAY,
            encode,
        )?;
    }
    network.register_local("devices", "list", |view, input| {
        if !input.is_null() {
            return Err(ActionError::InvalidPayload);
        }
        Ok(connected(view))
    })?;
    network.register_local("devices", "qr", move |view, input| {
        let id = input.as_str().ok_or(ActionError::InvalidPayload)?;
        let phone = view
            .devices
            .get(id)
            .filter(|d| d.kind == Kind::Phone)
            .ok_or(ActionError::InvalidPayload)?;
        if phone.connected_at.is_some() {
            return Err(ActionError::Busy);
        }
        let link = config.phone_invite(id).ok_or(ActionError::Unavailable)?;
        encode(&link)
    })
}

fn encode(link: &str) -> inf_codes_sync::Outcome {
    // M for typical groups, L when a larger group needs more capacity.
    let qr = QrCode::with_error_correction_level(link.as_bytes(), EcLevel::M)
        .or_else(|_| QrCode::with_error_correction_level(link.as_bytes(), EcLevel::L))
        .map_err(|_| ActionError::InvalidPayload)?;
    let width = qr.width();
    let rows: Vec<String> = qr
        .to_colors()
        .chunks_exact(width)
        .map(|row| {
            row.iter()
                .map(|c| if *c == Color::Dark { '1' } else { '0' })
                .collect()
        })
        .collect();
    Ok(json!(rows))
}

#[cfg(test)]
mod tests {
    use super::*;
    use inf_codes_sync::{Action, Host};

    #[test]
    fn rejects_overflow_and_outputs_only_a_square_mask() {
        let qr = encode("private").unwrap();
        let rows = qr.as_array().unwrap();
        assert!(rows.len() >= 21);
        assert!(rows.iter().all(|row| {
            let row = row.as_str().unwrap();
            row.len() == rows.len() && row.bytes().all(|bit| matches!(bit, b'0' | b'1'))
        }));
        assert_eq!(encode(&"A".repeat(8000)), Err(ActionError::InvalidPayload));
    }

    #[tokio::test]
    async fn only_local_owners_can_access_device_actions() {
        let host = Arc::new(Host::default());
        let mut network = Network::server(host.clone(), Config::local()).unwrap();
        install(
            &mut network,
            host.clone(),
            Config::local(),
            Arc::new(Store::memory().unwrap()),
        )
        .unwrap();
        let action = |name: &str, payload| Action {
            plugin: "devices".into(),
            action: name.into(),
            payload,
        };
        assert_eq!(
            network
                .dispatch("desktop", action("list", Value::Null))
                .await,
            Ok(json!([]))
        );
        assert_eq!(
            host.dispatch(action("list", Value::Null)),
            Err(ActionError::Unavailable)
        );
        assert_eq!(
            host.dispatch(action("qr", json!("phone"))),
            Err(ActionError::Unavailable)
        );
        for name in ["pair", "cancel", "revoke"] {
            assert_eq!(
                host.dispatch(action(name, Value::Null)),
                Err(ActionError::Unavailable)
            );
        }
        assert_eq!(
            network
                .dispatch("desktop", action("pair", json!("other")))
                .await,
            Err(ActionError::InvalidPayload)
        );
        assert_eq!(
            network
                .dispatch("desktop", action("revoke", json!("other")))
                .await,
            Err(ActionError::InvalidPayload)
        );
        assert_eq!(
            network
                .dispatch("desktop", action("qr", json!("../bad")))
                .await,
            Err(ActionError::InvalidPayload)
        );
    }
}
