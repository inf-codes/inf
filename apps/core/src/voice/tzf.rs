//! CPU inference for a TZF language pack, its voice activity detector and
//! language identifier. Sessions only borrow weights for one recording.
use super::{
    audio::RATE,
    local::{Phrases, Transcript, audible},
};
use std::path::Path;
use tinyasr::{DEFAULT_BEAM, Event, Models, Transcription, Word, lid};
use transcribe_cpp::CancelToken;

// Prime this format's VAD when speech starts at sample zero. This supplies
// context in memory, never waits for the microphone or trims a real sample.
fn lead_in(pcm: &[f32]) -> &'static [f32] {
    // Two 320 ms recognition chunks also align to 20 VAD frames of 32 ms.
    static SILENCE: [f32; RATE * 64 / 100] = [0.0; RATE * 64 / 100];
    let frame = RATE / 100;
    let quiet = pcm
        .chunks_exact(frame)
        .take(SILENCE.len() / frame)
        .take_while(|part| !audible(part))
        .count();
    &SILENCE[quiet * frame..]
}

pub struct Engine {
    asr: Models,
    detector: lid::Model,
}

impl Engine {
    pub fn load(asr: &Path, vad: &Path, lid: &Path) -> Result<Self, &'static str> {
        let threads = std::thread::available_parallelism().map_or(1, |n| n.get().min(4));
        let mut asr = Models::load_file(asr, vad).map_err(|_| "model_load")?;
        asr.set_threads(threads);
        let mut detector = lid::Model::from_file(lid).map_err(|_| "model_load")?;
        detector.set_threads(threads);
        detector
            .set_vad(&std::fs::read(vad).map_err(|_| "model_invalid")?)
            .map_err(|_| "model_load")?;
        Ok(Self { asr, detector })
    }

    fn detect(&self, pcm: &[f32]) -> Option<(String, f32)> {
        // Initial digital silence can skew detection on short commands. The
        // recognizer itself always gets the whole recording, including sample 0.
        let frame = RATE / 100;
        let first = pcm.chunks(frame).position(audible)?;
        self.detector
            .detect(&pcm[first.saturating_sub(2) * frame..], &self.asr.langs())
    }

    pub fn transcribe(
        &self,
        pcm: &[f32],
        language: Option<&str>,
        cancel: &CancelToken,
    ) -> Transcript {
        let detected;
        let language = match language {
            Some(lang) => lang,
            None => {
                let (lang, confidence) = self.detect(pcm).ok_or("invalid_audio")?;
                if confidence < 0.2 {
                    return Err("language_mismatch");
                }
                detected = lang;
                &detected
            }
        };
        let mut text = String::new();
        // Reset the detector after a clear pause. Otherwise even the full
        // pass can omit the first short word of the following utterance.
        for (phrase, _) in Phrases::default().split(pcm) {
            if cancel.is_cancelled() {
                return Err("timeout");
            }
            if !audible(phrase) {
                continue;
            }
            let mut file =
                Transcription::new(&self.asr, language, DEFAULT_BEAM).map_err(|_| "model_load")?;
            file.push(lead_in(phrase));
            file.push(phrase);
            file.finish();
            for words in file {
                if cancel.is_cancelled() {
                    return Err("timeout");
                }
                append(&mut text, words);
                if text.chars().count() > 32768 {
                    return Err("failed");
                }
            }
        }
        if text.trim().is_empty() {
            Err("invalid_audio")
        } else {
            Ok(text)
        }
    }

    pub fn preview(&self, language: Option<&str>) -> impl FnMut(&[f32]) -> Transcript + '_ {
        // A single short word can sound the same in several languages. In
        // auto mode revise that choice with a phrase, then release the audio.
        let mut detect = language.is_none();
        let mut language = language.map(str::to_owned);
        let mut live = Live::default();
        let mut opening = Vec::new();
        let mut next_detection = RATE * 4 / 5;
        move |pcm| {
            let mut input = pcm;
            if detect {
                if opening.is_empty() && !audible(pcm) {
                    return Ok(String::new());
                }
                opening.extend_from_slice(pcm);
                if opening.len() >= next_detection {
                    detect = opening.len() < RATE * 5;
                    next_detection = opening.len()
                        + if language.is_some() {
                            RATE * 2
                        } else {
                            RATE / 2
                        };
                    if let Some((lang, confidence)) = self.detect(&opening)
                        && confidence >= 0.5
                        && language.as_ref() != Some(&lang)
                    {
                        language = Some(lang);
                        live = Live::default();
                        input = &opening;
                    }
                }
            }
            let Some(lang) = &language else {
                return if detect {
                    Ok(String::new())
                } else {
                    Err("language_mismatch")
                };
            };
            let result = live.feed(&self.asr, lang, input);
            if !detect {
                opening.clear();
            }
            result
        }
    }
}

