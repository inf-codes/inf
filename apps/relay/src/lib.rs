mod rooms;

use anyhow::{Context, Result, bail, ensure};
use futures_util::{
    SinkExt, Stream, StreamExt,
    stream::{SplitSink, SplitStream},
};
use inf_codes_protocol::{MAX_FRAME, PATH, READY};
use rooms::{Permit, Rooms};
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncWrite},
    net::{TcpListener, TcpStream},
    sync::{Semaphore, oneshot},
    task::JoinSet,
    time::{Instant, interval_at, sleep_until, timeout},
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
const BYTES_PER_SECOND: u64 = 4 * 1024 * 1024;
const BURST: Duration = Duration::from_millis(250);

type Room = Arc<Mutex<Option<oneshot::Sender<Peer>>>>;

pub struct Relay {
    rooms: Rooms,
}

impl Relay {
    /// Private relays only admit preconfigured credentials.
    pub fn new(config: &str) -> Result<Self> {
        Ok(Self {
            rooms: Rooms::new(config, 0)?,
        })
    }

    /// Public pairs need no registration. Existing provisioned pairs keep working.
    pub fn public(config: &str) -> Result<Self> {
        Ok(Self {
            rooms: Rooms::new(config, 1024)?,
        })
    }

    fn authorize(&self, req: &Request) -> Result<(Room, Permit), StatusCode> {
        if req.uri().path() != PATH || req.uri().query().is_some() {
            return Err(StatusCode::NOT_FOUND);
        }
        let token = req
            .headers()
            .get("authorization")
            .and_then(|header| header.to_str().ok())
            .and_then(|s| s.strip_prefix("Bearer "))
            .ok_or(StatusCode::UNAUTHORIZED)?;
        self.rooms.reserve(token)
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
            .read_buffer_size(8192)
            .write_buffer_size(0)
            .max_write_buffer_size(MAX_FRAME * 2)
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
    _permit: Permit,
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
    let mut budget = Budget::default();
    loop {
        let frame = tokio::select! {
            data = next_binary(&mut source, &mut last_seen) => data?,
            _ = tick.tick() => {
                // The reverse direction pings our source on its own schedule.
                ensure!(last_seen.elapsed() < HEARTBEAT * 3, "Peer timed out");
                Message::Ping(Default::default())
            }
        };
        if frame.is_binary() {
            let now = Instant::now();
            let deadline = budget.charge(now, frame.len());
            if deadline > now {
                sleep_until(deadline).await;
            }
        }
        timeout(IO_TIMEOUT, destination.send(frame)).await??;
    }
}

// Pace each direction independently with a one-snapshot burst. Pausing reads
// applies backpressure instead of accumulating queued frames on the relay.
#[derive(Default)]
struct Budget(Option<Instant>);

impl Budget {
    fn charge(&mut self, now: Instant, bytes: usize) -> Instant {
        let cost = Duration::from_nanos(bytes.max(1024) as u64 * 1_000_000_000 / BYTES_PER_SECOND);
        let next = self.0.unwrap_or(now).max(now) + cost;
        self.0 = Some(next);
        next.checked_sub(BURST).unwrap_or(now)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio_tungstenite::tungstenite::protocol::Role;

    #[test]
    fn traffic_budget_limits_sustained_bytes_and_tiny_frames_without_banking_idle_time() {
        let mut budget = Budget::default();
        let now = Instant::now();
        for _ in 0..16 {
            assert!(budget.charge(now, 64 * 1024) <= now);
        }
        assert!(budget.charge(now, 1) > now);
        let later = now + Duration::from_secs(5);
        for _ in 0..1024 {
            assert!(budget.charge(later, 0) <= later);
        }
        assert!(budget.charge(later, 0) > later);
    }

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
