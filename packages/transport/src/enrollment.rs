//! Invitations use a separate two-party, short-lived Noise connection. It can
//! register one public identity and fetch the matching signed roster. It never
//! exposes the host's application handler, even before the owner confirms.
use crate::{
    Config, Error, Identity, Node, Result, Role,
    membership::{Membership, proof},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use ed25519_dalek::Signer;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

const TTL: Duration = Duration::from_secs(120);

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Invitation {
    pub id: String,
    pub token: String,
    pub expires_at: u64,
    pub device_id: String,
    pub role: Role,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingDevice {
    pub id: String,
    pub fingerprint: String,
    pub expires_at: u64,
    pub device_id: String,
    pub role: Role,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Ticket {
    id: String,
    expires: u64,
    owner: String,
    network: String,
    device: String,
    role: Role,
    // These keys are only for the one-time registration channel.
    channel: Config,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Claim {
    identity: Identity,
    signature: String,
}

fn claim_body(id: &str, identity: &Identity) -> Result<Vec<u8>> {
    Ok(serde_json::to_vec(&("inf-enroll-v1", id, identity))?)
}

struct EnrollmentState {
    id: String,
    device: String,
    network: String,
    role: Role,
    expires: u64,
    identity: Option<Identity>,
    approved: Option<Membership>,
}

impl EnrollmentState {
    fn request(&mut self, value: Value) -> Result<Value> {
        if now() >= self.expires {
            return Err(Error::Invitation);
        }
        let claim: Claim = serde_json::from_value(value)?;
        let identity = claim.identity;
        if identity.device_id != self.device
            || identity.role != self.role
            || identity.network_id != self.network
            || self.identity.as_ref().is_some_and(|id| id != &identity)
        {
            return Err(Error::Invitation);
        }
        proof(
            &identity.route,
            &claim_body(&self.id, &identity)?,
            &claim.signature,
        )?;
        self.identity = Some(identity);
        Ok(json!({"accepted":true,"membership":self.approved}))
    }
}

pub(crate) struct Enrollment {
    _channel: Node,
    state: Arc<Mutex<EnrollmentState>>,
}

impl Node {
    pub fn invite(&self, device_id: &str, role: Role) -> Result<Invitation> {
        let config = self.snapshot();
        if !config.is_owner() {
            return Err(Error::OwnerOnly);
        }
        let mut invites = self.invites.lock().unwrap();
        invites.retain(|_, i| i.state.lock().unwrap().expires > now());
        if invites.len() >= 8 || config.trusted.len() >= crate::wire::MAX_PEERS {
            return Err(Error::Busy);
        }
        if device_id == self.device_id()
            || config.trusted.iter().any(|p| p.device_id == device_id)
            || invites
                .values()
                .any(|i| i.state.lock().unwrap().device == device_id)
        {
            return Err(Error::Config("device ID already in use"));
        }
        crate::config::check_id(device_id)?;
        let id = Uuid::new_v4().to_string();
        let expires_at = now() + TTL.as_secs();
        let mut issuer = Config::new(&config.relay_url, &id, "issuer", Role::Node)?;
        let mut guest = Config::new(&config.relay_url, &id, "guest", Role::Client)?;
        guest.trust(issuer.identity())?;
        issuer.trust(guest.identity())?;
        let ticket = Ticket {
            id: id.clone(),
            device: device_id.into(),
            role,
            expires: expires_at,
            network: config.network_id.clone(),
            owner: config.identity().route,
            channel: guest,
        };
        let body = serde_json::to_vec(&ticket)?;
        let signature = config.signer().sign(&body);
        let token = format!(
            "{}.{}",
            URL_SAFE_NO_PAD.encode(body),
            hex::encode(signature.to_bytes())
        );
        let state = Arc::new(Mutex::new(EnrollmentState {
            id: id.clone(),
            device: device_id.into(),
            role,
            network: ticket.network,
            expires: expires_at,
            identity: None,
            approved: None,
        }));
        let pending = state.clone();
        let channel = Node::start_until(
            issuer,
            Arc::new(move |_, input| {
                pending
                    .lock()
                    .unwrap()
                    .request(input)
                    .unwrap_or(Value::Null)
            }),
            Some(TTL),
        )?;
        invites.insert(
            id.clone(),
            Enrollment {
                _channel: channel,
                state,
            },
        );
        Ok(Invitation {
            id,
            token,
            device_id: device_id.into(),
            role,
            expires_at,
        })
    }

    pub fn pending(&self) -> Vec<PendingDevice> {
        let mut invites = self.invites.lock().unwrap();
        invites.retain(|_, i| i.state.lock().unwrap().expires > now());
        invites
            .values()
            .filter_map(|i| {
                let state = i.state.lock().unwrap();
                let id = state.identity.as_ref()?;
                if state.approved.is_some() {
                    return None;
                }
                Some(PendingDevice {
                    id: state.id.clone(),
                    fingerprint: id.fingerprint(),
                    device_id: id.device_id.clone(),
                    role: id.role,
                    expires_at: state.expires,
                })
            })
            .collect()
    }

    pub fn approve(&self, id: &str, fingerprint: &str) -> Result<()> {
        let invites = self.invites.lock().unwrap();
        let mut state = invites
            .get(id)
            .ok_or(Error::Invitation)?
            .state
            .lock()
            .unwrap();
        let identity = state.identity.as_ref().ok_or(Error::Invitation)?;
        if state.approved.is_some()
            || now() >= state.expires
            || identity.fingerprint() != fingerprint
        {
            return Err(Error::Invitation);
        }
        let config = self.snapshot();
        if !config.is_owner() {
            return Err(Error::OwnerOnly);
        }
        let mut members = config
            .membership
            .as_ref()
            .ok_or(Error::OwnerOnly)?
            .members
            .clone();
        members.push(identity.clone());
        let approved = Membership::issue(&config, members)?;
        self.install(approved.clone())?;
        state.approved = Some(approved);
        Ok(())
    }

    pub fn cancel_invite(&self, id: &str) -> Result<()> {
        let mut invites = self.invites.lock().unwrap();
        if invites
            .get(id)
            .is_none_or(|i| i.state.lock().unwrap().approved.is_some())
        {
            return Err(Error::Invitation);
        }
        invites.remove(id);
        Ok(())
    }

    pub fn revoke(&self, device_id: &str) -> Result<()> {
        let mut invites = self.invites.lock().unwrap();
        let config = self.snapshot();
        if !config.is_owner() {
            return Err(Error::OwnerOnly);
        }
        if !config.trusted.iter().any(|id| id.device_id == device_id) {
            return Err(Error::Untrusted);
        }
        let mut members = config
            .membership
            .as_ref()
            .ok_or(Error::OwnerOnly)?
            .members
            .clone();
        members.retain(|id| id.device_id != device_id);
        self.install(Membership::issue(&config, members)?)?;
        invites.retain(|_, invite| invite.state.lock().unwrap().device != device_id);
        Ok(())
    }
}

pub struct Pairing {
    channel: Node,
    config: Config,
    owner: String,
    fingerprint: String,
    expires: u64,
    claim: Value,
}

impl Pairing {
    pub fn begin(token: &str) -> Result<Self> {
        Self::begin_checked(token, None)
    }

    pub fn begin_for(token: &str, required: Role) -> Result<Self> {
        Self::begin_checked(token, Some(required))
    }

    fn begin_checked(token: &str, required: Option<Role>) -> Result<Self> {
        if token.len() > 8192 {
            return Err(Error::Invitation);
        }
        let (body, signature) = token.split_once('.').ok_or(Error::Invitation)?;
        let bytes = URL_SAFE_NO_PAD
            .decode(body)
            .map_err(|_| Error::Invitation)?;
        let ticket: Ticket = serde_json::from_slice(&bytes).map_err(|_| Error::Invitation)?;
        proof(&ticket.owner, &bytes, signature)?;
        let remaining = ticket.expires.saturating_sub(now());
        if remaining == 0
            || remaining > TTL.as_secs()
            || ticket.channel.network_id != ticket.id
            || ticket.channel.device_id != "guest"
            || ticket.channel.trusted.len() != 1
            || ticket.channel.trusted[0].device_id != "issuer"
            || ticket.channel.membership.is_some()
            || required.is_some_and(|role| ticket.role != role)
        {
            return Err(Error::Invitation);
        }
        let config = Config::new(
            &ticket.channel.relay_url,
            &ticket.network,
            &ticket.device,
            ticket.role,
        )?;
        let identity = config.identity();
        let fingerprint = identity.fingerprint();
        let signature = hex::encode(
            config
                .signer()
                .sign(&claim_body(&ticket.id, &identity)?)
                .to_bytes(),
        );
        let claim = serde_json::to_value(Claim {
            identity,
            signature,
        })?;
        let channel = Node::start_until(
            ticket.channel,
            Arc::new(|_, _| Value::Null),
            Some(Duration::from_secs(remaining)),
        )?;
        let pairing = Self {
            channel,
            config,
            fingerprint,
            owner: ticket.owner,
            expires: ticket.expires,
            claim,
        };
        let start = Instant::now();
        while !pairing.channel.peers().iter().any(|p| p.online) {
            if now() >= pairing.expires || start.elapsed() >= Duration::from_secs(8) {
                return Err(Error::Offline);
            }
            thread::sleep(Duration::from_millis(30));
        }
        pairing.poll()?;
        Ok(pairing)
    }

    fn poll(&self) -> Result<Option<Membership>> {
        if now() >= self.expires {
            return Err(Error::Invitation);
        }
        let response = self.channel.request("issuer", self.claim.clone())?;
        if response["accepted"] != true {
            return Err(Error::Invitation);
        }
        Ok(serde_json::from_value(response["membership"].clone())?)
    }

    pub fn fingerprint(&self) -> &str {
        &self.fingerprint
    }

    pub fn finish(self) -> Result<Config> {
        self.finish_while(|| true)
    }

    pub(crate) fn finish_while(mut self, active: impl Fn() -> bool) -> Result<Config> {
        loop {
            if !active() {
                return Err(Error::Invitation);
            }
            if let Some(registry) = self.poll()? {
                if !active() {
                    return Err(Error::Invitation);
                }
                self.config.adopt(&self.owner, registry)?;
                return Ok(self.config);
            }
            thread::sleep(Duration::from_millis(200));
        }
    }
}
