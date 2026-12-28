//! Pinned speech downloads (see NOTICE).
//! Only the identifier crosses the trust boundary. No URL or path is accepted from a client.

use inf_codes_sync::ActionError;

pub struct Model {
    pub id: &'static str,
    pub name: &'static str,
    pub licence: &'static str,
    pub weights: Weights,
}

pub enum Weights {
    Gguf(Download),
    TinyAsr {
        pack: Gzip,
        languages: &'static [&'static str],
    },
}

#[derive(Clone, Copy)]
pub struct Download {
    pub bytes: u64,
    pub digest: &'static str,
    pub url: &'static str,
}

#[derive(Clone, Copy)]
pub struct Gzip {
    pub source: Download,
    pub filename: &'static str,
    pub bytes: u64,
    pub digest: &'static str,
}

macro_rules! tinyasr_url {
    ($name:literal) => {
        concat!(
            "https://huggingface.co/TelegramMessenger/TinyASR/resolve/",
            "7a22af6ecb5b28aab96afb92be6b528b079a4d7d/models/",
            $name,
            ".gz?download=true"
        )
    };
}

const VAD: Gzip = Gzip {
    source: Download {
        url: tinyasr_url!("silero_vad.onnx"),
        bytes: 1_936_861,
        digest: "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13",
    },
    filename: "silero_vad.onnx",
    bytes: 2_204_103,
    digest: "f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31",
};

const LID: Gzip = Gzip {
    source: Download {
        url: tinyasr_url!("tinylid.bin"),
        bytes: 3_877_996,
        digest: "40237963d6012b31ac8a62a3efe887f0a1a1a07ed6dd99bf0b3e48b739029876",
    },
    filename: "tinylid.bin",
    bytes: 4_443_098,
    digest: "fd4535843d26625a3267b5ca269e145007c62188da718672930bb409653e64bc",
};

impl Model {
    pub fn files(&self) -> Option<[Gzip; 3]> {
        match self.weights {
            Weights::Gguf(_) => None,
            Weights::TinyAsr { pack, .. } => Some([pack, VAD, LID]),
        }
    }

    pub fn download_bytes(&self) -> u64 {
        match self.weights {
            Weights::Gguf(file) => file.bytes,
            Weights::TinyAsr { pack, .. } => {
                pack.source.bytes + VAD.source.bytes + LID.source.bytes
            }
        }
    }

    pub fn accepts_language(&self, language: &str) -> bool {
        match self.weights {
            Weights::Gguf(_) => self.id.starts_with("whisper-") && matches!(language, "ru" | "en"),
            Weights::TinyAsr { languages, .. } => languages.contains(&language),
        }
    }
}

pub fn find(id: &str) -> Result<&'static Model, ActionError> {
    MODELS
        .iter()
        .find(|m| m.id == id)
        .ok_or(ActionError::InvalidPayload)
}

