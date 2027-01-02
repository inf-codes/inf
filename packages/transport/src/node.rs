use crate::{
    Config, Error, Result, Role,
    enrollment::Enrollment,
    link::{Event, Link, MAX_MESSAGE},
    membership::Membership,
    wire::{self, Presence, Registration},
};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    panic::AssertUnwindSafe,
    sync::{
        Arc, Mutex, RwLock,
        atomic::{AtomicBool, Ordering},
        mpsc as sync,
    },
    thread,
    time::{Duration, Instant},
};
use tokio::{
    net::TcpStream,
    sync::{Semaphore, mpsc, oneshot, watch},
    time::{interval, sleep, timeout},
};
use tokio_tungstenite::{
    Connector, MaybeTlsStream, WebSocketStream, connect_async_tls_with_config, tungstenite::Message,
};
use uuid::Uuid;

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;
pub type Handler = dyn Fn(&str, Value) -> Value + Send + Sync;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_PENDING: usize = 32;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Peer {
    pub device_id: String,
    pub fingerprint: String,
    pub role: Role,
    pub online: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub owner: bool,
}

struct State {
    config: RwLock<Config>,
    changed: watch::Sender<u64>,
    relay_connected: AtomicBool,
    handler: Arc<Handler>,
    // A peer can have two independent sessions during a LAN transition.
    // Bind each queued call to the original session. Never replay it elsewhere.
    online: RwLock<HashMap<(String, Uuid), mpsc::Sender<Command>>>,
    workers: Arc<Semaphore>,
}

pub struct Node {
    device_id: String,
    pub(crate) invites: Mutex<HashMap<String, Enrollment>>,
    state: Arc<State>,
    _primary: Connection,
}

pub(crate) struct Connection {
    stop: Option<oneshot::Sender<()>>,
    worker: Option<thread::JoinHandle<()>>,
}

impl Node {
    /// Returns immediately. A peer becomes online only after mutual authentication.
    pub fn start(config: Config, handler: Arc<Handler>) -> Result<Self> {
        Self::start_until(config, handler, None)
    }

    pub(crate) fn start_until(
        config: Config,
        handler: Arc<Handler>,
        expires: Option<Duration>,
    ) -> Result<Self> {
        config.validate()?;
        let device_id = config.device_id.clone();
        let state = Arc::new(State {
            relay_connected: AtomicBool::new(false),
            changed: watch::channel(config.version()).0,
            config: RwLock::new(config),
            handler,
            online: RwLock::new(HashMap::new()),
            workers: Arc::new(Semaphore::new(8)),
        });
        let primary = Connection::start(state.clone(), None, expires)?;
        Ok(Self {
            device_id,
            invites: Mutex::default(),
            state,
            _primary: primary,
        })
    }

    pub(crate) fn attach(&self, url: String) -> Result<Connection> {
        Connection::start(self.state.clone(), Some(url), None)
    }
}

impl Connection {
    fn start(shared: Arc<State>, url: Option<String>, expires: Option<Duration>) -> Result<Self> {
        let (commands, mut receiver) = mpsc::channel(MAX_PENDING);
        let (stop, shutdown) = oneshot::channel();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        let worker = thread::Builder::new()
            .name("inf-transport".into())
            .spawn(move || {
                runtime.block_on(async {
                    tokio::select! {
                        _=shutdown=>(),
                        _=sleep(expires.unwrap_or_default()), if expires.is_some()=>(),
                        _=reconnect(&shared, url.as_deref(), &commands, &mut receiver)=>(),
                    }
                });
                runtime.shutdown_background();
            })?;
        Ok(Self {
            stop: Some(stop),
            worker: Some(worker),
        })
    }
}

impl Node {
    pub fn device_id(&self) -> &str {
        &self.device_id
    }

    pub fn relay_url(&self) -> String {
        self.state.config.read().unwrap().relay_url.clone()
    }

    /// The relay registration succeeded. Peers authenticate separately.
    pub fn relay_connected(&self) -> bool {
        self.state.relay_connected.load(Ordering::Relaxed)
    }

    pub fn is_owner(&self) -> bool {
        self.state.config.read().unwrap().is_owner()
    }

    pub(crate) fn snapshot(&self) -> Config {
        self.state.config.read().unwrap().clone()
    }

    pub(crate) fn member_route(&self, network: &str, route: &str) -> Option<bool> {
        let config = self.state.config.read().unwrap();
        (config.network_id == network).then(|| {
            config
                .membership
                .as_ref()
                .is_some_and(|roster| roster.members.iter().any(|member| member.route == route))
        })
    }

    pub(crate) fn install(&self, membership: Membership) -> Result<()> {
        self.state.install(membership)
    }

