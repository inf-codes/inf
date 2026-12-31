//! Transient, mutually subscribed WebSocket routes. No plugin API, RPC
//! decoding, private keys, persistence or delivery queue for offline devices.
use futures_util::{SinkExt, StreamExt};
use inf_transport::{
    Error, Result,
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
        let listener = std::net::TcpListener::bind(addr)?;
        let addr = listener.local_addr()?;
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
                                let Ok((stream,_))=incoming else {
                                    tokio::time::sleep(Duration::from_millis(100)).await;
                                    continue;
                                };
                                let Ok(slot)=slots.clone().try_acquire_owned() else {continue};
                                let routes=routes.clone();
                                tokio::spawn(async move {
                                    let _slot=slot;
                                    let _=connection(stream,routes).await;
                                });
                            }
                        }
                    }
                });
            })?;
        Ok(Self {
            addr,
            shutdown: Some(shutdown),
            worker: Some(worker),
        })
    }

    pub fn addr(&self) -> SocketAddr {
        self.addr
    }
    pub fn url(&self) -> String {
        format!("ws://{}/v1", self.addr)
    }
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

async fn handshake(stream: TcpStream) -> Result<(Socket, Registration)> {
    stream.set_nodelay(true)?;
    let mut socket = accept_hdr_async_with_config(
        stream,
        |req: &Request, resp: Response| {
            if req
                .uri()
                .path_and_query()
                .is_some_and(|p| p.as_str() == "/v1")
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

async fn connection(stream: TcpStream, routes: Routes) -> Result<()> {
    let (mut socket, join) = timeout(IO_TIMEOUT, handshake(stream))
        .await
        .map_err(|_| Error::Offline)??;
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
                if seen.elapsed()>Duration::from_secs(20){return Err(Error::Offline);}
                timeout(IO_TIMEOUT,socket.send(Message::Ping(Default::default()))).await.map_err(|_|Error::Offline)??;
            }
            Some(message)=outgoing.recv()=>{
                timeout(IO_TIMEOUT,socket.send(message)).await.map_err(|_|Error::Offline)??;
            }
            message=socket.next()=>{
                let message=message.ok_or(Error::Offline)??;
                budget.consume(message.len())?;
                seen=Instant::now();
                match message {
                    Message::Binary(bytes)=>lease.forward(&bytes)?,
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
