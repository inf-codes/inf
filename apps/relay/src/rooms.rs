use crate::Room;
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tokio_tungstenite::tungstenite::http::StatusCode;

type Key = [u8; 32];

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Keys {
    left: String,
    right: String,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Id {
    Private(usize),
    Public([Key; 2]),
}

#[derive(Default)]
struct Seats {
    room: Room,
    occupied: [bool; 2],
}

#[derive(Default)]
struct Active {
    rooms: HashMap<Id, Seats>,
    public_count: usize,
}

pub(super) struct Rooms {
    configured: HashMap<Key, (usize, usize)>,
    public_limit: usize,
    active: Arc<Mutex<Active>>,
}

// Held by the socket, including while its owner is waiting or forwarding.
// Cancellation and failed upgrades must release the seat just like a close frame.
pub(super) struct Permit {
    active: Arc<Mutex<Active>>,
    id: Id,
    side: usize,
}

impl Drop for Permit {
    fn drop(&mut self) {
        let mut active = self.active.lock().expect("relay rooms");
        let seats = active.rooms.get_mut(&self.id).expect("reserved room");
        seats.occupied[self.side] = false;
        if !seats.occupied.contains(&true) {
            active.rooms.remove(&self.id);
            if matches!(self.id, Id::Public(_)) {
                active.public_count -= 1;
            }
        }
    }
}

fn decode(value: &str) -> Option<Key> {
    let mut key = [0; 32];
    hex::decode_to_slice(value, &mut key).ok()?;
    Some(key)
}

// Each device presents its own random secret and the expected digest of the
// opposite secret. Only reciprocal credentials produce the same two digests
// on opposite sides. The Noise key is independent and never reaches the relay.
fn public_slot(token: &str) -> Option<(Id, usize)> {
    let (own, expected) = token.split_once('.')?;
    let own: Key = Sha256::digest(decode(own)?).into();
    let expected = decode(expected)?;
    if own == expected {
        return None;
    }
    let mut hashes = [own, expected];
    hashes.sort_unstable();
    Some((Id::Public(hashes), usize::from(own > expected)))
}

impl Rooms {
    pub(super) fn new(config: &str, public_limit: usize) -> Result<Self> {
        let pairs: Vec<Keys> = serde_json::from_str(config)
            .map_err(|_| anyhow::anyhow!("Invalid INF_CODES_RELAY_PAIRS"))?;
        ensure!(
            public_limit > 0 || !pairs.is_empty(),
            "Missing relay credentials"
        );
        let mut configured = HashMap::new();
        for (index, pair) in pairs.into_iter().enumerate() {
            for (side, value) in [pair.left, pair.right].into_iter().enumerate() {
                let key = decode(&value).context("Expected a 32-byte key")?;
                ensure!(
                    configured.insert(key, (index, side)).is_none(),
                    "Repeated relay key"
                );
            }
        }
        Ok(Self {
            configured,
            public_limit,
            active: Arc::default(),
        })
    }

    pub(super) fn reserve(&self, token: &str) -> Result<(Room, Permit), StatusCode> {
        let (id, side) = if self.public_limit > 0 && token.contains('.') {
            public_slot(token).ok_or(StatusCode::UNAUTHORIZED)?
        } else {
            let (index, side) = decode(token)
                .and_then(|key| self.configured.get(&key))
                .ok_or(StatusCode::UNAUTHORIZED)?;
            (Id::Private(*index), *side)
        };
        let mut active = self.active.lock().expect("relay rooms");
        if matches!(id, Id::Public(_)) && !active.rooms.contains_key(&id) {
            if active.public_count >= self.public_limit {
                return Err(StatusCode::SERVICE_UNAVAILABLE);
            }
            active.public_count += 1;
        }
        let seats = active.rooms.entry(id).or_default();
        if seats.occupied[side] {
            return Err(StatusCode::CONFLICT);
        }
        seats.occupied[side] = true;
        let permit = Permit {
            active: self.active.clone(),
            id,
            side,
        };
        Ok((seats.room.clone(), permit))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn token(own: u8, peer: u8) -> String {
        format!(
            "{}.{}",
            hex::encode([own; 32]),
            hex::encode(Sha256::digest([peer; 32]))
        )
    }

    #[test]
    fn private_and_public_rooms_cannot_mix_even_with_the_same_secrets() {
        let left = hex::encode([1; 32]);
        let right = hex::encode([2; 32]);
        let config = serde_json::json!([{"left": left, "right": right}]).to_string();
        let private = Rooms::new(&config, 0).unwrap();
        assert!(matches!(
            private.reserve(&token(1, 2)),
            Err(StatusCode::UNAUTHORIZED)
        ));

        let public = Rooms::new(&config, 1).unwrap();
        let (old, _first) = public.reserve(&left).unwrap();
        let (new, _second) = public.reserve(&token(2, 1)).unwrap();
        assert!(!Arc::ptr_eq(&old, &new));
        let (other, _third) = public.reserve(&right).unwrap();
        assert!(Arc::ptr_eq(&old, &other));
    }

    #[test]
    fn a_full_registry_still_accepts_partners_and_reclaims_abandoned_rooms() {
        let rooms = Rooms::new("[]", 1).unwrap();
        for invalid in ["bad", "ab.cd", &token(1, 1), &format!("{}.", token(1, 2))] {
            assert!(matches!(
                rooms.reserve(invalid),
                Err(StatusCode::UNAUTHORIZED)
            ));
        }
        let (room, left) = rooms.reserve(&token(1, 2)).unwrap();
        assert!(matches!(
            rooms.reserve(&token(3, 1)),
            Err(StatusCode::SERVICE_UNAVAILABLE)
        ));
        assert!(matches!(
            rooms.reserve(&token(1, 2).to_uppercase()),
            Err(StatusCode::CONFLICT)
        ));
        let (other, right) = rooms.reserve(&token(2, 1)).unwrap();
        assert!(Arc::ptr_eq(&room, &other));
        drop(left);
        assert!(matches!(
            rooms.reserve(&token(3, 1)),
            Err(StatusCode::SERVICE_UNAVAILABLE)
        ));
        drop(right);
        assert!(rooms.active.lock().unwrap().rooms.is_empty());
        assert!(rooms.reserve(&token(3, 1)).is_ok());
    }
}
