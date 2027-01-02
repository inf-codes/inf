use super::catalog::{Content, Download, Format, Model};
use crate::database::{id, private_directory};
use anyhow::{Result, ensure};
use flate2::read::GzDecoder;
use ring::digest::{Context, SHA256};
use std::{
    fmt::Write as _,
    fs::{self, File},
    io::{Read, Write},
    path::Path,
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};

// Keep a lease through publication, even if a background task outlives its Core.
pub fn lease(path: &Path) -> Result<File> {
    let dir = path.parent().expect("model directory");
    private_directory(dir)?;
    let lock = path.with_extension("lock");
    ensure!(!lock.is_symlink());
    let file = File::options()
        .write(true)
        .create(true)
        .truncate(false)
        .open(lock)?;
    file.try_lock()?;
    Ok(file)
}

// A bounded streaming hash is used both on transfer and on first model load.
struct Verification {
    file: Content,
    hash: Context,
    bytes: u64,
}

impl Verification {
    fn new(file: Content) -> Self {
        Self {
            file,
            hash: Context::new(&SHA256),
            bytes: 0,
        }
    }

    fn update(&mut self, data: &[u8]) -> Result<()> {
        self.bytes += data.len() as u64;
        ensure!(self.bytes <= self.file.bytes);
        self.hash.update(data);
        Ok(())
    }

    fn finish(self) -> Result<()> {
        ensure!(self.bytes == self.file.bytes);
        let mut digest = String::with_capacity(64);
        for byte in self.hash.finish().as_ref() {
            write!(digest, "{byte:02x}")?;
        }
        ensure!(digest == self.file.digest);
        Ok(())
    }
}

pub fn verify(path: &Path, weights: Content) -> Result<()> {
    let meta = path.symlink_metadata()?;
    ensure!(meta.is_file() && meta.len() == weights.bytes);
    let mut verification = Verification::new(weights);
    let mut file = File::open(path)?;
    let mut buffer = vec![0; 128 * 1024];
    loop {
        let n = file.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        verification.update(&buffer[..n])?;
    }
    verification.finish()
}

pub async fn run(model: &Model, path: &Path, received: &AtomicU64) -> Result<()> {
    let client = reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(30))
        .timeout(Duration::from_secs(3600))
        .build()?;
    // An interrupted download stays separate from every usable or retried model.
    let stage = path.with_extension(format!("{}.partial", id()));
    if model.format == Format::Tzf {
        fs::create_dir(&stage)?;
    }
    for &source in &model.files {
        let target = match model.format {
            Format::Gguf => stage.clone(),
            Format::Tzf => stage.join(source.name),
        };
        transfer(&client, source, &target, received).await?;
    }
    model.modified(&stage)?;
    ensure!(!path.is_symlink() && !path.try_exists()?);
    fs::rename(&stage, path)?;
    Ok(())
}

async fn transfer(
    client: &reqwest::Client,
    source: Download,
    path: &Path,
    received: &AtomicU64,
) -> Result<()> {
    let mut response = client.get(source.url).send().await?.error_for_status()?;
    ensure!(response.status() == reqwest::StatusCode::OK);
    ensure!(response.content_length().is_none_or(|n| n == source.bytes));
    let mut out = File::create_new(path)?;
    let mut verification = Verification::new(Content {
        bytes: source.bytes,
        digest: source.digest,
    });
    let mut compressed = Vec::new();
    while let Some(bytes) = response.chunk().await? {
        verification.update(&bytes)?;
        if source.gzip.is_some() {
            compressed.extend_from_slice(&bytes);
        } else {
            out.write_all(&bytes)?;
        }
        received.fetch_add(bytes.len() as u64, Ordering::Relaxed);
    }
    verification.finish()?;
    if let Some(content) = source.gzip {
        unpack(&compressed, content, &mut out)?;
    }
    out.sync_all()?;
    Ok(())
}

// Verify the compressed file before parsing it and limit expansion to the
// separately pinned size. The installed bytes have their own digest.
fn unpack(bytes: &[u8], content: Content, out: &mut impl Write) -> Result<()> {
    let mut reader = GzDecoder::new(bytes);
    let mut verification = Verification::new(content);
    let mut buffer = vec![0; 128 * 1024];
    loop {
        let n = reader.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        verification.update(&buffer[..n])?;
        out.write_all(&buffer[..n])?;
    }
    verification.finish()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn packed_weights_require_the_installed_length_and_digest() {
        let content = Content {
            bytes: 3,
            digest: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        };
        let mut writer = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        writer.write_all(b"abc").unwrap();
        let bytes = writer.finish().unwrap();
        let mut out = Vec::new();
        unpack(&bytes, content, &mut out).unwrap();
        assert_eq!(out, b"abc");
        for invalid in [
            Content {
                bytes: 2,
                ..content
            },
            Content {
                bytes: 4,
                ..content
            },
            Content {
                digest: "unexpected",
                ..content
            },
        ] {
            let mut out = Vec::new();
            assert!(unpack(&bytes, invalid, &mut out).is_err());
            assert!(out.len() as u64 <= invalid.bytes);
        }
        assert!(unpack(&bytes[..bytes.len() - 1], content, &mut Vec::new()).is_err());
    }

    #[test]
    fn only_a_complete_matching_stream_passes() {
        let fixture = || {
            Verification::new(Content {
                bytes: 3,
                digest: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            })
        };
        let mut valid = fixture();
        valid.update(b"a").unwrap();
        valid.update(b"bc").unwrap();
        valid.finish().unwrap();
        for data in [b"ab".as_slice(), b"abd"] {
            let mut bad = fixture();
            bad.update(data).unwrap();
            assert!(bad.finish().is_err());
        }
        assert!(fixture().update(b"abcd").is_err());
    }
}
