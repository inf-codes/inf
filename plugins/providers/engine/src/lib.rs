//! Host-only agent processes. RPC input can select a configured provider, never a command.

mod acp;
mod catalog;
mod claude;
mod codex;
mod process;

pub use catalog::{Config, Engine, ProviderConfig};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use tokio::sync::{mpsc, oneshot, watch};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Codex,
    Claude,
    #[default]
    Acp,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Provider {
    pub id: String,
    pub name: String,
    pub kind: Kind,
    pub available: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Model {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub efforts: Vec<String>,
    #[serde(default)]
    pub default: bool,
    #[serde(default)]
    pub service_tiers: Vec<String>,
}

#[derive(Default)]
pub struct Turn {
    pub provider: String,
    pub prompt: String,
    pub session_id: Option<String>,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub service_tier: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Event {
    Session {
        id: String,
    },
    Text {
        delta: String,
    },
    Thinking {
        delta: String,
    },
    Tool {
        id: String,
        name: String,
        status: String,
    },
    Permission {
        id: String,
        tool: String,
        description: String,
    },
    PermissionResolved {
        id: String,
    },
    Usage {
        input: u64,
        output: u64,
    },
    Done,
    Cancelled,
    Failed {
        message: String,
    },
}

pub struct Run {
    pub control: Control,
    pub events: mpsc::Receiver<Event>,
}

struct Pending {
    id: String,
    reply: oneshot::Sender<bool>,
}

#[derive(Clone)]
pub struct Control {
    cancel: watch::Sender<bool>,
    pending: Arc<Mutex<Option<Pending>>>,
}

impl Control {
    pub fn cancel(&self) {
        self.cancel.send_replace(true);
        self.pending.lock().expect("pending approval").take();
    }

    /// Only the first answer to a live, matching request is accepted.
    pub fn respond(&self, id: &str, allow: bool) -> bool {
        let mut pending = self.pending.lock().expect("pending approval");
        if *self.cancel.borrow() || !pending.as_ref().is_some_and(|p| p.id == id) {
            return false;
        }
        pending.take().is_some_and(|p| p.reply.send(allow).is_ok())
    }
}
