use super::catalog::{Download, Gzip, Model, Weights};
use crate::storage;
use anyhow::{Result, ensure};
use flate2::write::GzDecoder;
use ring::digest::{Context, SHA256};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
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

pub fn move_to_trash(path: &Path, model: &Model) -> Result<()> {
    let meta = path.symlink_metadata()?;
    if let Some(files) = model.files() {
        ensure!(meta.is_dir());
        for item in fs::read_dir(path)? {
            let item = item?;
            ensure!(
                item.file_type()?.is_file() && files.iter().any(|f| item.file_name() == f.filename)
            );
        }
    } else {
        ensure!(meta.is_file());
    }
    storage::move_to_trash(path)
}

// Apply the same size and SHA-256 checks to the network stream and to files
// reopened after a restart. No model-sized buffers are allocated.
struct Verification<'a> {
    expected: u64,
    digest: &'a str,
    hash: Context,
    bytes: u64,
}

impl<'a> Verification<'a> {
    fn new(expected: u64, digest: &'a str) -> Self {
        Self {
            expected,
            digest,
            hash: Context::new(&SHA256),
            bytes: 0,
        }
    }

    fn update(&mut self, data: &[u8]) -> Result<()> {
        self.bytes += data.len() as u64;
        ensure!(self.bytes <= self.expected);
        self.hash.update(data);
        Ok(())
    }

    fn finish(self) -> Result<()> {
        ensure!(self.bytes == self.expected);
        ensure!(hex::encode(self.hash.finish()) == self.digest);
        Ok(())
    }
}

pub fn verify(path: &Path, bytes: u64, digest: &str) -> Result<()> {
    let metadata = path.symlink_metadata()?;
    ensure!(metadata.is_file() && metadata.len() == bytes);
    let mut verification = Verification::new(bytes, digest);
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

async fn receive(
    client: &reqwest::Client,
    source: Download,
    out: &mut impl Write,
    received: &AtomicU64,
) -> Result<()> {
    let mut response = client.get(source.url).send().await?.error_for_status()?;
    ensure!(response.status() == reqwest::StatusCode::OK);
    ensure!(response.content_length().is_none_or(|n| n == source.bytes));
    let mut verification = Verification::new(source.bytes, source.digest);
    while let Some(bytes) = response.chunk().await? {
        verification.update(&bytes)?;
        out.write_all(&bytes)?;
        received.fetch_add(bytes.len() as u64, Ordering::Relaxed);
    }
    verification.finish()
}

// Bound expansion independently of the network stream. Gzip header names
// never influence the destination, which always comes from the catalog.
struct Unpacked<W> {
    out: W,
    check: Verification<'static>,
}

impl<W: Write> Write for Unpacked<W> {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        self.check.update(data).map_err(io::Error::other)?;
        self.out.write_all(data)?;
        Ok(data.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        self.out.flush()
    }
}

async fn unpack(
    client: &reqwest::Client,
    file: Gzip,
    stage: &Path,
    received: &AtomicU64,
) -> Result<()> {
    let mut decoder = GzDecoder::new(Unpacked {
        out: File::create_new(stage.join(file.filename))?,
        check: Verification::new(file.bytes, file.digest),
    });
    receive(client, file.source, &mut decoder, received).await?;
    let output = decoder.finish()?;
    output.check.finish()?;
    output.out.sync_all()?;
    Ok(())
}

async fn stage_download(model: &Model, stage: &Path, received: &AtomicU64) -> Result<()> {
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
    if let Weights::Gguf(source) = model.weights {
        let mut file = File::create_new(stage)?;
        receive(&client, source, &mut file, received).await?;
        file.sync_all()?;
    } else if let Some(files) = model.files() {
        fs::create_dir(stage)?;
        for file in files {
            unpack(&client, file, stage, received).await?;
        }
    }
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
        move_to_trash(&stage, model)?;
    }
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let result = runtime.block_on(async {
        tokio::select! {
            biased;
            _ = cancel => Ok(()),
            result = stage_download(model, &stage, received) => {
                result?;
                ensure!(!path.try_exists()?);
                fs::rename(&stage, path)?;
                Ok(())
            }
        }
    });
    if stage.try_exists()? {
        move_to_trash(&stage, model)?;
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_complete_matching_stream_passes() {
        let fixture = || {
            Verification::new(
                3,
                "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            )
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
        let mut oversized = fixture();
        assert!(oversized.update(b"abcd").is_err());
    }

    #[test]
    fn cancellation_before_the_first_request_publishes_nothing() {
        let model = super::super::catalog::find("tinyasr-en-ru-uk").unwrap();
        let path = Path::new("isolated/speech-models/tinyasr-en-ru-uk");
        let (sender, cancel) = oneshot::channel();
        sender.send(()).unwrap();
        let received = AtomicU64::default();
        assert!(!path.exists() && !path.with_extension("partial").exists());
        run(model, path, &received, cancel).unwrap();
        assert_eq!(received.into_inner(), 0);
        assert!(!path.exists() && !path.with_extension("partial").exists());
    }

    #[test]
    fn gzip_expansion_is_bounded_and_hashed_before_publication() {
        use flate2::{Compression, write::GzEncoder};
        let mut input = GzEncoder::new(Vec::new(), Compression::fast());
        input.write_all(b"abc").unwrap();
        let compressed = input.finish().unwrap();
        let mut decoder = GzDecoder::new(Unpacked {
            out: Vec::new(),
            check: Verification::new(
                3,
                "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            ),
        });
        for chunk in compressed.chunks(2) {
            decoder.write_all(chunk).unwrap();
        }
        let output = decoder.finish().unwrap();
        assert_eq!(output.out, b"abc");
        output.check.finish().unwrap();

        let mut bounded = Unpacked {
            out: Vec::new(),
            check: Verification::new(2, ""),
        };
        assert!(bounded.write_all(b"abc").is_err());
        assert!(bounded.out.is_empty());
    }
}
