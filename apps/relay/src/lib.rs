//! Transient, mutually subscribed WebSocket routes. No plugin API, RPC
//! decoding, private keys, persistence or delivery queue for offline devices.
use futures_util::{SinkExt, StreamExt};
use inf_transport::{
    Error, Lan, Node, Result,
    wire::{self, Presence, Registration},
};
use std::{
    collections::{HashMap, HashSet},
    io,
    net::SocketAddr,
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::{Notify, Semaphore, mpsc, oneshot},
    time::{interval, timeout},
};
use tokio_tungstenite::{
    WebSocketStream, accept_hdr_async_with_config,
    tungstenite::{
        Message,
        handshake::server::{ErrorResponse, Request, Response},
    },
};

const MAX_CONNECTIONS: usize = 256;
const IO_TIMEOUT: Duration = Duration::from_secs(5);
type Key = (String, String);
type Routes = Arc<Mutex<HashMap<Key, Route>>>;
type Socket = WebSocketStream<TcpStream>;

pub struct Relay {
    addr: SocketAddr,
    lan: Option<Arc<Lan>>,
    shutdown: Option<oneshot::Sender<()>>,
    worker: Option<thread::JoinHandle<()>>,
}

impl Relay {
    /// Bind behind a WSS reverse proxy in production. Plain WS is loopback-only.
    pub fn bind(addr: SocketAddr) -> io::Result<Self> {
        if !addr.ip().is_loopback() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Relay requires a loopback address behind a WSS proxy",
            ));
        }
        Self::listen(addr, None)
    }

    /// The standalone production relay remains loopback-only. A LAN
    /// listener is scoped to one owner and a specific private interface.
    pub fn bind_lan(addr: std::net::SocketAddrV4, owner: Arc<Node>) -> io::Result<Self> {
        if !addr.ip().is_private() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Expected a private IPv4 interface",
            ));
        }
        Self::listen(addr.into(), Some(owner))
    }

    fn listen(addr: SocketAddr, owner: Option<Arc<Node>>) -> io::Result<Self> {
        let listener = std::net::TcpListener::bind(addr)?;
        let addr = listener.local_addr()?;
        let lan = match (owner, addr) {
            (Some(owner), SocketAddr::V4(addr)) => Some(Arc::new(
                Lan::attach(owner, addr).map_err(io::Error::other)?,
            )),
            _ => None,
        };
        let access = lan.clone();
        listener.set_nonblocking(true)?;
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        let listener = {
            let _guard = runtime.enter();
            TcpListener::from_std(listener)?
        };
        let (shutdown, mut stop) = oneshot::channel();
        let worker = thread::Builder::new()
            .name("inf-relay".into())
            .spawn(move || {
                runtime.block_on(async move {
                    let routes = Routes::default();
                    let slots = Arc::new(Semaphore::new(MAX_CONNECTIONS));
                    loop {
                        tokio::select! {
                            _=&mut stop=>break,
                            incoming=listener.accept()=>{
                                let Ok((stream,peer))=incoming else {
                                    tokio::time::sleep(Duration::from_millis(100)).await;
                                    continue;
                                };
                                if access.is_some() && !matches!(peer, SocketAddr::V4(addr) if addr.ip().is_private()) {
                                    continue;
                                }
                                let access=access.clone();
                                let Ok(slot)=slots.clone().try_acquire_owned() else {continue};
                                let routes=routes.clone();
                                tokio::spawn(async move {
                                    let _slot=slot;
                                    let _=connection(stream,routes,access).await;
                                });
                            }
                        }
                    }
                });
            })?;
        Ok(Self {
            addr,
            lan,
            shutdown: Some(shutdown),
            worker: Some(worker),
        })
    }

    pub fn addr(&self) -> SocketAddr {
        self.addr
    }
    pub fn url(&self) -> String {
        format!("ws://{}{}", self.addr, path(self.lan.is_some()))
    }
    pub fn lan(&self) -> Option<&Lan> {
        self.lan.as_deref()
    }
}

fn path(lan: bool) -> &'static str {
    if lan { "/v1/lan" } else { "/v1" }
}

