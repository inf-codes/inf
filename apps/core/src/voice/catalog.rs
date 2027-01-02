//! The package build resolves the trusted plugins' model pins. Only IDs, languages,
//! capabilities and progress cross the RPC boundary, never URLs or file names.
use crate::{Error, Result};
use serde::Deserialize;
use std::{path::Path, sync::LazyLock, time::SystemTime};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Model {
    pub id: &'static str,
    pub name: &'static str,
    pub licence: &'static str,
    pub format: Format,
    pub files: Vec<Download>,
    #[serde(default)]
    pub languages: Vec<&'static str>,
    pub stream: Option<Stream>,
}

#[derive(Clone, Copy, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    Gguf,
    Tzf,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(untagged, rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum Stream {
    Mode(Mode),
    Cached {
        right_frames: i32,
    },
    Buffered {
        left_ms: i32,
        chunk_ms: i32,
        right_ms: i32,
    },
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Native,
    Window,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Download {
    pub name: &'static str,
    pub url: &'static str,
    pub bytes: u64,
    pub digest: &'static str,
    pub gzip: Option<Content>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Content {
    pub bytes: u64,
    pub digest: &'static str,
}

impl Download {
    pub fn installed(self) -> Content {
        self.gzip.unwrap_or(Content {
            bytes: self.bytes,
            digest: self.digest,
        })
    }
}

impl Model {
    pub fn preview(&self) -> Option<&'static str> {
        self.stream.map(|s| match s {
            Stream::Mode(Mode::Window) => "window",
            _ => "stream",
        })
    }

    pub fn bytes(&self) -> u64 {
        self.files.iter().map(|f| f.bytes).sum()
    }

    pub fn accepts_language(&self, language: &str) -> bool {
        self.languages.contains(&language)
    }

    // Existing single-file models keep their original path. Multi-file models
    // are published atomically as a directory; no partial pack is ever ready.
    pub fn name_on_disk(&self) -> &'static str {
        match self.format {
            Format::Gguf => self.files[0].name,
            Format::Tzf => self.id,
        }
    }

    pub fn modified(&self, path: &Path) -> std::io::Result<Vec<SystemTime>> {
        let invalid = || std::io::Error::from(std::io::ErrorKind::InvalidData);
        let meta = path.symlink_metadata()?;
        let mut times = Vec::with_capacity(self.files.len());
        for file in &self.files {
            let item = match self.format {
                Format::Gguf => &meta,
                Format::Tzf if meta.is_dir() => &path
                    .join(file.name)
                    .symlink_metadata()
                    .map_err(|_| invalid())?,
                Format::Tzf => return Err(invalid()),
            };
            if !item.is_file() || item.len() != file.installed().bytes {
                return Err(invalid());
            }
            times.push(item.modified()?);
        }
        Ok(times)
    }
}

pub fn find(id: &str) -> Result<&'static Model> {
    MODELS
        .iter()
        .find(|m| m.id == id)
        .ok_or_else(|| Error::invalid("Unknown speech model"))
}

pub static MODELS: LazyLock<Vec<Model>> = LazyLock::new(|| {
    let source = include_str!(concat!(env!("OUT_DIR"), "/speech-models.json"));
    serde_json::from_str(source).expect("Invalid built-in speech catalog")
});
