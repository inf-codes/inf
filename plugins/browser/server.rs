//! A computer explicitly shares one loopback origin with one paired phone.
//! The grant is in memory only. Neither paths nor IDs are sent to other peers.
#[path = "http.rs"]
mod http;
#[path = "origin.rs"]
mod origin;
#[cfg(test)]
#[path = "tests.rs"]
mod tests;

use crate::plugins;
use anyhow::{Result, anyhow};
use http::local_url;
use inf_codes_sync::{ActionError, Host, Kind, Network, Snapshot};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use tokio::io::DuplexStream;
use url::Url;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Share {
    phone: String,
    url: String,
    replace: Option<String>,
}

fn empty() -> Value {
    json!({"proxyVersion":1, "share":null})
}

fn approved(state: &Snapshot, who: &str, grant: &str) -> Option<Url> {
    let share = &state.plugins.get("browser")?["share"];
    let catalog = &state.plugins.get("plugins")?["browser"];
    (share["phone"] == who
        && share["id"] == grant
        && catalog["status"] == "enabled"
        && catalog["digest"].is_null()
        && share["revision"] == catalog["revision"]
        && share["writer"] == catalog["writer"])
        .then(|| local_url(share["url"].as_str()?))?
}

async fn serve(host: Arc<Host>, grant: String, io: DuplexStream) {
    let Some(phone) = host.phone_id() else { return };
    let mut state = host.subscribe();
    let Some(url) = approved(&state.borrow(), phone, &grant) else {
        return;
    };
    tokio::select! {
        biased;
        _ = state.wait_for(|s| approved(s, phone, &grant).is_none()) => {},
        _ = origin::serve(url, io) => {},
    }
}

pub(super) fn install(host: &mut Host) -> Result<()> {
    host.publish("browser", empty())
        .map_err(|_| anyhow!("Browser metadata"))?;
    host.project("browser", |view, phone| {
        let share = &mut view["share"];
        if phone.is_some() && share["phone"].as_str() == phone {
            if let Some(fields) = share.as_object_mut() {
                fields.retain(|name, _| matches!(name.as_str(), "id" | "url"));
            }
        } else {
            *share = Value::Null;
        }
    })?;
    host.register_tunnel("browser", serve)
}

pub(super) fn install_local(network: &mut Network, host: Arc<Host>) -> Result<()> {
    let changes = Arc::new(Mutex::new(()));
    let local = host.clone();
    let gate = changes.clone();
    let devices = network.subscribe();
    network.register_local("browser", "share", move |view, input| {
        let _lock = gate.lock().expect("browser grant");
        let (revision, writer) = plugins::enabled(&local, "browser")?;
        let Share {
            phone,
            url,
            replace,
        } = serde_json::from_value(input).map_err(|_| ActionError::InvalidPayload)?;
        let url = local_url(&url).ok_or(ActionError::InvalidPayload)?;
        if !view
            .devices
            .get(&phone)
            .is_some_and(|d| d.kind == Kind::Phone && d.connected_at.is_some())
        {
            return Err(ActionError::Offline);
        }
        let mut state = local.subscribe();
        if state.borrow().plugins["browser"]["share"]["id"].as_str() != replace.as_deref() {
            return Err(ActionError::Busy);
        }
        let mut random = [0; 16];
        getrandom::fill(&mut random).map_err(|_| ActionError::Failed)?;
        let id = hex::encode(random);
        let mut value = empty();
        value["share"] = json!({
            "phone": phone, "id": id, "url": url.as_str(),
            "revision":revision, "writer":writer
        });
        local.publish("browser", value)?;
        let mut peers = devices.clone();
        let owner = Arc::downgrade(&local);
        let gate = gate.clone();
        let grant = id.clone();
        tokio::spawn(async move {
            // A temporary disconnect preserves the owner's permission. Forgetting
            // the device or changing the plugin installation invalidates it.
            tokio::select! {
                _ = peers.wait_for(|v| !v.devices.contains_key(&phone)) => {},
                _ = state.wait_for(|s| approved(s, &phone, &grant).is_none()) => {},
            }
            let _lock = gate.lock().expect("browser grant");
            if let Some(host) = owner.upgrade()
                && state.borrow().plugins["browser"]["share"]["id"] == grant
            {
                let _ = host.publish("browser", empty());
            }
        });
        Ok(json!({"id":id}))
    })?;
    network.register_local("browser", "revoke", move |_, input| {
        let _lock = changes.lock().expect("browser grant");
        plugins::enabled(&host, "browser")?;
        let id = input.as_str().ok_or(ActionError::InvalidPayload)?;
        if host.subscribe().borrow().plugins["browser"]["share"]["id"] != id {
            return Err(ActionError::Unavailable);
        }
        host.publish("browser", empty())?;
        Ok(Value::Null)
    })
}