    pub fn peers(&self) -> Vec<Peer> {
        let config = self.state.config.read().unwrap();
        let online = self.state.online.read().unwrap();
        let mut peers = config
            .trusted
            .iter()
            .map(|p| Peer {
                device_id: p.device_id.clone(),
                fingerprint: p.fingerprint(),
                role: p.role,
                online: online.keys().any(|(route, _)| route == &p.route),
                owner: config
                    .membership
                    .as_ref()
                    .is_some_and(|m| m.owner == p.route),
            })
            .collect::<Vec<_>>();
        peers.sort_by(|a, b| a.device_id.cmp(&b.device_id));
        peers
    }

    /// Synchronous, with no retry. A caller receiving outcome_unknown must
    /// reconcile using its application-level operation ID.
    pub fn request(&self, peer: &str, payload: Value) -> Result<Value> {
        self.request_bound(peer, None, payload)
    }

    /// Resolve the reviewed identity and its route under the same membership
    /// lock. A new computer reusing an old device ID must never get the call.
    pub fn request_node(&self, peer: &str, fingerprint: &str, payload: Value) -> Result<Value> {
        self.request_bound(peer, Some(fingerprint), payload)
    }

    fn request_bound(
        &self,
        peer: &str,
        fingerprint: Option<&str>,
        payload: Value,
    ) -> Result<Value> {
        let route = self
            .state
            .config
            .read()
            .unwrap()
            .trusted
            .iter()
            .find(|p| {
                p.device_id == peer
                    && fingerprint.is_none_or(|fp| p.role == Role::Node && p.fingerprint() == fp)
            })
            .map(|p| p.route.clone())
            .ok_or(Error::Untrusted)?;
        let (session, commands) = self
            .state
            .online
            .read()
            .unwrap()
            .iter()
            .find(|((r, _), _)| r == &route)
            .map(|((_, id), tx)| (*id, tx.clone()))
            .ok_or(Error::Offline)?;
        let id = Uuid::new_v4().to_string();
        let data = serde_json::to_vec(&Rpc::Call {
            id: id.clone(),
            value: payload,
        })?;
        if data.len() > MAX_MESSAGE {
            return Err(Error::TooLarge);
        }
        let (reply, receiver) = sync::sync_channel(1);
        let pending = Pending {
            route,
            reply,
            started: Instant::now(),
        };
        commands
            .try_send(Command {
                session,
                id,
                data,
                pending,
            })
            .map_err(|_| Error::Busy)?;
        receiver
            .recv_timeout(REQUEST_TIMEOUT)
            .unwrap_or(Err(Error::OutcomeUnknown))
    }
}

impl State {
    fn install(&self, membership: Membership) -> Result<()> {
        let mut current = self.config.write().unwrap();
        let owner = &current.membership.as_ref().ok_or(Error::OwnerOnly)?.owner;
        let mut next = current.clone();
        next.adopt(owner, membership)?;
        next.persist_membership()?;
        *current = next;
        self.online.write().unwrap().clear();
        self.changed.send_replace(current.version());
        Ok(())
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Rpc {
    Membership { registry: Option<Membership> },
    Call { id: String, value: Value },
    Return { id: String, value: Value },
    Failed { id: String },
}

struct Command {
    session: Uuid,
    id: String,
    data: Vec<u8>,
    pending: Pending,
}

struct Pending {
    route: String,
    reply: sync::SyncSender<Result<Value>>,
    started: Instant,
}

struct Answer {
    session: Uuid,
    route: String,
    data: Vec<u8>,
}

struct Channel {
    link: Link,
    session: Uuid,
}

struct Connected<'a> {
    state: &'a State,
    commands: &'a mpsc::Sender<Command>,
    config: &'a Config,
    socket: Socket,
    channels: HashMap<String, Channel>,
    pending: HashMap<String, Pending>,
    answers: mpsc::Sender<Answer>,
}

impl Drop for Connected<'_> {
    fn drop(&mut self) {
        self.state
            .online
            .write()
            .unwrap()
            .retain(|_, tx| !tx.same_channel(self.commands));
    }
}

async fn reconnect(
    state: &State,
    url: Option<&str>,
    sender: &mpsc::Sender<Command>,
    commands: &mut mpsc::Receiver<Command>,
) {
    let mut backoff = Duration::from_millis(100);
    let mut changes = state.changed.subscribe();
    loop {
        let started = Instant::now();
        tokio::select! {
            biased;
            _=changes.changed()=>(),
            _=connected(state,url,sender,commands)=>(),
        }
        if url.is_none() {
            state.relay_connected.store(false, Ordering::Relaxed);
        }
        while let Ok(c) = commands.try_recv() {
            let _ = c.pending.reply.send(Err(Error::Offline));
        }
        if started.elapsed() > Duration::from_secs(10) {
            backoff = Duration::from_millis(100);
        }
        let jitter = Uuid::new_v4().as_bytes()[0] as u64;
        sleep(backoff + Duration::from_millis(jitter)).await;
        backoff = (backoff * 2).min(Duration::from_secs(4));
    }
}

