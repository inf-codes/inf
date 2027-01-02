//! Optional, ephemeral preview on the same host as the final local pass.
//! The live decoder borrows its model on one thread. Never persist fragments,
//! include them in events, or treat a provisional hypothesis as a final result.
use super::{
    audio::RATE,
    catalog::{self, Mode, Stream},
    download,
    local::{self, Engine, Transcript},
    models::Models,
};
use crate::{Error, Result};
use base64::prelude::{BASE64_STANDARD, Engine as _};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    sync::{Arc, Mutex, mpsc},
    time::{Duration, Instant},
};
use transcribe_cpp::{
    CancelToken, ParakeetBufferedStreamOptions, ParakeetStreamOptions, StreamExtension,
    StreamOptions,
};

const IDLE: Duration = Duration::from_secs(8);
const DEADLINE: Duration = Duration::from_secs(125);
const MAX_FRAME: usize = RATE * 4;

#[derive(Deserialize)]
#[serde(tag = "preview", rename_all = "lowercase", deny_unknown_fields)]
enum Request {
    Open {
        session: String,
        model: String,
        language: Option<String>,
    },
    Feed {
        session: String,
        sequence: u32,
        pcm: String,
    },
    Close {
        session: String,
    },
}

struct Packet {
    samples: Vec<f32>,
    reply: mpsc::Sender<Transcript>,
}

struct Active {
    id: String,
    owner: Option<String>,
    tx: mpsc::SyncSender<Packet>,
    done: mpsc::Receiver<()>,
    cancel: CancelToken,
    next: u32,
    samples: usize,
}

impl Active {
    fn matches(&self, id: &str, owner: Option<&str>) -> bool {
        self.id == id && self.owner.as_deref() == owner
    }

    fn close(self) {
        self.cancel.cancel();
        drop(self.tx);
        // A first GPU session can spend several seconds compiling kernels.
        // Leave 25s for the final pass within the 30s transport deadline.
        let _ = self.done.recv_timeout(Duration::from_secs(4));
    }
}

#[derive(Default)]
pub struct Previews(Mutex<Option<Active>>);

impl Drop for Previews {
    fn drop(&mut self) {
        // A host can exit with its microphone panel still open. Release
        // native decoder resources before the GPU backend shuts down.
        if let Ok(active) = self.0.get_mut()
            && let Some(worker) = active.take()
        {
            worker.close();
        }
    }
}

pub fn valid_id(session: &str) -> bool {
    session.len() == 32 && session.bytes().all(|b| b.is_ascii_hexdigit())
}

impl Previews {
    pub fn call(&self, models: &Arc<Models>, params: Value, owner: Option<&str>) -> Result<Value> {
        match serde_json::from_value(params)? {
            Request::Open {
                session,
                model,
                language,
            } => self.open(models, owner, session, &model, language),
            Request::Feed {
                session,
                sequence,
                pcm,
            } => self.feed(owner, &session, sequence, &pcm),
            Request::Close { session } => {
                self.close(owner, &session);
                Ok(json!({"ok":true}))
            }
        }
    }

    pub fn close(&self, owner: Option<&str>, session: &str) {
        let mut active = self.0.lock().expect("voice preview");
        if active.as_ref().is_some_and(|w| w.matches(session, owner)) {
            // Serialize lease handoff with another open/final. The worker
            // never locks the preview registry.
            active.take().unwrap().close();
        }
    }

    fn open(
        &self,
        models: &Arc<Models>,
        owner: Option<&str>,
        session: String,
        model: &str,
        language: Option<String>,
    ) -> Result<Value> {
        if !valid_id(&session) {
            return Err(Error::invalid("Invalid preview session"));
        }
        let model = catalog::find(model)?;
        let stream = model
            .stream
            .ok_or_else(|| Error::invalid("Preview unavailable"))?;
        if language
            .as_ref()
            .is_some_and(|lang| !model.accepts_language(lang))
        {
            return Err(Error::invalid("Unsupported speech model language"));
        }
        let path = match models.installed(model) {
            Ok(path) => path,
            Err(code) => return Ok(json!({"error":code})),
        };
        let mut active = self.0.lock().expect("voice preview");
        if active
            .as_ref()
            .is_some_and(|a| matches!(a.done.try_recv(), Err(mpsc::TryRecvError::Empty)))
        {
            return Ok(json!({"error":"busy"}));
        }
        let Ok(lease) = download::lease(&path) else {
            return Ok(json!({"error":"busy"}));
        };
        let (tx, rx) = mpsc::sync_channel(1);
        let (finished, done) = mpsc::channel();
        let cancel = CancelToken::new();
        let token = cancel.clone();
        let service = models.clone();
        std::thread::Builder::new()
            .name("voice-preview".into())
            .spawn(move || {
                if let Ok(mut cache) = service.loaded.try_lock() {
                    match local::load(&mut cache, model, &path, &token) {
                        Ok(engine) if !token.is_cancelled() => {
                            let _ = listen(engine, stream, language.as_deref(), &token, rx);
                        }
                        Err("model_invalid") => service.invalidate(model),
                        _ => {}
                    }
                }
                drop(service);
                drop(lease);
                let _ = finished.send(());
            })?;

        *active = Some(Active {
            id: session,
            owner: owner.map(str::to_owned),
            tx,
            done,
            cancel,
            next: 0,
            samples: 0,
        });
        Ok(json!({"ok":true}))
    }

