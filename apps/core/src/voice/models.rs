use super::{
    catalog::{MODELS, Model},
    download,
    local::Loaded,
};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
};

struct Transfer {
    id: &'static str,
    received: Arc<AtomicU64>,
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

impl Models {
    pub fn new(profile: &Path) -> Self {
        Self {
            dir: profile.join("speech-models"),
            state: Mutex::default(),
            loaded: Mutex::default(),
        }
    }

    fn path(&self, model: &Model) -> PathBuf {
        self.dir.join(model.name_on_disk())
    }

    fn status(&self, model: &Model, state: &State) -> &'static str {
        if state.active.as_ref().is_some_and(|job| job.id == model.id) {
            return "downloading";
        }
        if self.dir.is_symlink() {
            return "invalid";
        }
        match model.modified(&self.path(model)) {
            Ok(_) if !state.corrupt.contains(model.id) => "ready",
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                if state.failed.contains(model.id) {
                    "failed"
                } else {
                    "available"
                }
            }
            _ => "invalid",
        }
    }

    pub fn installed(&self, model: &Model) -> Result<PathBuf, &'static str> {
        let state = self.state.lock().expect("voice models");
        match self.status(model, &state) {
            "ready" => Ok(self.path(model)),
            "invalid" => Err("model_invalid"),
            _ => Err("model_missing"),
        }
    }

    pub fn invalidate(&self, model: &Model) {
        self.state
            .lock()
            .expect("voice models")
            .corrupt
            .insert(model.id);
    }

    pub fn list(&self) -> Value {
        let state = self.state.lock().expect("voice models");
        let models: Vec<_> = MODELS
            .iter()
            .map(|model| {
                let received = state
                    .active
                    .as_ref()
                    .filter(|a| a.id == model.id)
                    .map_or(0, |a| a.received.load(Ordering::Relaxed));
                json!({
                    "id":model.id, "name":model.name, "licence":model.licence,
                    "bytes":model.bytes(), "received":received, "status":self.status(model, &state),
                    "languages":model.languages, "preview":model.preview()
                })
            })
            .collect();
        json!({ "models": models })
    }

    pub fn start(self: &Arc<Self>, model: &'static Model) -> Value {
        let mut state = self.state.lock().expect("voice models");
        match self.status(model, &state) {
            "ready" | "downloading" => return json!({"ok":true}),
            "invalid" => return json!({"error":"model_invalid"}),
            _ if state.active.is_some() => return json!({"error":"busy"}),
            _ => {}
        }
        let path = self.path(model);
        let Ok(lease) = download::lease(&path) else {
            return json!({"error":"failed"});
        };
        let received = Arc::new(AtomicU64::default());
        let progress = received.clone();
        let models = self.clone();
        let worker = std::thread::Builder::new()
            .name("voice-download".into())
            .spawn(move || {
                let downloaded = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .is_ok_and(|runtime| {
                        runtime
                            .block_on(download::run(model, &path, &progress))
                            .is_ok()
                    });
                let mut state = models.state.lock().expect("voice models");
                drop(lease);
                state.active = None;
                if !downloaded {
                    state.failed.insert(model.id);
                }
            });
        if worker.is_err() {
            return json!({"error":"failed"});
        }
        state.failed.remove(model.id);
        state.corrupt.remove(model.id);
        state.active = Some(Transfer {
            id: model.id,
            received,
        });
        json!({"ok":true})
    }
}
