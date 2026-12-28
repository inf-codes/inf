//! One loopback origin for one authenticated phone. A desktop grant can
//! reconnect. A phone-initiated session lives only as long as its tunnel.
#[path = "http.rs"]
mod http;
#[path = "origin.rs"]
mod origin;
#[cfg(test)]
#[path = "tests.rs"]
mod tests;

use crate::plugins;
use anyhow::{Result, anyhow};
use http::{Offer, Open, local_url};
use inf_codes_sync::{ActionError, Host, Kind, Network, Snapshot};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use tokio::{
    io::{AsyncReadExt, DuplexStream},
    time::timeout,
};
use url::Url;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Share {
    phone: String,
    url: String,
    replace: Option<String>,
}

fn random_id() -> Result<String, ActionError> {
    let mut random = [0; 16];
    getrandom::fill(&mut random).map_err(|_| ActionError::Failed)?;
    Ok(hex::encode(random))
}

fn empty() -> Value {
    // Failure to obtain a new ticket must never prevent revocation.
    let open = random_id().ok().map(|id| format!("open:{id}"));
    json!({"proxyVersion":1, "open":open, "share":null})
}

fn approved(state: &Snapshot, who: &str, grant: &str) -> Option<Url> {
    let share = &state.plugins.get("browser")?["share"];
    let catalog = &state.plugins.get("plugins")?["browser"];
    (share["phone"] == who
        && share["id"] == grant
        && catalog["status"] == "enabled"
        && catalog["digest"].is_null()
        && share["revision"] == catalog["revision"]
        && share["writer"] == catalog["writer"]
        && share["scope"] == state.plugins.get("settings")?["scope"])
        .then(|| local_url(share["url"].as_str()?))?
}

// Desktop decisions, phone opens and delayed cleanup share the same lock.
// No network I/O runs under it.
#[derive(Clone, Default)]
pub(super) struct Grants(Arc<Mutex<()>>);

struct Session {
    host: Arc<Host>,
    grants: Grants,
    id: String,
}

impl Drop for Session {
    fn drop(&mut self) {
        let _lock = self.grants.0.lock().expect("browser grant");
        let mut value = self.host.subscribe().borrow().plugins["browser"].clone();
        if value["share"]["id"] == self.id {
            // The next ticket was issued on acceptance. Closing a view
            // shouldn't race a fresh tap that has already seen that ticket.
            value["share"] = Value::Null;
            let _ = self.host.publish("browser", value);
        }
    }
}

impl Grants {
    fn claim(&self, host: &Arc<Host>, ticket: &str, open: Open) -> Result<Session, ActionError> {
        let phone = host.phone_id().ok_or(ActionError::Forbidden)?;
        let url = http::phone_url(&open.origin).ok_or(ActionError::InvalidPayload)?;
        if open.origin != format!("{}/", url.origin().ascii_serialization()) {
            return Err(ActionError::InvalidPayload);
        }
        let _lock = self.0.lock().expect("browser grant");
        let state = host.subscribe();
        {
            let snapshot = state.borrow();
            if open.offer.ticket != ticket
                || Offer::current(&snapshot, &open.owner).as_ref() != Some(&open.offer)
            {
                return Err(ActionError::Forbidden);
            }
            let previous = &snapshot.plugins["browser"]["share"];
            if !previous.is_null() && previous["phone"] != phone {
                return Err(ActionError::Busy);
            }
        }
        let id = random_id()?;
        let mut value = empty();
        value["share"] = json!({
            "phone":phone, "id":id, "url":url.as_str(), "direct":true,
            "revision":open.offer.revision, "writer":open.offer.writer, "scope":open.offer.scope
        });
        host.publish("browser", value)?;
        Ok(Session {
            host: host.clone(),
            grants: self.clone(),
            id,
        })
    }

    async fn serve(&self, host: Arc<Host>, grant: String, mut io: DuplexStream) {
        let Some(phone) = host.phone_id() else { return };
        let mut state = host.subscribe();
        let session;
        let id = if grant.starts_with("open:") {
            let Ok(Ok(open)) = timeout(http::OPEN_TIMEOUT, http::receive(&mut io)).await else {
                return;
            };
            let result = self.claim(&host, &grant, open);
            let reply = result.as_ref().map(|s| &s.id).map_err(|e| *e);
            if http::send(&mut io, &reply).await.is_err() {
                return;
            }
            let Ok(active) = result else {
                // Let the tunnel pump deliver the rejection before it closes.
                let _ = timeout(http::OPEN_TIMEOUT, io.read_u8()).await;
                return;
            };
            session = active;
            &session.id
        } else {
            if state.borrow().plugins["browser"]["share"]["direct"] == true {
                return;
            }
            &grant
        };
        let Some(url) = approved(&state.borrow(), phone, id) else {
            return;
        };
        tokio::select! {
            biased;
            _ = state.wait_for(|s| approved(s, phone, id).is_none()) => {},
            _ = origin::serve(url, io) => {},
        }
    }

    pub(super) fn install_local(self, network: &mut Network, host: Arc<Host>) -> Result<()> {
        let local = host.clone();
        let gate = self.clone();
        let devices = network.subscribe();
        network.register_local("browser", "share", move |view, input| {
            let _lock = gate.0.lock().expect("browser grant");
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
            let scope = state.borrow().plugins["settings"]["scope"].clone();
            let id = random_id()?;
            let mut value = empty();
            value["share"] = json!({
                "phone": phone, "id": id, "url": url.as_str(),
                "revision":revision, "writer":writer, "scope":scope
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
                let _lock = gate.0.lock().expect("browser grant");
                if let Some(host) = owner.upgrade()
                    && state.borrow().plugins["browser"]["share"]["id"] == grant
                {
                    let _ = host.publish("browser", empty());
                }
            });
            Ok(json!({"id":id}))
        })?;
        network.register_local("browser", "revoke", move |_, input| {
            let _lock = self.0.lock().expect("browser grant");
            plugins::enabled(&host, "browser")?;
            let id = input.as_str().ok_or(ActionError::InvalidPayload)?;
            if host.subscribe().borrow().plugins["browser"]["share"]["id"] != id {
                return Err(ActionError::Unavailable);
            }
            host.publish("browser", empty())?;
            Ok(Value::Null)
        })
    }
}

pub(super) fn install(host: &mut Host) -> Result<Grants> {
    host.publish("browser", empty())
        .map_err(|_| anyhow!("Browser metadata"))?;
    host.project("browser", |view, phone| {
        if phone.is_none()
            && let Some(fields) = view.as_object_mut()
        {
            fields.remove("open");
        }
        let share = &mut view["share"];
        if phone.is_some() && share["phone"].as_str() == phone {
            let direct = share["direct"] == true;
            if let Some(fields) = share.as_object_mut() {
                fields.retain(|name, _| {
                    name == "id" || name == if direct { "direct" } else { "url" }
                });
            }
        } else {
            *share = Value::Null;
        }
    })?;
    let grants = Grants::default();
    let service = grants.clone();
    host.register_tunnel("browser", move |host, grant, io| {
        let service = service.clone();
        async move { service.serve(host, grant, io).await }
    })?;
    Ok(grants)
}
