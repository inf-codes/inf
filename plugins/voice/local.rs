use super::{audio, catalog, download, tinyasr};
use std::{path::Path, sync::Once, time::SystemTime};
use transcribe_cpp::{
    Backend, CancelToken, Model, ModelOptions, RunOptions, SessionOptions, TimestampKind,
};

pub type Transcript = Result<String, &'static str>;

// Keep only the most recently used weights, never a session or microphone data.
pub struct Loaded {
    id: &'static str,
    modified: SystemTime,
    weights: Model,
}

impl Loaded {
    pub fn matches(&self, id: &str) -> bool {
        self.id == id
    }
}

pub fn transcribe(
    cache: &mut Option<Loaded>,
    model: &'static catalog::Model,
    path: &Path,
    bytes: Vec<u8>,
    language: Option<&str>,
    cancel: &CancelToken,
) -> Transcript {
    static QUIET: Once = Once::new();
    QUIET.call_once(transcribe_cpp::disable_logging);
    let meta = path.symlink_metadata().map_err(|_| "model_missing")?;
    if meta.is_symlink() {
        return Err("model_invalid");
    }
    let pcm = audio::decode(bytes).map_err(|_| "invalid_audio")?;
    if pcm.len() < audio::RATE / 5 || !audible(&pcm) {
        return Err("invalid_audio");
    }
    if let Some(files) = model.files() {
        *cache = None;
        return tinyasr::transcribe(path, files, &pcm, language, cancel);
    }
    let catalog::Weights::Gguf(file) = model.weights else {
        return Err("model_invalid");
    };
    if !meta.is_file() || meta.len() != file.bytes {
        return Err("model_invalid");
    }
    let modified = meta.modified().map_err(|_| "model_invalid")?;
    if cache
        .as_ref()
        .is_none_or(|entry| !entry.matches(model.id) || entry.modified != modified)
    {
        *cache = None;
        download::verify(path, file.bytes, file.digest).map_err(|_| "model_invalid")?;
        if cancel.is_cancelled() {
            return Err("timeout");
        }
        let weights = Model::load(path)
            .or_else(|_| cpu_model(path))
            .map_err(|_| "model_load")?;
        *cache = Some(Loaded {
            id: model.id,
            modified,
            weights,
        });
    }
    let loaded = cache.as_mut().expect("loaded model");
    let result = recognize(&loaded.weights, &pcm, language, cancel);
    if matches!(result, Err("model_load" | "failed"))
        && !cancel.is_cancelled()
        && !loaded.weights.backend().eq_ignore_ascii_case("cpu")
    {
        loaded.weights = cpu_model(path).map_err(|_| "model_load")?;
        return recognize(&loaded.weights, &pcm, language, cancel);
    }
    result
}

fn cpu_model(path: &Path) -> transcribe_cpp::Result<Model> {
    Model::load_with(
        path,
        &ModelOptions {
            backend: Backend::Cpu,
            ..Default::default()
        },
    )
}

fn recognize(
    model: &Model,
    mut pcm: &[f32],
    language: Option<&str>,
    cancel: &CancelToken,
) -> Transcript {
    let n_threads = std::thread::available_parallelism().map_or(2, |n| n.get().min(8)) as i32;
    let mut session = model
        .session_with(&SessionOptions {
            n_threads,
            ..Default::default()
        })
        .map_err(|_| "model_load")?;
    session.set_cancel_token(cancel);
    let options = RunOptions {
        timestamps: TimestampKind::None,
        language: language.map(str::to_owned),
        ..Default::default()
    };
    let mut text = String::new();
    while !pcm.is_empty() {
        if cancel.is_cancelled() {
            return Err("timeout");
        }
        let (part, rest) = pcm.split_at(boundary(pcm));
        pcm = rest;
        if !audible(part) {
            continue;
        }
        let transcript = session.run(part, &options).map_err(|error| match error {
            transcribe_cpp::Error::Aborted { .. } => "timeout",
            transcribe_cpp::Error::InputTooShort(_) => "invalid_audio",
            _ => "failed",
        })?;
        let phrase = transcript.text.trim();
        if !phrase.is_empty() {
            if !text.is_empty() {
                text.push(' ');
            }
            text.push_str(phrase);
        }
        if text.chars().count() > 32768 {
            return Err("failed");
        }
    }
    if text.is_empty() {
        Err("invalid_audio")
    } else {
        Ok(text)
    }
}

fn energy(samples: &[f32]) -> f32 {
    samples.iter().map(|x| x * x).sum::<f32>() / samples.len() as f32
}

fn audible(samples: &[f32]) -> bool {
    samples
        .chunks(audio::RATE / 50)
        .any(|frame| energy(frame) > 0.000001)
}

// Keep the full recording, cutting at a quiet point before Whisper's 30s window.
fn boundary(pcm: &[f32]) -> usize {
    const WINDOW: usize = audio::RATE / 10;
    const START: usize = 22 * audio::RATE;
    const END: usize = 28 * audio::RATE;
    if pcm.len() <= END {
        return pcm.len();
    }
    let (index, _) = pcm[START..END]
        .as_chunks::<WINDOW>()
        .0
        .iter()
        .enumerate()
        .min_by(|(_, a), (_, b)| energy(*a).total_cmp(&energy(*b)))
        .expect("non-empty search window");
    START + index * WINDOW + WINDOW / 2
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn long_recordings_split_in_pauses_and_silence_is_not_speech() {
        let mut pcm = vec![0.1; audio::RATE * 33];
        pcm[24 * audio::RATE..25 * audio::RATE].fill(0.0);
        let cut = boundary(&pcm);
        assert!((24 * audio::RATE..25 * audio::RATE).contains(&cut));
        assert_eq!(boundary(&pcm[cut..]), pcm.len() - cut);
        assert!(!audible(&[0.0; 3200]));
        assert!(audible(&pcm));
    }
}
