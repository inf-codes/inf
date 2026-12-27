use crate::{
    ActionError, Device, Endpoint, Host, Kind, View,
    link::Link,
    network::{Presence, valid_id},
};
use futures_util::{StreamExt, stream::FuturesUnordered};
use std::{
    collections::{BTreeMap, HashSet},
    sync::Arc,
    time::Duration,
};
use tokio::{sync::watch, time::Instant};

struct Offer {
    deadline: Instant,
    save: Box<dyn FnOnce() -> bool + Send + Sync>,
}

struct Grant {
    endpoint: Arc<Endpoint>,
    offer: Option<Offer>,
}

fn managed_phone() -> Device {
    Device {
        kind: Kind::Phone,
        connected_at: None,
        managed: true,
    }
}

/// Each authenticated phone keeps its own link. Only the local owner can
/// create, cancel or revoke grants. A pending invitation has no presence.
#[derive(Clone)]
pub struct LocalPhones {
    view: watch::Sender<View>,
    grants: watch::Sender<BTreeMap<String, Grant>>,
}

impl LocalPhones {
    pub(crate) fn new(view: watch::Sender<View>, saved: BTreeMap<String, Endpoint>) -> Self {
        view.send_modify(|view| {
            view.can_pair_phone = true;
            for id in saved.keys() {
                view.devices.insert(id.clone(), managed_phone());
            }
        });
        let grants = saved
            .into_iter()
            .map(|(id, endpoint)| {
                (
                    id,
                    Grant {
                        endpoint: Arc::new(endpoint),
                        offer: None,
                    },
                )
            })
            .collect();
        Self {
            view,
            grants: watch::Sender::new(grants),
        }
    }

    pub fn invite(
        &self,
        id: &str,
        endpoint: Endpoint,
        save: impl FnOnce() -> bool + Send + Sync + 'static,
    ) -> Result<(), ActionError> {
        if !valid_id(id) {
            return Err(ActionError::InvalidPayload);
        }
        let changed = self.grants.send_if_modified(|grants| {
            let view = self.view.borrow();
            if view.local.as_deref() == Some(id)
                || view.devices.contains_key(id)
                || grants.values().any(|grant| grant.offer.is_some())
            {
                return false;
            }
            grants.insert(
                id.to_owned(),
                Grant {
                    endpoint: Arc::new(endpoint),
                    offer: Some(Offer {
                        deadline: Instant::now() + Duration::from_secs(60),
                        save: Box::new(save),
                    }),
                },
            );
            true
        });
        changed.then_some(()).ok_or(ActionError::Busy)
    }

    /// A delayed dialog cleanup must not close a newer QR or a live session.
    pub fn cancel(&self, id: &str) {
        self.grants.send_if_modified(|grants| {
            if grants.get(id).is_some_and(|grant| grant.offer.is_some()) {
                grants.remove(id);
                return true;
            }
            false
        });
    }

    pub fn revoke(&self, id: &str, forget: impl FnOnce() -> bool) -> Result<(), ActionError> {
        let mut result = Err(ActionError::InvalidPayload);
        self.grants.send_if_modified(|grants| {
            if !grants.get(id).is_some_and(|grant| grant.offer.is_none()) {
                return false;
            }
            if !forget() {
                result = Err(ActionError::Failed);
                return false;
            }
            grants.remove(id);
            self.view.send_modify(|view| {
                view.devices.remove(id);
            });
            result = Ok(());
            true
        });
        result
    }

    fn admit<'a>(&'a self, id: &'a str, endpoint: &Arc<Endpoint>) -> Option<Presence<'a>> {
        let mut allowed = false;
        // Serialize the first authenticated handshake with cancellation and
        // revocation. A failed write must never expose the host's snapshot.
        self.grants.send_if_modified(|grants| {
            let Some(grant) = grants
                .get_mut(id)
                .filter(|g| Arc::ptr_eq(&g.endpoint, endpoint))
            else {
                return false;
            };
            if let Some(offer) = grant.offer.take() {
                if Instant::now() >= offer.deadline || !(offer.save)() {
                    grants.remove(id);
                    return true;
                }
                self.view.send_modify(|view| {
                    view.devices.insert(id.to_owned(), managed_phone());
                });
            }
            allowed = true;
            false
        });
        allowed.then(|| Presence::connected(&self.view, id))
    }

    async fn drive(
        &self,
        id: String,
        endpoint: Arc<Endpoint>,
        deadline: Option<Instant>,
        local: &str,
        host: &Arc<Host>,
    ) -> String {
        let link = Link {
            endpoint: (*endpoint).clone(),
            initiator: local < id.as_str(),
            host: Some(host.for_phone(&id)),
            remote: None,
        };
        let mut updates = self.grants.subscribe();
        tokio::select! {
            biased;
            _ = updates.wait_for(|grants| {
                !grants.get(&id).is_some_and(|g| Arc::ptr_eq(&g.endpoint, &endpoint))
            }) => {}
            _ = link.run_guarded(deadline, || self.admit(&id, &endpoint)) => self.cancel(&id),
        }
        id
    }

    pub(crate) async fn run(&self, local: &str, host: &Arc<Host>) {
        // Keep all drivers inside Network::run so closing the server drops
        // every socket. Changes to one grant never restart unrelated links.
        let mut updates = self.grants.subscribe();
        let mut running = HashSet::new();
        let mut links = FuturesUnordered::new();
        loop {
            for (id, grant) in updates.borrow_and_update().iter() {
                if running.insert(id.clone()) {
                    let deadline = grant.offer.as_ref().map(|offer| offer.deadline);
                    links.push(self.drive(
                        id.clone(),
                        grant.endpoint.clone(),
                        deadline,
                        local,
                        host,
                    ));
                }
            }
            tokio::select! {
                _ = updates.changed() => {}
                Some(id) = links.next(), if !links.is_empty() => { running.remove(&id); }
            }
        }
    }
}
