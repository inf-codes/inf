use super::{ActionError, ID, Snapshot, Value, json};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum Level {
    #[default]
    Inherit,
    All,
    InputOnly,
    Muted,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Channel {
    Desktop,
    Web,
    Mobile,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Kind {
    Finished,
    Error,
    Question,
    Permission,
    Secret,
    Custom,
    Test,
}

impl Kind {
    pub(super) fn automatic(self) -> bool {
        !matches!(self, Self::Custom | Self::Test)
    }

    pub(super) fn allowed(self, level: Level) -> bool {
        !self.automatic()
            || level == Level::All
            || (level == Level::InputOnly && self != Self::Finished)
    }
}

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Settings {
    pub desktop_enabled: bool,
    pub web_enabled: bool,
    pub mobile_enabled: bool,
    pub active_device_first: bool,
    pub default_level: Level,
    pub child_level: Level,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            desktop_enabled: true,
            web_enabled: true,
            mobile_enabled: true,
            active_device_first: false,
            default_level: Level::All,
            child_level: Level::InputOnly,
        }
    }
}

impl Settings {
    pub(super) fn edit(&mut self, input: Value) -> Result<(), ActionError> {
        let Value::Object(patch) = input else {
            return Err(ActionError::InvalidPayload);
        };
        if patch.is_empty() {
            return Err(ActionError::InvalidPayload);
        }
        let mut next = json!(self);
        next.as_object_mut().expect("settings").extend(patch);
        let next: Self = super::parse(next)?;
        if next.default_level == Level::Inherit {
            return Err(ActionError::InvalidPayload);
        }
        *self = next;
        Ok(())
    }

    pub(super) fn channels(&self) -> Vec<Channel> {
        [Channel::Desktop, Channel::Web, Channel::Mobile]
            .into_iter()
            .filter(|channel| self.enabled(*channel))
            .collect()
    }

    pub(super) fn enabled(&self, channel: Channel) -> bool {
        match channel {
            Channel::Desktop => self.desktop_enabled,
            Channel::Web => self.web_enabled,
            Channel::Mobile => self.mobile_enabled,
        }
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Notice {
    pub id: String,
    pub chat_id: Option<String>,
    pub kind: Kind,
    pub channels: Vec<Channel>,
    pub at: i64,
    // Automatic notifications never copy model output, command lines or questions.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
}

impl Notice {
    pub(super) fn new(kind: Kind, chat_id: Option<String>) -> Result<Self, ActionError> {
        Ok(Self {
            id: super::random_id()?,
            chat_id,
            kind,
            channels: Vec::new(),
            at: super::now(),
            title: None,
            body: None,
        })
    }
}

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct State {
    pub settings: Settings,
    pub levels: BTreeMap<String, Level>,
    pub events: Vec<Notice>,
    pub generation: (u64, String),
}

pub(super) type Parents = BTreeMap<String, String>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Rule {
    own: Level,
    pub effective: Level,
    source: &'static str,
    limited_by: Option<String>,
}

impl State {
    pub(super) fn rule(&self, chat: &str, parents: &Parents) -> Rule {
        let own = self.levels.get(chat).copied().unwrap_or_default();
        let (mut effective, source) = if own != Level::Inherit {
            (own, "chat")
        } else if parents.contains_key(chat) && self.settings.child_level != Level::Inherit {
            (self.settings.child_level, "child")
        } else {
            (self.settings.default_level, "default")
        };
        let mut limited_by = None;
        let mut next = parents.get(chat);
        for _ in 0..parents.len() {
            let Some(parent) = next else { break };
            if let Some(&cap) = self.levels.get(parent)
                && cap > effective
            {
                effective = cap;
                limited_by = Some(parent.clone());
            }
            next = parents.get(parent);
        }
        Rule {
            own,
            effective,
            source,
            limited_by,
        }
    }

    pub(super) fn push(&mut self, event: Notice) {
        if event.kind.automatic() {
            self.events
                .retain(|row| !row.kind.automatic() || row.chat_id != event.chat_id);
        }
        if self.events.len() >= 64 {
            self.events.remove(0);
        }
        self.events.push(event);
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Signal {
    pub kind: Kind,
    turn: String,
    request: Option<String>,
}

fn signal(turn: &Value, secret: &Value) -> Option<Signal> {
    let (kind, request) = if let Some(id) = secret.as_str() {
        (Kind::Secret, Some(id))
    } else if let Some(id) = turn["question"]["id"].as_str() {
        (Kind::Question, Some(id))
    } else if let Some(id) = turn["permissions"][0]["id"].as_str() {
        (Kind::Permission, Some(id))
    } else {
        match turn["status"].as_str()? {
            "failed" | "interrupted" => (Kind::Error, None),
            "completed" if turn["forkOf"].is_null() => (Kind::Finished, None),
            _ => return None,
        }
    };
    Some(Signal {
        kind,
        turn: turn["id"].as_str().unwrap_or_default().into(),
        request: request.map(str::to_owned),
    })
}

pub(super) fn chat_exists(snapshot: &Snapshot, id: &str) -> bool {
    snapshot
        .plugins
        .get("chats")
        .and_then(Value::as_array)
        .is_some_and(|rows| {
            rows.iter()
                .any(|row| row["id"] == id && row["archived"] != true)
        })
}

#[derive(Clone, Default, PartialEq, Eq)]
pub(super) struct Observed {
    pub generation: Option<(u64, String)>,
    pub chats: BTreeMap<String, bool>,
    pub signals: BTreeMap<String, Signal>,
    settled_with_request: BTreeSet<String>,
}

impl Observed {
    // A card can outlive a successful turn. Closing it must not announce an
    // old answer. Conversely, watch may skip the running frame between an
    // approval and a fast completion, which is a new answer.
    pub(super) fn changed(&self, chat: &str, next: &Signal) -> bool {
        self.signals.get(chat).is_none_or(|old| {
            next != old
                && !(next.kind == Kind::Finished
                    && old.turn == next.turn
                    && self.settled_with_request.contains(chat))
        })
    }

    pub(super) fn from(snapshot: &Snapshot) -> Self {
        let mut current = Self::default();
        let plugins = &snapshot.plugins;
        if let Some(entry) = plugins.get("plugins").and_then(|v| v.get(ID))
            && entry["status"] == "enabled"
            && entry["digest"].is_null()
        {
            current.generation = Some((
                entry["revision"].as_u64().unwrap_or_default(),
                entry["writer"].as_str().unwrap_or_default().into(),
            ));
        }
        let turns = plugins
            .get("providers")
            .map(|v| &v["turns"])
            .unwrap_or(&Value::Null);
        let secrets = plugins.get("secrets").unwrap_or(&Value::Null);
        for row in plugins
            .get("chats")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let Some(id) = row["id"].as_str() else {
                continue;
            };
            current.chats.insert(id.into(), row["archived"] != true);
            if let Some(s) = signal(&turns[id], &secrets[id]) {
                if s.request.is_some() && turns[id]["status"] == "completed" {
                    current.settled_with_request.insert(id.into());
                }
                current.signals.insert(id.into(), s);
            }
        }
        current
    }
}
