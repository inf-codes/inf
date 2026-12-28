use super::{
    catalog::{self, MODELS, Model, Weights},
    download,
    local::Loaded,
    tinyasr,
};
use anyhow::Result;
use inf_codes_sync::{ActionError, Host, Outcome};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
};
use tokio::sync::oneshot;

struct Transfer {
    id: &'static str,
    received: Arc<AtomicU64>,
    cancel: Option<oneshot::Sender<()>>,
}

#[derive(Default)]
struct State {
    active: Option<Transfer>,
    failed: HashSet<&'static str>,
    corrupt: HashSet<&'static str>,
}

pub struct Models {
    dir: PathBuf,
    state: Mutex<State>,
    pub loaded: Mutex<Option<Loaded>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Selection {
    model: String,
}

fn selection(payload: Value) -> Result<&'static Model, ActionError> {
    let Selection { model } =
        serde_json::from_value(payload).map_err(|_| ActionError::InvalidPayload)?;
    catalog::find(&model)
}

impl Models {
    pub fn path(&self, model: &Model) -> PathBuf {
        match model.weights {
            Weights::Gguf(_) => self.dir.join(format!("{}.gguf", model.id)),
            Weights::TinyAsr { .. } => self.dir.join(model.id),
        }
    }

    fn status(&self, model: &Model, state: &State) -> &'static str {
        if let Some(active) = &state.active
            && active.id == model.id
        {
            return if active.cancel.is_some() {
                "downloading"
            } else {
                "cancelling"
            };
        }
        let path = self.path(model);
        if let Ok(meta) = path.symlink_metadata() {
            let complete = match model.weights {
                Weights::Gguf(file) => meta.is_file() && meta.len() == file.bytes,
                Weights::TinyAsr { .. } => {
                    meta.is_dir()
                        && model.files().is_some_and(|files| {
                            files.iter().all(|file| {
                                path.join(file.filename)
                                    .symlink_metadata()
                                    .is_ok_and(|m| m.is_file() && m.len() == file.bytes)
                            })
                        })
                        && tinyasr::available()
                }
            };
            if complete && !self.dir.is_symlink() && !state.corrupt.contains(model.id) {
                return "ready";
            }
            return "invalid";
        }
        if state.failed.contains(model.id) {
            "failed"
        } else {
            "available"
        }
    }

    // Only transitions go into the shared snapshot. The settings page requests
    // byte counts separately, so a transfer never republishes all chats per chunk.
    fn publish(&self, host: &Host, state: &State) {
        let installed: Vec<_> = MODELS
            .iter()
            .filter(|m| self.status(m, state) == "ready")
            .map(|m| m.id)
            .collect();
        let _ = host.publish(
            "voice",
            json!({
                "installed": installed,
                "downloading": state.active.as_ref().map(|active| active.id),
            }),
        );
    }

    pub fn refresh(&self, host: &Host) {
        self.publish(host, &self.state.lock().expect("voice models"));
    }

    pub fn invalidate(&self, host: &Host, model: &Model) {
        let mut state = self.state.lock().expect("voice models");
        state.corrupt.insert(model.id);
        self.publish(host, &state);
    }

    fn list(&self, host: &Host) -> Value {
        let state = self.state.lock().expect("voice models");
        // Another server sharing the home directory may have changed the files.
        // Host::publish suppresses identical snapshots.
        self.publish(host, &state);
        let tinyasr = tinyasr::available();
        let models: Vec<_> = MODELS
            .iter()
            .filter(|model| tinyasr || model.files().is_none())
            .map(|model| {
                let received = state
                    .active
                    .as_ref()
                    .filter(|a| a.id == model.id)
                    .map_or(0, |a| a.received.load(Ordering::Relaxed));
                json!({
                    "id": model.id,
                    "name": model.name,
                    "licence": model.licence,
                    "bytes": model.download_bytes(),
                    "received": received,
                    "status": self.status(model, &state),
                })
            })
            .collect();
        json!({ "models": models })
    }

    fn start(self: &Arc<Self>, host: &Host, model: &'static Model) -> Outcome {
        if model.files().is_some() && !tinyasr::available() {
            return Err(ActionError::Unavailable);
        }
        let mut state = self.state.lock().expect("voice models");
        match self.status(model, &state) {
            "ready" | "downloading" => return Ok(Value::Null),
            "invalid" => return Err(ActionError::Failed),
            _ => {}
        }
        if state.active.is_some() {
            return Err(ActionError::Busy);
        }
        let path = self.path(model);
        let lease = download::lease(&path).map_err(|_| ActionError::Failed)?;
        let (sender, cancel) = oneshot::channel();
        let received = Arc::new(AtomicU64::new(0));
        let models = self.clone();
        let target = host.clone();
        let progress = received.clone();
        std::thread::Builder::new()
            .name("voice-download".into())
            .spawn(move || {
                let result = download::run(model, &path, &progress, cancel);
                let mut state = models.state.lock().expect("voice models");
                drop(lease);
                state.active = None;
                if result.is_err() {
                    state.failed.insert(model.id);
                }
                models.publish(&target, &state);
            })
            .map_err(|_| ActionError::Failed)?;
        state.failed.remove(model.id);
        state.corrupt.remove(model.id);
        state.active = Some(Transfer {
            id: model.id,
            received,
            cancel: Some(sender),
        });
        self.publish(host, &state);
        Ok(Value::Null)
    }

    fn cancel(&self, model: &Model) -> Outcome {
        let mut state = self.state.lock().expect("voice models");
        if let Some(active) = &mut state.active
            && active.id == model.id
            && let Some(sender) = active.cancel.take()
        {
            let _ = sender.send(());
        }
        Ok(Value::Null)
    }

    fn remove(&self, host: &Host, model: &Model) -> Outcome {
        let mut cache = self.loaded.try_lock().map_err(|_| ActionError::Busy)?;
        let mut state = self.state.lock().expect("voice models");
        if state
            .active
            .as_ref()
            .is_some_and(|active| active.id == model.id)
        {
            return Err(ActionError::Busy);
        }
        let path = self.path(model);
        if path.try_exists().map_err(|_| ActionError::Failed)? {
            let _lease = download::lease(&path).map_err(|_| ActionError::Busy)?;
            if cache.as_ref().is_some_and(|entry| entry.matches(model.id)) {
                *cache = None;
            }
            download::move_to_trash(&path, model).map_err(|_| ActionError::Failed)?;
        }
        state.failed.remove(model.id);
        state.corrupt.remove(model.id);
        self.publish(host, &state);
        Ok(Value::Null)
    }
}

