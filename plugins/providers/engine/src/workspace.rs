//! Pin each parent while descending. Checking a canonical path and opening
//! it later would let a concurrent workspace edit redirect a read.
use crate::MAX_ATTACHMENT_BYTES;
use std::{fs::File, io, path::Path};

fn component(name: &str) -> io::Result<()> {
    if name.is_empty() || matches!(name, "." | "..") || name.contains(['/', '\\', ':', '\0']) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    Ok(())
}

type Entry = Option<(String, bool)>;

#[cfg(unix)]
pub struct Folder(File);

#[cfg(unix)]
impl Folder {
    fn flags() -> rustix::fs::OFlags {
        use rustix::fs::OFlags;
        OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK
    }

    pub fn open(root: &Path) -> io::Result<Self> {
        use rustix::fs::{Mode, OFlags, open, openat};
        let flags = Self::flags() | OFlags::DIRECTORY;
        if !root.is_absolute() {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let mut fd = open("/", flags, Mode::empty())?;
        for component in root.iter().skip(1) {
            fd = openat(&fd, component, flags, Mode::empty())?;
        }
        Ok(Self(fd.into()))
    }

    pub fn child(&self, name: &str) -> io::Result<Self> {
        component(name)?;
        use rustix::fs::{Mode, OFlags, openat};
        Ok(Self(
            openat(
                &self.0,
                name,
                Self::flags() | OFlags::DIRECTORY,
                Mode::empty(),
            )?
            .into(),
        ))
    }

    pub fn entries(&self) -> io::Result<impl Iterator<Item = Entry>> {
        use rustix::fs::{AtFlags, Dir, FileType, statat};
        let entries = Dir::read_from(&self.0)?;
        Ok(entries.map(|entry| {
            let item = entry.ok()?;
            let name = item.file_name().to_str().ok()?;
            if name == "." || name == ".." {
                return None;
            }
            let meta = statat(&self.0, name, AtFlags::SYMLINK_NOFOLLOW).ok()?;
            let directory = match FileType::from_raw_mode(meta.st_mode) {
                FileType::Directory => true,
                FileType::RegularFile
                    if meta.st_nlink == 1 && meta.st_size <= MAX_ATTACHMENT_BYTES as i64 =>
                {
                    false
                }
                _ => return None,
            };
            Some((name.to_owned(), directory))
        }))
    }

    pub fn file(&self, name: &str) -> io::Result<File> {
        component(name)?;
        use rustix::fs::{Mode, openat};
        use std::os::unix::fs::MetadataExt;
        let file: File = openat(&self.0, name, Self::flags(), Mode::empty())?.into();
        let meta = file.metadata()?;
        if !meta.is_file() || meta.nlink() != 1 {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        Ok(file)
    }
}

#[cfg(windows)]
pub struct Folder {
    path: std::path::PathBuf,
    _guard: File,
}

#[cfg(windows)]
impl Folder {
    fn checked(path: &Path, directory: bool) -> io::Result<File> {
        use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
        // Open the reparse point itself. Deny rename, deletion and writing
        // while we use the parent name for enumeration and child opens.
        let file = File::options()
            .read(true)
            .share_mode(0x1)
            .custom_flags(0x00200000 | 0x02000000)
            .open(path)?;
        let meta = file.metadata()?;
        let canonical = path.canonicalize()?;
        // User configuration roots can use normal drive-letter syntax,
        // whereas canonicalize returns a verbatim Windows path.
        let same_path = canonical == path
            || canonical
                .to_str()
                .and_then(|value| value.strip_prefix(r"\\?\"))
                .is_some_and(|value| Path::new(value) == path);
        if meta.file_attributes() & 0x400 != 0
            || meta.is_dir() != directory
            || (!directory && !meta.is_file())
            || !same_path
        {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        Ok(file)
    }

    pub fn open(path: &Path) -> io::Result<Self> {
        Ok(Self {
            path: path.into(),
            _guard: Self::checked(path, true)?,
        })
    }

    pub fn child(&self, name: &str) -> io::Result<Self> {
        component(name)?;
        Self::open(&self.path.join(name))
    }

    pub fn entries(&self) -> io::Result<impl Iterator<Item = Entry>> {
        use std::os::windows::fs::MetadataExt;
        Ok(self.path.read_dir()?.map(|entry| {
            let entry = entry.ok()?;
            let meta = entry.metadata().ok()?;
            if meta.file_attributes() & 0x400 != 0
                || !(meta.is_dir() || (meta.is_file() && meta.len() <= MAX_ATTACHMENT_BYTES as u64))
            {
                return None;
            }
            Some((entry.file_name().into_string().ok()?, meta.is_dir()))
        }))
    }

    pub fn file(&self, name: &str) -> io::Result<File> {
        component(name)?;
        Self::checked(&self.path.join(name), false)
    }
}