impl Drop for Relay {
    fn drop(&mut self) {
        if let Some(shutdown) = self.shutdown.take() {
            let _ = shutdown.send(());
        }
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

struct Route {
    watch: HashSet<String>,
    out: mpsc::Sender<Message>,
    close: Arc<Notify>,
}

impl Route {
    fn deliver(&self, message: Message) {
        if self.out.try_send(message).is_err() {
            // Never omit an encrypted record and continue using that session.
            self.close.notify_one();
        }
    }

    fn presence(&self, route: &str, online: bool) {
        let status = Presence {
            route: route.to_owned(),
            online,
        };
        if let Ok(text) = serde_json::to_string(&status) {
            self.deliver(Message::Text(text.into()));
        }
    }
}

struct Lease {
    routes: Routes,
    key: Key,
}

impl Lease {
    fn register(routes: Routes, join: Registration, me: Route) -> Result<Self> {
        let key = (join.network, join.route);
        {
            let mut active = routes.lock().unwrap();
            if active.contains_key(&key) {
                return Err(Error::Busy);
            }
            for peer in &me.watch {
                if let Some(other) = active.get(&(key.0.clone(), peer.clone()))
                    && other.watch.contains(&key.1)
                {
                    me.presence(peer, true);
                    other.presence(&key.1, true);
                }
            }
            active.insert(key.clone(), me);
        }
        Ok(Self { routes, key })
    }

    fn forward(&self, frame: &[u8]) -> Result<()> {
        let (to, payload) = wire::split(frame)?;
        let active = self.routes.lock().unwrap();
        if !active[&self.key].watch.contains(to) {
            return Err(Error::Untrusted);
        }
        if let Some(other) = active.get(&(self.key.0.clone(), to.into()))
            && other.watch.contains(&self.key.1)
        {
            // Sender is always the authenticated socket owner. The untrusted
            // client supplies only the destination and an opaque byte string.
            other.deliver(wire::frame(&self.key.1, payload)?);
        }
        Ok(())
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        let mut active = self.routes.lock().unwrap();
        if let Some(me) = active.remove(&self.key) {
            for peer in &me.watch {
                if let Some(other) = active.get(&(self.key.0.clone(), peer.clone()))
                    && other.watch.contains(&self.key.1)
                {
                    other.presence(&self.key.1, false);
                }
            }
        }
    }
}

async fn handshake(stream: TcpStream, lan: bool) -> Result<(Socket, Registration)> {
    stream.set_nodelay(true)?;
    let mut socket = accept_hdr_async_with_config(
        stream,
        |req: &Request, resp: Response| {
            if req
                .uri()
                .path_and_query()
                .is_some_and(|p| p.as_str() == path(lan))
            {
                Ok(resp)
            } else {
                let mut error = ErrorResponse::new(None);
                *error.status_mut() = tokio_tungstenite::tungstenite::http::StatusCode::NOT_FOUND;
                Err(error)
            }
        },
        Some(wire::socket_config()),
    )
    .await?;
    let challenge = wire::random()?;
    socket
        .send(Message::Binary(challenge.to_vec().into()))
        .await?;
    let Some(Ok(Message::Text(text))) = socket.next().await else {
        return Err(Error::Protocol);
    };
    if text.len() > wire::MAX_CONTROL {
        return Err(Error::TooLarge);
    }
    let registration: Registration = serde_json::from_str(&text)?;
    registration.verify(&challenge)?;
    Ok((socket, registration))
}

async fn connection(stream: TcpStream, routes: Routes, access: Option<Arc<Lan>>) -> Result<()> {
    let (mut socket, join) = timeout(IO_TIMEOUT, handshake(stream, access.is_some()))
        .await
        .map_err(|_| Error::Offline)??;
    let revoked = |network: &str, route: &str| {
        access
            .as_ref()
            .is_some_and(|lan| !lan.accepts(network, route))
    };
    if revoked(&join.network, &join.route) {
        return Err(Error::Untrusted);
    }
    let (out, mut outgoing) = mpsc::channel(64);
    let close = Arc::new(Notify::new());
    let me = Route {
        watch: join.watch.iter().cloned().collect(),
        out,
        close: close.clone(),
    };
    let lease = Lease::register(routes, join, me)?;
    let mut heartbeat = interval(Duration::from_secs(5));
    let mut seen = Instant::now();
    let mut budget = Budget::default();
    loop {
        tokio::select! {
            _=close.notified()=>return Err(Error::Busy),
            _=heartbeat.tick()=>{
                if seen.elapsed()>Duration::from_secs(20) || revoked(&lease.key.0, &lease.key.1) {return Err(Error::Offline);}
                timeout(IO_TIMEOUT,socket.send(Message::Ping(Default::default()))).await.map_err(|_|Error::Offline)??;
            }
            Some(message)=outgoing.recv()=>{
                if revoked(&lease.key.0, &lease.key.1) {return Err(Error::Untrusted);}
                timeout(IO_TIMEOUT,socket.send(message)).await.map_err(|_|Error::Offline)??;
            }
            message=socket.next()=>{
                let message=message.ok_or(Error::Offline)??;
                budget.consume(message.len())?;
                seen=Instant::now();
                match message {
                    Message::Binary(bytes)=>{
                        if revoked(&lease.key.0, &lease.key.1) {return Err(Error::Untrusted);}
                        lease.forward(&bytes)?;
                    }
                    Message::Ping(_)=>{timeout(IO_TIMEOUT,socket.flush()).await.map_err(|_|Error::Offline)??;}
                    Message::Pong(_)=>(),
                    Message::Close(_)=>return Ok(()),
                    _=>return Err(Error::Protocol),
                }
            }
        }
    }
}

struct Budget {
    since: Instant,
    frames: usize,
    bytes: usize,
}

impl Default for Budget {
    fn default() -> Self {
        Self {
            since: Instant::now(),
            frames: 0,
            bytes: 0,
        }
    }
}

impl Budget {
    fn consume(&mut self, len: usize) -> Result<()> {
        if self.since.elapsed() >= Duration::from_secs(1) {
            *self = Self::default();
        }
        self.frames += 1;
        self.bytes += len;
        if self.frames > 256 || self.bytes > 8 * 1024 * 1024 {
            return Err(Error::Busy);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bound_connections_and_frame_rates() {
        assert!(Relay::bind("0.0.0.0:0".parse().unwrap()).is_err());
        let mut budget = Budget::default();
        for _ in 0..256 {
            budget.consume(1).unwrap();
        }
        assert!(budget.consume(1).is_err());
        let mut budget = Budget::default();
        assert!(budget.consume(8 * 1024 * 1024 + 1).is_err());
    }
}
