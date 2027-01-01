//! Only regular files named and hashed in the manifest can reach disk.
//! No archive member name, link, mode or ownership is passed to an unpacker.
use super::{Artifact, Format, digest, invalid};
use crate::{Error, Result};
use flate2::read::GzDecoder;
use std::{
    collections::BTreeMap,
    io::{Cursor, Read},
};

const EXPANDED: u64 = 256 * 1024 * 1024;
const MAX_ENTRIES: usize = 4096;

pub(super) struct Member {
    pub bytes: Vec<u8>,
    #[cfg(unix)]
    pub executable: bool,
}

pub(super) fn verified(pkg: &Artifact, bytes: &[u8]) -> Result<BTreeMap<String, Member>> {
    if bytes.len() as u64 != pkg.bytes || digest(bytes) != pkg.sha256 {
        return Err(invalid());
    }
    let mut files = BTreeMap::new();
    let mut remaining = EXPANDED;
    let mut accept = |path: &str, size: u64, _mode: u32, reader: &mut dyn Read| -> Result<()> {
        let path = if let Some(prefix) = &pkg.prefix {
            let Some(name) = path.strip_prefix(prefix).and_then(|p| p.strip_prefix('/')) else {
                return Ok(());
            };
            name
        } else {
            path
        };
        let Some(expected) = pkg.files.get(path) else {
            return Ok(());
        };
        if files.contains_key(path) || size > remaining {
            return Err(invalid());
        }
        let mut bytes = Vec::new();
        reader
            .take(size + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| invalid())?;
        if bytes.len() as u64 != size || digest(&bytes) != *expected {
            return Err(invalid());
        }
        remaining -= size;
        files.insert(
            path.to_owned(),
            Member {
                bytes,
                #[cfg(unix)]
                executable: path == pkg.executable || _mode & 0o111 != 0,
            },
        );
        Ok(())
    };
    match pkg.format {
        Format::TarGz => {
            let mut archive = tar::Archive::new(GzDecoder::new(bytes).take(EXPANDED));
            for (index, entry) in archive.entries().map_err(|_| invalid())?.enumerate() {
                if index >= MAX_ENTRIES {
                    return Err(invalid());
                }
                let mut entry = entry.map_err(|_| invalid())?;
                let kind = entry.header().entry_type();
                if kind.is_dir() {
                    continue;
                }
                if !kind.is_file() {
                    return Err(invalid());
                }
                let path = entry.path_bytes().into_owned();
                let path = std::str::from_utf8(&path).map_err(|_| invalid())?;
                accept(
                    path,
                    entry.size(),
                    entry.header().mode().map_err(|_| invalid())?,
                    &mut entry,
                )?;
            }
        }
        Format::Zip => {
            let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| invalid())?;
            if archive.len() > MAX_ENTRIES {
                return Err(invalid());
            }
            for index in 0..archive.len() {
                let mut entry = archive.by_index(index).map_err(|_| invalid())?;
                if entry.is_dir() {
                    continue;
                }
                if !entry.is_file() || entry.is_symlink() {
                    return Err(invalid());
                }
                let path = entry.name().map_err(|_| invalid())?.into_owned();
                accept(
                    &path,
                    entry.size(),
                    entry.unix_mode().unwrap_or_default(),
                    &mut entry,
                )?;
            }
        }
    }
    if files.len() != pkg.files.len() {
        return Err(Error::new(
            "binary_package",
            "The package is missing required files",
        ));
    }
    Ok(files)
}
