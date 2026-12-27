use super::dotenv::{self, Edit, Error, Values, Version};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::{Component, Path, PathBuf},
};
use tempfile::NamedTempFile;

const MAX_FILE: u64 = 1024 * 1024;

impl From<io::Error> for Error {
    fn from(_: io::Error) -> Self {
        Self::File
    }
}

pub(super) struct Destination {
    path: PathBuf,
    root: PathBuf,
    version: Version,
    existed: bool,
}

fn path_in(root: &Path, raw: &str) -> Option<PathBuf> {
    if !root.is_absolute()
        || raw.trim() != raw
        || raw.len() > 4096
        || raw.ends_with(['/', '\\'])
        || raw.chars().any(|c| {
            c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
    {
        return None;
    }
    let input = Path::new(raw);
    let relative = if input.is_absolute() {
        // A Windows CLI normally sends a drive path, while canonicalize()
        // returns a verbatim path. Compare components, never string prefixes.
        dunce::simplified(input)
            .strip_prefix(dunce::simplified(root))
            .ok()?
    } else {
        input
    };
    let mut path = root.to_path_buf();
    for component in relative.components() {
        let name = match component {
            Component::CurDir => continue,
            Component::Normal(name) => name.to_str()?,
            _ => return None,
        };
        if name.contains([':', '\\'])
            || name.ends_with(['.', ' '])
            || name.eq_ignore_ascii_case(".git")
        {
            return None;
        }
        path.push(name);
    }
    let name = path.file_name()?.to_str()?;
    if path == root
        || path.to_str()?.len() > 4096
        || !(name == ".env" || name.starts_with(".env.") || name.ends_with(".env"))
    {
        return None;
    }
    Some(path)
}

fn check_directory(root: &Path, path: &Path, create: bool) -> Result<(), Error> {
    if root.canonicalize()? != root || !root.is_dir() {
        return Err(Error::File);
    }
    let mut directory = root.to_path_buf();
    for component in path
        .parent()
        .ok_or(Error::File)?
        .strip_prefix(root)
        .map_err(|_| Error::File)?
    {
        directory.push(component);
        match directory.symlink_metadata() {
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                if !create {
                    return Ok(());
                }
                let mut builder = fs::DirBuilder::new();
                #[cfg(unix)]
                {
                    use std::os::unix::fs::DirBuilderExt;
                    builder.mode(0o700);
                }
                builder.create(&directory)?;
            }
            Ok(meta) if meta.is_dir() => {}
            _ => return Err(Error::File),
        }
        if directory.canonicalize()? != directory {
            return Err(Error::File);
        }
    }
    Ok(())
}

fn read(path: &Path) -> Result<(Option<File>, String), Error> {
    let mut options = File::options();
    options.read(true);
    #[cfg(unix)]
    {
        use rustix::fs::OFlags;
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags((OFlags::NOFOLLOW | OFlags::NONBLOCK).bits() as i32);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ | FILE_SHARE_DELETE.
        // A mandatory byte lock would also block our own verification read.
        options.custom_flags(0x00200000).share_mode(0x1 | 0x4);
    }
    match path.symlink_metadata() {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok((None, String::new())),
        Ok(meta) if meta.is_file() => {}
        _ => return Err(Error::File),
    }
    let file = options.open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() || meta.len() > MAX_FILE {
        return Err(Error::File);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.nlink() != 1 {
            return Err(Error::File);
        }
    }
    let mut text = String::new();
    (&file).take(MAX_FILE + 1).read_to_string(&mut text)?;
    if text.len() as u64 > MAX_FILE {
        return Err(Error::File);
    }
    Ok((Some(file), text))
}

impl Destination {
    pub fn path(&self) -> &Path {
        dunce::simplified(&self.path)
    }

    /// Keep fingerprints of the requested assignments, never the existing
    /// credentials or the rest of the dotenv file, while waiting for the user.
    pub fn prepare(root: PathBuf, raw: &str, names: &[String]) -> Result<Self, Error> {
        let path = path_in(&root, raw).ok_or(Error::File)?;
        check_directory(&root, &path, false)?;
        let (file, text) = read(&path)?;
        Ok(Self {
            path,
            root,
            version: dotenv::version(&text, names)?,
            existed: file.is_some(),
        })
    }

    pub fn write<Guard>(
        &self,
        names: &[String],
        values: &Values,
        authorize: impl Fn() -> Option<Guard>,
    ) -> Result<Edit, Error> {
        // Rebase changes to unrelated lines, but never silently overwrite an
        // edit to a requested assignment or recreate a file the user removed.
        for _ in 0..2 {
            check_directory(&self.root, &self.path, false)?;
            let (original, text) = read(&self.path)?;
            if self.existed && original.is_none() {
                return Err(Error::Conflict);
            }
            #[cfg(unix)]
            if let Some(file) = &original {
                file.try_lock().map_err(|_| Error::Conflict)?;
            }
            let edit = dotenv::reconcile(&text, names, values, &self.version)?;
            if edit.content.len() as u64 > MAX_FILE || authorize().is_none() {
                return Err(Error::File);
            }
            check_directory(&self.root, &self.path, true)?;
            let mut staged = NamedTempFile::new_in(self.path.parent().ok_or(Error::File)?)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                staged
                    .as_file()
                    .set_permissions(fs::Permissions::from_mode(0o600))?;
            }
            staged.write_all(edit.content.as_bytes())?;
            staged.as_file().sync_all()?;
            check_directory(&self.root, &self.path, false)?;
            let (latest, current) = read(&self.path)?;
            if current != text || latest.is_some() != original.is_some() {
                continue;
            }
            staged.reopen()?;
            // Hold the snapshot read guard only for the atomic replacement,
            // so a concurrent disable or turn cancellation cannot slip in.
            let _guard = authorize().ok_or(Error::Conflict)?;
            if original.is_some() {
                staged.persist(&self.path).map_err(|_| Error::File)?;
            } else if let Err(error) = staged.persist_noclobber(&self.path) {
                if error.error.kind() == io::ErrorKind::AlreadyExists {
                    continue;
                }
                return Err(Error::File);
            }
            return Ok(edit);
        }
        Err(Error::Conflict)
    }
}
