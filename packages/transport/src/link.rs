//! Each peer pair has exactly one initiator, selected by route order. A Noise
//! KK handshake pins both static keys. No RPC is accepted as handshake data.
use crate::{Config, Error, Identity, Result, config::NOISE};
use snow::{HandshakeState, TransportState};

const INIT: u8 = 1;
const REPLY: u8 = 2;
const DATA: u8 = 3;
const CHUNK: usize = 60 * 1024;
pub(crate) const MAX_MESSAGE: usize = 4 * 1024 * 1024;

pub(crate) struct Link {
    state: Phase,
    incoming: Vec<u8>,
}

enum Phase {
    Closed,
    Offer(Box<HandshakeState>),
    AwaitConfirm(Box<TransportState>),
    Ready(Box<TransportState>),
}

pub(crate) enum Event {
    Send(Vec<u8>),
    Ready,
    Part,
    Complete(Vec<u8>),
}

fn handshake(config: &Config, peer: &Identity, initiator: bool) -> Result<HandshakeState> {
    let this = config.identity();
    if initiator != (this.route < peer.route) {
        return Err(Error::Protocol);
    }
    let (first, second) = if initiator {
        (&this, peer)
    } else {
        (peer, &this)
    };
    // Bind both device IDs, roles, pins, and the network ID to the Noise transcript.
    let prologue = serde_json::to_vec(&("inf-transport-v1", first, second))?;
    let public = hex::decode(&peer.public_key).map_err(|_| Error::Protocol)?;
    let builder = snow::Builder::new(NOISE.parse()?)
        .prologue(&prologue)?
        .local_private_key(config.private_key())?
        .remote_public_key(&public)?;
    Ok(if initiator {
        builder.build_initiator()?
    } else {
        builder.build_responder()?
    })
}

fn write_handshake(handshake: &mut HandshakeState, kind: u8) -> Result<Vec<u8>> {
    let mut out = vec![kind; 256];
    let len = handshake.write_message(&[], &mut out[1..])?;
    out.truncate(len + 1);
    Ok(out)
}

fn encrypt(crypto: &mut TransportState, chunk: &[u8], last: bool) -> Result<Vec<u8>> {
    let mut input = Vec::with_capacity(chunk.len() + 1);
    input.push(u8::from(last));
    input.extend_from_slice(chunk);
    let mut out = vec![DATA; input.len() + 17];
    let len = crypto.write_message(&input, &mut out[1..])?;
    out.truncate(len + 1);
    Ok(out)
}

impl Link {
    fn new(state: Phase) -> Self {
        Self {
            state,
            incoming: Vec::new(),
        }
    }

    pub fn initiate(config: &Config, peer: &Identity) -> Result<(Self, Vec<u8>)> {
        let mut h = handshake(config, peer, true)?;
        let init = write_handshake(&mut h, INIT)?;
        Ok((Self::new(Phase::Offer(Box::new(h))), init))
    }

    pub fn respond(config: &Config, peer: &Identity, frame: &[u8]) -> Result<(Self, Vec<u8>)> {
        let mut h = handshake(config, peer, false)?;
        if frame.first() != Some(&INIT) || h.read_message(&frame[1..], &mut [])? != 0 {
            return Err(Error::Protocol);
        }
        let reply = write_handshake(&mut h, REPLY)?;
        Ok((
            Self::new(Phase::AwaitConfirm(Box::new(h.into_transport_mode()?))),
            reply,
        ))
    }

    pub fn ready(&self) -> bool {
        matches!(self.state, Phase::Ready(_))
    }

    pub fn send(&mut self, data: &[u8]) -> Result<Vec<Vec<u8>>> {
        if data.is_empty() || data.len() > MAX_MESSAGE {
            return Err(Error::TooLarge);
        }
        let Phase::Ready(crypto) = &mut self.state else {
            return Err(Error::Offline);
        };
        let chunks = data.chunks(CHUNK);
        let count = chunks.len();
        chunks
            .enumerate()
            .map(|(i, part)| encrypt(crypto, part, i + 1 == count))
            .collect()
    }