async fn join(config: &Config) -> Result<Socket> {
    // Select a provider per connection, avoiding process-global TLS settings in Tauri.
    let url = config.endpoint()?;
    let connector = if url.scheme() == "wss" {
        let roots =
            rustls::RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        #[allow(
            deprecated,
            reason = "Ring is the workspace TLS backend, with no post-quantum support"
        )]
        let client = rustls::ClientConfig::builder_with_provider(Arc::new(
            rustls::crypto::ring::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .map_err(|_| Error::Protocol)?
        .with_root_certificates(roots)
        .with_no_client_auth();
        Connector::Rustls(Arc::new(client))
    } else {
        Connector::Plain
    };
    let (mut socket, _) = connect_async_tls_with_config(
        url.as_str(),
        Some(wire::socket_config()),
        true,
        Some(connector),
    )
    .await?;
    let Some(Ok(Message::Binary(bytes))) = socket.next().await else {
        return Err(Error::Protocol);
    };
    let challenge = bytes.as_ref().try_into().map_err(|_| Error::Protocol)?;
    let registration = Registration::new(config, &challenge)?;
    socket
        .send(Message::Text(serde_json::to_string(&registration)?.into()))
        .await?;
    Ok(socket)
}

async fn connected(
    state: &State,
    url: Option<&str>,
    sender: &mpsc::Sender<Command>,
    commands: &mut mpsc::Receiver<Command>,
) -> Result<()> {
    let mut config = state.config.read().unwrap().clone();
    if let Some(url) = url {
        config.relay_url = url.into();
    }
    let socket = timeout(Duration::from_secs(8), join(&config))
        .await
        .map_err(|_| Error::Offline)??;
    if url.is_none() {
        state.relay_connected.store(true, Ordering::Relaxed);
    }
    let (answers, mut incoming) = mpsc::channel(8);
    let mut session = Connected {
        state,
        commands: sender,
        config: &config,
        socket,
        answers,
        channels: HashMap::new(),
        pending: HashMap::new(),
    };
    let mut last_seen = Instant::now();
    let mut tick = interval(Duration::from_secs(5));
    loop {
        tokio::select! {
            Some(command)=commands.recv()=>session.command(command).await?,
            Some(answer)=incoming.recv()=>session.transmit(&answer.route,answer.session,&answer.data).await?,
            next=session.socket.next()=>{
                let message=next.ok_or(Error::Offline)??;
                last_seen=Instant::now();
                match message {
                    Message::Text(control) if control.len()<=wire::MAX_CONTROL =>
                        session.presence(serde_json::from_str(&control)?).await?,
                    Message::Binary(data)=>{
                        let (route,body)=wire::split(&data)?;
                        session.receive(route,body).await?;
                    }
                    Message::Ping(_)=>session.socket.flush().await?,
                    Message::Pong(_)=>(),
                    _=>return Err(Error::Protocol),
                }
            }
            _=tick.tick()=>{
                if last_seen.elapsed()>Duration::from_secs(20) {return Err(Error::Offline);}
                session.pending.retain(|_,p|p.started.elapsed()<REQUEST_TIMEOUT);
                session.send(Message::Ping(Default::default())).await?;
            }
        }
    }
}

