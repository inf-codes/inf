use crate::{Action, ActionError, Outcome, Snapshot};
use anyhow::{Result, ensure};
use inf_codes_protocol::{MAX_MESSAGE, Packet};
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};
use tokio::sync::watch;

type Handler = Arc<dyn Fn(&Host, Value) -> Outcome + Send + Sync>;
type ExtensionHandler = Arc<dyn Fn(&Host, Action) -> Outcome + Send + Sync>;
type Projection = fn(&mut Value, Option<&str>);

#[derive(Clone)]
pub struct Host {
    state: watch::Sender<Snapshot>,
    handlers: BTreeMap<(&'static str, &'static str), Handler>,
    queries: BTreeSet<(&'static str, &'static str)>,
    extensions: Option<ExtensionHandler>,
    projections: BTreeMap<&'static str, Projection>,
    phone: Option<String>,
    pub(crate) tunnels: BTreeMap<&'static str, crate::tunnel::Service>,
}

impl Default for Host {
    fn default() -> Self {
        Self {
            state: watch::Sender::new(Snapshot::default()),
            handlers: BTreeMap::new(),
            queries: BTreeSet::new(),
            extensions: None,
            projections: BTreeMap::new(),
            phone: None,
            tunnels: BTreeMap::new(),
        }
    }
}

impl Host {
    /// Bind identity to the authenticated link, never to an action payload.
    /// The handlers and the state channel are shared with the local host.
    pub(crate) fn for_phone(&self, id: &str) -> Arc<Self> {
        Arc::new(Self {
            phone: Some(id.to_owned()),
            ..self.clone()
        })
    }

    pub fn phone_id(&self) -> Option<&str> {
        self.phone.as_deref()
    }