    fn feed(&self, owner: Option<&str>, session: &str, sequence: u32, pcm: &str) -> Result<Value> {
        let mut active = self.0.lock().expect("voice preview");
        let Some(worker) = active.as_mut().filter(|w| w.matches(session, owner)) else {
            return Ok(json!({"error":"unavailable"}));
        };
        if sequence != worker.next {
            return Err(Error::invalid("Out of order speech frame"));
        }
        let samples = decode(pcm)?;
        let total = worker.samples + samples.len();
        if total > RATE * 122 {
            return Err(Error::invalid("Preview too long"));
        }
        let (reply, response) = mpsc::channel();
        if worker.tx.try_send(Packet { samples, reply }).is_err() {
            return Ok(json!({"error":"unavailable"}));
        }
        worker.samples = total;
        worker.next += 1;
        // Close must be able to interrupt a slow feed.
        drop(active);
        Ok(match response.recv_timeout(IDLE) {
            Ok(Ok(text)) if text.chars().count() <= 32768 => json!({"partial":text.trim()}),
            _ => json!({"error":"unavailable"}),
        })
    }
}
fn decode(pcm: &str) -> Result<Vec<f32>> {
    let bad = || Error::invalid("Invalid PCM frame");
    if pcm.len() > (MAX_FRAME * 2).div_ceil(3) * 4 {
        return Err(bad());
    }
    let bytes = BASE64_STANDARD.decode(pcm).map_err(|_| bad())?;
    let (samples, tail) = bytes.as_chunks::<2>();
    if !tail.is_empty() || !(RATE / 10..=MAX_FRAME).contains(&samples.len()) {
        return Err(bad());
    }
    Ok(samples
        .iter()
        .map(|&s| f32::from(i16::from_le_bytes(s)) / 32768.0)
        .collect())
}

fn listen(
    engine: &Engine,
    stream: Stream,
    language: Option<&str>,
    cancel: &CancelToken,
    rx: mpsc::Receiver<Packet>,
) -> std::result::Result<(), &'static str> {
    let run = |feed: &mut dyn FnMut(&[f32]) -> Transcript| {
        let start = Instant::now();
        while let Ok(packet) = rx.recv_timeout(IDLE) {
            if cancel.is_cancelled() || start.elapsed() >= DEADLINE {
                break;
            }
            let result = feed(&packet.samples);
            let stop = result.is_err();
            if packet.reply.send(result).is_err() || stop {
                break;
            }
        }
    };
    match engine {
        Engine::Tzf(engine) => run(&mut engine.preview(language)),
        Engine::Gguf(model) => {
            let mut session = local::session(model, cancel)?;
            let options = local::options(language);
            if matches!(stream, Stream::Mode(Mode::Window)) {
                let mut window = Window::default();
                run(&mut |pcm| window.feed(pcm, &mut session, &options));
            } else {
                if !model
                    .capabilities()
                    .is_ok_and(|caps| caps.supports_streaming)
                {
                    return Err("unavailable");
                }
                let mut stream = session
                    .stream(&options, &stream_options(stream))
                    .map_err(|_| "unavailable")?;
                run(&mut |pcm| {
                    stream.feed(pcm).map_err(|_| "failed")?;
                    Ok(stream.text().display())
                });
            }
        }
    }
    Ok(())
}

fn stream_options(stream: Stream) -> StreamOptions {
    let family = match stream {
        Stream::Cached { right_frames } => {
            Some(StreamExtension::ParakeetStream(ParakeetStreamOptions {
                att_context_right: Some(right_frames),
            }))
        }
        Stream::Buffered {
            left_ms,
            chunk_ms,
            right_ms,
        } => Some(StreamExtension::ParakeetBuffered(
            ParakeetBufferedStreamOptions {
                left_ms: Some(left_ms),
                chunk_ms: Some(chunk_ms),
                right_ms: Some(right_ms),
            },
        )),
        Stream::Mode(_) => None,
    };
    StreamOptions {
        family,
        ..Default::default()
    }
}

