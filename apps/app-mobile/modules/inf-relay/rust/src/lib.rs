//! Only the native shell receives pairing links or preview credentials.
//! The workspace WebView gets the same public views and actions as Tauri.
#[path = "../../../../../../plugins/browser/phone.rs"]
mod browser;
mod ffi;
#[path = "../../../../../../plugins/browser/http.rs"]
mod http;

use inf_codes_sync::{Action, ActionError, Network, Outcome, View};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::{Arc, LazyLock, Mutex};
use tokio::{
    runtime::{Builder, Runtime},
    sync::{Mutex as AsyncMutex, watch},
    task::JoinHandle,
};
use url::Url;

static RUNTIME: LazyLock<Runtime> = LazyLock::new(|| {
    Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .expect("mobile network runtime")
});

static PHONE: Mutex<Phone> = Mutex::new(Phone::new());

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
enum Control {
    Preview { link: String },
    Open { link: String },
    Close { session: u32 },
    CancelOpen { session: u32, attempt: u64 },
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
enum Request {
    OpenLocalSite {
        attempt: u64,
        session: u32,
        target: String,
        url: String,
        offer: http::Offer,
    },
    OpenBrowser {
        attempt: u64,
        session: u32,
        target: String,
        grant: String,
    },
    CloseBrowser {
        session: u32,
        key: String,
    },
    Next {
        session: u32,
    },
    Dispatch {
        session: u32,
        target: String,
        action: Action,
    },
}

enum Site {
    Address { url: String, offer: http::Offer },
    Shared(String),
}

// Closing the shell cancels pending reads, even with no incoming network
// traffic. An old request can never be redirected to a newly paired computer.
struct Connection {
    network: Arc<Network>,
    views: AsyncMutex<watch::Receiver<View>>,
    browser: AsyncMutex<Option<(u64, browser::Preview)>>,
    stopped: watch::Receiver<()>,
    cancelled: watch::Sender<u64>,
}

struct Session {
    client: Arc<Connection>,
    driver: JoinHandle<()>,
    _lifetime: watch::Sender<()>,
}

impl Drop for Session {
    fn drop(&mut self) {
        self.driver.abort();
    }
}

struct Phone {
    generation: u32,
    active: Option<Session>,
}

fn peer(link: &str) -> Result<Network, ActionError> {
    if link.len() > 16384 || !link.starts_with("inf.codes://pair#") {
        return Err(ActionError::InvalidPayload);
    }
    Url::parse(link)
        .ok()
        .and_then(|url| Network::mobile(&url).ok())
        .ok_or(ActionError::InvalidPayload)
}

impl Phone {
    const fn new() -> Self {
        Self {
            generation: 0,
            active: None,
        }
    }

    fn control(&mut self, operation: Control) -> Outcome {
        match operation {
            Control::Preview { link } => {
                let view = peer(&link)?.subscribe();
                let ids: Vec<_> = view.borrow().nodes.keys().cloned().collect();
                Ok(json!(ids))
            }
            Control::Open { link } => {
                if self.active.is_some() {
                    return Err(ActionError::Busy);
                }
                let network = Arc::new(peer(&link)?);
                let mut views = network.subscribe();
                views.mark_changed();
                let (lifetime, stopped) = watch::channel(());
                self.generation = self.generation.checked_add(1).ok_or(ActionError::Failed)?;
                self.active = Some(Session {
                    driver: RUNTIME.spawn(network.clone().run()),
                    client: Arc::new(Connection {
                        network,
                        views: AsyncMutex::new(views),
                        browser: AsyncMutex::new(None),
                        cancelled: watch::Sender::new(0),
                        stopped,
                    }),
                    _lifetime: lifetime,
                });
                Ok(json!(self.generation))
            }
            Control::CancelOpen { session, attempt } => {
                // A synchronous cancellation can beat the queued native call.
                let client = self.client(session)?;
                client.cancelled.send_if_modified(|last| {
                    let newer = attempt > *last;
                    *last = (*last).max(attempt);
                    newer
                });
                // It can also arrive after launch but before the shell gets
                // the key. Retire only that listener, even if a reply is lost.
                RUNTIME.spawn(async move {
                    let mut current = client.browser.lock().await;
                    if current.as_ref().is_some_and(|(id, _)| *id == attempt) {
                        *current = None;
                    }
                });
                Ok(Value::Null)
            }
            Control::Close { session } => {
                if self.generation == session {
                    self.active = None;
                }
                Ok(Value::Null)
            }
        }
    }

