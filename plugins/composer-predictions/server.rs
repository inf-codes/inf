//! A prediction is a private cache entry, never a provider turn. The owner
//! publishes settings and an opaque invalidation, never draft or reply text.
#[path = "context.rs"]
mod context;
#[path = "jobs.rs"]
mod jobs;
#[cfg(test)]
#[path = "tests.rs"]
mod tests;
#[path = "worker.rs"]
mod worker;

use super::{Runtime, State, TurnStatus, parse, random_id, valid};
use crate::plugins;
use anyhow::{Result, anyhow};
use inf_codes_sync::{ActionError, Host, Outcome};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    sync::{Arc, Mutex},
};
use tokio::{
    runtime::Handle,
    sync::{Semaphore, oneshot},
};

const ID: &str = "composer-predictions";

#[derive(Clone, Debug, Serialize, Deserialize, Eq, PartialEq)]
#[serde(deny_unknown_fields)]
struct Selection {
    provider: String,
    model: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Settings {
    enabled: bool,
    selection: Option<Selection>,
    context_characters: usize,
    revision: u64,
    change: u64,
    changed_generation: Option<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            enabled: false,
            selection: None,
            context_characters: 48_000,
            revision: 0,
            change: 0,
            changed_generation: None,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Configure {
    scope: String,
    revision: u64,
    enabled: bool,
    #[serde(deserialize_with = "Option::deserialize")]
    selection: Option<Selection>,
    context_characters: usize,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Target {
    id: String,
    scope: Option<String>,
    turn_id: Option<String>,
    revision: Option<u64>,
    request_id: Option<String>,
    generation: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Cancel {
    id: String,
    scope: String,
    request_id: String,
}

#[derive(PartialEq)]
enum Operation {
    Show,
    Ensure,
    Dismiss,
    Regenerate,
}

impl Target {
    fn validate(&self, op: &Operation) -> Result<(), ActionError> {
        let version = self.scope.is_some() && self.turn_id.is_some() && self.revision.is_some();
        let correct = match op {
            Operation::Show => self.request_id.is_none() && self.generation.is_none(),
            Operation::Ensure => {
                version
                    && self.request_id.as_deref().is_some_and(|id| valid(id, 64))
                    && self.generation.is_none()
            }
            Operation::Dismiss | Operation::Regenerate => {
                self.request_id.is_none()
                    && self.generation.as_deref().is_some_and(|id| valid(id, 64))
            }
        };
        if !valid(&self.id, 128) || !correct {
            return Err(ActionError::InvalidPayload);
        }
        Ok(())
    }
}

#[derive(Clone, PartialEq, Eq)]
struct Source {
    installation: (u64, String),
    node: String,
    scope: String,
    chat: String,
    turn: String,
    message: i64,
    revision: u64,
    budget: usize,
    selection: Selection,
    connection: u64,
}

impl Source {
    fn read(host: &Host, state: &State, chat: &str) -> Result<Option<Self>, ActionError> {
        let installation = plugins::enabled(host, ID)?;
        let view = host.subscribe();
        let snapshot = view.borrow();
        let data = &snapshot.plugins;
        let settings: Settings = parse(data.get(ID).cloned().ok_or(ActionError::Unavailable)?)?;
        if !settings.enabled
            || state.busy(chat)
            || data
                .get("secrets")
                .is_some_and(|requests| !requests[chat].is_null())
            || data.get("computer-use").is_some_and(|access| {
                let session = &access["session"];
                session["chatId"] == chat
                    && (session["ticket"].is_string() || session["status"] == "executing")
            })
        {
            return Ok(None);
        }
        let Some(row) = data
            .get("chats")
            .and_then(Value::as_array)
            .and_then(|chats| chats.iter().find(|row| row["id"] == chat))
            .filter(|row| row["archived"] != true)
        else {
            return Ok(None);
        };
        let Some(turn) = state.turns.get(chat).filter(|turn| {
            turn.status == TurnStatus::Completed
                && turn.error.is_none()
                && turn.question.is_none()
                && turn.permissions.is_empty()
                && turn.queue.is_none()
                && turn.automation_proposal.is_none()
        }) else {
            return Ok(None);
        };
        let activity = &data.get("providers").ok_or(ActionError::Unavailable)?["turns"][chat];
        if activity["runningCommands"]
            .as_array()
            .is_some_and(|items| !items.is_empty())
            || activity["subagents"].as_array().is_some_and(|items| {
                items.iter().any(|agent| {
                    matches!(
                        agent["status"].as_str(),
                        Some("running" | "waiting" | "queued" | "cancelling")
                    )
                })
            })
        {
            return Ok(None);
        }
        let selection = match settings.selection {
            Some(choice) => choice,
            None => {
                // A provider id can be reassigned to a different backend.
                let provider = state.available(&turn.provider)?;
                if turn.provider_kind.is_some_and(|kind| kind != provider.kind) {
                    return Err(ActionError::Unavailable);
                }
                Selection {
                    provider: turn.provider.clone(),
                    model: turn.model.clone().ok_or(ActionError::Unavailable)?,
                }
            }
        };
        let connection = worker::connection(state, &selection, false)?;
        Ok(Some(Self {
            installation,
            node: data
                .get("node")
                .and_then(|data| data["id"].as_str())
                .ok_or(ActionError::Unavailable)?
                .to_owned(),
            scope: data
                .get("settings")
                .and_then(owner_scope)
                .ok_or(ActionError::Unavailable)?
                .to_owned(),
            chat: chat.to_owned(),
            turn: turn.id.clone(),
            message: row["messageCount"]
                .as_i64()
                .ok_or(ActionError::Unavailable)?,
            revision: settings.revision,
            budget: settings.context_characters,
            selection,
            connection,
        }))
    }

    fn key(&self) -> String {
        context::key(
            &json!([
                self.scope,
                self.node,
                self.chat,
                self.turn,
                self.message,
                self.selection,
                self.budget
            ])
            .to_string(),
            context::INSTRUCTIONS,
        )
    }

    fn check(&self, target: &Target) -> Result<(), ActionError> {
        if target
            .scope
            .as_ref()
            .is_some_and(|scope| scope != &self.scope)
            || target.turn_id.as_ref().is_some_and(|id| id != &self.turn)
            || target
                .revision
                .is_some_and(|revision| revision != self.revision)
        {
            return Err(ActionError::Unavailable);
        }
        Ok(())
    }

    fn response(&self, status: &str, generation: Option<&str>, suggestion: Option<&str>) -> Value {
        json!({
            "status": status,
            "generation": generation,
            "suggestion": suggestion,
            "model": self.selection.model,
            "provider": self.selection.provider,
            "contextCharacters": self.budget
        })
    }
}

struct Job {
    source: Source,
    generation: String,
    readers: BTreeSet<String>,
    // Dropping the last interest interrupts a text-only worker, including I/O.
    _cancel: oneshot::Sender<()>,
}

#[derive(Default)]
struct Interests {
    active: BTreeMap<String, Job>,
    // Separate RPCs can reach the owner in reverse order.
    cancelled: VecDeque<Cancel>,
}

struct Predictions {
    runtime: Arc<Runtime>,
    slots: Arc<Semaphore>,
    interests: Mutex<Interests>,
}

fn owner_scope(settings: &Value) -> Option<&str> {
    settings["scope"].as_str().filter(|scope| {
        scope.len() == 64
            && scope
                .bytes()
                .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    })
}

fn check_scope(host: &Host, scope: &str) -> Result<(), ActionError> {
    if host
        .subscribe()
        .borrow()
        .plugins
        .get("settings")
        .and_then(owner_scope)
        != Some(scope)
    {
        return Err(ActionError::Unavailable);
    }
    Ok(())
}

impl Predictions {
    fn configure(&self, host: &Host, input: Configure) -> Outcome {
        if !(4_000..=120_000).contains(&input.context_characters) {
            return Err(ActionError::InvalidPayload);
        }
        let mut interests = self.interests.lock().expect("prediction jobs");
        let state = self.runtime.state.lock().expect("provider state");
        let result = self
            .runtime
            .store
            .update(host, ID, |settings: &mut Settings| {
                plugins::enabled(host, ID)?;
                check_scope(host, &input.scope)?;
                if settings.revision != input.revision {
                    return Err(ActionError::Unavailable);
                }
                if let Some(choice) = &input.selection
                    && (input.enabled || settings.selection.as_ref() != Some(choice))
                {
                    worker::connection(&state, choice, true)?;
                }
                settings.selection = input.selection;
                settings.context_characters = input.context_characters;
                settings.enabled = input.enabled;
                settings.revision += 1;
                Ok(json!(settings))
            })?;
        interests.active.clear();
        Ok(result)
    }

    fn cancel(&self, host: &Host, request: Cancel) -> Outcome {
        if !valid(&request.id, 128) || !valid(&request.request_id, 64) {
            return Err(ActionError::InvalidPayload);
        }
        check_scope(host, &request.scope)?;
        let mut interests = self.interests.lock().expect("prediction jobs");
        if let Some(job) = interests.active.get_mut(&request.id)
            && job.readers.remove(&request.request_id)
            && job.readers.is_empty()
        {
            interests.active.remove(&request.id);
        }
        if interests.cancelled.len() >= 128 {
            interests.cancelled.pop_front();
        }
        interests.cancelled.push_back(request);
        Ok(Value::Null)
    }
}

impl Runtime {
    pub(super) fn register_composer_predictions(self: &Arc<Self>, host: &mut Host) -> Result<()> {
        self.store
            .with_connection(|db| db.execute_batch(include_str!("schema.sql")))?;
        let settings: Settings = self.store.get(ID)?;
        host.publish(ID, json!(settings))
            .map_err(|_| anyhow!("Invalid prediction settings"))?;
        let predictions = Arc::new(Predictions {
            runtime: self.clone(),
            slots: worker::install(self, host)?,
            interests: Mutex::default(),
        });
        for action in [
            "configure",
            "ensure",
            "show",
            "dismiss",
            "regenerate",
            "cancel",
        ] {
            let handler = predictions.clone();
            let dispatch = move |host: &Host, payload: Value| {
                plugins::enabled(host, ID)?;
                match action {
                    "configure" => handler.configure(host, parse(payload)?),
                    "cancel" => handler.cancel(host, parse(payload)?),
                    name => {
                        let op = match name {
                            "ensure" => Operation::Ensure,
                            "show" => Operation::Show,
                            "dismiss" => Operation::Dismiss,
                            "regenerate" => Operation::Regenerate,
                            _ => unreachable!("registered prediction method"),
                        };
                        handler.request(host, parse(payload)?, op)
                    }
                }
            };
            if action == "show" {
                host.register_query(ID, action, dispatch)?;
            } else {
                host.register(ID, action, dispatch)?;
            }
        }
        Ok(())
    }
}
