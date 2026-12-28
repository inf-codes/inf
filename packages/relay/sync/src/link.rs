use crate::{
    Action, ActionError, Endpoint, Host, Outcome, Retry, Snapshot,
    transport::{Reader, Session, Writer},
    tunnel::{Open, Tunnel},
};
use anyhow::{Context, Result, bail, ensure};
use inf_codes_protocol::{MAX_MESSAGE, Packet};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncWrite},
    sync::{mpsc, oneshot, watch},
    task::JoinSet,
    time::{Instant, timeout, timeout_at},
};

const CAPACITY: usize = 32;
const MAX_QUERIES: usize = 4;

struct Pending {
    action: Action,
    reply: oneshot::Sender<Outcome>,
}

#[derive(Default)]
struct Calls {
    last_id: u64,
    replies: HashMap<u64, oneshot::Sender<Outcome>>,
}

impl Calls {
    fn request(&mut self, Pending { action, reply }: Pending) -> Option<Packet> {
        if reply.is_closed() {
            return None;
        }
        self.replies.retain(|_, response| !response.is_closed());
        if self.replies.len() >= CAPACITY {
            let _ = reply.send(Err(ActionError::Busy));
            return None;
        }
        self.last_id += 1;
        self.replies.insert(self.last_id, reply);
        Some(Packet::Request {
            id: self.last_id,
            action,
        })
    }

    fn resolve(&mut self, id: u64, outcome: Outcome) -> Result<()> {
        ensure!(id > 0 && id <= self.last_id, "Unexpected result");
        if let Some(reply) = self.replies.remove(&id) {
            let _ = reply.send(outcome);
        }
        Ok(())
    }
}

struct Outbox {
    actions: mpsc::Sender<Pending>,
    tunnels: mpsc::Sender<Open>,
}

pub struct Remote {
    state: watch::Sender<Option<Snapshot>>,
    // The sender belongs to exactly one session. Never replay a queue after reconnecting.
    active: Mutex<Option<Outbox>>,
}

impl Default for Remote {
    fn default() -> Self {
        Self {
            state: watch::Sender::new(None),
            active: Mutex::default(),
        }
    }
}

impl Remote {
    pub fn subscribe(&self) -> watch::Receiver<Option<Snapshot>> {
        self.state.subscribe()
    }

    pub(crate) async fn open_tunnel(
        &self,
        plugin: &str,
        grant: &str,
    ) -> Result<tokio::io::DuplexStream, ActionError> {
        let (reply, result) = oneshot::channel();
        {
            let active = self.active.lock().expect("active session");
            let outbox = active.as_ref().ok_or(ActionError::Offline)?;
            // Old owners never advertise a tunnel. Never send them an
            // unknown packet, even if an old UI cached a previous grant.
            let state = self.state.borrow();
            let view = state
                .as_ref()
                .and_then(|snapshot| snapshot.plugins.get(plugin))
                .ok_or(ActionError::Unavailable)?;
            // A one-shot opening must also match the current owner offer.
            // Its resulting session is bound to this stream, never resumable.
            let shared =
                view["share"]["direct"] != true && view["share"]["id"].as_str() == Some(grant);
            let offered =
                plugin == "browser" && grant.starts_with("open:") && view["open"] == grant;
            if view["proxyVersion"] != 1 || !(shared || offered) {
                return Err(ActionError::Forbidden);
            }
            outbox
                .tunnels
                .try_send(Open {
                    plugin: plugin.into(),
                    grant: grant.into(),
                    reply,
                })
                .map_err(|_| ActionError::Busy)?;
        }
        result.await.map_err(|_| ActionError::Offline)?
    }

    pub async fn dispatch(&self, action: Action) -> Outcome {
        if !serde_json::to_vec(&action).is_ok_and(|bytes| bytes.len() < MAX_MESSAGE - 64) {
            return Err(ActionError::InvalidPayload);
        }
        let (reply, result) = oneshot::channel();
        self.active
            .lock()
            .expect("active session")
            .as_ref()
            .ok_or(ActionError::Offline)?
            .actions
            .try_send(Pending { action, reply })
            .map_err(|error| match error {
                mpsc::error::TrySendError::Full(_) => ActionError::Busy,
                mpsc::error::TrySendError::Closed(_) => ActionError::Offline,
            })?;
        timeout(Duration::from_secs(30), result)
            .await
            .map_err(|_| ActionError::OutcomeUnknown)?
            .map_err(|_| ActionError::OutcomeUnknown)?
    }

