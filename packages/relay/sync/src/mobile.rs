use crate::{Action, ActionError, Endpoint, Outcome, Retry, Snapshot, transport::Session};
use anyhow::{Result, bail, ensure};
use s5_protocol::{MAX_MESSAGE, Request, Update};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    sync::{mpsc, oneshot, watch},
    time::timeout,
};

const CAPACITY: usize = 32;

struct Pending {
    action: Action,
    reply: oneshot::Sender<Outcome>,
}

pub struct Mobile {
    state: watch::Sender<Option<Snapshot>>,
    // The sender belongs to exactly one session. Never replay a queue after reconnecting.
    active: Mutex<Option<mpsc::Sender<Pending>>>,
}

impl Default for Mobile {
    fn default() -> Self {
        Self {
            state: watch::Sender::new(None),
            active: Mutex::default(),
        }
    }
}

impl Mobile {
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
        let mut retry = Retry::default();
        loop {
            if let Ok(session) = endpoint.connect(true).await {
                retry = Retry::default();
                let _ = self.follow(session).await;
            }
            retry.wait().await;
        }
    }

    async fn follow(&self, mut session: Session) -> Result<()> {
        let Update::Snapshot { state } = session.receive().await? else {
            bail!("Expected initial snapshot");
        };
        let (sender, mut actions) = mpsc::channel(CAPACITY);
        let _guard = ActiveSession(self);
        *self.active.lock().expect("active session") = Some(sender);
        let mut revision = state.revision;
        self.state.send_replace(Some(state));

        let mut pending = HashMap::<u64, oneshot::Sender<Outcome>>::new();
        let mut id = 0;
        loop {
            tokio::select! {
                Some(Pending { action, reply }) = actions.recv() => {
                    if reply.is_closed() { continue; }
                    pending.retain(|_, response| !response.is_closed());
                    if pending.len() >= CAPACITY {
                        let _ = reply.send(Err(ActionError::Busy));
                        continue;
                    }
                    id += 1;
                    pending.insert(id, reply);
                    session.send(&Request { id, action }).await?;
                }
                update = session.receive::<Update>() => match update? {
                    Update::Snapshot { state } => {
                        ensure!(state.revision > revision, "Stale snapshot");
                        revision = state.revision;
                        self.state.send_replace(Some(state));
                    }
                    Update::Result { id, outcome } => {
                        if let Some(reply) = pending.remove(&id) {
                            let _ = reply.send(outcome);
                        }
                    }
                },
            }
        }
    }
}

struct ActiveSession<'a>(&'a Mobile);

impl Drop for ActiveSession<'_> {
    fn drop(&mut self) {
        self.0.active.lock().expect("active session").take();
        self.0.state.send_replace(None);
    }
}
