use crate::{Action, ActionError, Endpoint, Host, Outcome, Retry, Snapshot, transport::Session};
use anyhow::{Context, Result, bail, ensure};
use inf_codes_protocol::{MAX_MESSAGE, Packet};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    sync::{mpsc, oneshot, watch},
    task::JoinSet,
    time::timeout,
};

const CAPACITY: usize = 32;
const MAX_QUERIES: usize = 4;

struct Pending {
    action: Action,
    reply: oneshot::Sender<Outcome>,
}

pub struct Remote {
    state: watch::Sender<Option<Snapshot>>,
    // The sender belongs to exactly one session. Never replay a queue after reconnecting.
    active: Mutex<Option<mpsc::Sender<Pending>>>,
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
        let mut retry = Retry::default();
        loop {
            if let Ok(session) = self.endpoint.connect(self.initiator).await {
                retry = Retry::default();
                let _ = self.serve(session).await;
            }
            retry.wait().await;
        }
    }

    async fn serve(&self, mut session: Session) -> Result<()> {
        let mut changes = self.host.as_ref().map(|host| host.subscribe());
        if let Some(rx) = &mut changes {
            let state = rx.borrow_and_update().clone();
            session.send(&Packet::Snapshot { state }).await?;
        }
        let (sender, mut actions) = mpsc::channel(CAPACITY);
        let mut revision = 0;
        let _guard = if let Some(remote) = &self.remote {
            let Packet::Snapshot { state } = session.receive().await? else {
                bail!("Expected initial snapshot");
            };
            revision = state.revision;
            *remote.active.lock().expect("active session") = Some(sender);
            remote.state.send_replace(Some(state));
            Some(ActiveSession(remote))
        } else {
            None
        };

        let mut pending = HashMap::<u64, oneshot::Sender<Outcome>>::new();
        // Per-session tasks cannot write to a new connection after reconnect.
        // Dropping this set also discards pending query results on disconnect.
        let mut queries = JoinSet::new();
        let mut next_id = 0;
        let mut last_id = 0;
        loop {
            tokio::select! {
                Some(result) = queries.join_next(), if !queries.is_empty() => {
                    let (id, outcome) = result?;
                    session.send(&Packet::Result { id, outcome }).await?;
                }
                state = next_change(&mut changes) => {
                    session.send(&Packet::Snapshot { state: state? }).await?;
                }
                Some(Pending { action, reply }) = actions.recv(), if self.remote.is_some() => {
                    if reply.is_closed() { continue; }
                    pending.retain(|_, response| !response.is_closed());
                    if pending.len() >= CAPACITY {
                        let _ = reply.send(Err(ActionError::Busy));
                        continue;
                    }
                    next_id += 1;
                    pending.insert(next_id, reply);
                    session.send(&Packet::Request { id: next_id, action }).await?;
                }
                update = session.receive::<Packet>() => match update? {
                    Packet::Snapshot { state } => {
                        let remote = self.remote.as_ref().context("Unexpected snapshot")?;
                        ensure!(state.revision > revision, "Stale snapshot");
                        revision = state.revision;
                        remote.state.send_replace(Some(state));
                    }
                    Packet::Request { id, action } => {
                        let host = self.host.as_ref().context("Unexpected request")?.clone();
                        ensure!(id > last_id, "Stale action ID");
                        last_id = id;
                        let outcome = if host.is_query(&action) {
                            if queries.len() < MAX_QUERIES {
                                queries.spawn(async move { (id, host.execute(action).await) });
                                continue;
                            }
                            Err(ActionError::Busy)
                        } else {
                            host.execute(action).await
                        };
                        session.send(&Packet::Result { id, outcome }).await?;
                    }
                    Packet::Result { id, outcome } => {
                        ensure!(self.remote.is_some() && id <= next_id, "Unexpected result");
                        if let Some(reply) = pending.remove(&id) {
                            let _ = reply.send(outcome);
                        }
                    }
                },
            }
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