    pub async fn run(self: Arc<Self>, endpoint: Endpoint) {
        Link {
            endpoint,
            initiator: true,
            host: None,
            remote: Some(self),
        }
        .run()
        .await;
    }
}

impl Host {
    pub async fn run(self: Arc<Self>, endpoint: Endpoint) {
        Link {
            endpoint,
            initiator: false,
            host: Some(self),
            remote: None,
        }
        .run()
        .await;
    }
}

/// Two hosts share a single session. A phone follows a host, but never
/// publishes state or accepts calls.
pub(crate) struct Link {
    pub endpoint: Endpoint,
    pub initiator: bool,
    pub host: Option<Arc<Host>>,
    pub remote: Option<Arc<Remote>>,
}

impl Link {
    pub async fn run(&self) {
        self.run_with(|| ()).await;
    }

    pub(crate) async fn run_with<T>(&self, on_connect: impl Fn() -> T) {
        self.run_guarded(None, || Some(on_connect())).await;
    }

    // An unclaimed phone invitation must expire even when the relay is
    // reachable but its other seat is empty. Never publish before approval.
    pub(crate) async fn run_guarded<T>(
        &self,
        mut deadline: Option<Instant>,
        on_connect: impl Fn() -> Option<T>,
    ) {
        let mut retry = Retry::default();
        loop {
            let attempt = self.endpoint.connect(self.initiator);
            let result = if let Some(end) = deadline {
                let Ok(result) = timeout_at(end, attempt).await else {
                    return;
                };
                result
            } else {
                attempt.await
            };
            if let Ok(session) = result {
                deadline = None;
                retry = Retry::default();
                // The relay waiting room is not a connection. Endpoint::connect
                // only returns after both sides have authenticated.
                let Some(_presence) = on_connect() else {
                    return;
                };
                let _ = self.serve(session).await;
            }
            if let Some(end) = deadline {
                if timeout_at(end, retry.wait()).await.is_err() {
                    return;
                }
            } else {
                retry.wait().await;
            }
        }
    }

    async fn serve<S: AsyncRead + AsyncWrite + Unpin>(&self, session: Session<S>) -> Result<()> {
        let (reader, writer) = session.split();
        let calls = Mutex::new(Calls::default());
        let (submit, actions) = mpsc::channel(CAPACITY);
        let (completed, replies) = mpsc::channel(CAPACITY);
        let (tunnels, opens) = mpsc::channel(1);
        let (outgoing, data) = mpsc::channel(2);
        let outbox = Outbox {
            actions: submit,
            tunnels,
        };
        // Keep reading even while a multi-frame snapshot, request or result is
        // blocked by the peer's receive window. Neither half outlives the session.
        tokio::select! {
            result = self.read(reader, outbox, completed, &calls, opens, Tunnel::new(outgoing)) => result,
            result = self.write(writer, actions, replies, &calls, data) => result,
        }
    }

    async fn write<S: AsyncRead + AsyncWrite + Unpin>(
        &self,
        mut writer: Writer<S>,
        mut actions: mpsc::Receiver<Pending>,
        mut replies: mpsc::Receiver<(u64, Outcome)>,
        calls: &Mutex<Calls>,
        mut data: mpsc::Receiver<Packet>,
    ) -> Result<()> {
        let mut changes = self.host.as_ref().map(|host| host.subscribe());
        if let Some(rx) = &mut changes {
            let state = rx.borrow_and_update().clone();
            writer.send(&self.outgoing(state)).await?;
        }
        let mut data_due = false;
        loop {
            // Prefer a waiting control message after a data record. Give the
            // tunnel the next turn under sustained snapshot or action traffic.
            let control = async {
                loop {
                    tokio::select! {
                        Some((id, outcome)) = replies.recv() => return Ok::<_, anyhow::Error>(Packet::Result { id, outcome }),
                        state = next_change(&mut changes) => return Ok(self.outgoing(state?)),
                        Some(call) = actions.recv(), if self.remote.is_some() => {
                            if let Some(packet) = calls.lock().expect("pending calls").request(call) {
                                return Ok(packet);
                            }
                        }
                    }
                }
            };
            let packet = if data_due && let Ok(record) = data.try_recv() {
                record
            } else {
                tokio::select! {
                    biased;
                    result = control => result?,
                    Some(record) = data.recv() => record,
                }
            };
            data_due = matches!(
                packet,
                Packet::Result { .. } | Packet::Request { .. } | Packet::Snapshot { .. }
            );
            // Only this loop writes. Complete the whole packet before polling
            // another update, so chunks from competing producers never interleave.
            writer.send(&packet).await?;
        }
    }