impl Connected<'_> {
    async fn send(&mut self, message: Message) -> Result<()> {
        timeout(Duration::from_secs(5), self.socket.send(message))
            .await
            .map_err(|_| Error::Offline)??;
        Ok(())
    }

    async fn presence(&mut self, presence: Presence) -> Result<()> {
        let route = presence.route;
        let config = self.config;
        let Some(peer) = config.trusted.iter().find(|p| p.route == route) else {
            return Ok(());
        };
        if !presence.online {
            if let Some(channel) = self.channels.remove(&route) {
                self.state
                    .online
                    .write()
                    .unwrap()
                    .remove(&(route.clone(), channel.session));
            }
            // Dropping a pending sender wakes the caller with outcome_unknown.
            self.pending.retain(|_, p| p.route != route);
        } else if config.identity().route < route && !self.channels.contains_key(&route) {
            let (link, initial) = Link::initiate(config, peer)?;
            self.send(wire::frame(&route, &initial)?).await?;
            self.channels.insert(
                route,
                Channel {
                    link,
                    session: Uuid::new_v4(),
                },
            );
        }
        Ok(())
    }

    async fn receive(&mut self, route: &str, frame: &[u8]) -> Result<()> {
        let config = self.config;
        let Some(peer) = config.trusted.iter().find(|p| p.route == route) else {
            return Ok(());
        };
        let Some(channel) = self.channels.get_mut(route) else {
            // A mismatched or revoked key must not disrupt unrelated peers.
            if let Ok((link, reply)) = Link::respond(config, peer, frame) {
                self.send(wire::frame(route, &reply)?).await?;
                self.channels.insert(
                    route.into(),
                    Channel {
                        link,
                        session: Uuid::new_v4(),
                    },
                );
            }
            return Ok(());
        };
        let session = channel.session;
        let was_ready = channel.link.ready();
        let Ok(event) = channel.link.receive(frame) else {
            return Ok(());
        };
        let became_ready = !was_ready && channel.link.ready();
        match event {
            Event::Send(data) => self.send(wire::frame(route, &data)?).await?,
            Event::Ready | Event::Part => (),
            Event::Complete(data) => {
                if let Ok(rpc) = serde_json::from_slice::<Rpc>(&data) {
                    self.dispatch(&peer.device_id, route, session, rpc).await?;
                }
            }
        }
        if became_ready {
            let registry = Rpc::Membership {
                registry: self.config.membership.clone(),
            };
            self.transmit(route, session, &serde_json::to_vec(&registry)?)
                .await?;
        }
        Ok(())
    }

    async fn command(&mut self, cmd: Command) -> Result<()> {
        let route = cmd.pending.route.clone();
        if self.pending.len() >= MAX_PENDING {
            let _ = cmd.pending.reply.send(Err(Error::Busy));
        } else if cmd.pending.started.elapsed() >= REQUEST_TIMEOUT
            || !self
                .channels
                .get(&route)
                .is_some_and(|c| c.session == cmd.session)
        {
            let _ = cmd.pending.reply.send(Err(Error::Offline));
        } else {
            self.pending.insert(cmd.id, cmd.pending);
            self.transmit(&route, cmd.session, &cmd.data).await?;
        }
        Ok(())
    }

    async fn transmit(&mut self, route: &str, session: Uuid, data: &[u8]) -> Result<()> {
        let Some(channel) = self
            .channels
            .get_mut(route)
            .filter(|c| c.session == session)
        else {
            return Ok(());
        };
        for part in channel.link.send(data)? {
            self.send(wire::frame(route, &part)?).await?;
        }
        Ok(())
    }

    async fn dispatch(&mut self, device: &str, route: &str, session: Uuid, rpc: Rpc) -> Result<()> {
        match rpc {
            Rpc::Membership { registry } => {
                if self.config.membership == registry {
                    let config = self.state.config.read().unwrap();
                    if config.version() == self.config.version() {
                        self.state
                            .online
                            .write()
                            .unwrap()
                            .insert((route.into(), session), self.commands.clone());
                    }
                } else if let Some(registry) = registry
                    && registry.version > self.config.version()
                {
                    // This is a forwarded snapshot. Only the pinned owner's
                    // signature can replace the active local membership.
                    let _ = self.state.install(registry);
                }
            }
            _ if !self
                .state
                .online
                .read()
                .unwrap()
                .contains_key(&(route.into(), session)) =>
            {
                return Ok(());
            }
            Rpc::Call { id, value } => {
                if Uuid::parse_str(&id).is_err() {
                    return Ok(());
                }
                let Ok(permit) = self.state.workers.clone().try_acquire_owned() else {
                    return self
                        .transmit(route, session, &serde_json::to_vec(&Rpc::Failed { id })?)
                        .await;
                };
                let (handler, answers) = (self.state.handler.clone(), self.answers.clone());
                let (device, route) = (device.to_owned(), route.to_owned());
                tokio::task::spawn_blocking(move || {
                    let _permit = permit;
                    let response =
                        std::panic::catch_unwind(AssertUnwindSafe(|| handler(&device, value)));
                    let data = response
                        .ok()
                        .and_then(|value| {
                            serde_json::to_vec(&Rpc::Return {
                                id: id.clone(),
                                value,
                            })
                            .ok()
                        })
                        .filter(|data| data.len() <= MAX_MESSAGE)
                        .unwrap_or_else(|| serde_json::to_vec(&Rpc::Failed { id }).unwrap());
                    let _ = answers.blocking_send(Answer {
                        session,
                        route,
                        data,
                    });
                });
            }
            Rpc::Return { id, value } => self.complete(route, &id, Ok(value)),
            Rpc::Failed { id } => self.complete(route, &id, Err(Error::Remote)),
        }
        Ok(())
    }

    fn complete(&mut self, route: &str, id: &str, result: Result<Value>) {
        if self.pending.get(id).is_some_and(|p| p.route == route)
            && let Some(pending) = self.pending.remove(id)
        {
            let _ = pending.reply.send(result);
        }
    }
}
