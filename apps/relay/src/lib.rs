use anyhow::{Context, Result, bail, ensure};
use futures_util::{
    SinkExt, Stream, StreamExt,
    stream::{SplitSink, SplitStream},
};
use inf_codes_protocol::{MAX_FRAME, PATH, READY};
use serde::Deserialize;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncWrite},
    net::{TcpListener, TcpStream},
    sync::{OwnedSemaphorePermit, Semaphore, oneshot},
    task::JoinSet,
    time::{Instant, interval_at, timeout},
};
use tokio_tungstenite::{
    WebSocketStream, accept_hdr_async_with_config,
    tungstenite::{
        Error as WebSocketError, Message,
        handshake::server::{ErrorResponse, Request, Response},
        http::StatusCode,
        protocol::WebSocketConfig,
    },
};

const IO_TIMEOUT: Duration = Duration::from_secs(10);
const HEARTBEAT: Duration = Duration::from_secs(15);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Keys {
    left: String,
    right: String,
}

type Room = Arc<Mutex<Option<oneshot::Sender<Peer>>>>;

struct Slot {
    room: Room,
    available: Arc<Semaphore>,
}

pub struct Relay {
    slots: HashMap<[u8; 32], Slot>,
}

impl Relay {
    pub fn new(config: &str) -> Result<Self> {
        let pairs: Vec<Keys> = serde_json::from_str(config)
            .map_err(|_| anyhow::anyhow!("Invalid INF_CODES_RELAY_PAIRS"))?;
        ensure!(!pairs.is_empty(), "Missing relay credentials");

        let mut slots = HashMap::new();
        for pair in pairs {
            let room = Room::default();
            for key in [pair.left, pair.right] {
                let mut bytes = [0; 32];
                hex::decode_to_slice(key, &mut bytes).context("Expected a 32-byte key")?;
                let slot = Slot {
                    room: room.clone(),
                    available: Arc::new(Semaphore::new(1)),
                };
                ensure!(slots.insert(bytes, slot).is_none(), "Repeated relay key");
            }
        }
        Ok(Self { slots })
    }

    fn authorize(&self, req: &Request) -> Result<(Room, OwnedSemaphorePermit), StatusCode> {
        if req.uri().path() != PATH || req.uri().query().is_some() {
            return Err(StatusCode::NOT_FOUND);
        }
        let token = req
            .headers()
            .get("authorization")
            .and_then(|header| header.to_str().ok())
            .and_then(|s| s.strip_prefix("Bearer "))
            .ok_or(StatusCode::UNAUTHORIZED)?;
        let mut key = [0; 32];
        hex::decode_to_slice(token, &mut key).map_err(|_| StatusCode::UNAUTHORIZED)?;
        let slot = self.slots.get(&key).ok_or(StatusCode::UNAUTHORIZED)?;
        let permit = slot
            .available
            .clone()
            .try_acquire_owned()
            .map_err(|_| StatusCode::CONFLICT)?;
        Ok((slot.room.clone(), permit))
    }

    pub async fn serve(self, listener: TcpListener) -> Result<()> {
        let relay = Arc::new(self);
        let handshakes = Arc::new(Semaphore::new(64));
        // Dropping the listener must also stop established sessions.
        let mut connections = JoinSet::new();
        loop {
            let permit = handshakes.clone().acquire_owned().await?;
            let (stream, _) = listener.accept().await?;
            while connections.try_join_next().is_some() {}
            let relay = relay.clone();
            connections.spawn(async move {
                let connected = timeout(IO_TIMEOUT, relay.accept(stream)).await;
                drop(permit);
                if let Ok(Ok((peer, room))) = connected {
                    // Closing one leg ends the session. Never carry data across reconnects.
                    let _ = peer.join(room).await;
                }
            });
        }
    }

    async fn accept(&self, stream: TcpStream) -> Result<(Peer, Room)> {
        stream.set_nodelay(true)?;
        let mut session = None;
        let callback = |req: &Request, response: Response| match self.authorize(req) {
            Ok(slot) => {
                session = Some(slot);
                Ok(response)
            }
            Err(status) => {
                let mut error = ErrorResponse::new(None);
                *error.status_mut() = status;
                Err(error)
            }
        };
        let config = WebSocketConfig::default()
            .max_message_size(Some(MAX_FRAME))
            .max_frame_size(Some(MAX_FRAME));
        let socket = accept_hdr_async_with_config(stream, callback, Some(config)).await?;
        let (room, permit) = session.context("Missing authorized session")?;
        Ok((
            Peer {
                socket,
                _permit: permit,
                last_seen: Instant::now(),
            },
            room,
        ))
    }
}

