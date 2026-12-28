use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

pub const PATH: &str = "/v1/state";
pub const READY: &str = "ready";
pub const MAX_FRAME: usize = 65_535;
pub const MAX_MESSAGE: usize = 1024 * 1024;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Snapshot {
    pub revision: u64,
    pub plugins: BTreeMap<String, Value>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Action {
    pub plugin: String,
    pub action: String,
    #[serde(default)]
    pub payload: Value,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActionError {
    Unavailable,
    Forbidden,
    Protected,
    InvalidPayload,
    Failed,
    Offline,
    Busy,
    OutcomeUnknown,
}

pub type Outcome = Result<Value, ActionError>;

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Packet {
    Snapshot {
        state: Snapshot,
    },
    Request {
        id: u64,
        action: Action,
    },
    Result {
        id: u64,
        outcome: Outcome,
    },
    // A phone only opens a tunnel after the authenticated owner advertises
    // the service and a grant in its projected snapshot.
    TunnelOpen {
        id: u64,
        plugin: String,
        grant: String,
    },
    TunnelClose {
        id: u64,
    },
    // Binary payloads are carried in a separate authenticated record, never
    // in the JSON control stream or a replicated snapshot.
    #[serde(skip)]
    TunnelData {
        id: u64,
        bytes: Vec<u8>,
    },
}