pub fn register(host: &mut Host, home: &Path) -> Result<Arc<Models>> {
    let models = Arc::new(Models {
        dir: home.join("speech-models"),
        state: Mutex::default(),
        loaded: Mutex::default(),
    });
    models.refresh(host);
    let reader = models.clone();
    host.register_query("voice", "models", move |host, payload| {
        if !payload.is_null() {
            return Err(ActionError::InvalidPayload);
        }
        Ok(reader.list(host))
    })?;
    let installer = models.clone();
    host.register("voice", "installModel", move |host, payload| {
        installer.start(host, selection(payload)?)
    })?;
    let canceller = models.clone();
    host.register("voice", "cancelDownload", move |_, payload| {
        canceller.cancel(selection(payload)?)
    })?;
    let remover = models.clone();
    host.register("voice", "removeModel", move |host, payload| {
        remover.remove(host, selection(payload)?)
    })?;
    Ok(models)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transfer_is_single_flight_and_progress_stays_out_of_the_snapshot() {
        let mut host = Host::default();
        let models = register(&mut host, Path::new("isolated")).unwrap();
        let (sender, mut cancelled) = oneshot::channel();
        let model = &MODELS[0];
        let progress = Arc::new(AtomicU64::new(10));
        models.state.lock().unwrap().active = Some(Transfer {
            id: model.id,
            received: progress.clone(),
            cancel: Some(sender),
        });
        models.refresh(&host);
        let before = host.snapshot();
        assert_eq!(
            before.plugins["voice"],
            json!({ "installed": [], "downloading": model.id })
        );
        assert_eq!(models.start(&host, model), Ok(Value::Null));
        let other = catalog::find("whisper-tiny").unwrap();
        assert_eq!(models.start(&host, other), Err(ActionError::Busy));
        assert_eq!(models.remove(&host, model), Err(ActionError::Busy));
        progress.store(99, Ordering::Relaxed);
        assert_eq!(models.list(&host)["models"][0]["received"], 99);
        models.cancel(other).unwrap();
        assert_eq!(models.list(&host)["models"][0]["status"], "downloading");
        models.cancel(model).unwrap();
        models.cancel(model).unwrap();
        assert_eq!(cancelled.try_recv(), Ok(()));
        assert_eq!(models.list(&host)["models"][0]["status"], "cancelling");
        assert_eq!(models.start(&host, model), Err(ActionError::Busy));
        assert_eq!(host.snapshot(), before);
    }
}
