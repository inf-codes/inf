//! Notifications originate on the chat owner. A bounded list of unread events
//! survives coalesced snapshots. Device addresses and receipts stay in private tables.
#[path = "expo.rs"]
mod expo;
#[path = "model.rs"]
mod model;
#[path = "routing.rs"]
mod routing;
#[path = "devices.rs"]
mod subscriptions;

use crate::{plugins, providers, storage::Store};
use anyhow::Result;
use inf_codes_sync::{ActionError, Config, Host, Outcome, Snapshot};
use model::{Channel, Kind, Level, Notice, Observed, State, chat_exists};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::time::Instant;

pub(crate) use subscriptions::revoke;

const ID: &str = "push-notifications";

fn parse<T: DeserializeOwned>(input: Value) -> Result<T, ActionError> {
    if !input.is_object() {
        return Err(ActionError::InvalidPayload);
    }
    serde_json::from_value(input).map_err(|_| ActionError::InvalidPayload)
}

fn random_id() -> Result<String, ActionError> {
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes).map_err(|_| ActionError::Failed)?;
    Ok(hex::encode(bytes))
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Chat {
    chat_id: String,
    #[serde(default)]
    level: Option<Level>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Target {
    channel: Channel,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Receipt {
    id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Message {
    title: String,
    body: Option<String>,
    chat_id: Option<String>,
}

fn text(input: &str, max: usize) -> String {
    input
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(max)
        .collect()
}

#[derive(Default)]
struct Presence {
    channels: BTreeMap<Channel, Instant>,
    waiting: BTreeMap<String, bool>,
}

pub(crate) struct Hub {
    store: Arc<Store>,
    node: String,
    configured: HashSet<String>,
    presence: Mutex<Presence>,
    gateway: expo::Gateway,
    baseline: Observed,
}

impl Hub {
    fn active(&self) -> Vec<Channel> {
        self.presence
            .lock()
            .expect("notification presence")
            .channels
            .iter()
            .filter_map(|(&channel, at)| {
                (at.elapsed() < Duration::from_secs(120)).then_some(channel)
            })
            .collect()
    }

    fn state(&self) -> Result<State, ActionError> {
        self.store.get(ID).map_err(|_| ActionError::Failed)
    }

    fn edit(&self, host: &Host, method: &str, input: Value) -> Outcome {
        self.store
            .update_with_tx(host, ID, |state: &mut State, tx| {
                let generation = plugins::enabled(host, ID)?;
                state.sync(generation);
                let parents = providers::fork_parents(tx)?;
                let result = if method == "configure" {
                    state.settings.edit(input)?;
                    json!(state.settings)
                } else {
                    let Chat { chat_id, level } = parse(input)?;
                    if !chat_exists(&host.subscribe().borrow(), &chat_id) {
                        return Err(ActionError::Unavailable);
                    }
                    match level {
                        Some(Level::Inherit) => {
                            state.levels.remove(&chat_id);
                        }
                        Some(level) => {
                            state.levels.insert(chat_id.clone(), level);
                        }
                        None => return Ok(json!(state.rule(&chat_id, &parents))),
                    }
                    json!(state.rule(&chat_id, &parents))
                };
                let mut events = std::mem::take(&mut state.events);
                events.retain(|row| {
                    row.chat_id
                        .as_ref()
                        .is_none_or(|chat| row.kind.allowed(state.rule(chat, &parents).effective))
                });
                state.events = events;
                Ok(result)
            })
    }

    fn dispatch(&self, host: &Host, method: &str, input: Value) -> Outcome {
        let generation = plugins::enabled(host, ID)?;
        match method {
            "status" if input.is_null() => {
                let state = self.state()?;
                Ok(json!({
                    "enabled":true, "settings":state.settings, "activeChannels":self.active(),
                    "subscriptionCount":subscriptions::recipients(&self.store,host.phone_id())?.len(),
                    "lastSendOutcome":self.gateway.status()
                }))
            }
            "configure" | "chat" => self.edit(host, method, input),
            "read" => {
                let Receipt { id } = parse(input)?;
                self.store.update(host, ID, |state: &mut State| {
                    if plugins::enabled(host, ID)? != generation {
                        return Err(ActionError::Unavailable);
                    }
                    let before = state.events.len();
                    state
                        .events
                        .retain(|event| event.id != id || event.chat_id.is_none());
                    Ok(json!(before != state.events.len()))
                })
            }
            "touch" => {
                let Target { channel } = parse(input)?;
                if host.phone_id().is_some() != (channel == Channel::Mobile) {
                    return Err(ActionError::Forbidden);
                }
                self.presence
                    .lock()
                    .expect("notification presence")
                    .channels
                    .insert(channel, Instant::now());
                Ok(Value::Null)
            }
            "ack" => {
                let Receipt { id } = parse(input)?;
                let mut presence = self.presence.lock().expect("notification presence");
                if let Some(value) = presence.waiting.get_mut(&id) {
                    *value = true;
                }
                Ok(Value::Null)
            }
            "send" | "test" => self.manual(host, method, input, generation),
            _ => Err(ActionError::InvalidPayload),
        }
    }

    fn manual(
        &self,
        host: &Host,
        method: &str,
        input: Value,
        generation: (u64, String),
    ) -> Outcome {
        let (mut event, test) = if method == "test" {
            (
                Notice::new(Kind::Test, None)?,
                Some(parse::<Target>(input)?.channel),
            )
        } else {
            let Message {
                title,
                body,
                chat_id,
            } = parse(input)?;
            let title = text(&title, 80);
            if title.trim().is_empty() {
                return Err(ActionError::InvalidPayload);
            }
            let mut event = Notice::new(Kind::Custom, chat_id)?;
            event.title = Some(title);
            event.body = body.map(|v| text(&v, 180));
            (event, None)
        };
        let phone = test.and(host.phone_id());
        self.store.update(host, ID, |state: &mut State| {
            if plugins::enabled(host, ID)? != generation {
                return Err(ActionError::Unavailable);
            }
            if event
                .chat_id
                .as_ref()
                .is_some_and(|chat| !chat_exists(&host.subscribe().borrow(), chat))
            {
                return Err(ActionError::Unavailable);
            }
            state.sync(generation.clone());
            event.channels = state.settings.channels();
            if let Some(target) = test {
                if !state.settings.enabled(target) {
                    return Err(ActionError::Forbidden);
                }
                event.channels = vec![target];
            }
            if !event.channels.is_empty() {
                state.push(event.clone());
            }
            Ok(Value::Null)
        })?;
        // Actions run on the host's blocking executor. Never hold the database
        // or a provider lock while waiting for an Expo ticket.
        let mut channels = event.channels.clone();
        if channels.contains(&Channel::Mobile) {
            let delivered = if !subscriptions::recipients(&self.store, phone)?.is_empty() {
                std::thread::scope(|scope| {
                    std::thread::Builder::new()
                        .name("push-test".into())
                        .spawn_scoped(scope, || {
                            let runtime = tokio::runtime::Builder::new_current_thread()
                                .enable_all()
                                .build()
                                .ok()?;
                            Some(runtime.block_on(self.mobile(host, &generation, &event, phone)))
                        })
                        .ok()?
                        .join()
                        .ok()?
                })
                .unwrap_or(0)
            } else {
                0
            };
            if delivered == 0 {
                channels.retain(|v| *v != Channel::Mobile);
            }
        }
        Ok(json!({"channels":channels}))
    }
}

pub(crate) fn install(host: &mut Host, store: Arc<Store>, config: &Config) -> Result<Arc<Hub>> {
    subscriptions::init(&store)?;
    let baseline = Observed::from(&host.subscribe().borrow());
    store
        .update(host, ID, |state: &mut State| {
            if let Some(generation) = baseline.generation.clone() {
                state.sync(generation);
            } else {
                state.events.clear();
            }
            state
                .levels
                .retain(|chat, _| baseline.chats.contains_key(chat));
            // Retain only references to delivered banners for cross-device dismissal.
            // Old turns are the baseline, never a new notification on startup.
            state.events.retain_mut(|event| {
                event.body = None;
                event.title = None;
                event
                    .chat_id
                    .as_ref()
                    .is_some_and(|id| baseline.chats.get(id) == Some(&true))
                    && !event.channels.is_empty()
                    && event.at > now() - 86_400_000
            });
            Ok(Value::Null)
        })
        .map_err(|_| anyhow::anyhow!("Invalid notification settings"))?;
    let hub = Arc::new(Hub {
        store,
        node: config.id.clone(),
        configured: config.configured_phones(),
        gateway: expo::Gateway::new()?,
        presence: Mutex::default(),
        baseline,
    });
    for method in [
        "status",
        "configure",
        "chat",
        "read",
        "touch",
        "ack",
        "send",
        "test",
    ] {
        let hub = hub.clone();
        host.register(ID, method, move |host, input| {
            hub.dispatch(host, method, input)
        })?;
    }
    hub.device_actions(host)?;
    Ok(hub)
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