    fn client(&self, generation: u32) -> Result<Arc<Connection>, ActionError> {
        self.active
            .as_ref()
            .filter(|_| self.generation == generation)
            .map(|session| session.client.clone())
            .ok_or(ActionError::Offline)
    }
}

impl Connection {
    async fn open_browser(&self, target: &str, attempt: u64, site: Site) -> Outcome {
        let mut stopped = self.stopped.clone();
        let mut cancelled = self.cancelled.subscribe();
        tokio::select! {
            biased;
            _ = stopped.changed() => Err(ActionError::Offline),
            _ = cancelled.wait_for(|last| *last >= attempt) => Err(ActionError::Offline),
            result = async {
                let mut current = self.browser.lock().await;
                let (preview, grant) = match site {
                    Site::Address { url, offer } => browser::open_direct(&self.network, target, &url, offer).await?,
                    Site::Shared(grant) => (browser::open(&self.network, target, &grant).await?, grant),
                };
                let reply = json!({"uri":preview.uri,"key":preview.key,"url":preview.url,"grant":grant});
                *current = Some((attempt, preview));
                Ok(reply)
            } => result,
        }
    }

    async fn close_browser(&self, key: &str) -> Outcome {
        let mut current = self.browser.lock().await;
        if current.as_ref().is_some_and(|(_, p)| p.key == key) {
            *current = None;
        }
        Ok(Value::Null)
    }

    // At most one outstanding wait. Tokio watch coalesces intermediate snapshots
    // if the renderer is slower than the network. There is no timer or polling.
    async fn read(&self) -> Outcome {
        let mut stopped = self.stopped.clone();
        let mut views = self.views.try_lock().map_err(|_| ActionError::Busy)?;
        tokio::select! {
            biased;
            _ = stopped.changed() => Err(ActionError::Offline),
            result = views.changed() => {
                result.map_err(|_| ActionError::Offline)?;
                serde_json::to_value(&*views.borrow_and_update()).map_err(|_| ActionError::Failed)
            }
        }
    }

    async fn dispatch(&self, target: &str, action: Action) -> Outcome {
        if action.plugin == "browser" {
            return Err(ActionError::Forbidden);
        }
        let mut stopped = self.stopped.clone();
        tokio::select! {
            biased;
            _ = stopped.changed() => Err(ActionError::OutcomeUnknown),
            result = inf_codes_bridge::dispatch(&self.network, target, action) => result
        }
    }
}

fn control(input: &str) -> Outcome {
    if input.len() > 17_000 {
        return Err(ActionError::InvalidPayload);
    }
    let op = serde_json::from_str(input).map_err(|_| ActionError::InvalidPayload)?;
    PHONE.lock().map_err(|_| ActionError::Failed)?.control(op)
}

fn exchange(input: &str) -> Outcome {
    let client = |id| PHONE.lock().map_err(|_| ActionError::Failed)?.client(id);
    if input.len() > 1_100_000 {
        return Err(ActionError::InvalidPayload);
    }
    match serde_json::from_str(input).map_err(|_| ActionError::InvalidPayload)? {
        Request::OpenLocalSite {
            session,
            attempt,
            target,
            url,
            offer,
        } => RUNTIME.block_on(client(session)?.open_browser(
            &target,
            attempt,
            Site::Address { url, offer },
        )),
        Request::OpenBrowser {
            session,
            attempt,
            target,
            grant,
        } => RUNTIME.block_on(client(session)?.open_browser(&target, attempt, Site::Shared(grant))),
        Request::CloseBrowser { session, key } => {
            RUNTIME.block_on(client(session)?.close_browser(&key))
        }
        Request::Next { session } => RUNTIME.block_on(client(session)?.read()),
        Request::Dispatch {
            session,
            target,
            action,
        } => RUNTIME.block_on(client(session)?.dispatch(&target, action)),
    }
}

#[cfg(test)]
mod tests;
