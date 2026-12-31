//! Only a pinned model identifier crosses the client boundary.
use crate::{Error, Result};

pub struct Model {
    pub id: &'static str,
    pub name: &'static str,
    pub licence: &'static str,
    pub weights: Download,
}

#[derive(Clone, Copy)]
pub struct Download {
    pub bytes: u64,
    pub digest: &'static str,
    pub url: &'static str,
}

impl Model {
    pub fn accepts_language(&self, language: &str) -> bool {
        self.id.starts_with("whisper-") && matches!(language, "ru" | "en")
    }
}

pub fn find(id: &str) -> Result<&'static Model> {
    MODELS
        .iter()
        .find(|m| m.id == id)
        .ok_or_else(|| Error::invalid("Unknown speech model"))
}

pub const MODELS: &[Model] = &[
    Model {
        id: "parakeet-tdt-0.6b-v3-int8",
        name: "Parakeet TDT v3",
        licence: "CC-BY-4.0",
        weights: Download {
            bytes: 739_508_576,
            digest: "5859f77944efcd8eafa23a6350731960b2b55b2203df51f319665c807d802cc7",
            url: "https://huggingface.co/handy-computer/parakeet-tdt-0.6b-v3-gguf/resolve/85ac09ea12fc4b1112fa76810059364bc6adc9de/parakeet-tdt-0.6b-v3-Q8_0.gguf?download=true",
        },
    },
    Model {
        id: "whisper-tiny",
        name: "Whisper Tiny",
        licence: "Apache-2.0",
        weights: Download {
            bytes: 45_981_088,
            digest: "325b9c7997cd1eff81ef709d55766565e71be696130cc3a3d444713798706834",
            url: "https://huggingface.co/handy-computer/whisper-tiny-gguf/resolve/6687f30c99641ee265df421e582354adbc8848fc/whisper-tiny-Q8_0.gguf?download=true",
        },
    },
    Model {
        id: "whisper-large-v3-turbo",
        name: "Whisper Large v3 Turbo",
        licence: "MIT",
        weights: Download {
            bytes: 886_381_760,
            digest: "b2e30cc286bc9f3aba4db9099fc7403543497c05ce7100d0d83091ddfd25a183",
            url: "https://huggingface.co/handy-computer/whisper-large-v3-turbo-gguf/resolve/5eaf945c7978e564bae5b28a5b1639dd93c2bfb1/whisper-large-v3-turbo-Q8_0.gguf?download=true",
        },
    },
    Model {
        id: "nemotron-3.5-asr-streaming-0.6b",
        name: "Nemotron 3.5",
        licence: "OpenMDW-1.1",
        weights: Download {
            bytes: 751_094_240,
            digest: "b94545b313b3223fda7b2857a52681da813935c2127643d1e9ff0c23d988089c",
            url: "https://huggingface.co/handy-computer/nemotron-3.5-asr-streaming-0.6b-gguf/resolve/6d44e540bc31b0de1dbe174a3cea87f53a7f22fb/nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf?download=true",
        },
    },
    Model {
        id: "parakeet-unified-en-0.6b",
        name: "Parakeet Unified EN",
        licence: "NVIDIA Open Model License",
        weights: Download {
            bytes: 731_357_568,
            digest: "4b50b6dd862bf6e346929aaf4f5eaacec003bfa3f56462d6c874b41ef2f38795",
            url: "https://huggingface.co/handy-computer/parakeet-unified-en-0.6b-gguf/resolve/843b1b175ace04f5a89d379c79e2518c0d065b25/parakeet-unified-en-0.6b-Q8_0.gguf?download=true",
        },
    },
    Model {
        id: "parakeet-tdt-0.6b-v2-int8",
        name: "Parakeet TDT v2",
        licence: "CC-BY-4.0",
        weights: Download {
            bytes: 729_574_912,
            digest: "f0d0e99cebb6d3b83f1f7069b82b5d3c2e39a54545b0da039cb4bafd9c4e5caa",
            url: "https://huggingface.co/handy-computer/parakeet-tdt-0.6b-v2-gguf/resolve/07cee0616125a08ef619729bb47f40ef747e4bc4/parakeet-tdt-0.6b-v2-Q8_0.gguf?download=true",
        },
    },
    Model {
        id: "sense-voice-zh-en-ja-ko-yue",
        name: "SenseVoice",
        licence: "FunASR Model License",
        weights: Download {
            bytes: 252_684_608,
            digest: "6c759ee4c9748c9b3f7a5a60ca74f0f7e685fb9d45d1378fce7cfd62f59adf29",
            url: "https://huggingface.co/handy-computer/SenseVoiceSmall-gguf/resolve/4a08b8e900b38a977e32eb08d5d0697d6e72ba04/SenseVoiceSmall-Q8_0.gguf?download=true",
        },
    },
];