    pub fn receive(&mut self, frame: &[u8]) -> Result<Event> {
        let (&kind, ciphertext) = frame.split_first().ok_or(Error::Protocol)?;
        match (&mut self.state, kind) {
            (Phase::Offer(handshake), REPLY) => {
                if handshake.read_message(ciphertext, &mut [])? != 0 {
                    return Err(Error::Protocol);
                }
                // Move out the completed handshake, keeping the state single-use.
                let old = std::mem::replace(&mut self.state, Phase::Closed);
                let Phase::Offer(h) = old else {
                    return Err(Error::Protocol);
                };
                let mut crypto = Box::new(h.into_transport_mode()?);
                let confirm = encrypt(&mut crypto, &[], true)?;
                self.state = Phase::Ready(crypto);
                Ok(Event::Send(confirm))
            }
            (Phase::AwaitConfirm(crypto), DATA) => {
                let mut message = [0u8; 1];
                if crypto.read_message(ciphertext, &mut message)? != 1 || message != [1] {
                    return Err(Error::Protocol);
                }
                let Phase::AwaitConfirm(crypto) = std::mem::replace(&mut self.state, Phase::Closed)
                else {
                    return Err(Error::Protocol);
                };
                self.state = Phase::Ready(crypto);
                Ok(Event::Ready)
            }
            (Phase::Ready(crypto), DATA) => {
                let mut part = vec![0; ciphertext.len()];
                let len = crypto.read_message(ciphertext, &mut part)?;
                if !(2..=CHUNK + 1).contains(&len)
                    || part[0] > 1
                    || self.incoming.len() + len - 1 > MAX_MESSAGE
                    || part[0] == 0 && len != CHUNK + 1
                {
                    return Err(Error::Protocol);
                }
                self.incoming.extend_from_slice(&part[1..len]);
                if part[0] == 1 {
                    Ok(Event::Complete(std::mem::take(&mut self.incoming)))
                } else {
                    Ok(Event::Part)
                }
            }
            _ => Err(Error::Protocol),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Role;

    fn pair() -> (Config, Config) {
        let mut configs = Config::mesh("ws://127.0.0.1:7766/v1", &["alpha", "beta"], &[]).unwrap();
        configs.sort_by_key(|c| c.identity().route);
        let mut iter = configs.into_iter();
        (iter.next().unwrap(), iter.next().unwrap())
    }

    fn authenticate(a: &Config, b: &Config) -> Result<(Link, Link)> {
        let (mut client, offer) = Link::initiate(a, &a.trusted[0])?;
        let (mut server, reply) = Link::respond(b, &b.trusted[0], &offer)?;
        assert!(!server.ready());
        let Event::Send(confirm) = client.receive(&reply)? else {
            panic!("missing key confirmation")
        };
        assert!(matches!(server.receive(&confirm)?, Event::Ready));
        assert!(client.ready() && server.ready());
        Ok((client, server))
    }

    #[test]
    fn encrypted_records_reject_tampering_replay_and_prior_sessions() -> Result<()> {
        let (a, b) = pair();
        let (mut sender, mut receiver) = authenticate(&a, &b)?;
        let text = b"private command body, absent from the relay";
        let record = sender.send(text)?.pop().unwrap();
        assert!(!record.windows(text.len()).any(|window| window == text));
        let mut altered = record.clone();
        altered[1] ^= 1;
        assert!(receiver.receive(&altered).is_err());
        assert!(matches!(receiver.receive(&record)?,Event::Complete(v) if v==text));
        assert!(receiver.receive(&record).is_err());
        let (_, mut next) = authenticate(&a, &b)?;
        assert!(next.receive(&record).is_err());
        Ok(())
    }

    #[test]
    fn pins_bind_roles_network_and_device_identity() {
        let (a, b) = pair();
        let mut changed = a.clone();
        changed.trusted[0].role = Role::Client;
        assert!(authenticate(&changed, &b).is_err());
        let mut changed = a.clone();
        changed.trusted[0].device_id = "other".into();
        assert!(authenticate(&changed, &b).is_err());
        let mut changed = a.clone();
        changed.trusted[0].network_id = uuid::Uuid::new_v4().to_string();
        assert!(authenticate(&changed, &b).is_err());
        let (other, _) = pair();
        let mut changed = a.clone();
        changed.trusted[0].public_key = other.identity().public_key;
        assert!(authenticate(&changed, &b).is_err());
    }
}
