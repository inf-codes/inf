use crate::{ActionError, Device, Endpoint, Host, Kind, View, link::Link, network::Presence};
use std::{sync::Arc, time::Duration};
use tokio::{sync::watch, time::Instant};

struct Offer {
    deadline: Instant,
    save: Box<dyn FnOnce() -> bool + Send + Sync>,
}

struct Grant {
    endpoint: Arc<Endpoint>,
    offer: Option<Offer>,
}

/// One optional outbound phone link for a desktop without a group file.
/// Only local device handlers hold the ability to issue or revoke it.
#[derive(Clone)]
pub struct LocalPhone {
    id: &'static str,
    view: watch::Sender<View>,
    grant: watch::Sender<Option<Grant>>,
}

impl LocalPhone {
    pub(crate) fn new(
        id: &'static str,
        view: watch::Sender<View>,
        saved: Option<Endpoint>,
    ) -> Self {
        let grant = saved.map(|endpoint| Grant {
            endpoint: Arc::new(endpoint),
            offer: None,
        });
        view.send_modify(|view| {
            view.phone_slot = Some(id.to_owned());
            if grant.is_some() {
                view.devices.insert(
                    id.to_owned(),
                    Device {
                        kind: Kind::Phone,
                        connected_at: None,
                    },
                );
            }
        });
        Self {
            id,
            view,
            grant: watch::Sender::new(grant),
        }
    }

    pub fn invite(
        &self,
        endpoint: Endpoint,
        save: impl FnOnce() -> bool + Send + Sync + 'static,
    ) -> Result<(), ActionError> {
        let changed = self.grant.send_if_modified(|grant| {
            if grant.is_some() {
                return false;
            }
            *grant = Some(Grant {
                endpoint: Arc::new(endpoint),
                offer: Some(Offer {
                    deadline: Instant::now() + Duration::from_secs(60),
                    save: Box::new(save),
                }),
            });
            true
        });
        changed.then_some(()).ok_or(ActionError::Busy)
    }

    /// Closing a QR must never disconnect a phone that just claimed it.
    pub fn cancel(&self) {
        self.grant.send_if_modified(|grant| {
            if grant.as_ref().is_some_and(|g| g.offer.is_some()) {
                *grant = None;
                return true;
            }
            false
        });
    }

    pub fn revoke(&self, forget: impl FnOnce() -> bool) -> Result<(), ActionError> {
        let changed = self.grant.send_if_modified(|grant| {
            if !grant.as_ref().is_some_and(|g| g.offer.is_none()) || !forget() {
                return false;
            }
            *grant = None;
            self.view.send_modify(|view| {
                view.devices.remove(self.id);
            });
            true
        });
        changed.then_some(()).ok_or(ActionError::Failed)
    }

    fn admit(&self, endpoint: &Arc<Endpoint>) -> Option<Presence<'_>> {
        let mut allowed = false;
        // Serialize the first authenticated handshake with cancellation and
        // revocation. A failed write must never expose the host's snapshot.
        self.grant.send_if_modified(|current| {
            let Some(grant) = current
                .as_mut()
                .filter(|g| Arc::ptr_eq(&g.endpoint, endpoint))
            else {
                return false;
            };
            if let Some(offer) = grant.offer.take() {
                if Instant::now() >= offer.deadline || !(offer.save)() {
                    *current = None;
                    return true;
                }
                self.view.send_modify(|view| {
                    view.devices.insert(
                        self.id.to_owned(),
                        Device {
                            kind: Kind::Phone,
                            connected_at: None,
                        },
                    );
                });
            }
            allowed = true;
            // Same link: notifying the driver would cancel the new session.
            false
        });
        allowed.then(|| Presence::connected(&self.view, self.id))
    }

    pub(crate) async fn run(&self, local: &str, host: &Arc<Host>) {
        let mut updates = self.grant.subscribe();
        loop {
            let selected = updates.borrow_and_update().as_ref().map(|g| {
                (
                    g.endpoint.clone(),
                    g.offer.as_ref().map(|offer| offer.deadline),
                )
            });
            if let Some((endpoint, deadline)) = selected {
                let link = Link {
                    endpoint: (*endpoint).clone(),
                    initiator: local < self.id,
                    host: Some(host.clone()),
                    remote: None,
                };
                tokio::select! {
                    biased;
                    _ = updates.changed() => continue,
                    _ = link.run_guarded(deadline, || self.admit(&endpoint)) => {
                        self.grant.send_if_modified(|current| {
                            if current.as_ref().is_some_and(|g| Arc::ptr_eq(&g.endpoint, &endpoint)) {
                                *current = None;
                                return true;
                            }
                            false
                        });
                    }
                }
            } else if updates.changed().await.is_err() {
                return;
            }
        }
    }
}
