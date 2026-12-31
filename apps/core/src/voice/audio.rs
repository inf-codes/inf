//! Decode the MediaRecorder payload in memory. Opus can produce 16 kHz directly;
//! WebKit's AAC needs downmixing and an anti-aliasing filter before downsampling.
use anyhow::{Context, Result, ensure};
use rubato::{
    Resampler, SincFixedIn, SincInterpolationParameters, SincInterpolationType, WindowFunction,
};
use std::io::{Cursor, ErrorKind};
use symphonia::{
    core::{
        codecs::{audio::well_known::CODEC_ID_OPUS, registry::CodecRegistry},
        errors::Error,
        formats::{TrackType, probe::Hint},
        io::MediaSourceStream,
    },
    default::{get_probe, register_enabled_codecs},
};
use symphonia_adapter_libopus::OpusDecoder;

pub const RATE: usize = 16_000;
// Allow encoder padding around the two-minute client limit. Never size a buffer
// from the duration declared by a peer.
const MAX_SECONDS: usize = 122;

pub fn decode(bytes: Vec<u8>) -> Result<Vec<f32>> {
    let webm = bytes.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]);
    let source = MediaSourceStream::new(Box::new(Cursor::new(bytes)), Default::default());
    let mut format = get_probe()
        .probe(&Hint::new(), source, Default::default(), Default::default())
        .context("probe")?;
    let track = format.default_track(TrackType::Audio).context("no audio")?;
    let id = track.id;
    let mut params = track
        .codec_params
        .as_ref()
        .and_then(|p| p.audio())
        .context("no codec")?
        .clone();
    if params.codec == CODEC_ID_OPUS {
        params.sample_rate = Some(RATE as u32);
    }
    let mut codecs = CodecRegistry::new();
    register_enabled_codecs(&mut codecs);
    codecs.register_audio_decoder::<OpusDecoder>();
    let mut decoder = codecs.make_audio_decoder(&params, &Default::default())?;
    let mut mono = Vec::new();
    let mut interleaved = Vec::<f32>::new();
    let mut rate = 0;
    loop {
        let packet = match format.next_packet() {
            Ok(Some(packet)) => packet,
            Ok(None) => break,
            // MediaRecorder leaves the last WebM cluster open, without an end marker.
            Err(Error::IoError(err)) if webm && err.kind() == ErrorKind::UnexpectedEof => break,
            Err(err) => return Err(err.into()),
        };
        if packet.track_id != id {
            continue;
        }
        let audio = decoder.decode(&packet).context("decode")?;
        let channels = audio.spec().channels().count();
        let hz = audio.spec().rate() as usize;
        ensure!((1..=2).contains(&channels) && (8_000..=96_000).contains(&hz));
        ensure!(rate == 0 || rate == hz);
        rate = hz;
        ensure!(mono.len() + audio.frames() <= MAX_SECONDS * rate);
        interleaved.resize(audio.samples_interleaved(), 0.0);
        audio.copy_to_slice_interleaved(&mut interleaved);
        mono.extend(
            interleaved
                .chunks_exact(channels)
                .map(|frame| frame.iter().sum::<f32>() / channels as f32),
        );
    }
    ensure!(!mono.is_empty() && mono.iter().all(|sample| sample.is_finite()));
    let mut pcm = if rate == RATE {
        mono
    } else {
        resample(&mono, rate)?
    };
    for sample in &mut pcm {
        *sample = sample.clamp(-1.0, 1.0);
    }
    Ok(pcm)
}

fn resample(mono: &[f32], rate: usize) -> Result<Vec<f32>> {
    const BLOCK: usize = 4096;
    let params = SincInterpolationParameters {
        sinc_len: 96,
        f_cutoff: 0.94,
        interpolation: SincInterpolationType::Linear,
        oversampling_factor: 128,
        window: WindowFunction::Blackman2,
    };
    let mut filter = SincFixedIn::new(RATE as f64 / rate as f64, 1.0, params, BLOCK, 1)?;
    let len = mono.len() * RATE / rate;
    let mut data = Vec::with_capacity(len + filter.output_frames_max());
    let mut out = filter.output_buffer_allocate(true);
    // Flush the filter delay even when the input ends on a block boundary.
    for chunk in mono.chunks(BLOCK).chain([&[0.0; BLOCK][..]]) {
        let (_, written) = if chunk.len() == BLOCK {
            filter.process_into_buffer(&[chunk], &mut out, None)?
        } else {
            filter.process_partial_into_buffer(Some(&[chunk]), &mut out, None)?
        };
        data.extend_from_slice(&out[0][..written]);
    }
    let start = filter.output_delay();
    ensure!(data.len() >= start + len);
    data.copy_within(start..start + len, 0);
    data.truncate(len);
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn media_recorder_formats_decode_to_16khz_mono() {
        // Generated 250 ms, 440 Hz tones. Live WebM, Ogg Opus and fragmented stereo AAC.
        for bytes in [
            &include_bytes!("fixtures/tone.webm")[..],
            &include_bytes!("fixtures/tone.ogg")[..],
            &include_bytes!("fixtures/tone.mp4")[..],
        ] {
            let pcm = decode(bytes.to_vec())
                .unwrap_or_else(|e| panic!("header {:?}: {e:#}", &bytes[..8]));
            assert!((3700..=5000).contains(&pcm.len()), "{}", pcm.len());
            let crossings = pcm[800..3200]
                .windows(2)
                .filter(|pair| pair[0] < 0.0 && pair[1] >= 0.0)
                .count();
            assert!((64..=68).contains(&crossings), "{crossings}");
        }
        assert!(decode(b"OggS12345678".to_vec()).is_err());
    }
}
