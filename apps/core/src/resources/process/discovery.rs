use super::{Binding, Core, Result, Source};
use crate::resources::Binaries;
use rusqlite::Connection;
use semver::Version;
use std::{collections::BTreeMap, path::PathBuf, sync::Arc};

// PATH is useful as a hint in Settings, but may point into a workspace.
// Only inspect standard installation directories for unattended binding.
#[cfg(unix)]
fn installed(name: &str) -> Option<PathBuf> {
    let mut bins = Vec::new();
    let mut packages = Vec::new();
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .and_then(|path| path.canonicalize().ok());
    if let Some(home) = &home {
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
    let command = bin.join(name);
    let link = command.symlink_metadata().ok()?;
    if link.is_symlink() {
        use std::os::unix::fs::MetadataExt;
        // SAFETY: geteuid has no preconditions and returns the effective user ID.
        if link.uid() != 0 && link.uid() != unsafe { libc::geteuid() } {
            return None;
        }
    }
    let path = command.canonicalize().ok()?;
    // Homebrew Cellar binaries retain the command name. npm shims in the
    // same bin directory can legitimately point at scripts such as cli.js.
    if ["/opt/homebrew/Cellar", "/usr/local/Cellar"]
        .iter()
        .any(|dir| path.starts_with(dir))
        && path.file_name()? != name
    {
        return None;
    }
    path.to_str()?;
    // Freehand's installer links ~/.local/bin/freehand into a versioned
    // Python environment. Only accept that launcher's exact target layout.
    let managed_freehand = name == "freehand"
        && home.is_some_and(|home| *bin == home.join(".local/bin"))
        && path
            .strip_prefix(bin.join(".freehand-versions"))
            .ok()
            .and_then(|target| target.to_str())
            .and_then(|target| target.strip_prefix("build."))
            .and_then(|target| target.strip_suffix("/tools/freehand-ai/bin/freehand"))
            .is_some_and(|id| {
                id.len() == 8 && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
            });
    (managed_freehand
        || bins.iter().any(|dir| path == dir.join(name))
        || packages.iter().any(|dir| path.starts_with(dir)))
    .then_some(path)
}

// Other platforms need their own executable ownership and ACL checks.
#[cfg(not(unix))]
fn installed(_: &str) -> Option<PathBuf> {
    None
}

// Check eligibility before hashing, then check the same revision and the full
// executable policy in the write transaction. Disconnect leaves a revision
// but no binding. Older manual bindings predating revisions stay untouched.
fn eligible_revision(
    db: &Connection,
    id: &str,
    name: &str,
    version: &Version,
    prepared: Option<&Binding>,
) -> Result<Option<i64>> {
    if !Core::enabled(db, id)? {
        return Ok(None);
    }
    let revision = Core::binding_revision(db, id)?;
    let Some(current) = Binding::read(db, id, name)? else {
        return Ok((revision == 0).then_some(revision));
    };
    let upgrade = revision > 0
        && Version::parse(&current.version).is_ok_and(|old| old.cmp_precedence(version).is_lt())
        && prepared.is_none_or(|next| {
            current.path.as_os_str() == next.path.as_os_str()
                && current.sha256 == next.sha256
                && current.operations == next.operations
        });
    Ok(upgrade.then_some(revision))
}

impl Core {
    pub(crate) fn discover_binaries(&self, only: Option<&str>) -> Result<()> {
        if std::env::var("INF_DISABLE_PROVIDER_DISCOVERY").is_ok_and(|value| value == "1") {
            return Ok(());
        }
        // A legacy grant may deliberately allow only some operations. Never
        // replace it, or expand permissions if the file cannot be verified.
        let Ok(grants) = super::owner_grants(&self.0.resources.profile) else {
            return Ok(());
        };
        let bundled: BTreeMap<String, (String, Binaries)> = serde_json::from_str(include_str!(
            concat!(env!("OUT_DIR"), "/provider-discovery.json")
        ))?;
        for (id, (version, tools)) in bundled {
            if only.is_some_and(|target| target != id)
                || !self.0.plugins.contains_key(&id)
                || grants.iter().any(|grant| grant.plugin == id)
            {
                continue;
            }
            let Some(plugin) = self.0.plugins.get(&id) else {
                continue;
            };
            if plugin.version() != version || plugin.installed_tools() != Some(&tools) {
                continue;
            }
            let Ok(version) = Version::parse(&version) else {
                continue;
            };
            for (name, tool) in tools {
                if !tool.auto_discover || tool.source != Source::Installed {
                    continue;
                }
                let Some(revision) =
                    eligible_revision(&*self.0.db.read()?, &id, &name, &version, None)?
                else {
                    continue;
                };
                let Some(path) = installed(&name) else {
                    continue;
                };
                // No subprocesses, and no SQLite lock while hashing. An
                // unreadable, unsafe or concurrently removed CLI is optional.
                let Ok(binding) = Binding::prepare(plugin.version(), path, &tool) else {
                    continue;
                };
                self.0.db.write(|db| {
                    if eligible_revision(db, &id, &name, &version, Some(&binding))?
                        == Some(revision)
                        && self
                            .0
                            .plugins
                            .get(&id)
                            .is_some_and(|p| Arc::ptr_eq(&p, &plugin))
                        && super::owner_grants(&self.0.resources.profile)
                            .is_ok_and(|grants| !grants.iter().any(|grant| grant.plugin == id))
                    {
                        binding.store(db, &id, &name)?;
                    }
                    Ok(())
                })?;
            }
        }
        Ok(())
    }
}
