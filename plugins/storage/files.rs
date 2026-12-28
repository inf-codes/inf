//! Only node-owned files. No directory names, paths or file contents leave this module.
use super::Size;
use platform::Directory;
use std::{
    collections::HashSet,
    ffi::OsStr,
    fs::File,
    io::{self, ErrorKind},
    path::Path,
    time::{Duration, Instant},
};

const MAX_ENTRIES: usize = 50_000;
const MAX_DEPTH: usize = 24;

struct FileInfo {
    id: (u64, u64),
    bytes: u64,
    allocated: Option<u64>,
}

enum Entry {
    File(FileInfo),
    Directory,
}

#[cfg(unix)]
mod platform {
    use super::*;
    use rustix::fs::{AtFlags, Dir, FileType, Mode, OFlags, open, openat, statat};
    use std::{os::unix::ffi::OsStrExt, os::unix::io::OwnedFd};

    pub(super) struct Directory(OwnedFd);

    pub(super) fn identity(file: &File) -> io::Result<(u64, u64)> {
        use std::os::unix::fs::MetadataExt;
        let meta = file.metadata()?;
        Ok((meta.dev(), meta.ino()))
    }

    const FLAGS: OFlags = OFlags::RDONLY
        .union(OFlags::DIRECTORY)
        .union(OFlags::CLOEXEC)
        .union(OFlags::NOFOLLOW);

    impl Directory {
        pub(super) fn open(path: &Path) -> io::Result<Self> {
            Ok(Self(open(path, FLAGS, Mode::empty())?))
        }

        pub(super) fn child(&self, name: &OsStr) -> io::Result<Self> {
            Ok(Self(openat(&self.0, name, FLAGS, Mode::empty())?))
        }

        pub(super) fn entry(&self, name: &OsStr) -> io::Result<Entry> {
            let stat = statat(&self.0, name, AtFlags::SYMLINK_NOFOLLOW)?;
            match FileType::from_raw_mode(stat.st_mode) {
                FileType::Directory => Ok(Entry::Directory),
                FileType::RegularFile => Ok(Entry::File(FileInfo {
                    id: (stat.st_dev as u64, stat.st_ino),
                    bytes: stat.st_size as u64,
                    allocated: Some(stat.st_blocks as u64 * 512),
                })),
                _ => Err(ErrorKind::InvalidData.into()),
            }
        }

        pub(super) fn visit(&self, mut next: impl FnMut(&OsStr) -> bool) -> io::Result<()> {
            for item in Dir::read_from(&self.0)? {
                let item = item?;
                let name = item.file_name().to_bytes();
                if name != b"." && name != b".." && !next(OsStr::from_bytes(name)) {
                    break;
                }
            }
            Ok(())
        }
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::{fs, os::windows::fs::OpenOptionsExt, path::PathBuf};
    use winapi_util::file::information;

    pub(super) fn identity(file: &File) -> io::Result<(u64, u64)> {
        let info = information(file)?;
        Ok((info.volume_serial_number(), info.file_index()))
    }

    pub(super) struct Directory {
        path: PathBuf,
        // Hold the directory without FILE_SHARE_DELETE during traversal.
        _guard: File,
    }

    fn inspect(path: &Path, directory: bool) -> io::Result<(File, winapi_util::file::Information)> {
        let handle = File::options()
            .access_mode(0)
            .share_mode(if directory { 3 } else { 7 })
            // FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT
            .custom_flags(0x02000000 | 0x00200000)
            .open(path)?;
        let info = information(&handle)?;
        if info.file_attributes() & 0x400 != 0 {
            return Err(ErrorKind::InvalidData.into());
        }
        Ok((handle, info))
    }

    impl Directory {
        pub(super) fn open(path: &Path) -> io::Result<Self> {
            let (handle, info) = inspect(path, true)?;
            if info.file_attributes() & 0x10 == 0 {
                return Err(ErrorKind::InvalidData.into());
            }
            Ok(Self {
                path: path.into(),
                _guard: handle,
            })
        }

        pub(super) fn child(&self, name: &OsStr) -> io::Result<Self> {
            Self::open(&self.path.join(name))
        }