    fn outgoing(&self, snapshot: Snapshot) -> Packet {
        let host = self.host.as_ref().expect("only hosts publish snapshots");
        Packet::Snapshot {
            state: host.outgoing(snapshot),
        }
    }

    async fn read<S: AsyncRead + AsyncWrite + Unpin>(
        &self,
        mut reader: Reader<S>,
        submit: Outbox,
        completed: mpsc::Sender<(u64, Outcome)>,
        calls: &Mutex<Calls>,
        mut opens: mpsc::Receiver<Open>,
        mut tunnel: Tunnel,
    ) -> Result<()> {
        let mut revision = 0;
        let _guard = if let Some(remote) = &self.remote {
            let Packet::Snapshot { state } = reader.receive().await? else {
                bail!("Expected initial snapshot");
            };
            revision = state.revision;
            *remote.active.lock().expect("active session") = Some(submit);
            remote.state.send_replace(Some(state));
            Some(ActiveSession(remote))
        } else {
            None
        };

        // These queries are owned by this connection. A late reply cannot
        // cross into a new session, and mutations still run in arrival order.
        let mut queries = JoinSet::new();
        let mut last_id = 0;
        loop {
            let (slot, id, outcome) = tokio::select! {
                Some(result) = queries.join_next(), if !queries.is_empty() => result?,
                Some(open) = opens.recv() => {
                    tunnel.connect(open);
                    continue;
                }
                update = reader.receive() => match update? {
                    Packet::TunnelOpen { id, plugin, grant } => {
                        tunnel.accept(self.host.as_ref().context("Unexpected tunnel")?, id, plugin, grant)?;
                        continue;
                    }
                    Packet::TunnelData { id, bytes } => {
                        tunnel.receive(id, bytes);
                        continue;
                    }
                    Packet::TunnelClose { id } => {
                        tunnel.close(id);
                        continue;
                    }
                    Packet::Snapshot { state } => {
                        let remote = self.remote.as_ref().context("Unexpected snapshot")?;
                        ensure!(state.revision > revision, "Stale snapshot");
                        revision = state.revision;
                        remote.state.send_replace(Some(state));
                        continue;
                    }
                    Packet::Request { id, action } => {
                        let host = self.host.as_ref().context("Unexpected request")?.clone();
                        ensure!(id > last_id, "Stale action ID");
                        last_id = id;
                        // Don't block the reader behind a stalled receiver or start
                        // a mutation if we have no space left to queue its reply.
                        let slot = completed.clone().try_reserve_owned().context("Reply queue saturated")?;
                        let outcome = if host.is_query(&action) {
                            if queries.len() < MAX_QUERIES {
                                queries.spawn(async move { (slot, id, host.execute(action).await) });
                                continue;
                            }
                            Err(ActionError::Busy)
                        } else {
                            host.execute(action).await
                        };
                        (slot, id, outcome)
                    }
                    Packet::Result { id, outcome } => {
                        ensure!(self.remote.is_some(), "Unexpected result");
                        calls.lock().expect("pending calls").resolve(id, outcome)?;
                        continue;
                    }
                },
            };
            slot.send((id, outcome));
        }
    }
}

async fn next_change(changes: &mut Option<watch::Receiver<Snapshot>>) -> Result<Snapshot> {
    let Some(rx) = changes else {
        return std::future::pending().await;
    };
    rx.changed().await?;
    Ok(rx.borrow_and_update().clone())
}