// Fast offline encoders can preview a bounded phrase. Commit a preview segment
// on a pause or at the cap, never re-run two minutes of audio on each update.
#[derive(Default)]
struct Window {
    prefix: String,
    phrases: local::Phrases,
    audio: Vec<f32>,
}

impl Window {
    fn feed(
        &mut self,
        pcm: &[f32],
        session: &mut transcribe_cpp::Session,
        options: &transcribe_cpp::RunOptions,
    ) -> Transcript {
        let mut recognize = |samples: &[f32]| -> Transcript {
            if samples.len() < RATE / 5 || !local::audible(samples) {
                return Ok(String::new());
            }
            let result = session.run(samples, options).map_err(|_| "failed")?;
            Ok(result.text.trim().to_owned())
        };
        for (samples, end) in self.phrases.split(pcm) {
            self.audio.extend_from_slice(samples);
            if end || self.audio.len() >= RATE * 8 {
                let cut = if end {
                    self.audio.len()
                } else {
                    local::quiet_point(&self.audio, RATE * 6, RATE * 8)
                };
                let phrase = recognize(&self.audio[..cut])?;
                if !phrase.is_empty() {
                    self.prefix.push_str(&phrase);
                    self.prefix.push(' ');
                }
                self.audio.drain(..cut);
            }
        }
        Ok(format!("{}{}", self.prefix, recognize(&self.audio)?))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn bounded_signed_little_endian_pcm_only() {
        let block = [0x00, 0x80, 0xff, 0x7f, 0x00, 0x00, 0x00, 0x40].repeat(RATE / 40);
        let samples = decode(&BASE64_STANDARD.encode(block)).unwrap();
        assert_eq!(&samples[..4], &[-1.0, 32767.0 / 32768.0, 0.0, 0.5]);
        for len in [0, RATE / 5 - 2, RATE / 5 + 1, 2 * MAX_FRAME + 2] {
            assert!(decode(&BASE64_STANDARD.encode(vec![0; len])).is_err());
        }
        assert!(decode("invalid!").is_err());
    }

    #[test]
    fn frames_require_the_issuing_peer_and_must_not_replay() {
        let (tx, rx) = mpsc::sync_channel::<Packet>(1);
        let (finish, done) = mpsc::channel();
        let cancel = CancelToken::new();
        let previews = Previews(Mutex::new(Some(Active {
            id: "mine".into(),
            owner: Some("phone".into()),
            tx,
            done,
            cancel: cancel.clone(),
            next: 0,
            samples: RATE * 121,
        })));
        let worker = std::thread::spawn(move || {
            let frame = rx.recv().unwrap();
            assert_eq!(frame.samples.len(), RATE);
            frame.reply.send(Ok("  first   ".into())).unwrap();
            assert!(rx.recv().is_err());
            finish.send(()).unwrap();
        });
        let models = Arc::new(Models::new(Path::new("unused")));
        let call = |owner: Option<&str>, params| previews.call(&models, params, owner);
        let me = Some("phone");
        let frame = |sequence| json!({"preview":"feed","sequence":sequence,"pcm":BASE64_STANDARD.encode(vec![0;2*RATE]),"session":"mine"});
        let close = json!({"preview":"close","session":"mine"});
        for other in [None, Some("other")] {
            assert_eq!(
                call(other, frame(0)).unwrap(),
                json!({"error":"unavailable"})
            );
            call(other, close.clone()).unwrap();
            previews.close(other, "mine");
        }
        previews.close(me, "another");
        let mut bad = frame(0);
        bad["pcm"] = json!("broken");
        assert!(call(me, bad).is_err());
        assert!(call(me, frame(1)).is_err());
        assert_eq!(call(me, frame(0)).unwrap(), json!({"partial":"first"}));
        assert!(call(me, frame(0)).is_err());
        assert!(call(me, frame(1)).is_err()); // over the total duration
        assert!(!cancel.is_cancelled());
        previews.close(me, "mine");
        assert!(cancel.is_cancelled());
        worker.join().unwrap();
        assert_eq!(call(me, close).unwrap(), json!({"ok":true}));
        assert_eq!(call(me, frame(1)).unwrap(), json!({"error":"unavailable"}));
    }
}
