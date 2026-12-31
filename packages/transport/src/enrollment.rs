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
const QR_PREFIX: &str = "inf-pair-v1.";
const MAX_TOKEN: usize = 8192;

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
    /// Opaque ASCII for a local QR renderer. Treat both encodings as secrets.
    pub qr_token: String,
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

// Compact QR transport only. Keys use unpadded base64url, UUIDs stay strings
// so the exact signed form survives a round trip. The fixed guest and issuer
// IDs, roles and repeated channel ID are implicit in this version.
type QrTicket = (
    String,
    u64,
    String,
    String,
    String,
    Role,
    String,
    [String; 5],
);

fn pack_key(key: &str) -> Result<String> {
    let mut bytes = [0; 32];
    hex::decode_to_slice(key, &mut bytes).map_err(|_| Error::Invitation)?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn unpack<const N: usize>(encoded: &str) -> Result<[u8; N]> {
    let mut bytes = [0; N];
    if URL_SAFE_NO_PAD
        .decode_slice(encoded, &mut bytes)
        .map_err(|_| Error::Invitation)?
        != N
    {
        return Err(Error::Invitation);
    }
    Ok(bytes)
}

impl Ticket {
    fn issue(&self, owner: &Config) -> Result<(String, String)> {
        let body = serde_json::to_vec(self)?;
        let signature = owner.signer().sign(&body).to_bytes();
        let token = format!(
            "{}.{}",
            URL_SAFE_NO_PAD.encode(body),
            hex::encode(signature)
        );
        let channel = &self.channel;
        let issuer = channel.trusted.first().ok_or(Error::Invitation)?;
        let compact: QrTicket = (
            self.id.clone(),
            self.expires,
            pack_key(&self.owner)?,
            self.network.clone(),
            self.device.clone(),
            self.role,
            channel.relay_url.clone(),
            [
                URL_SAFE_NO_PAD.encode(channel.signer().to_bytes()),
                URL_SAFE_NO_PAD.encode(channel.private_key()),
                pack_key(&channel.identity().public_key)?,
                pack_key(&issuer.route)?,
                pack_key(&issuer.public_key)?,
            ],
        );
        let qr_token = format!(
            "{QR_PREFIX}{}.{}",
            URL_SAFE_NO_PAD.encode(serde_json::to_vec(&compact)?),
            URL_SAFE_NO_PAD.encode(signature)
        );
        if token.len() > MAX_TOKEN || qr_token.len() > MAX_TOKEN {
            return Err(Error::Invitation);
        }
        Ok((token, qr_token))
    }

    fn decode(token: &str, required: Option<Role>) -> Result<Self> {
        if token.len() > MAX_TOKEN {
            return Err(Error::Invitation);
        }
        let compact = token.strip_prefix(QR_PREFIX);
        let (body, signature) = compact
            .unwrap_or(token)
            .split_once('.')
            .ok_or(Error::Invitation)?;
        let bytes = URL_SAFE_NO_PAD
            .decode(body)
            .map_err(|_| Error::Invitation)?;
        let ticket = if compact.is_some() {
            let qr: QrTicket = serde_json::from_slice(&bytes)?;
            if serde_json::to_vec(&qr)? != bytes {
                return Err(Error::Invitation);
            }
            let (
                id,
                expires,
                owner,
                network,
                device,
                role,
                relay,
                [seed, private, public, route, key],
            ) = qr;
            let channel = Config::guest_channel(
                relay,
                id.clone(),
                [
                    unpack(&seed)?,
                    unpack(&private)?,
                    unpack(&public)?,
                    unpack(&route)?,
                    unpack(&key)?,
                ],
            );
            let ticket = Self {
                id,
                expires,
                owner: hex::encode(unpack::<32>(&owner)?),
                network,
                device,
                role,
                channel,
            };
            // Same signature, same original Ticket bytes, no second trust path.
            proof(
                &ticket.owner,
                &serde_json::to_vec(&ticket)?,
                &hex::encode(unpack::<64>(signature)?),
            )?;
            ticket
        } else {
            let ticket: Self = serde_json::from_slice(&bytes)?;
            proof(&ticket.owner, &bytes, signature)?;
            ticket
        };
        let remaining = ticket.expires.saturating_sub(now());
        if remaining == 0
            || remaining > TTL.as_secs()
            || ticket.channel.network_id != ticket.id
            || ticket.channel.device_id != "guest"
            || ticket.channel.role != Role::Client
            || ticket.channel.trusted.len() != 1
            || ticket.channel.trusted[0].device_id != "issuer"
            || ticket.channel.trusted[0].role != Role::Node
            || ticket.channel.membership.is_some()
            || required.is_some_and(|role| ticket.role != role)
            || Uuid::parse_str(&ticket.network).is_err()
        {
            return Err(Error::Invitation);
        }
        crate::config::check_id(&ticket.device)?;
        ticket.channel.validate()?;
        Ok(ticket)
    }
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
        self.invite_via(device_id, role, &self.relay_url())
    }

    fn invite_via(&self, device_id: &str, role: Role, url: &str) -> Result<Invitation> {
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
        let mut issuer = Config::new(url, &id, "issuer", Role::Node)?;
        let mut guest = Config::new(url, &id, "guest", Role::Client)?;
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
        let (token, qr_token) = ticket.issue(&config)?;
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
            qr_token,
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

/// An additional connection to an owner-hosted relay. Both paths use the
/// same keys, signed roster, revocation notifications and handler limits.
pub struct Lan {
    owner: Arc<Node>,
    url: String,
    _connection: crate::node::Connection,
}

impl Lan {
    pub fn attach(owner: Arc<Node>, addr: std::net::SocketAddrV4) -> Result<Self> {
        if !owner.is_owner() {
            return Err(Error::OwnerOnly);
        }
        let url = format!("ws://{addr}/v1/lan");
        let mut config = owner.snapshot();
        config.relay_url.clone_from(&url);
        config.endpoint()?;
        let connection = owner.attach(url.clone())?;
        Ok(Self {
            owner,
            url,
            _connection: connection,
        })
    }

    pub fn invite(&self, device_id: &str, role: Role) -> Result<Invitation> {
        self.owner.invite_via(device_id, role, &self.url)
    }

    /// Called only after verifying the registration's proof of key possession.
    /// A valid key from an unrelated network cannot use this host as a relay.
    pub fn accepts(&self, network: &str, route: &str) -> bool {
        if let Some(member) = self.owner.member_route(network, route) {
            return member;
        }
        let invites = self.owner.invites.lock().unwrap();
        invites.get(network).is_some_and(|invite| {
            let issuer = invite._channel.snapshot();
            issuer.relay_url == self.url
                && invite.state.lock().unwrap().expires > now()
                && (issuer.identity().route == route
                    || issuer.trusted.iter().any(|peer| peer.route == route))
        })
    }
}

impl Drop for Lan {
    fn drop(&mut self) {
        self.owner
            .invites
            .lock()
            .unwrap()
            .retain(|_, invitation| invitation._channel.relay_url() != self.url);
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
        Self::begin_while(token, None, || true)
    }

    pub fn begin_for(token: &str, required: Role) -> Result<Self> {
        Self::begin_while(token, Some(required), || true)
    }

    pub(crate) fn begin_while(
        token: &str,
        required: Option<Role>,
        active: impl Fn() -> bool,
    ) -> Result<Self> {
        let ticket = Ticket::decode(token, required).map_err(|_| Error::Invitation)?;
        let remaining = ticket.expires.saturating_sub(now());
        if !active() || remaining == 0 || remaining > TTL.as_secs() {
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
            if !active() || pairing.expired() {
                return Err(Error::Invitation);
            }
            if start.elapsed() >= Duration::from_secs(8) {
                return Err(Error::Offline);
            }
            thread::sleep(Duration::from_millis(30));
        }
        if !active() {
            return Err(Error::Invitation);
        }
        pairing.poll()?;
        Ok(pairing)
    }

    pub(crate) fn expired(&self) -> bool {
        now() >= self.expires
    }

    fn poll(&self) -> Result<Option<Membership>> {
        if self.expired() {
            return Err(Error::Invitation);
        }
        let result = self.channel.request("issuer", self.claim.clone());
        if self.expired() {
            return Err(Error::Invitation);
        }
        let response = result?;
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire::Registration;

    fn sample(url: &str) -> Result<(Config, Ticket)> {
        let owner = Config::owner(url, "owner")?;
        let id = Uuid::new_v4().to_string();
        let mut channel = Config::new(url, &id, "guest", Role::Client)?;
        channel.trust(Config::new(url, &id, "issuer", Role::Node)?.identity())?;
        let ticket = Ticket {
            id,
            expires: now() + TTL.as_secs(),
            owner: owner.identity().route,
            network: owner.network_id.clone(),
            device: "x".repeat(96),
            role: Role::Client,
            channel,
        };
        Ok((owner, ticket))
    }

    #[test]
    fn maximum_device_name_fits_qr_and_restores_the_original_ticket() -> Result<()> {
        for url in [
            "wss://relay.inf.codes/v1",
            "wss://private.example:4433/v1",
            "ws://[::1]:4000/v1",
        ] {
            let (owner, ticket) = sample(url)?;
            let (raw, qr) = ticket.issue(&owner)?;
            if url == "wss://relay.inf.codes/v1" {
                eprintln!(
                    "96-byte name: legacy {} bytes, QR {} bytes",
                    raw.len(),
                    qr.len()
                );
                assert!(qr.len() <= 800);
            }
            assert!(qr.starts_with(QR_PREFIX));
            assert!(
                qr.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
            );
            let original = serde_json::to_vec(&ticket)?;
            for token in [&raw, &qr] {
                let restored = Ticket::decode(token, Some(Role::Client))?;
                assert!(serde_json::to_vec(&restored)? == original);
                // Only the disposable routing identifiers and a challenge
                // proof go into the relay's plaintext registration frame.
                let registration = Registration::new(&restored.channel, &[1; 32])?;
                registration.verify(&[1; 32])?;
                let packet = serde_json::to_value(registration)?;
                assert_eq!(packet.as_object().unwrap().len(), 4);
                assert_eq!(packet["network"], ticket.id);
                assert_eq!(packet["route"], ticket.channel.identity().route);
                assert_eq!(packet["watch"], json!([ticket.channel.trusted[0].route]));
                assert_eq!(packet["proof"].as_str().unwrap().len(), 128);
                assert!(!packet.to_string().contains(token));
            }
        }
        Ok(())
    }

    fn invalid(token: &str) {
        // Even a regression in the parser cannot connect these fixtures to
        // an external endpoint. The actual FFI path is tested on loopback.
        assert!(Ticket::decode(token, Some(Role::Client)).is_err());
    }

    #[test]
    fn reject_invalid_qr_before_connecting() -> Result<()> {
        let (owner, mut ticket) = sample("wss://relay.inf.codes/v1")?;
        let (raw, qr) = ticket.issue(&owner)?;
        let (body, signature) = qr.strip_prefix(QR_PREFIX).unwrap().split_once('.').unwrap();
        let mut fields: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(body).unwrap())?;
        // Keep the owner signature but substitute another valid relay.
        fields[6] = json!("wss://another.example/v1");
        let encode = |fields: &Value| {
            format!(
                "{QR_PREFIX}{}.{signature}",
                URL_SAFE_NO_PAD.encode(fields.to_string())
            )
        };
        invalid(&encode(&fields));
        fields[6] = json!(ticket.channel.relay_url);
        fields[7][0] = json!("eA");
        invalid(&encode(&fields));
        invalid(&format!("inf-pair-v2.{body}.{signature}"));
        invalid(&format!("{qr}.extra"));
        invalid(&format!("{QR_PREFIX}{body}.AAAA"));
        invalid(&format!("{qr}="));
        invalid(&format!("{raw}.extra"));
        invalid(&"a".repeat(MAX_TOKEN + 1));
        ticket.role = Role::Node;
        let (node, node_qr) = ticket.issue(&owner)?;
        invalid(&node);
        invalid(&node_qr);
        assert!(Ticket::decode(&node_qr, Some(Role::Node)).is_ok());
        ticket.role = Role::Client;
        for expires in [now(), now() + TTL.as_secs() + 100] {
            ticket.expires = expires;
            let (raw, qr) = ticket.issue(&owner)?;
            invalid(&raw);
            invalid(&qr);
        }
        ticket.expires = now() + TTL.as_secs();
        ticket.channel.relay_url = "ws://private.example/v1".into();
        let (raw, qr) = ticket.issue(&owner)?;
        invalid(&raw);
        invalid(&qr);
        Ok(())
    }

    #[test]
    fn invitation_expiring_during_an_unresponsive_handshake_fails_closed() -> Result<()> {
        let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
        let (owner, mut ticket) = sample(&format!("ws://{}/v1", listener.local_addr()?))?;
        ticket.expires = now() + 2;
        let (_, qr) = ticket.issue(&owner)?;
        assert!(matches!(
            Pairing::begin_for(&qr, Role::Client),
            Err(Error::Invitation)
        ));
        Ok(())
    }
}