struct Peer {
    socket: WebSocketStream<TcpStream>,
    _permit: OwnedSemaphorePermit,
    last_seen: Instant,
}

impl Peer {
    async fn join(mut self, room: Room) -> Result<()> {
        let (sender, mut partner) = oneshot::channel();
        {
            let mut waiter = room.lock().expect("relay room lock");
            if let Some(waiting) = waiter.take() {
                match waiting.send(self) {
                    Ok(()) => return Ok(()),
                    Err(peer) => self = peer,
                }
            }
            *waiter = Some(sender);
        }

        let mut tick = interval_at(Instant::now() + HEARTBEAT, HEARTBEAT);
        let mut other = loop {
            tokio::select! {
                peer = &mut partner => break peer?,
                _ = tick.tick() => self.ping().await?,
                data = next_binary(&mut self.socket, &mut self.last_seen) => {
                    data?;
                    bail!("Unexpected data before pairing");
                }
            }
        };

        self.send(Message::text(READY)).await?;
        other.send(Message::text(READY)).await?;
        relay_pair(self.socket, other.socket).await
    }

    async fn ping(&mut self) -> Result<()> {
        ensure!(self.last_seen.elapsed() < HEARTBEAT * 3, "Peer timed out");
        self.send(Message::Ping(Default::default())).await
    }

    async fn send(&mut self, data: Message) -> Result<()> {
        timeout(IO_TIMEOUT, self.socket.send(data)).await??;
        Ok(())
    }
}

async fn next_binary(
    socket: &mut (impl Stream<Item = Result<Message, WebSocketError>> + Unpin),
    last_seen: &mut Instant,
) -> Result<Message> {
    loop {
        let frame = socket.next().await.context("Peer left")??;
        *last_seen = Instant::now();
        match frame {
            Message::Binary(_) => return Ok(frame),
            Message::Ping(_) | Message::Pong(_) => continue,
            _ => bail!("End of binary stream"),
        }
    }
}

async fn relay_pair<S: AsyncRead + AsyncWrite + Unpin>(
    a: WebSocketStream<S>,
    b: WebSocketStream<S>,
) -> Result<()> {
    let (to_a, from_a) = a.split();
    let (to_b, from_b) = b.split();
    // At most one frame in transit per direction. A stalled destination must
    // not prevent its own outbound traffic from reaching the other peer.
    tokio::select! {
        result = forward(from_a, to_b) => result,
        result = forward(from_b, to_a) => result,
    }
}

async fn forward<S: AsyncRead + AsyncWrite + Unpin>(
    mut source: SplitStream<WebSocketStream<S>>,
    mut destination: SplitSink<WebSocketStream<S>, Message>,
) -> Result<()> {
    let mut last_seen = Instant::now();
    let mut tick = interval_at(last_seen + HEARTBEAT, HEARTBEAT);
    loop {
        let frame = tokio::select! {
            data = next_binary(&mut source, &mut last_seen) => data?,
            _ = tick.tick() => {
                // The reverse direction pings our source on its own schedule.
                ensure!(last_seen.elapsed() < HEARTBEAT * 3, "Peer timed out");
                Message::Ping(Default::default())
            }
        };
        timeout(IO_TIMEOUT, destination.send(frame)).await??;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio_tungstenite::tungstenite::protocol::Role;

    #[tokio::test]
    async fn a_stalled_receiver_does_not_block_the_reverse_direction() {
        let (a, left) = tokio::io::duplex(4096);
        let (b, right) = tokio::io::duplex(4096);
        let mut a = WebSocketStream::from_raw_socket(a, Role::Client, None).await;
        let mut b = WebSocketStream::from_raw_socket(b, Role::Client, None).await;
        let left = WebSocketStream::from_raw_socket(left, Role::Server, None).await;
        let right = WebSocketStream::from_raw_socket(right, Role::Server, None).await;
        let exchange = async {
            let large = Message::binary(vec![1; MAX_FRAME]);
            let small = Message::binary(vec![2; 16]);
            a.send(large.clone()).await.unwrap();
            // B withholds reads until its own message has arrived at A.
            b.send(small.clone()).await.unwrap();
            assert_eq!(a.next().await.unwrap().unwrap(), small);
            assert!(b.next().await.unwrap().unwrap() == large);
        };
        tokio::select! {
            result = relay_pair(left, right) => panic!("relay ended early: {result:?}"),
            result = timeout(Duration::from_secs(3), exchange) => result.expect("reverse direction blocked"),
        }
    }
}
