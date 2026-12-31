use super::{Binding, Core, Result, Source};
use crate::resources::Binaries;
use rusqlite::Connection;
use std::{collections::BTreeMap, path::PathBuf};

// PATH is useful as a hint in Settings, but may point into a workspace.
// Only inspect standard installation directories for unattended binding.
#[cfg(unix)]
fn installed(name: &str) -> Option<PathBuf> {
    let mut bins = Vec::new();
    let mut packages = Vec::new();
    if let Some(home) = std::env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .and_then(|path| path.canonicalize().ok())
    {
        bins.extend([".local/bin", ".bun/bin", ".npm-global/bin"].map(|dir| home.join(dir)));
        // nvm exposes the selected Node version on PATH. Only accept that
        // precise installation layout, never a project .bin directory.
        let nvm = home.join(".nvm/versions/node");
        if let Some(paths) = std::env::var_os("PATH")
            && let Some(bin) = std::env::split_paths(&paths).find(|path| {
                let Some(version) = path.parent() else {
                    return false;
                };
                version.parent() == Some(nvm.as_path())
                    && path == &version.join("bin")
                    && version
                        .file_name()
                        .and_then(|v| v.to_str())
                        .and_then(|v| v.strip_prefix('v'))
                        .is_some_and(|v| semver::Version::parse(v).is_ok())
            })
        {
            packages.push(bin.parent()?.join("lib/node_modules"));
            bins.push(bin);
        }
        packages.extend(
            [
                ".local/share/claude/versions",
                ".local/lib/node_modules",
                ".codex/packages/standalone/releases",
                ".bun/install/global/node_modules",
                ".npm-global/lib/node_modules",
            ]
            .map(|dir| home.join(dir)),
        );
    }
    bins.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map(PathBuf::from));
    packages.extend(
        [
            "/opt/homebrew/Cellar",
            "/opt/homebrew/Caskroom",
            "/opt/homebrew/lib/node_modules",
            "/usr/local/Cellar",
            "/usr/local/Caskroom",
            "/usr/local/lib/node_modules",
            "/usr/lib/node_modules",
        ]
        .map(PathBuf::from),
    );

    // Check both the directory containing the command and its resolved
    // target. program_hash also checks the target's ownership and mode.
    let bin = bins
        .iter()
        .find(|dir| dir.join(name).symlink_metadata().is_ok())?;
    super::trusted_ancestors(bin).ok()?;
    let path = bin.join(name).canonicalize().ok()?;
    path.to_str()?;
    (bins.iter().any(|dir| path == dir.join(name))
        || packages.iter().any(|dir| path.starts_with(dir)))
    .then_some(path)
}

// Other platforms need their own executable ownership and ACL checks.
#[cfg(not(unix))]
fn installed(_: &str) -> Option<PathBuf> {
    None
}

fn untouched(db: &Connection, id: &str, name: &str) -> Result<bool> {
    // Revision survives Disconnect. Bindings predating revisions start at zero.
    Ok(Core::enabled(db, id)?
        && Core::binding_revision(db, id)? == 0
        && Binding::read(db, id, name)?.is_none())
}

impl Core {
    pub(crate) fn discover_providers(&self, only: Option<&str>) -> Result<()> {
        if std::env::var("INF_DISABLE_PROVIDER_DISCOVERY").is_ok_and(|value| value == "1") {
            return Ok(());
        }
        // A legacy grant may deliberately allow only some operations. Never
        // replace it, or expand permissions if the file cannot be verified.
        let Ok(grants) = super::owner_grants(&self.0.resources.profile) else {
            return Ok(());
        };
        let bundled: BTreeMap<String, Binaries> = serde_json::from_str(include_str!(concat!(
            env!("OUT_DIR"),
            "/provider-discovery.json"
        )))?;
        for (id, tools) in bundled {
            if only.is_some_and(|target| target != id)
                || !self.0.plugins.contains_key(&id)
                || grants.iter().any(|grant| grant.plugin == id)
            {
                continue;
            }
            let Some(plugin) = self.0.plugins.get(&id) else {
                continue;
            };
            if plugin.unified || plugin.installed_tools() != Some(&tools) {
                continue;
            }
            for (name, tool) in tools {
                if !tool.auto_discover
                    || tool.source != Source::Installed
                    || !untouched(&*self.0.db.read()?, &id, &name)?
                {
                    continue;
                }
                let Some(path) = installed(&name) else {
                    continue;
                };
                // No subprocesses, and no SQLite lock while hashing. An
                // unreadable, unsafe or concurrently removed CLI is optional.
                let Ok(binding) = Binding::prepare(plugin.version(), path, &tool) else {
                    continue;
                };
                self.0.db.write(|db| {
                    if untouched(db, &id, &name)? {
                        binding.store(db, &id, &name)?;
                    }
                    Ok(())
                })?;
            }
        }
        Ok(())
    }
}
