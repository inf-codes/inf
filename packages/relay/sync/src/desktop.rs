use crate::{Action, ActionError, Endpoint, Outcome, Retry, Snapshot, transport::Session};
use anyhow::{Result, ensure};
use s5_protocol::{MAX_MESSAGE, Request, Update};
use serde_json::Value;
use std::{collections::BTreeMap, sync::Arc};
use tokio::sync::watch;

type Handler = Box<dyn Fn(&Desktop, Value) -> Outcome + Send + Sync>;

pub struct Desktop {
    state: watch::Sender<Snapshot>,
    handlers: BTreeMap<(&'static str, &'static str), Handler>,
}

impl Default for Desktop {
    fn default() -> Self {
        Self {
            state: watch::Sender::new(Snapshot::default()),
            handlers: BTreeMap::new(),
        }
    }
}

impl Desktop {
    /// Only explicitly registered actions can be invoked remotely.
    pub fn register(
        &mut self,
        plugin: &'static str,
        action: &'static str,
        handler: impl Fn(&Desktop, Value) -> Outcome + Send + Sync + 'static,
    ) -> Result<()> {
        ensure!(
            valid_name(plugin) && valid_name(action),
            "Invalid action name"
        );
        ensure!(
            !self.handlers.contains_key(&(plugin, action)),
            "Duplicate action"
        );
        self.handlers.insert((plugin, action), Box::new(handler));
        Ok(())
    }

    pub fn dispatch(&self, action: Action) -> Outcome {
        let handler = self
            .handlers
            .get(&(action.plugin.as_str(), action.action.as_str()))
            .ok_or(ActionError::Unavailable)?;
        handler(self, action.payload)
    }

    pub fn snapshot(&self) -> Snapshot {
        self.state.borrow().clone()
    }

    pub fn subscribe(&self) -> watch::Receiver<Snapshot> {
        self.state.subscribe()
    }

    pub fn publish(&self, plugin: &str, value: Value) -> Result<(), ActionError> {
        if !valid_name(plugin) {
            return Err(ActionError::InvalidPayload);
        }
        let mut result = Ok(());
        self.state.send_if_modified(|state| {
            if state.plugins.get(plugin) == Some(&value) {
                return false;
            }
            let mut next = state.clone();
            next.revision += 1;
            next.plugins.insert(plugin.into(), value);
            let update = Update::Snapshot { state: next };
            if !serde_json::to_vec(&update).is_ok_and(|bytes| bytes.len() <= MAX_MESSAGE) {
                result = Err(ActionError::InvalidPayload);
                return false;
            }
            if let Update::Snapshot { state: next } = update {
                *state = next;
            }
            true
        });
        result
    }

    pub async fn run(self: Arc<Self>, endpoint: Endpoint) {
        let mut retry = Retry::default();
        loop {
            if let Ok(session) = endpoint.connect(false).await {
                retry = Retry::default();
                let _ = self.serve(session).await;
            }
            retry.wait().await;
        }
    }

    async fn serve(&self, mut session: Session) -> Result<()> {
        let mut changes = self.subscribe();
        let initial = changes.borrow_and_update().clone();
        session.send(&Update::Snapshot { state: initial }).await?;
        let mut last_id = 0;
        loop {
            tokio::select! {
                changed = changes.changed() => {
                    changed?;
                    let state = changes.borrow_and_update().clone();
                    session.send(&Update::Snapshot { state }).await?;
                }
                request = session.receive::<Request>() => {
                    let Request { id, action } = request?;
                    ensure!(id > last_id, "Stale action ID");
                    last_id = id;
                    let outcome = self.dispatch(action);
                    session.send(&Update::Result { id, outcome }).await?;
                }
            }
        }
    }
}

fn valid_name(name: &str) -> bool {
    (1..=96).contains(&name.len())
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-' | b'_'))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn unchanged_or_invalid_publications_preserve_the_last_snapshot() {
        let server = Desktop::default();
        server
            .publish("window", json!({ "focused": true }))
            .unwrap();
        let rx = server.subscribe();
        server
            .publish("window", json!({ "focused": true }))
            .unwrap();
        for (plugin, value) in [("", Value::Null), ("log", json!("x".repeat(MAX_MESSAGE)))] {
            assert_eq!(
                server.publish(plugin, value),
                Err(ActionError::InvalidPayload)
            );
        }
        assert!(!rx.has_changed().unwrap());
        assert_eq!(server.snapshot().revision, 1);
        assert_eq!(server.snapshot().plugins.len(), 1);
    }

    #[test]
    fn registrations_cannot_replace_another_plugin_action() {
        let mut server = Desktop::default();
        server
            .register("window", "focus", |_, _| Ok(json!(1)))
            .unwrap();
        assert!(
            server
                .register("window", "focus", |_, _| Ok(json!(2)))
                .is_err()
        );
        assert!(
            server
                .register("window", "", |_, _| Ok(Value::Null))
                .is_err()
        );
        let action = Action {
            plugin: "window".into(),
            action: "focus".into(),
            payload: Value::Null,
        };
        assert_eq!(server.dispatch(action), Ok(json!(1)));
    }
}
