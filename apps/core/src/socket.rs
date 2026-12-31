//! Local CLI endpoint. The Core holding the profile lock publishes a fresh
//! socket on every startup, so a crash never requires reusing an old socket.
use crate::{Core, Error, Result};
use std::path::Path;

#[cfg(not(unix))]
impl Core {
    pub fn listen(&self, _profile: &Path) -> Result<()> {
        Err(Error::new("unsupported", "Local sockets require Unix"))
    }
}

#[cfg(unix)]
mod unix {
    use super::*;
    use std::{
        fs::{self, DirBuilder, OpenOptions, Permissions},
        io::{BufReader, ErrorKind, Write},
        os::unix::{
            fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt},
            net::{UnixListener, UnixStream},
        },
        sync::{Arc, Weak},
        thread::{self, JoinHandle},
        time::Duration,
    };

    const MAX_CLIENTS: usize = 32;

    impl Core {
        /// Call once after opening the profile. The listener holds a weak
        /// reference, so stopping the desktop host also releases the profile.
        pub fn listen(&self, profile: &Path) -> Result<()> {
            // Even macOS TMPDIR can exceed sockaddr_un.sun_path's 104 bytes.
            let dir = format!("/tmp/inf-{}", uuid::Uuid::new_v4().simple());
            DirBuilder::new().mode(0o700).create(&dir)?;
            let socket = format!("{dir}/rpc");
            let listener = UnixListener::bind(&socket)?;
            listener.set_nonblocking(true)?;
            publish(profile, &socket, fs::metadata(&dir)?.uid())?;

            let owner = Arc::downgrade(&self.0);
            thread::Builder::new()
                .name("inf-listener".into())
                .spawn(move || accept_clients(listener, owner))?;
            Ok(())
        }
    }

    fn accept_clients(listener: UnixListener, owner: Weak<crate::Inner>) {
        let mut clients: Vec<JoinHandle<()>> = Vec::new();
        while owner.strong_count() > 0 {
            let stream = match listener.accept() {
                Ok((stream, _)) => stream,
                Err(e)
                    if matches!(
                        e.kind(),
                        ErrorKind::Interrupted | ErrorKind::ConnectionAborted
                    ) =>
                {
                    continue;
                }
                Err(e) if e.kind() == ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(25));
                    continue;
                }
                Err(_) => break,
            };
            clients.retain(|client| !client.is_finished());
            if clients.len() == MAX_CLIENTS {
                continue;
            }
            let owner = owner.clone();
            let worker = thread::Builder::new()
                .name("inf-cli".into())
                .spawn(move || {
                    let _ = serve(stream, owner);
                });
            if let Ok(worker) = worker {
                clients.push(worker);
            }
        }
    }

    fn serve(stream: UnixStream, owner: Weak<crate::Inner>) -> Result<()> {
        let timeout = Some(Duration::from_secs(10));
        stream.set_nonblocking(false)?;
        stream.set_read_timeout(timeout)?;
        stream.set_write_timeout(timeout)?;
        if let Some(inner) = owner.upgrade() {
            crate::transport::exchange(&Core(inner), BufReader::new(&stream), &stream, true)?;
        }
        Ok(())
    }

    fn publish(profile: &Path, socket: &str, uid: u32) -> Result<()> {
        let directory = profile.symlink_metadata()?;
        if !directory.is_dir() || directory.uid() != uid || directory.mode() & 0o022 != 0 {
            return Err(Error::invalid(
                "Unsafe profile directory for local endpoint",
            ));
        }
        let path = profile.join("endpoint");
        let mut file = match OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&path)
        {
            Ok(file) => file,
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {
                // A stale endpoint is only a discovery record. Never use its
                // contents as a path or truncate before checking the opened fd.
                let before = path.symlink_metadata()?;
                if !before.is_file() || before.uid() != uid || before.nlink() != 1 {
                    return Err(Error::invalid("Invalid local endpoint file"));
                }
                let file = OpenOptions::new().write(true).open(&path)?;
                let opened = file.metadata()?;
                if (before.dev(), before.ino()) != (opened.dev(), opened.ino())
                    || opened.nlink() != 1
                {
                    return Err(Error::invalid("Local endpoint file changed"));
                }
                file
            }
            Err(e) => return Err(e.into()),
        };
        file.set_permissions(Permissions::from_mode(0o600))?;
        file.write_all(socket.as_bytes())?;
        file.set_len(socket.len() as u64)?;
        file.sync_all()?;
        Ok(())
    }

    #[test]
    fn endpoint_overwrites_stale_records_and_rejects_links() -> Result<()> {
        let profile = std::env::temp_dir().join(format!("inf-endpoint-{}", uuid::Uuid::new_v4()));
        DirBuilder::new().mode(0o700).create(&profile)?;
        let uid = fs::metadata(&profile)?.uid();
        let path = profile.join("endpoint");
        publish(&profile, "/tmp/first/rpc", uid)?;
        publish(&profile, "/tmp/new/rpc", uid)?;
        assert_eq!(fs::read_to_string(&path)?, "/tmp/new/rpc");
        assert_eq!(fs::metadata(&path)?.mode() & 0o777, 0o600);

        let target = profile.join("original");
        fs::rename(&path, &target)?;
        std::os::unix::fs::symlink(&target, &path)?;
        assert!(publish(&profile, "/tmp/other/rpc", uid).is_err());
        fs::rename(&path, profile.join("link"))?;
        fs::hard_link(&target, &path)?;
        assert!(publish(&profile, "/tmp/other/rpc", uid).is_err());
        assert_eq!(fs::read_to_string(target)?, "/tmp/new/rpc");
        Ok(())
    }
}