#[derive(Default)]
struct Live<'a> {
    session: Option<tinyasr::Session<'a>>,
    phrases: Phrases,
    text: Text,
}

impl<'a> Live<'a> {
    fn feed(&mut self, asr: &'a Models, language: &str, pcm: &[f32]) -> Transcript {
        for (part, end) in self.phrases.split(pcm) {
            if self.session.is_none() {
                if !audible(part) {
                    continue;
                }
                let mut session = tinyasr::Session::new(asr, language, Default::default())
                    .map_err(|_| "model_load")?;
                session.push(lead_in(part));
                self.session = Some(session);
            }
            let session = self.session.as_mut().unwrap();
            for event in session.push(part) {
                self.text.apply(event);
            }
            if end {
                for event in session.finish() {
                    self.text.apply(event);
                }
                self.session = None;
            }
        }
        Ok(self.text.display())
    }
}

fn append(text: &mut String, words: Vec<Word>) {
    for word in words {
        if !word.join && !text.is_empty() {
            text.push(' ');
        }
        text.push_str(&word.text);
    }
}

#[derive(Default)]
struct Text {
    committed: String,
    partial: String,
}

impl Text {
    fn apply(&mut self, event: Event) {
        match event {
            Event::Commit(words) => {
                self.partial.clear();
                append(&mut self.committed, words);
            }
            Event::Replace(words) => {
                self.partial.clear();
                self.committed.clear();
                append(&mut self.committed, words);
            }
            Event::Partial { open, tail } => {
                self.partial.clone_from(&self.committed);
                append(&mut self.partial, open);
                append(&mut self.partial, tail);
            }
            Event::Eou { .. } => {}
        }
    }

    fn display(&self) -> String {
        if self.partial.is_empty() {
            self.committed.clone()
        } else {
            self.partial.clone()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_add_missing_quiet_context_before_the_first_sample() {
        let mut pcm = vec![0.1; RATE];
        assert_eq!(lead_in(&pcm).len(), RATE * 64 / 100);
        pcm[..RATE / 10].fill(0.0);
        assert_eq!(lead_in(&pcm).len(), RATE * 54 / 100);
        pcm[..RATE * 3 / 4].fill(0.0);
        assert!(lead_in(&pcm).is_empty());
    }

    #[test]
    fn revisions_replace_the_unstable_tail_and_preserve_joined_words() {
        let word = |s: &str| Word {
            text: s.into(),
            join: s == ".",
            start: 0.,
            end: 1.,
        };
        let mut text = Text::default();
        text.apply(Event::Commit(vec![word("Маркер")]));
        text.apply(Event::Partial {
            open: vec![word("проверь")],
            tail: vec![word("слух")],
        });
        assert_eq!(text.display(), "Маркер проверь слух");
        text.apply(Event::Partial {
            open: vec![],
            tail: vec![word("проверим")],
        });
        assert_eq!(text.display(), "Маркер проверим");
        text.apply(Event::Commit(vec![
            word("проверим"),
            word("звук"),
            word("."),
        ]));
        assert_eq!(text.display(), "Маркер проверим звук.");
        text.apply(Event::Replace(vec![word("Готово.")]));
        assert_eq!(text.display(), "Готово.");
    }
}