    /// Only authenticated phone links can reach these services. The handler
    /// checks the owner's grant before using the stream and watches revocation.
    pub fn register_tunnel<F: Future<Output = ()> + Send + 'static>(
        &mut self,
        plugin: &'static str,
        serve: impl Fn(Arc<Host>, String, tokio::io::DuplexStream) -> F + Send + Sync + 'static,
    ) -> Result<()> {
        ensure!(
            valid_name(plugin) && !self.tunnels.contains_key(plugin),
            "Invalid tunnel"
        );
        self.tunnels.insert(
            plugin,
            Arc::new(move |host, grant, io| Box::pin(serve(host, grant, io))),
        );
        Ok(())
    }

    /// Restrict a plugin's local data before sending any snapshot to a peer.
    /// A projection may only remove data, so it cannot exceed the packet limit.
    pub fn project(&mut self, plugin: &'static str, project: Projection) -> Result<()> {
        ensure!(
            valid_name(plugin) && !self.projections.contains_key(plugin),
            "Invalid projection"
        );
        self.projections.insert(plugin, project);
        Ok(())
    }

    pub(crate) fn outgoing(&self, mut snapshot: Snapshot) -> Snapshot {
        for (plugin, project) in &self.projections {
            if let Some(value) = snapshot.plugins.get_mut(*plugin) {
                project(value, self.phone_id());
            }
        }
        snapshot
    }

    /// Only explicitly registered actions can be invoked remotely.
    pub fn register(
        &mut self,
        plugin: &'static str,
        action: &'static str,
        handler: impl Fn(&Host, Value) -> Outcome + Send + Sync + 'static,
    ) -> Result<()> {
        ensure!(
            valid_name(plugin) && valid_name(action),
            "Invalid action name"
        );
        ensure!(
            !self.handlers.contains_key(&(plugin, action)),
            "Duplicate action"
        );
        self.handlers.insert((plugin, action), Arc::new(handler));
        Ok(())
    }

    /// Opt in only read-only handlers that can safely complete out of order.
    /// Mutations retain the existing per-connection ordering.
    pub fn register_query(
        &mut self,
        plugin: &'static str,
        action: &'static str,
        handler: impl Fn(&Host, Value) -> Outcome + Send + Sync + 'static,
    ) -> Result<()> {
        self.register(plugin, action, handler)?;
        self.queries.insert((plugin, action));
        Ok(())
    }

    pub(crate) fn is_query(&self, action: &Action) -> bool {
        self.queries
            .contains(&(action.plugin.as_str(), action.action.as_str()))
    }

    pub fn extensions(
        &mut self,
        handler: impl Fn(&Host, Action) -> Outcome + Send + Sync + 'static,
    ) -> Result<()> {
        ensure!(
            self.extensions.is_none(),
            "Extension handler already registered"
        );
        self.extensions = Some(Arc::new(handler));
        Ok(())
    }

    pub fn dispatch(&self, action: Action) -> Outcome {
        if let Some(handler) = self
            .handlers
            .get(&(action.plugin.as_str(), action.action.as_str()))
        {
            return handler(self, action.payload);
        }
        self.extensions.as_ref().ok_or(ActionError::Unavailable)?(self, action)
    }

    pub(crate) async fn execute(self: Arc<Self>, action: Action) -> Outcome {
        tokio::task::spawn_blocking(move || self.dispatch(action))
            .await
            .map_err(|_| ActionError::Failed)?
    }

    pub fn snapshot(&self) -> Snapshot {
        self.state.borrow().clone()
    }

    pub fn subscribe(&self) -> watch::Receiver<Snapshot> {
        self.state.subscribe()
    }

    pub fn publish(&self, plugin: &str, value: Value) -> Result<(), ActionError> {
        self.publish_after(plugin, value, || Ok(()))
    }

    /// Validate the complete snapshot before committing plugin storage.
    pub fn publish_after(
        &self,
        plugin: &str,
        value: Value,
        commit: impl FnOnce() -> Result<(), ActionError>,
    ) -> Result<(), ActionError> {
        self.publish_batch_after([(plugin, value)], commit)
    }

    /// One revision and one storage commit for related plugin views. A reader
    /// must never observe the removal of a chat with an orphaned live turn.
    pub fn publish_batch_after<const N: usize>(
        &self,
        changes: [(&str, Value); N],
        commit: impl FnOnce() -> Result<(), ActionError>,
    ) -> Result<(), ActionError> {
        if N == 0
            || changes.iter().enumerate().any(|(i, (name, _))| {
                !valid_name(name) || changes[..i].iter().any(|(other, _)| other == name)
            })
        {
            return Err(ActionError::InvalidPayload);
        }
        let mut result = Ok(());
        self.state.send_if_modified(|state| {
            if changes
                .iter()
                .all(|(plugin, value)| state.plugins.get(*plugin) == Some(value))
            {
                return false;
            }
            let mut next = state.clone();
            next.revision += 1;
            for (plugin, value) in changes {
                next.plugins.insert(plugin.into(), value);
            }
            let update = Packet::Snapshot { state: next };
            if !serde_json::to_vec(&update).is_ok_and(|bytes| bytes.len() <= MAX_MESSAGE) {
                result = Err(ActionError::InvalidPayload);
                return false;
            }
            if let Err(error) = commit() {
                result = Err(error);
                return false;
            }
            if let Packet::Snapshot { state: next } = update {
                *state = next;
            }
            true
        });
        result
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
    fn related_plugin_views_validate_and_commit_as_one_revision() {
        let host = Host::default();
        let views = [("one", json!([1])), ("two", json!([2]))];
        let initial = host.snapshot();
        assert_eq!(
            host.publish_batch_after(views.clone(), || Err(ActionError::Failed)),
            Err(ActionError::Failed)
        );
        for invalid in [
            [("one", json!(1)), ("one", json!(2))],
            [("one", json!(1)), ("", json!(2))],
            [("one", json!(1)), ("two", json!("x".repeat(MAX_MESSAGE)))],
        ] {
            assert_eq!(
                host.publish_batch_after(invalid, || panic!("invalid snapshot committed")),
                Err(ActionError::InvalidPayload)
            );
        }
        assert_eq!(host.snapshot(), initial);
        host.publish_batch_after(views.clone(), || Ok(())).unwrap();
        let committed = host.snapshot();
        assert_eq!(committed.revision, initial.revision + 1);
        assert_eq!(committed.plugins["one"], json!([1]));
        assert_eq!(committed.plugins["two"], json!([2]));
        host.publish_batch_after(views, || panic!("duplicate commit"))
            .unwrap();
        assert_eq!(host.snapshot(), committed);
    }

    #[test]
    fn unchanged_or_invalid_publications_preserve_the_last_snapshot() {
        let server = Host::default();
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
        let mut server = Host::default();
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