struct ActiveSession<'a>(&'a Remote);

impl Drop for ActiveSession<'_> {
    fn drop(&mut self) {
        self.0.active.lock().expect("active session").take();
        self.0.state.send_replace(None);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::io::DuplexStream;
    use tokio_tungstenite::{WebSocketStream, tungstenite::protocol::Role};

    fn link(initiator: bool, label: &str) -> Link {
        let mut host = Host::default();
        host.publish("large", json!(label.repeat(200_000))).unwrap();
        host.register("large", "echo", |_, data| Ok(data)).unwrap();
        Link {
            endpoint: Endpoint::new("ws://127.0.0.1/v1/state", &"1".repeat(64), &"2".repeat(64))
                .unwrap(),
            initiator,
            host: Some(Arc::new(host)),
            remote: Some(Arc::new(Remote::default())),
        }
    }

    async fn sessions(left: &Link, right: &Link) -> (Session<DuplexStream>, Session<DuplexStream>) {
        // A loopback TCP buffer can hold a whole snapshot and hide a write/write
        // deadlock. This stream cannot even buffer one 60 KiB chunk.
        let (a, b) = tokio::io::duplex(4096);
        let client = WebSocketStream::from_raw_socket(a, Role::Client, None).await;
        let server = WebSocketStream::from_raw_socket(b, Role::Server, None).await;
        tokio::try_join!(
            left.endpoint.handshake(client, left.initiator),
            right.endpoint.handshake(server, right.initiator)
        )
        .unwrap()
    }

    #[tokio::test]
    async fn a_stalled_tunnel_cannot_starve_actions_or_contaminate_the_next_generation() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let mut phone = link(true, "p");
        phone.host = None;
        let mut computer = link(false, "s");
        computer.remote = None;
        let mut host = computer.host.take().unwrap();
        Arc::get_mut(&mut host)
            .unwrap()
            .register_tunnel("browser", |peer, grant, mut io| async move {
                assert_eq!(peer.phone_id(), Some("phone"));
                match grant.as_str() {
                    "first" => {
                        // This exceeds the bounded receive queue of an unread stream.
                        let _ = io.write_all(&vec![19; 2 * 1024 * 1024]).await;
                        std::future::pending::<()>().await;
                    }
                    "second" => {
                        let (mut read, mut write) = tokio::io::split(io);
                        let _ = tokio::io::copy(&mut read, &mut write).await;
                    }
                    _ => panic!("unapproved tunnel"),
                }
            })
            .unwrap();
        computer.host = Some(host.for_phone("phone"));
        let (one, two) = sessions(&phone, &computer).await;
        let exchange = async {
            let remote = phone.remote.as_ref().unwrap();
            let mut view = remote.subscribe();
            drop(view.wait_for(Option::is_some).await.unwrap());
            assert!(matches!(
                remote.open_tunnel("browser", "first").await,
                Err(ActionError::Unavailable)
            ));
            let publish = |id| {
                host.publish("browser", json!({"proxyVersion":1,"share":{"id":id}}))
                    .unwrap()
            };
            publish("first");
            drop(
                view.wait_for(|s| {
                    s.as_ref()
                        .is_some_and(|s| s.plugins.contains_key("browser"))
                })
                .await
                .unwrap(),
            );
            let mut first = remote.open_tunnel("browser", "first").await.unwrap();
            let echo = |i| Action {
                plugin: "large".into(),
                action: "echo".into(),
                payload: json!(i),
            };
            for i in 0..8 {
                assert_eq!(remote.dispatch(echo(i)).await.unwrap(), json!(i));
            }
            // A second publication is also delivered while the application
            // still hasn't consumed a single byte of the first tunnel.
            publish("second");
            drop(
                view.wait_for(|s| {
                    s.as_ref()
                        .is_some_and(|s| s.plugins["browser"]["share"]["id"] == "second")
                })
                .await
                .unwrap(),
            );
            assert!(matches!(
                remote.open_tunnel("browser", "first").await,
                Err(ActionError::Forbidden)
            ));
            let mut second = remote.open_tunnel("browser", "second").await.unwrap();
            let mut discarded = Vec::new();
            first.read_to_end(&mut discarded).await.unwrap();
            assert!(discarded.len() <= crate::tunnel::CHUNK * 2);
            assert!(discarded.iter().all(|n| *n == 19));
            let bytes = vec![37; 96_000];
            let (mut reader, mut writer) = tokio::io::split(&mut second);
            let mut result = vec![0; bytes.len()];
            let (read, written, reply) = tokio::join!(
                reader.read_exact(&mut result),
                writer.write_all(&bytes),
                remote.dispatch(echo(99))
            );
            read.unwrap();
            written.unwrap();
            assert!(result == bytes);
            assert_eq!(reply.unwrap(), json!(99));
        };
        tokio::select! {
            result = phone.serve(one) => panic!("phone link ended: {result:?}"),
            result = computer.serve(two) => panic!("computer link ended: {result:?}"),
            result = timeout(Duration::from_secs(8), exchange) => result.expect("tunnel blocked control"),
        }
    }

    #[tokio::test]
    async fn a_peer_that_never_reads_cannot_overflow_the_queue_or_start_an_extra_mutation() {
        let mut host = link(false, "a");
        host.remote = None;
        let executed = Arc::new(AtomicUsize::new(0));
        let counter = executed.clone();
        Arc::get_mut(host.host.as_mut().unwrap())
            .unwrap()
            .register("large", "count", move |_, _| {
                counter.fetch_add(1, Ordering::SeqCst);
                Ok(json!(true))
            })
            .unwrap();
        let client = link(true, "b");
        let (one, two) = sessions(&client, &host).await;
        // Keep the host writing its initial snapshot while flooding it with
        // requests. Without a reader no reply can leave the queue.
        let (_unread, mut writer) = one.split();
        let flood = async {
            for id in 1..=CAPACITY as u64 + 1 {
                let action = Action {
                    plugin: "large".into(),
                    action: "count".into(),
                    payload: json!(null),
                };
                writer.send(&Packet::Request { id, action }).await.unwrap();
            }
        };
        let (result, ()) = timeout(Duration::from_secs(3), async {
            tokio::join!(host.serve(two), flood)
        })
        .await
        .expect("overloaded connection blocked");
        assert_eq!(result.unwrap_err().to_string(), "Reply queue saturated");
        assert_eq!(executed.load(Ordering::SeqCst), CAPACITY);
    }

    #[tokio::test]
    async fn simultaneous_packets_progress_with_buffers_smaller_than_one_frame() {
        let left = link(true, "a");
        let right = link(false, "b");
        let (one, two) = sessions(&left, &right).await;
        let exchange = async {
            let l = left.remote.as_ref().unwrap();
            let r = right.remote.as_ref().unwrap();
            let mut on_left = l.subscribe();
            let mut on_right = r.subscribe();
            for (a, b) in [("a", "b"), ("c", "d")] {
                let expected_a = json!(a.repeat(200_000));
                let expected_b = json!(b.repeat(200_000));
                left.host
                    .as_ref()
                    .unwrap()
                    .publish("large", expected_a.clone())
                    .unwrap();
                right
                    .host
                    .as_ref()
                    .unwrap()
                    .publish("large", expected_b.clone())
                    .unwrap();
                on_left
                    .wait_for(|s| s.as_ref().is_some_and(|s| s.plugins["large"] == expected_b))
                    .await
                    .unwrap();
                on_right
                    .wait_for(|s| s.as_ref().is_some_and(|s| s.plugins["large"] == expected_a))
                    .await
                    .unwrap();
            }
            let echo = |text: &str| Action {
                plugin: "large".into(),
                action: "echo".into(),
                payload: json!(text.repeat(200_000)),
            };
            let (a, b) = tokio::join!(l.dispatch(echo("x")), r.dispatch(echo("y")));
            assert!(a.unwrap() == echo("x").payload);
            assert!(b.unwrap() == echo("y").payload);
        };
        tokio::select! {
            result = left.serve(one) => panic!("left link ended early: {result:?}"),
            result = right.serve(two) => panic!("right link ended early: {result:?}"),
            result = timeout(Duration::from_secs(5), exchange) => result.expect("two-way exchange blocked"),
        }
    }
}