pub const MODELS: &[Model] = &[
    Model {
        id: "parakeet-tdt-0.6b-v3-int8",
        name: "Parakeet TDT v3",
        licence: "CC-BY-4.0",
        weights: Weights::Gguf(Download {
            bytes: 739_508_576,
            digest: "5859f77944efcd8eafa23a6350731960b2b55b2203df51f319665c807d802cc7",
            url: "https://huggingface.co/handy-computer/parakeet-tdt-0.6b-v3-gguf/resolve/85ac09ea12fc4b1112fa76810059364bc6adc9de/parakeet-tdt-0.6b-v3-Q8_0.gguf?download=true",
        }),
    },
    Model {
        id: "tinyasr-en-ru-uk",
        name: "Telegram TinyASR (EN/RU/UK)",
        licence: "GPL-3.0",
        weights: Weights::TinyAsr {
            languages: &["en", "ru", "uk"],
            pack: Gzip {
                source: Download {
                    url: tinyasr_url!("en-ru-uk.tzf"),
                    bytes: 33_400_935,
                    digest: "5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53",
                },
                filename: "en-ru-uk.tzf",
                bytes: 38_257_705,
                digest: "78ab8bfdf294829dcc804ec9403283bb9ce4e69483ea59812c49ea5934b7ee69",
            },
        },
    },
    Model {
        id: "tinyasr-en-es-it-pt",
        name: "Telegram TinyASR (EN/ES/IT/PT)",
        licence: "GPL-3.0",
        weights: Weights::TinyAsr {
            languages: &["en", "es", "it", "pt"],
            pack: Gzip {
                source: Download {
                    url: tinyasr_url!("en-es-it-pt.tzf"),
                    bytes: 32_201_841,
                    digest: "7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20",
                },
                filename: "en-es-it-pt.tzf",
                bytes: 36_923_569,
                digest: "93d31b5893148bc52012611ad0075fd84d1b51eee5b32bac8fca39fa1c8afdf3",
            },
        },
    },
    Model {
        id: "tinyasr-fr-de",
        name: "Telegram TinyASR (FR/DE)",
        licence: "GPL-3.0",
        weights: Weights::TinyAsr {
            languages: &["fr", "de"],
            pack: Gzip {
                source: Download {
                    url: tinyasr_url!("fr-de.tzf"),
                    bytes: 32_274_593,
                    digest: "bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226",
                },
                filename: "fr-de.tzf",
                bytes: 37_013_290,
                digest: "18d414e8063fc51930fde88790432d1072043f8a23962c494371471d3cdbb4dc",
            },
        },
    },
    Model {
        id: "whisper-tiny",
        name: "Whisper Tiny",
        licence: "Apache-2.0",
        weights: Weights::Gguf(Download {
            bytes: 45_981_088,
            digest: "325b9c7997cd1eff81ef709d55766565e71be696130cc3a3d444713798706834",
            url: "https://huggingface.co/handy-computer/whisper-tiny-gguf/resolve/6687f30c99641ee265df421e582354adbc8848fc/whisper-tiny-Q8_0.gguf?download=true",
        }),
    },
    Model {
        id: "whisper-large-v3-turbo",
        name: "Whisper Large v3 Turbo",
        licence: "MIT",
        weights: Weights::Gguf(Download {
            bytes: 886_381_760,
            digest: "b2e30cc286bc9f3aba4db9099fc7403543497c05ce7100d0d83091ddfd25a183",
            url: "https://huggingface.co/handy-computer/whisper-large-v3-turbo-gguf/resolve/5eaf945c7978e564bae5b28a5b1639dd93c2bfb1/whisper-large-v3-turbo-Q8_0.gguf?download=true",
        }),
    },
    Model {
        id: "nemotron-3.5-asr-streaming-0.6b",
        name: "Nemotron 3.5",
        licence: "OpenMDW-1.1",
        weights: Weights::Gguf(Download {
            bytes: 751_094_240,
            digest: "b94545b313b3223fda7b2857a52681da813935c2127643d1e9ff0c23d988089c",
            url: "https://huggingface.co/handy-computer/nemotron-3.5-asr-streaming-0.6b-gguf/resolve/6d44e540bc31b0de1dbe174a3cea87f53a7f22fb/nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf?download=true",
        }),
    },
    Model {
        id: "parakeet-unified-en-0.6b",
        name: "Parakeet Unified EN",
        licence: "NVIDIA Open Model License",
        weights: Weights::Gguf(Download {
            bytes: 731_357_568,
            digest: "4b50b6dd862bf6e346929aaf4f5eaacec003bfa3f56462d6c874b41ef2f38795",
            url: "https://huggingface.co/handy-computer/parakeet-unified-en-0.6b-gguf/resolve/843b1b175ace04f5a89d379c79e2518c0d065b25/parakeet-unified-en-0.6b-Q8_0.gguf?download=true",
        }),
    },
    Model {
        id: "parakeet-tdt-0.6b-v2-int8",
        name: "Parakeet TDT v2",
        licence: "CC-BY-4.0",
        weights: Weights::Gguf(Download {
            bytes: 729_574_912,
            digest: "f0d0e99cebb6d3b83f1f7069b82b5d3c2e39a54545b0da039cb4bafd9c4e5caa",
            url: "https://huggingface.co/handy-computer/parakeet-tdt-0.6b-v2-gguf/resolve/07cee0616125a08ef619729bb47f40ef747e4bc4/parakeet-tdt-0.6b-v2-Q8_0.gguf?download=true",
        }),
    },
    Model {
        id: "sense-voice-zh-en-ja-ko-yue",
        name: "SenseVoice",
        licence: "FunASR Model License",
        weights: Weights::Gguf(Download {
            bytes: 252_684_608,
            digest: "6c759ee4c9748c9b3f7a5a60ca74f0f7e685fb9d45d1378fce7cfd62f59adf29",
            url: "https://huggingface.co/handy-computer/SenseVoiceSmall-gguf/resolve/4a08b8e900b38a977e32eb08d5d0697d6e72ba04/SenseVoiceSmall-Q8_0.gguf?download=true",
        }),
    },
];
