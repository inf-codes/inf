//! Shared routing format. The relay never receives a Noise static key or a device name.
use crate::{Config, Error, Result};
use ed25519_dalek::{Signature, Signer, VerifyingKey};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use tokio_tungstenite::tungstenite::{Message, protocol::WebSocketConfig};
use uuid::Uuid;

pub const MAX_PEERS: usize = 32;
pub const MAX_FRAME: usize = 64 + 1 + 65535;
pub const MAX_CONTROL: usize = 8192;

pub fn socket_config() -> WebSocketConfig {
    WebSocketConfig::default()
        .read_buffer_size(8192)
        .write_buffer_size(0)
        .max_write_buffer_size(MAX_FRAME * 2)
        .max_frame_size(Some(MAX_FRAME))
        .max_message_size(Some(MAX_FRAME))
}

pub fn random() -> Result<[u8; 32]> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|_| Error::Protocol)?;
    Ok(bytes)
}

pub fn valid_route(id: &str) -> bool {
    id.len() == 64 && id.bytes().all(|b| matches!(b,b'0'..=b'9'|b'a'..=b'f'))
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Registration {
    pub network: String,
    pub route: String,
    pub watch: Vec<String>,
    proof: String,
}

impl Registration {
    fn signed(&self, challenge: &[u8; 32]) -> Result<Vec<u8>> {
        Ok(serde_json::to_vec(&(
            "inf-relay-v1/register",
            challenge,
            &self.network,
            &self.route,
            &self.watch,
        ))?)
    }

    pub(crate) fn new(config: &Config, challenge: &[u8; 32]) -> Result<Self> {
        let mut join = Self {
            network: config.network_id.clone(),
            route: config.identity().route,
            watch: config.trusted.iter().map(|p| p.route.clone()).collect(),
            proof: String::new(),
        };
        join.proof = hex::encode(config.signer().sign(&join.signed(challenge)?).to_bytes());
        Ok(join)
    }

    pub fn verify(&self, challenge: &[u8; 32]) -> Result<()> {
        let mut routes = HashSet::new();
        if Uuid::parse_str(&self.network).is_err()
            || !valid_route(&self.route)
            || self.watch.len() > MAX_PEERS
            || self
                .watch
                .iter()
                .any(|r| r == &self.route || !valid_route(r) || !routes.insert(r))
        {
            return Err(Error::Protocol);
        }
        let mut public = [0; 32];
        hex::decode_to_slice(&self.route, &mut public).map_err(|_| Error::Protocol)?;
        let key = VerifyingKey::from_bytes(&public).map_err(|_| Error::Protocol)?;
        let mut signature = [0; 64];
        hex::decode_to_slice(&self.proof, &mut signature).map_err(|_| Error::Protocol)?;
        key.verify_strict(&self.signed(challenge)?, &Signature::from_bytes(&signature))
            .map_err(|_| Error::Untrusted)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Presence {
    pub route: String,
    pub online: bool,
}

pub fn frame(route: &str, payload: &[u8]) -> Result<Message> {
    if !valid_route(route) || payload.is_empty() || payload.len() > MAX_FRAME - 64 {
        return Err(Error::Protocol);
    }
    let mut frame = Vec::with_capacity(64 + payload.len());
    frame.extend_from_slice(route.as_bytes());
    frame.extend_from_slice(payload);
    Ok(Message::Binary(frame.into()))
}

pub fn split(frame: &[u8]) -> Result<(&str, &[u8])> {
    if !(65..=MAX_FRAME).contains(&frame.len()) {
        return Err(Error::Protocol);
    }
    let (route, payload) = frame.split_at(64);
    let route = std::str::from_utf8(route).map_err(|_| Error::Protocol)?;
    if !valid_route(route) {
        return Err(Error::Protocol);
    }
    Ok((route, payload))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn registration_proof_expires_with_socket_challenge_and_binds_routes() -> Result<()> {
        let configs = Config::mesh("wss://example.test/v1", &["desktop"], &["mobile"])?;
        let nonce = random()?;
        let mut join = Registration::new(&configs[0], &nonce)?;
        join.verify(&nonce)?;
        assert!(join.verify(&random()?).is_err());
        join.watch.clear();
        assert!(join.verify(&nonce).is_err());
        Ok(())
    }

    #[test]
    fn invalid_frame_sizes_rejected() {
        let route = hex::encode([1; 32]);
        assert!(frame(&route, &vec![0; MAX_FRAME - 64]).is_ok());
        assert!(frame(&route, &vec![0; MAX_FRAME - 63]).is_err());
        assert!(split(&[0; 64]).is_err());
    }
}
