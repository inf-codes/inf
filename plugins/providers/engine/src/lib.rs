//! Host-only agent processes. RPC input can select a configured provider, never a command.

mod acp;
mod activity;
mod attachment;
mod bridge;
mod catalog;
mod claude;
mod codex;
mod process;
mod sidecar;
pub mod voice;

pub use activity::images::{GeneratedImage, ImageStatus, MAX_IMAGE_BYTES, MAX_IMAGES};
pub use attachment::{Attachment, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, validate_attachments};
pub use catalog::{Config, Engine, ProviderConfig};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::{Arc, Mutex};
use tokio::sync::{mpsc, oneshot, watch};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Codex,
    Claude,
    Pi,
    #[default]
    Acp,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PermissionMode {
    AcceptEdits,
    Auto,
    Full,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Provider {
    pub id: String,
    pub name: String,
    pub kind: Kind,
    pub available: bool,
    pub bridge: bool,
    pub permission_modes: Vec<PermissionMode>,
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
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub session_options: Vec<Value>,
}

#[derive(Default)]
pub struct Turn {
    pub provider: String,
    pub prompt: String,
    pub attachments: Vec<Attachment>,
    pub session_id: Option<String>,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub service_tier: Option<String>,
    pub thread_id: Option<String>,
    pub permission_mode: Option<PermissionMode>,
    pub prompt_mode: Option<String>,
    pub session_options: Option<Value>,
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
    Activity {
        activity: Value,
    },
    Image {
        image: GeneratedImage,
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
    Question {
        id: String,
        questions: Value,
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
    questions: Option<Value>,
    reply: oneshot::Sender<Value>,
}

#[derive(Clone)]
pub struct Control {
    cancel: watch::Sender<bool>,
    pending: Arc<Mutex<Option<Pending>>>,
    steer: Arc<Mutex<Option<mpsc::Sender<String>>>>,
}

impl Control {
    pub fn cancel(&self) {
        self.cancel.send_replace(true);
        self.pending.lock().expect("pending approval").take();
        self.steer.lock().expect("steer").take();
    }

    /// Only the first answer to a live, matching request is accepted.
    pub fn respond(&self, id: &str, allow: bool) -> bool {
        self.resolve(id, Value::Bool(allow))
    }

    pub fn answer(&self, id: &str, answers: Value) -> bool {
        answers.is_object() && self.resolve(id, answers)
    }

    fn resolve(&self, id: &str, answer: Value) -> bool {
        let mut pending = self.pending.lock().expect("pending approval");
        let Some(request) = pending.as_ref() else {
            return false;
        };
        if *self.cancel.borrow()
            || request.id != id
            || !match &request.questions {
                Some(questions) => bridge::valid_answers(questions, &answer),
                None => answer.is_boolean(),
            }
        {
            return false;
        }
        pending.take().is_some_and(|p| p.reply.send(answer).is_ok())
    }

    /// Queue a steering message only while the bridge advertises live injection.
    pub fn steer(&self, text: String) -> bool {
        !text.trim().is_empty()
            && text.len() <= 1024 * 1024
            && !*self.cancel.borrow()
            && self.pending.lock().expect("pending approval").is_none()
            && self
                .steer
                .lock()
                .expect("steer")
                .as_ref()
                .is_some_and(|tx| tx.try_send(text).is_ok())
    }
}
