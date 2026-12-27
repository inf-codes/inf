use super::{
    Hub, ID,
    model::{Channel, Notice, Observed, Signal, State},
    now,
};
use crate::{plugins, providers};
use inf_codes_sync::{ActionError, Host};
use serde_json::Value;
use std::{sync::Arc, time::Duration};
use tokio::{
    task::JoinSet,
    time::{self, Instant, MissedTickBehavior},
};

const COALESCE: Duration = Duration::from_secs(2);
const ACK: Duration = Duration::from_secs(5);
const HANDOFF: Duration = Duration::from_secs(90);

fn mobile_events(snapshot: &inf_codes_sync::Snapshot) -> Vec<Notice> {
    snapshot
        .plugins
        .get(ID)
        .and_then(|v| v["events"].as_array())
        .into_iter()
        .flatten()
        .filter(|v| {
            !v["chatId"].is_null()
                && v["channels"]
                    .as_array()
                    .is_some_and(|c| c.iter().any(|v| v == "mobile"))
        })
        .filter_map(|row| serde_json::from_value(row.clone()).ok())
        .collect()
}

impl State {
    pub(super) fn sync(&mut self, generation: (u64, String)) {
        if self.generation != generation {
            self.generation = generation;
            self.events.clear();
        }
    }
}

impl Hub {
    // Observe the local Host only. Neighbouring computers display its events
    // but never turn its snapshots into additional pushes.
    pub(crate) async fn run(self: &Arc<Self>, host: &Arc<Host>) {
        let mut changes = host.subscribe();
        let mut previous = self.baseline.clone();
        let mut delivered = Vec::new();
        let mut tasks = JoinSet::new();
        let mut tick = time::interval(Duration::from_secs(5 * 60));
        tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
        changes.mark_changed();
        loop {
            tokio::select! {
                result = changes.changed() => {
                    if result.is_err() {
                        return;
                    }
                    let (current, sent) = {
                        let snapshot = changes.borrow_and_update();
                        (Observed::from(&snapshot), mobile_events(&snapshot))
                    };
                    if current.generation != previous.generation {
                        tasks.abort_all();
                        *self.presence.lock().expect("notification presence") = Default::default();
                    }
                    if current != previous {
                        self.schedule(host, &mut tasks, &previous, &current);
                        previous = current;
                    }
                    self.dismiss(host, &mut tasks, delivered, &sent);
                    delivered = sent;
                }
                _ = tick.tick() => self.maintain(host, &mut tasks),
                _ = tasks.join_next(), if !tasks.is_empty() => {}
            }
        }
    }

    fn schedule(
        self: &Arc<Self>,
        host: &Arc<Host>,
        tasks: &mut JoinSet<()>,
        previous: &Observed,
        current: &Observed,
    ) {
        if let Ok(pending) = self.reconcile(host, previous, current) {
            for (event, signal) in pending {
                let (hub, host) = (self.clone(), host.clone());
                tasks.spawn(async move {
                    hub.route(&host, event, signal).await;
                });
            }
        }
    }

    fn dismiss(
        self: &Arc<Self>,
        host: &Arc<Host>,
        tasks: &mut JoinSet<()>,
        previous: Vec<Notice>,
        current: &[Notice],
    ) {
        let Ok(generation) = plugins::enabled(host, ID) else {
            return;
        };
        for event in previous
            .into_iter()
            .filter(|old| !current.iter().any(|new| old.id == new.id))
        {
            let (hub, host, generation) = (self.clone(), host.clone(), generation.clone());
            tasks.spawn(async move {
                hub.dismiss_one(&host, &generation, &event).await;
            });
        }
    }

    fn maintain(self: &Arc<Self>, host: &Arc<Host>, tasks: &mut JoinSet<()>) {
        if plugins::enabled(host, ID).is_err() {
            return;
        }
        let _ = self.store.update(host, ID, |state: &mut State| {
            let at = now();
            state.events.retain(|row| {
                row.at
                    > at - if row.chat_id.is_some() {
                        86_400_000
                    } else {
                        180_000
                    }
            });
            Ok(Value::Null)
        });
        let (hub, host) = (self.clone(), host.clone());
        tasks.spawn(async move {
            let _ = hub.gateway.receipts(&hub.store, &host, now()).await;
        });
    }

