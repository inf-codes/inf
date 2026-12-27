use super::catalog::Model;
use crate::storage;
use anyhow::{Result, ensure};
use ring::digest::{Context, SHA256};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::Path,
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};
use tokio::sync::oneshot;

// Several server processes can share INF_CODES_HOME. Keep a lease through the
// last rename, including when a cancelled worker is still closing its file.
pub fn lease(path: &Path) -> Result<File> {
    let dir = path.parent().expect("model directory");
    storage::private_dir(dir)?;
    ensure!(dir.symlink_metadata()?.is_dir());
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

pub fn move_to_trash(path: &Path) -> Result<()> {
    ensure!(path.is_absolute() && path.symlink_metadata()?.is_file());
    #[cfg(target_os = "macos")]
    ensure!(
        std::process::Command::new("/usr/bin/trash")
            .arg(path)
            .output()?
            .status
            .success()
    );
    #[cfg(any(windows, target_os = "linux"))]
    trash::delete(path)?;
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    anyhow::bail!("no system trash");
    Ok(())
}

// Apply the same size and SHA-256 checks to the network stream and to files
// reopened after a restart. No model-sized buffers are allocated.
struct Verification<'a> {
    model: &'a Model,
    hash: Context,
    bytes: u64,
}

impl<'a> Verification<'a> {
    fn new(model: &'a Model) -> Self {
        Self {
            model,
            hash: Context::new(&SHA256),
            bytes: 0,
        }
    }

    fn update(&mut self, data: &[u8]) -> Result<()> {
        self.bytes += data.len() as u64;
        ensure!(self.bytes <= self.model.bytes);
        self.hash.update(data);
        Ok(())
    }

    fn finish(self) -> Result<()> {
        ensure!(self.bytes == self.model.bytes);
        ensure!(hex::encode(self.hash.finish()) == self.model.digest);
        Ok(())
    }
}

pub fn verify(path: &Path, model: &Model) -> Result<()> {
    let metadata = path.symlink_metadata()?;
    ensure!(metadata.is_file() && metadata.len() == model.bytes);
    let mut verification = Verification::new(model);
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

async fn receive(model: &Model, stage: &Path, received: &AtomicU64) -> Result<()> {
    // Use the same rustls provider as the relay, including before its first connection.
    #[expect(
        deprecated,
        reason = "The workspace uses ring for rustls, including the relay client"
    )]
    let _ = rustls::crypto::ring::default_provider().install_default();
    let client = reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(30))
        .timeout(Duration::from_secs(3600))
        .build()?;
    let mut response = client.get(model.url).send().await?.error_for_status()?;
    ensure!(response.status() == reqwest::StatusCode::OK);
    ensure!(response.content_length().is_none_or(|n| n == model.bytes));

    let mut file = File::create_new(stage)?;
    let mut verification = Verification::new(model);
    while let Some(bytes) = response.chunk().await? {
        verification.update(&bytes)?;
        file.write_all(&bytes)?;
        received.store(verification.bytes, Ordering::Relaxed);
    }
    verification.finish()?;
    file.sync_all()?;
    Ok(())
}

pub fn run(
    model: &Model,
    path: &Path,
    received: &AtomicU64,
    cancel: oneshot::Receiver<()>,
) -> Result<()> {
    let stage = path.with_extension("partial");
    if stage.try_exists()? {
        // A crash before publication must not make a partial model selectable.
        move_to_trash(&stage)?;
    }
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let result = runtime.block_on(async {
        tokio::select! {
            biased;
            _ = cancel => Ok(()),
            result = receive(model, &stage, received) => {
                result?;
                ensure!(!path.try_exists()?);
                fs::rename(&stage, path)?;
                Ok(())
            }
        }
    });
    if stage.try_exists()? {
        move_to_trash(&stage)?;
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_complete_matching_stream_passes() {
        let fixture = Model {
            bytes: 3,
            digest: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            ..super::super::catalog::MODELS[0]
        };
        let mut valid = Verification::new(&fixture);
        valid.update(b"a").unwrap();
        valid.update(b"bc").unwrap();
        valid.finish().unwrap();

        for data in [b"ab".as_slice(), b"abd"] {
            let mut bad = Verification::new(&fixture);
            bad.update(data).unwrap();
            assert!(bad.finish().is_err());
        }
        let mut oversized = Verification::new(&fixture);
        assert!(oversized.update(b"abcd").is_err());
    }
}
