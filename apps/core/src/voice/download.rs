use super::catalog::Download;
use crate::database::{id, private_directory};
use anyhow::{Result, ensure};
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
    file: Download,
    hash: Context,
    bytes: u64,
}

impl Verification {
    fn new(file: Download) -> Self {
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

pub fn verify(path: &Path, weights: Download) -> Result<()> {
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

pub async fn run(source: Download, path: &Path, received: &AtomicU64) -> Result<()> {
    let client = reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(30))
        .timeout(Duration::from_secs(3600))
        .build()?;
    let mut response = client.get(source.url).send().await?.error_for_status()?;
    ensure!(response.status() == reqwest::StatusCode::OK);
    ensure!(response.content_length().is_none_or(|n| n == source.bytes));

    // An interrupted download stays separate from every usable or retried model.
    let stage = path.with_extension(format!("{}.partial", id()));
    let mut out = File::create_new(&stage)?;
    let mut verification = Verification::new(source);
    while let Some(bytes) = response.chunk().await? {
        verification.update(&bytes)?;
        out.write_all(&bytes)?;
        received.store(verification.bytes, Ordering::Relaxed);
    }
    verification.finish()?;
    out.sync_all()?;
    drop(out);
    ensure!(!path.is_symlink() && !path.try_exists()?);
    fs::rename(&stage, path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_complete_matching_stream_passes() {
        let fixture = || {
            Verification::new(Download {
                bytes: 3,
                digest: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
                url: "",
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
