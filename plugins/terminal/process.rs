use super::output::Output;
use anyhow::Result;
use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use std::{path::Path, sync::Arc, time::Duration};
use tokio::sync::{mpsc, oneshot};

pub(super) enum Input {
    Data(Vec<u8>),
    Resize(PtySize),
}

pub(super) struct Process {
    pub input: mpsc::Sender<Input>,
    // Dropping the tab on the server cancels even a backpressured write.
    _lifetime: oneshot::Sender<()>,
}

struct Shell(Box<dyn Child + Send + Sync>);

impl Drop for Shell {
    fn drop(&mut self) {
        if !matches!(self.0.try_wait(), Ok(Some(_))) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
}

pub(super) fn command(directory: Option<&Path>) -> CommandBuilder {
    let mut command = CommandBuilder::new_default_prog();
    if let Some(dir) = directory.map(Path::to_path_buf).or_else(std::env::home_dir) {
        command.cwd(dir);
    }
    for (name, _) in std::env::vars_os() {
        let key = name.to_string_lossy().to_ascii_uppercase();
        if key.starts_with("INF_CODES_")
            || key.starts_with("TAURI_")
            || matches!(
                key.as_str(),
                "PWD" | "OLDPWD" | "COLUMNS" | "LINES" | "TERM_PROGRAM_VERSION"
            )
        {
            command.env_remove(name);
        }
    }
    command.env("TERM", "xterm-256color");
    command.env("TERM_PROGRAM", "inf.codes");
    command.env("COLORTERM", "truecolor");
    command
}

pub(super) fn spawn(
    cmd: CommandBuilder,
    size: PtySize,
    output: Arc<Output>,
    on_exit: impl FnOnce(u32) + Send + 'static,
) -> Result<Process> {
    let runtime = tokio::runtime::Handle::try_current()?;
    let pair = native_pty_system().openpty(size)?;
    output.resize(size);
    let shell = Shell(pair.slave.spawn_command(cmd)?);
    drop(pair.slave);
    let (input, rx) = mpsc::channel(16);
    let (stop, closed) = oneshot::channel();
    let io = pump(pair.master, rx, output.clone())?;
    runtime.spawn(async move {
        let mut shell = shell;
        let mut io = std::pin::pin!(io);
        let result = tokio::select! {
            biased;
            _ = closed => None,
            result = &mut io => {
                // A Unix PTY may finish just before the child becomes waitable.
                if result.is_ok() {
                    tokio::time::timeout(Duration::from_millis(250), wait(&mut shell)).await.ok()
                } else {
                    None
                }
            },
            code = wait(&mut shell) => {
                // Drain the last bytes, even if a background job inherited the slave.
                let _ = tokio::time::timeout(Duration::from_millis(150), &mut io).await;
                Some(code)
            },
        };
        // Terminating a live child can block. Never stall the network executor.
        if result.is_none() {
            let _ = tokio::task::spawn_blocking(move || drop(shell)).await;
        }
        let code = result.unwrap_or(1);
        output.finish(code);
        on_exit(code);
    });
    Ok(Process {
        input,
        _lifetime: stop,
    })
}

async fn wait(shell: &mut Shell) -> u32 {
    let mut delay = 8;
    loop {
        match shell.0.try_wait() {
            Ok(Some(status)) => return status.exit_code(),
            Ok(None) => {
                tokio::time::sleep(Duration::from_millis(delay)).await;
                delay = (delay * 2).min(500);
            }
            Err(_) => return 1,
        }
    }
}

// One descriptor per shell. Tokio multiplexes idle PTYs with the network, so
// opening hundreds of tabs doesn't also create hundreds of blocked readers.
#[cfg(unix)]
fn pump(
    master: Box<dyn MasterPty + Send>,
    mut rx: mpsc::Receiver<Input>,
    output: Arc<Output>,
) -> Result<impl Future<Output = Result<()>> + Send> {
    use anyhow::Context;
    use rustix::{
        fs::{OFlags, fcntl_getfl, fcntl_setfl},
        io::{read, write},
    };
    use std::{
        io::{self, ErrorKind},
        os::fd::{AsRawFd, RawFd},
        sync::Mutex,
    };
    use tokio::io::unix::AsyncFd;

    struct Pty {
        fd: RawFd,
        master: Mutex<Box<dyn MasterPty + Send>>,
    }

    impl AsRawFd for Pty {
        fn as_raw_fd(&self) -> RawFd {
            self.fd
        }
    }

    let pty = Pty {
        fd: master.as_raw_fd().context("missing PTY descriptor")?,
        master: Mutex::new(master),
    };
    // SAFETY: AsyncFd owns the native master. Its descriptor is fixed at
    // openpty, never replaced or closed until Tokio deregisters it on drop.
    let stream = unsafe { AsyncFd::register(pty) }.map_err(io::Error::from)?;
    fcntl_setfl(&stream, fcntl_getfl(&stream)? | OFlags::NONBLOCK)?;
    Ok(async move {
        let mut block = [0; 8192];
        let mut pending = Vec::new();
        let mut offset = 0;
        loop {
            tokio::select! {
                input = rx.recv(), if pending.is_empty() => match input {
                    None => break,
                    Some(Input::Resize(size)) => {
                        stream.get_ref().master.lock().expect("terminal master").resize(size)?;
                        output.resize(size);
                    }
                    Some(Input::Data(bytes)) => pending = bytes,
                },
                writable = stream.writable(), if !pending.is_empty() => {
                    let mut writable = writable?;
                    match writable.try_io(|s| write(s, &pending[offset..]).map_err(io::Error::from)) {
                        Err(_) => continue,
                        Ok(Err(err)) if err.kind() == ErrorKind::Interrupted => continue,
                        Ok(Ok(0)) => break,
                        Ok(result) => offset += result?,
                    }
                    if offset == pending.len() {
                        pending.clear();
                        offset = 0;
                    }
                }
                ready = stream.readable() => {
                    let mut ready = ready?;
                    match ready.try_io(|s| read(s, &mut block[..]).map_err(io::Error::from)) {
                        Err(_) => continue,
                        Ok(Err(err)) if err.kind() == ErrorKind::Interrupted => continue,
                        Ok(Err(err)) if err.raw_os_error() == Some(rustix::io::Errno::IO.raw_os_error()) => break,
                        Ok(Ok(0)) => break,
                        Ok(result) => output.append(&block[..result?]),
                    }
                }
            }
        }
        Ok(())
    })
}

// portable-pty asks ConPTY to inherit the cursor. A session can start without
// any UI attached. Answer the initial position query once, before user input,
// and keep it out of the replay buffer on every client.
#[cfg(any(windows, test))]
pub(super) fn conpty_start(
    mut reader: impl std::io::Read,
    mut writer: impl std::io::Write,
    output: &Output,
) -> std::io::Result<()> {
    const POSITION: &[u8] = b"\x1b[6n";
    const ATTRIBUTES: &[u8] = b"\x1b[c";
    let mut buffer = [0; 8192];
    let mut end = 0;
    loop {
        let count = reader.read(&mut buffer[end..])?;
        end += count;
        if count == 0 || !POSITION.starts_with(&buffer[..end]) || end == POSITION.len() {
            break;
        }
    }
    let mut data = &buffer[..end];
    if let Some(rest) = data.strip_prefix(POSITION) {
        writer.write_all(b"\x1b[1;1R")?;
        data = rest;
        // Recent console hosts batch a primary device attributes request.
        if let Some(rest) = data.strip_prefix(ATTRIBUTES) {
            writer.write_all(b"\x1b[?1;2c")?;
            data = rest;
        }
    }
    if !data.is_empty() {
        output.append(data);
    }
    Ok(())
}

// ConPTY exposes synchronous Windows pipes. Drain output independently, including
// during ClosePseudoConsole. Keep writes bounded and off the relay's reader.
#[cfg(windows)]
fn pump(
    master: Box<dyn MasterPty + Send>,
    mut rx: mpsc::Receiver<Input>,
    output: Arc<Output>,
) -> Result<impl Future<Output = Result<()>> + Send> {
    use std::io::{Read, Write};
    let mut reader = master.try_clone_reader()?;
    let mut writer = master.take_writer()?;
    let (done, mut eof) = oneshot::channel();
    let (ready, started) = oneshot::channel();
    let geometry = output.clone();
    std::thread::Builder::new()
        .name("terminal-output".into())
        .spawn(move || {
            if conpty_start(&mut reader, &mut writer, &output).is_err() {
                return;
            }
            let _ = ready.send(writer);
            let mut block = [0; 8192];
            while let Ok(size) = reader.read(&mut block) {
                if size == 0 {
                    break;
                }
                output.append(&block[..size]);
            }
            let _ = done.send(());
        })?;
    Ok(async move {
        let mut writer = started.await?;
        let mut master = master;
        loop {
            tokio::select! {
                _ = &mut eof => break,
                input = rx.recv() => match input {
                    Some(Input::Resize(size)) => {
                        master = tokio::task::spawn_blocking(move || {
                            master.resize(size)?;
                            Ok::<_, anyhow::Error>(master)
                        }).await??;
                        geometry.resize(size);
                    }
                    Some(Input::Data(data)) => {
                        writer = tokio::task::spawn_blocking(move || {
                            writer.write_all(&data)?;
                            Ok::<_, std::io::Error>(writer)
                        }).await??;
                    },
                    None => break,
                }
            }
        }
        Ok(())
    })
}
