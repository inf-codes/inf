//! The standalone TinyASR filter accepts standard little-endian PCM. Its
//! executable and model paths are owned by this computer, never by a client.
use super::{catalog::Gzip, download, local::Transcript};
use ring::digest::{self, SHA256};
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Stdio,
    sync::OnceLock,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
};
use transcribe_cpp::CancelToken;

const VERSION: &str = include_str!("engine/version.txt");
const MAX_OUTPUT: u64 = 32768 * 4;

struct Engine {
    path: PathBuf,
    hash: digest::Digest,
}

fn binary(path: &Path) -> Option<Vec<u8>> {
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() > 16 * 1024 * 1024 {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o111 == 0 {
            return None;
        }
    }
    fs::read(path).ok()
}

// Apple signing replaces the build-time Mach-O signature. Only accept that
// variant as sealed nested code inside the verified desktop app.
#[cfg(target_os = "macos")]
fn signed_bundle(exe: &Path) -> bool {
    if !exe.ends_with("Contents/MacOS/inf-codes-desktop") {
        return false;
    }
    let Some(app) = exe.ancestors().nth(3) else {
        return false;
    };
    app.extension().is_some_and(|ext| ext == "app")
        && std::process::Command::new("/usr/bin/codesign")
            .args([
                "--verify",
                "--deep",
                "--strict",
                "-R=identifier \"codes.inf.desktop\"",
            ])
            .arg(app)
            .env_clear()
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
}

impl Engine {
    fn bundled() -> Option<Self> {
        let expected = env!("INF_TINYASR_SHA256");
        if expected.is_empty() {
            return None;
        }
        let exe = env::current_exe().ok()?;
        let path = exe.with_file_name(format!("inf-codes-tinyasr{}", env::consts::EXE_SUFFIX));
        let bytes = binary(&path)?;
        let hash = digest::digest(&SHA256, &bytes);
        let trusted = hex::encode(hash.as_ref()) == expected;
        #[cfg(target_os = "macos")]
        let trusted = trusted || signed_bundle(&exe);
        let marker = VERSION.trim().as_bytes();
        (trusted && bytes.windows(marker.len()).any(|part| part == marker))
            .then_some(Self { path, hash })
    }

    fn current(&self) -> bool {
        binary(&self.path)
            .is_some_and(|bytes| digest::digest(&SHA256, &bytes).as_ref() == self.hash.as_ref())
    }
}

fn engine() -> Option<&'static Engine> {
    static ENGINE: OnceLock<Option<Engine>> = OnceLock::new();
    ENGINE.get_or_init(Engine::bundled).as_ref()
}

pub fn available() -> bool {
    engine().is_some_and(Engine::current)
}

pub fn transcribe(
    pack: &Path,
    files: [Gzip; 3],
    pcm: &[f32],
    language: Option<&str>,
    cancel: &CancelToken,
) -> Transcript {
    let engine = engine().ok_or("model_load")?;
    let mut command = Command::new(&engine.path);
    command
        .current_dir(engine.path.parent().ok_or("model_load")?)
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        command.creation_flags(0x08000000);
        if let Some(root) = env::var_os("SystemRoot") {
            command.env("SystemRoot", root);
        }
    }
    for file in files {
        let path = pack.join(file.filename);
        download::verify(&path, file.bytes, file.digest).map_err(|_| "model_invalid")?;
        command.arg(path);
    }
    if let Some(language) = language {
        command.arg(language);
    }
    if cancel.is_cancelled() {
        return Err("timeout");
    }
    if !engine.current() {
        return Err("model_load");
    }

    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| "failed")?
        .block_on(async {
            let mut child = command.spawn().map_err(|_| "model_load")?;
            let mut input = child.stdin.take().ok_or("failed")?;
            let output = child.stdout.take().ok_or("failed")?;
            let run = async {
                for part in pcm.chunks(4096) {
                    let bytes: Vec<_> = part.iter().flat_map(|x| x.to_le_bytes()).collect();
                    input.write_all(&bytes).await.map_err(|_| "failed")?;
                }
                drop(input);
                let mut bytes = Vec::new();
                output
                    .take(MAX_OUTPUT + 1)
                    .read_to_end(&mut bytes)
                    .await
                    .map_err(|_| "failed")?;
                if bytes.len() as u64 > MAX_OUTPUT {
                    return Err("failed");
                }
                match child.wait().await.map_err(|_| "failed")?.code() {
                    Some(0) => {
                        let text = String::from_utf8(bytes).map_err(|_| "failed")?;
                        if text.trim().is_empty() {
                            Err("invalid_audio")
                        } else if text.chars().count() > 32768 {
                            Err("failed")
                        } else {
                            Ok(text)
                        }
                    }
                    Some(2) => Err("invalid_audio"),
                    Some(3) => Err("model_load"),
                    Some(4) => Err("language_mismatch"),
                    _ => Err("failed"),
                }
            };
            let cancelled = async {
                while !cancel.is_cancelled() {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
            };
            tokio::select! {
                result = run => result,
                _ = cancelled => {
                    let _ = child.kill().await;
                    Err("timeout")
                }
            }
        })
}
