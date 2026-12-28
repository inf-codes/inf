// SPDX-License-Identifier: GPL-3.0-or-later
//! Standalone speech-to-text filter. Raw mono f32le at 16 kHz in, UTF-8 out.
use std::{
    env, fs,
    io::{self, Read, Write},
    path::Path,
    process::ExitCode,
    thread,
};
use tinyasr::{DEFAULT_BEAM, Models, SAMPLE_RATE, Transcription, Word, lid};

const VERSION: &str = include_str!("version.txt");
const RATE: usize = SAMPLE_RATE as usize;
const MAX_SAMPLES: usize = 122 * RATE;
const LEAD: usize = 320 * RATE / 1000;
const BAD_AUDIO: u8 = 2;
const BAD_MODEL: u8 = 3;
const LANGUAGE_MISMATCH: u8 = 4;

fn read_pcm(input: impl Read) -> Result<Vec<f32>, u8> {
    let mut bytes = Vec::new();
    input
        .take((MAX_SAMPLES * 4 + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| BAD_AUDIO)?;
    let (samples, tail) = bytes.as_chunks::<4>();
    if !tail.is_empty() || samples.is_empty() {
        return Err(BAD_AUDIO);
    }
    // Let VAD settle before speech at sample zero. This is memory-only and
    // separate from the input limit, including on the longest recording.
    let mut pcm = Vec::with_capacity(LEAD + samples.len());
    pcm.resize(LEAD, 0.0);
    for &bytes in samples {
        let x = f32::from_le_bytes(bytes);
        if !(-1.0..=1.0).contains(&x) {
            return Err(BAD_AUDIO);
        }
        pcm.push(x);
    }
    Ok(pcm)
}

// TinyLID's result for a short phrase can vary with the amount of leading
// recorder silence. Keep 20 ms of context. ASR still gets every sample.
fn detection_input(pcm: &[f32]) -> Result<&[f32], u8> {
    const FRAME: usize = RATE / 100;
    let first = pcm
        .chunks(FRAME)
        .position(|frame| frame.iter().map(|x| x * x).sum::<f32>() > 0.000001 * frame.len() as f32)
        .ok_or(BAD_AUDIO)?;
    Ok(&pcm[first.saturating_sub(2) * FRAME..])
}

fn detect(
    models: &Models,
    pcm: &[f32],
    vad: &Path,
    path: &Path,
    threads: usize,
) -> Result<String, u8> {
    let mut detector = lid::Model::from_file(path).map_err(|_| BAD_MODEL)?;
    detector.set_threads(threads);
    detector
        .set_vad(&fs::read(vad).map_err(|_| BAD_MODEL)?)
        .map_err(|_| BAD_MODEL)?;
    // TinyLID always names a candidate, even when it assigns almost all
    // probability to languages outside this pack. Ask for a manual choice
    // instead of forcing an unrelated language in that case.
    let (language, probability) = detector
        .detect(detection_input(pcm)?, &models.langs())
        .ok_or(BAD_AUDIO)?;
    if probability < 0.2 {
        return Err(LANGUAGE_MISMATCH);
    }
    Ok(language)
}

// A quiet onset can be lost when a microphone's automatic gain ramps up.
// Only lift the missed interval. Fade back to unity over its last 100 ms.
fn lift_onset(pcm: &mut [f32]) {
    let peak = pcm.iter().map(|x| x.abs()).fold(0.0, f32::max);
    if !(0.003..0.2).contains(&peak) {
        return;
    }
    let gain = (0.2 / peak).min(6.0);
    for (i, sample) in pcm.iter_mut().rev().enumerate() {
        *sample *= 1.0 + (gain - 1.0) * (i as f32 / (RATE / 10) as f32).min(1.0);
    }
}

fn decode(models: &Models, pcm: &[f32], language: &str) -> Result<Vec<Word>, u8> {
    let mut file = Transcription::new(models, language, DEFAULT_BEAM).map_err(|_| BAD_MODEL)?;
    // Drain only at EOF. The library handles pauses, left context and word
    // boundaries between its own 20 s segments.
    file.push(pcm);
    file.finish();
    Ok(file.flatten().collect())
}

// A short utterance followed by a pause can disappear in the full-context
// pass. Only recover words before a matching time-aligned anchor. Never
// concatenate two guesses about the same piece of audio.
fn recover_onset(
    models: &Models,
    pcm: &mut [f32],
    language: &str,
    words: &mut Vec<Word>,
) -> Result<(), u8> {
    let Some(first) = words.first() else {
        if pcm.len() <= LEAD + 2 * RATE && pcm[LEAD..].iter().any(|x| x.abs() > 0.003) {
            *words = decode(models, pcm, language)?;
        }
        return Ok(());
    };
    let start = LEAD + (first.start * RATE as f32) as usize;
    if !(LEAD + RATE / 3..LEAD + 4 * RATE).contains(&start)
        || start > pcm.len()
        || !pcm[LEAD..start - RATE / 10].iter().any(|x| x.abs() > 0.003)
    {
        return Ok(());
    }
    lift_onset(&mut pcm[LEAD..start]);
    let opening = decode(models, &pcm[..pcm.len().min(start + RATE)], language)?;
    let offset = LEAD as f32 / RATE as f32;
    if let Some(i) = opening.iter().position(|word| {
        word.start < first.end + offset
            && word.end > first.start + offset
            && word.text.to_lowercase() == first.text.to_lowercase()
    }) && i > 0
        && opening[i - 1].end <= first.start + offset
    {
        words.splice(..1, opening.into_iter().take(i + 1));
    }
    Ok(())
}

fn transcribe(model: &Path, vad: &Path, lid: &Path, language: Option<&str>) -> Result<String, u8> {
    let mut pcm = read_pcm(io::stdin().lock())?;
    let threads = thread::available_parallelism().map_or(1, |n| n.get().min(4));
    let mut models = Models::load_file(model, vad).map_err(|_| BAD_MODEL)?;
    models.set_threads(threads);
    let language = match language {
        Some(code) => code.to_owned(),
        None => detect(&models, &pcm[LEAD..], vad, lid, threads)?,
    };
    let mut words = decode(&models, &pcm[LEAD..], &language)?;
    recover_onset(&models, &mut pcm, &language, &mut words)?;

    let mut text = String::new();
    for word in words {
        if !word.join && !text.is_empty() {
            text.push(' ');
        }
        text.push_str(&word.text);
    }
    if text.trim().is_empty() {
        Err(BAD_AUDIO)
    } else {
        Ok(text)
    }
}

fn main() -> ExitCode {
    let args: Vec<_> = env::args_os().skip(1).collect();
    if args == ["--version"] && tinyasr::version() == 10 {
        println!("{}", VERSION.trim());
        return ExitCode::SUCCESS;
    }
    if !(3..=4).contains(&args.len()) {
        eprintln!(
            "Usage: inf-codes-tinyasr MODEL.tzf VAD.onnx TINYLID.bin [LANGUAGE] < audio.f32le"
        );
        return ExitCode::FAILURE;
    }
    let lang = args.get(3).map(|s| s.to_str().unwrap_or_default());
    match transcribe(args[0].as_ref(), args[1].as_ref(), args[2].as_ref(), lang) {
        Ok(text) if io::stdout().write_all(text.as_bytes()).is_ok() => ExitCode::SUCCESS,
        Ok(_) => ExitCode::FAILURE,
        Err(code) => ExitCode::from(code),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_from_the_first_sample_and_rejects_malformed_pcm() {
        let bytes = [0.75f32, -0.5, 0.0, 0.25].map(f32::to_le_bytes);
        let pcm = read_pcm(bytes.as_flattened()).unwrap();
        assert_eq!(LEAD, 5120);
        assert!(pcm[..LEAD].iter().all(|&x| x == 0.0));
        assert_eq!(pcm[LEAD..], [0.75, -0.5, 0.0, 0.25]);
        for bad in [
            &[][..],
            &[0; 3],
            &f32::NAN.to_le_bytes(),
            &1.1f32.to_le_bytes(),
        ] {
            assert_eq!(read_pcm(bad), Err(BAD_AUDIO));
        }
        assert_eq!(read_pcm(io::repeat(0)), Err(BAD_AUDIO));
    }

    #[test]
    fn only_language_detection_skips_initial_recorder_silence() {
        let mut pcm = vec![0.00001; RATE * 2];
        assert_eq!(detection_input(&pcm), Err(BAD_AUDIO));
        pcm.extend_from_slice(&[0.01; RATE / 2]);
        let input = detection_input(&pcm).unwrap();
        assert_eq!(input.len(), 320 + RATE / 2);
        assert_eq!(input[320], 0.01);
        assert_eq!(pcm.len(), RATE * 5 / 2);
        assert_eq!(detection_input(&pcm[2 * RATE..]).unwrap().len(), RATE / 2);
    }

    #[test]
    fn keeps_the_last_sample_and_preserves_silence_and_loud_peaks() {
        let mut bytes = vec![0u8; 4 * MAX_SAMPLES];
        bytes[4 * (MAX_SAMPLES - 1)..].copy_from_slice(&0.5f32.to_le_bytes());
        let mut pcm = read_pcm(&bytes[..]).unwrap();
        assert_eq!(pcm.len(), MAX_SAMPLES + LEAD);
        lift_onset(&mut pcm[LEAD..]);
        assert!(pcm[..pcm.len() - 1].iter().all(|&x| x == 0.0));
        assert_eq!(pcm.last(), Some(&0.5));

        let mut samples = vec![0.01; 2 * RATE];
        samples[RATE / 2] = 1.0;
        lift_onset(&mut samples[..RATE / 2]);
        assert_eq!(samples[0], 0.06);
        assert_eq!(samples[RATE / 2 - 1], 0.01);
        lift_onset(&mut samples);
        assert_eq!(samples[RATE / 2], 1.0);
        assert!(samples[RATE..].iter().all(|&x| x == 0.01));
    }
}
