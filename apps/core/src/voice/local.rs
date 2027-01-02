use super::{audio, catalog, download, tzf};
use std::{path::Path, sync::Once, time::SystemTime};
use transcribe_cpp::{
    Backend, CancelToken, Model, ModelOptions, RunOptions, SessionOptions, TimestampKind,
};

pub type Transcript = Result<String, &'static str>;

// Keep only the most recently used weights, never a session or microphone data.
pub struct Loaded {
    id: &'static str,
    modified: Vec<SystemTime>,
    weights: Engine,
}

pub enum Engine {
    Gguf(Model),
    Tzf(Box<tzf::Engine>),
}

pub fn load<'a>(
    cache: &'a mut Option<Loaded>,
    model: &'static catalog::Model,
    path: &Path,
    cancel: &CancelToken,
) -> Result<&'a mut Engine, &'static str> {
    static QUIET: Once = Once::new();
    QUIET.call_once(transcribe_cpp::disable_logging);
    let modified = model.modified(path).map_err(|_| "model_invalid")?;
    if cache
        .as_ref()
        .is_none_or(|entry| entry.id != model.id || entry.modified != modified)
    {
        *cache = None;
        let paths: Vec<_> = model
            .files
            .iter()
            .map(|file| match model.format {
                catalog::Format::Gguf => path.to_owned(),
                catalog::Format::Tzf => path.join(file.name),
            })
            .collect();
        for (file, path) in model.files.iter().zip(&paths) {
            download::verify(path, file.installed()).map_err(|_| "model_invalid")?;
            if cancel.is_cancelled() {
                return Err("timeout");
            }
        }
        let weights = match (model.format, paths.as_slice()) {
            (catalog::Format::Gguf, [file]) => Engine::Gguf(
                Model::load(file)
                    .or_else(|_| cpu_model(file))
                    .map_err(|_| "model_load")?,
            ),
            (catalog::Format::Tzf, [asr, vad, lid]) => {
                Engine::Tzf(Box::new(tzf::Engine::load(asr, vad, lid)?))
            }
            _ => return Err("model_invalid"),
        };
        *cache = Some(Loaded {
            id: model.id,
            modified,
            weights,
        });
    }
    Ok(&mut cache.as_mut().expect("loaded model").weights)
}

pub fn transcribe(
    cache: &mut Option<Loaded>,
    model: &'static catalog::Model,
    path: &Path,
    bytes: Vec<u8>,
    language: Option<&str>,
    cancel: &CancelToken,
) -> Transcript {
    let pcm = audio::decode(bytes).map_err(|_| "invalid_audio")?;
    if pcm.len() < audio::RATE / 5 || !audible(&pcm) {
        return Err("invalid_audio");
    }
    let weights = match load(cache, model, path, cancel)? {
        Engine::Tzf(weights) => return weights.transcribe(&pcm, language, cancel),
        Engine::Gguf(weights) => weights,
    };
    let result = recognize(weights, &pcm, language, cancel);
    if matches!(result, Err("model_load" | "failed"))
        && !cancel.is_cancelled()
        && !weights.backend().eq_ignore_ascii_case("cpu")
    {
        *weights = cpu_model(path).map_err(|_| "model_load")?;
        return recognize(weights, &pcm, language, cancel);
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

pub fn session(
    model: &Model,
    cancel: &CancelToken,
) -> Result<transcribe_cpp::Session, &'static str> {
    let n_threads = std::thread::available_parallelism().map_or(2, |n| n.get().min(8)) as i32;
    let mut session = model
        .session_with(&SessionOptions {
            n_threads,
            ..Default::default()
        })
        .map_err(|_| "model_load")?;
    session.set_cancel_token(cancel);
    Ok(session)
}

pub fn options(language: Option<&str>) -> RunOptions {
    RunOptions {
        timestamps: TimestampKind::None,
        language: language.map(str::to_owned),
        ..Default::default()
    }
}

fn recognize(
    model: &Model,
    mut pcm: &[f32],
    language: Option<&str>,
    cancel: &CancelToken,
) -> Transcript {
    let mut session = session(model, cancel)?;
    let options = options(language);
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

pub fn audible(samples: &[f32]) -> bool {
    samples
        .chunks(audio::RATE / 50)
        .any(|frame| energy(frame) > 0.000001)
}

// Split only on a sustained quiet interval, including one that straddles
// two network frames. Each input sample belongs to exactly one slice.
#[derive(Default)]
pub struct Phrases {
    quiet: Option<usize>,
}

impl Phrases {
    pub fn split<'a>(&mut self, mut pcm: &'a [f32]) -> impl Iterator<Item = (&'a [f32], bool)> {
        std::iter::from_fn(move || {
            if pcm.is_empty() {
                return None;
            }
            let mut end = 0;
            for frame in pcm.chunks(audio::RATE / 100) {
                end += frame.len();
                if audible(frame) {
                    self.quiet = Some(0);
                } else if let Some(quiet) = self.quiet.as_mut() {
                    *quiet += frame.len();
                    if *quiet >= audio::RATE * 2 / 5 {
                        self.quiet = None;
                        let (part, rest) = pcm.split_at(end);
                        pcm = rest;
                        return Some((part, true));
                    }
                }
            }
            Some((std::mem::take(&mut pcm), false))
        })
    }
}

// Keep the full recording, cutting at a quiet point before Whisper's 30s window.
fn boundary(pcm: &[f32]) -> usize {
    const END: usize = 28 * audio::RATE;
    if pcm.len() <= END {
        return pcm.len();
    }
    quiet_point(pcm, 22 * audio::RATE, END)
}

pub fn quiet_point(pcm: &[f32], start: usize, end: usize) -> usize {
    const WINDOW: usize = audio::RATE / 10;
    let (index, _) = pcm[start..end]
        .as_chunks::<WINDOW>()
        .0
        .iter()
        .enumerate()
        .min_by(|(_, a), (_, b)| energy(*a).total_cmp(&energy(*b)))
        .expect("non-empty search window");
    start + index * WINDOW + WINDOW / 2
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn phrase_boundaries_keep_all_samples_across_frames() {
        let mut pcm = vec![0.1; audio::RATE * 2];
        pcm[..8000].fill(0.0);
        pcm[12000..16000].fill(0.0); // brief pause
        pcm[18000..26000].fill(0.0);
        let mut phrases = Phrases::default();
        let mut output = Vec::new();
        let mut boundaries = Vec::new();
        for frame in pcm.chunks(5120) {
            for (samples, end) in phrases.split(frame) {
                output.extend_from_slice(samples);
                if end {
                    boundaries.push(output.len());
                }
            }
        }
        assert_eq!(output, pcm);
        assert_eq!(boundaries, vec![24480]);
    }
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