        pub(super) fn entry(&self, name: &OsStr) -> io::Result<Entry> {
            let (_, info) = inspect(&self.path.join(name), false)?;
            if info.file_attributes() & 0x10 != 0 {
                return Ok(Entry::Directory);
            }
            Ok(Entry::File(FileInfo {
                id: (info.volume_serial_number(), info.file_index()),
                bytes: info.file_size(),
                allocated: None,
            }))
        }

        pub(super) fn visit(&self, mut next: impl FnMut(&OsStr) -> bool) -> io::Result<()> {
            for item in fs::read_dir(&self.path)? {
                if !next(&item?.file_name()) {
                    break;
                }
            }
            Ok(())
        }
    }
}

// The path comes from Store::open, never from an action or a project. Check
// each component below the configured app home, even for the folder action.
fn with_root<T>(
    path: &Path,
    lease: &File,
    f: impl FnOnce(&Directory) -> io::Result<T>,
) -> io::Result<T> {
    let home = path.ancestors().nth(3).ok_or(ErrorKind::InvalidInput)?;
    let home_dir = Directory::open(home)?;
    let groups = home_dir.child(OsStr::new("groups"))?;
    let group = groups.child(
        path.parent()
            .and_then(Path::file_name)
            .ok_or(ErrorKind::InvalidInput)?,
    )?;
    let node = group.child(path.file_name().ok_or(ErrorKind::InvalidInput)?)?;
    // A replacement directory must not redirect a live node to another group.
    let id = platform::identity(lease)?;
    if !matches!(node.entry(OsStr::new("server.lock"))?, Entry::File(file) if file.id == id) {
        return Err(ErrorKind::InvalidData.into());
    }
    f(&node)
}

pub(super) fn verify(path: &Path, lease: &File) -> io::Result<()> {
    with_root(path, lease, |root| {
        if !matches!(root.entry(OsStr::new("state.sqlite3"))?, Entry::File(_)) {
            return Err(ErrorKind::InvalidData.into());
        }
        Ok(())
    })
}

struct Scan {
    seen: HashSet<(u64, u64)>,
    allocated: Option<u64>,
    remaining: usize,
    deadline: Instant,
}

impl Scan {
    fn record(&mut self, bucket: &mut Size, file: FileInfo) {
        if self.seen.insert(file.id) {
            bucket.bytes += file.bytes;
            bucket.count += 1;
            self.allocated = self.allocated.zip(file.allocated).map(|(a, b)| a + b);
        }
    }

    fn tree(&mut self, parent: &Directory, name: &str) -> Size {
        let mut size = Size::default();
        match parent.child(OsStr::new(name)) {
            Ok(dir) => self.walk(&dir, &mut size, MAX_DEPTH),
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(_) => size.partial = true,
        }
        size
    }

    fn walk(&mut self, dir: &Directory, size: &mut Size, depth: usize) {
        let result = dir.visit(|name| {
            if self.remaining == 0 || Instant::now() >= self.deadline {
                size.partial = true;
                return false;
            }
            self.remaining -= 1;
            match dir.entry(name) {
                Ok(Entry::File(file)) => self.record(size, file),
                Ok(Entry::Directory) if depth > 0 => match dir.child(name) {
                    Ok(child) => self.walk(&child, size, depth - 1),
                    Err(_) => size.partial = true,
                },
                _ => size.partial = true,
            }
            true
        });
        size.partial |= result.is_err();
    }
}

pub(super) struct Files {
    pub database: Size,
    pub artifacts: Size,
    pub browser: Size,
    pub allocated: Option<u64>,
}

pub(super) fn measure(path: &Path, lease: &File) -> io::Result<Files> {
    with_root(path, lease, |root| {
        let mut scan = Scan {
            seen: HashSet::new(),
            allocated: Some(0),
            remaining: MAX_ENTRIES,
            deadline: Instant::now() + Duration::from_secs(2),
        };
        let mut database = Size::default();
        for name in [
            "state.sqlite3",
            "state.sqlite3-wal",
            "state.sqlite3-shm",
            "state.sqlite3-journal",
            "server.lock",
        ] {
            match root.entry(OsStr::new(name)) {
                Ok(Entry::File(file)) => scan.record(&mut database, file),
                Err(e) if e.kind() == ErrorKind::NotFound && name != "state.sqlite3" => {}
                _ => database.partial = true,
            }
        }
        Ok(Files {
            database,
            artifacts: scan.tree(root, "threads"),
            browser: scan.tree(root, "browser"),
            allocated: scan.allocated,
        })
    })
}