    fn reconcile(
        &self,
        host: &Host,
        previous: &Observed,
        current: &Observed,
    ) -> Result<Vec<(Notice, Signal)>, ActionError> {
        let mut pending = Vec::new();
        self.store
            .update_with_tx(host, ID, |state: &mut State, tx| {
                let generation = plugins::enabled(host, ID).ok();
                if generation != current.generation {
                    return Err(ActionError::Unavailable);
                }
                state
                    .levels
                    .retain(|chat, _| current.chats.contains_key(chat));
                let Some(generation) = generation else {
                    state.events.clear();
                    return Ok(Value::Null);
                };
                state.sync(generation);
                state.events.retain(|row| {
                    row.chat_id.as_ref().is_none_or(|chat| {
                        current.chats.get(chat) == Some(&true)
                            && (!row.kind.automatic()
                                || (current.signals.contains_key(chat)
                                    && previous.signals.get(chat) == current.signals.get(chat)))
                    })
                });
                if current.generation != previous.generation || state.settings.channels().is_empty()
                {
                    return Ok(Value::Null);
                }
                let parents = providers::fork_parents(tx)?;
                for (chat, signal) in &current.signals {
                    if current.chats.get(chat) != Some(&true)
                        || !previous.changed(chat, signal)
                        || !signal.kind.allowed(state.rule(chat, &parents).effective)
                    {
                        continue;
                    }
                    let event = Notice::new(signal.kind, Some(chat.clone()))?;
                    state.push(event.clone());
                    pending.push((event, signal.clone()));
                }
                Ok(Value::Null)
            })?;
        Ok(pending)
    }

    pub(super) fn current(
        &self,
        host: &Host,
        id: &str,
        generation: &(u64, String),
        channel: Channel,
    ) -> bool {
        plugins::enabled(host, ID).as_ref() == Ok(generation)
            && self.state().is_ok_and(|state| {
                state.generation == *generation
                    && state.settings.enabled(channel)
                    && state
                        .events
                        .iter()
                        .any(|v| v.id == id && v.channels.contains(&channel))
            })
    }

    async fn route(&self, host: &Host, event: Notice, signal: Signal) {
        let Ok(generation) = plugins::enabled(host, ID) else {
            return;
        };
        time::sleep(COALESCE).await;
        let Ok(state) = self.state() else { return };
        let channels = state.settings.channels();
        let active = self.active();
        let (first, later): (Vec<_>, Vec<_>) = channels
            .iter()
            .copied()
            .partition(|channel| active.contains(channel));
        if !state.settings.active_device_first || first.is_empty() || later.is_empty() {
            self.deliver(host, &generation, &event, &signal, channels)
                .await;
            return;
        }
        let start = Instant::now();
        self.presence
            .lock()
            .expect("notification presence")
            .waiting
            .insert(event.id.clone(), false);
        let mobile = self
            .deliver(host, &generation, &event, &signal, first)
            .await;
        // A local-only phone also acknowledges a displayed banner via the bridge.
        if !mobile {
            time::sleep_until(start + ACK).await;
        }
        let received = self
            .presence
            .lock()
            .expect("notification presence")
            .waiting
            .remove(&event.id)
            .unwrap_or_default();
        if mobile || received {
            time::sleep_until(start + HANDOFF).await;
        }
        self.deliver(host, &generation, &event, &signal, later)
            .await;
    }

    async fn deliver(
        &self,
        host: &Host,
        generation: &(u64, String),
        event: &Notice,
        signal: &Signal,
        mut channels: Vec<Channel>,
    ) -> bool {
        let Some(chat) = event.chat_id.as_ref() else {
            return false;
        };
        // Check the original event, grant, live turn and ancestor caps at *each*
        // delivery. An answer, archive, mute or re-enable cancels delayed work.
        let result = self
            .store
            .update_with_tx(host, ID, |state: &mut State, tx| {
                let view = Observed::from(&host.subscribe().borrow());
                if state.generation != *generation
                    || plugins::enabled(host, ID)?.ne(generation)
                    || view.chats.get(chat) != Some(&true)
                    || view.signals.get(chat) != Some(signal)
                    || !event
                        .kind
                        .allowed(state.rule(chat, &providers::fork_parents(tx)?).effective)
                {
                    return Err(ActionError::Unavailable);
                }
                channels.retain(|&channel| state.settings.enabled(channel));
                let row = state
                    .events
                    .iter_mut()
                    .find(|row| row.id == event.id)
                    .ok_or(ActionError::Unavailable)?;
                row.channels.extend(channels.iter().copied());
                Ok(Value::Null)
            });
        if result.is_err() || !channels.contains(&Channel::Mobile) {
            return false;
        }
        self.mobile(host, generation, event, None).await > 0
    }

    pub(super) async fn mobile(
        &self,
        host: &Host,
        generation: &(u64, String),
        event: &Notice,
        phone: Option<&str>,
    ) -> usize {
        let current = || self.current(host, &event.id, generation, Channel::Mobile);
        let sent = self
            .gateway
            .send(&self.store, &self.node, event, phone, false, current)
            .await;
        if sent > 0 && event.chat_id.is_some() && !current() {
            self.dismiss_one(host, generation, event).await;
        }
        sent
    }

    async fn dismiss_one(&self, host: &Host, generation: &(u64, String), event: &Notice) {
        self.gateway
            .send(&self.store, &self.node, event, None, true, || {
                plugins::enabled(host, ID).as_ref() == Ok(generation)
                    && self.state().is_ok_and(|s| s.settings.mobile_enabled)
            })
            .await;
    }
}
