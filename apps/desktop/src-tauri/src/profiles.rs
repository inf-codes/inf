//! Extra networks run in separate desktop processes. Never detach or replace
//! the network that owns this window's Core, projects, jobs and credentials.
use inf_core::{Error, Result};
use serde_json::{Value, json};
use std::{
    env,
    fs::{self, DirBuilder, OpenOptions},
    io::{self, BufRead, Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Arc, Mutex, mpsc},
    thread,
    time::Duration,
};
use tauri::Manager;

const ROOT: &str = "INF_NETWORK_PROFILE_ROOT";
const READY: &str = "INF_NETWORK_WINDOW_READY";
const ACK: &str = "inf-network-window-ready";

#[derive(Clone)]
pub(super) struct Profiles {
    root: PathBuf,
    current: Option<String>,
    launching: Arc<Mutex<()>>,
}

fn invalid() -> Error {
    Error::new("invalid_params", "Choose a valid network profile name.")
}

fn valid(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 40
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_'))
        && !matches!(name, "con" | "aux" | "prn" | "nul")
        && !matches!(
            name.as_bytes(),
            [b'c', b'o', b'm', b'1'..=b'9'] | [b'l', b'p', b't', b'1'..=b'9']
        )
}

fn directory(path: &Path) -> bool {
    let Ok(meta) = path.symlink_metadata() else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.mode() & 0o022 != 0 {
            return false;
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    meta.is_dir()
}

fn ensure(path: &Path) -> Result<()> {
    let mut builder = DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    match builder.create(path) {
        Ok(()) => (),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => (),
        Err(e) => return Err(e.into()),
    }
    if !directory(path) {
        return Err(invalid());
    }
    Ok(())
}

fn available(path: &Path) -> Result<()> {
    let lock = path.join("profile.lock");
    match lock.symlink_metadata() {
        Ok(meta) if meta.is_file() => {
            let file = OpenOptions::new().read(true).write(true).open(lock)?;
            file.try_lock().map_err(|_| {
                Error::new(
                    "profile_busy",
                    "This profile is already open. Switch to its window.",
                )
            })?;
        }
        Ok(_) => return Err(invalid()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => (),
        Err(error) => return Err(error.into()),
    }
    Ok(())
}

impl Profiles {
    pub fn from_environment(profile: &Path) -> Result<Self> {
        let root = env::var_os(ROOT).map(PathBuf::from);
        let current = if let Some(root) = &root {
            let name = profile
                .file_name()
                .and_then(|n| n.to_str())
                .filter(|n| valid(n))
                .ok_or_else(invalid)?;
            let networks = root.join("networks");
            if profile != networks.join(name)
                || !directory(root)
                || !directory(&networks)
                || !directory(profile)
            {
                return Err(invalid());
            }
            Some(name.to_string())
        } else {
            None
        };
        Ok(Self {
            root: root.unwrap_or_else(|| profile.to_owned()),
            current,
            launching: Arc::default(),
        })
    }

    fn list(&self) -> Result<Vec<String>> {
        let networks = self.root.join("networks");
        if !directory(&networks) {
            if networks.symlink_metadata().is_ok() {
                return Err(invalid());
            }
            return Ok(vec![]);
        }
        let mut names = Vec::new();
        for entry in fs::read_dir(networks)? {
            let entry = entry?;
            if let Some(name) = entry.file_name().to_str()
                && valid(name)
                && directory(&entry.path())
            {
                names.push(name.to_string());
            }
        }
        names.sort();
        Ok(names)
    }

    fn target(&self, name: Option<&str>) -> Result<PathBuf> {
        if let Some(name) = name
            && !valid(name)
        {
            return Err(invalid());
        }
        if name == self.current.as_deref() {
            return Err(Error::new("profile_busy", "This profile is already open."));
        }
        if !directory(&self.root) {
            return Err(invalid());
        }
        let root = self.root.canonicalize()?;
        let path = if let Some(name) = name {
            let networks = root.join("networks");
            ensure(&networks)?;
            let path = networks.join(name);
            ensure(&path)?;
            if path.canonicalize()? != path {
                return Err(invalid());
            }
            path
        } else {
            root
        };
        available(&path)?;
        Ok(path)
    }

    fn open(&self, name: Option<&str>) -> Result<Value> {
        let _launch = self
            .launching
            .try_lock()
            .map_err(|_| Error::new("profile_busy", "Another window is opening."))?;
        let path = self.target(name)?;
        let mut command = Command::new(env::current_exe()?);
        if name.is_some() {
            command.env(ROOT, self.root.canonicalize()?);
        } else {
            command.env_remove(ROOT);
        }
        let mut child = command
            .env("INF_PROFILE", path)
            .env(READY, "1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .spawn()?;
        // Core takes an exclusive lock during setup. A preflight check cannot
        // detect a simultaneous open in another process, so wait for an ACK.
        let (send, receive) = mpsc::channel();
        let stdout = child.stdout.take().expect("piped stdout");
        thread::spawn(move || {
            let mut reader = io::BufReader::new(stdout);
            for line in reader.by_ref().lines() {
                if line.is_ok_and(|s| s == ACK) {
                    let _ = send.send(());
                    break;
                }
            }
            drop(send);
            let _ = io::copy(&mut reader, &mut io::sink());
            let _ = child.wait();
        });
        receive.recv_timeout(Duration::from_secs(30)).map_err(|_| {
            Error::new(
                "profile_unavailable",
                "Could not open this profile. Check whether it is open in another window.",
            )
        })?;
        Ok(json!({"opened":true}))
    }

    pub fn call(&self, core: &inf_core::Core, method: &str, params: Value) -> Result<Value> {
        match method {
            "network.profiles" if params == json!({}) => {
                Ok(json!({"profiles": self.list()?, "current": self.current}))
            }
            "network.openProfile" if params.as_object().is_some_and(|p| p.len() == 1) => {
                match &params.get("name") {
                    Some(Value::String(name)) => self.open(Some(name)),
                    Some(Value::Null) => self.open(None),
                    _ => Err(invalid()),
                }
            }
            "network.openProfile" | "network.profiles" => Err(invalid()),
            "network.list" => {
                let mut network = core.call(method, params)?;
                if self.current.is_some() && network["configured"] == false {
                    network["joinOnOpen"] = true.into();
                }
                Ok(network)
            }
            _ => core.call(method, params),
        }
    }

    pub fn ready(&self, app: &tauri::App) -> Result<()> {
        if let Some(name) = &self.current {
            let state = app
                .state::<inf_core::Core>()
                .call("network.list", json!({}))?;
            let id = state["nodeId"].as_str().ok_or_else(invalid)?;
            let id = u128::from_str_radix(&id.replace('-', ""), 16).map_err(|_| invalid())?;
            let mut config = app.config().app.windows[0].clone();
            config.title = format!("inf.codes · {name}");
            config.data_directory = Some(Path::new("inf-networks").join(format!("{id:032x}")));
            config.profile_identifier = Some(id.to_be_bytes());
            #[cfg(target_os = "macos")]
            {
                // Older WebKit has no separate persistent website data stores.
                config.incognito = !Command::new("/usr/bin/sw_vers")
                    .arg("-productVersion")
                    .output()
                    .is_ok_and(|o| {
                        String::from_utf8_lossy(&o.stdout)
                            .split('.')
                            .next()
                            .and_then(|s| s.parse::<u32>().ok())
                            .is_some_and(|n| n >= 14)
                    });
            }
            tauri::WebviewWindowBuilder::from_config(app, &config)
                .and_then(|builder| builder.build())
                .map_err(|error| Error::new("window_failed", error.to_string()))?;
        }
        if env::var_os(READY).is_some() {
            writeln!(io::stdout().lock(), "{ACK}")?;
        }
        Ok(())
    }
}

pub(super) fn separate_window() -> bool {
    env::var_os(ROOT).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs::File, time::SystemTime};

    fn main_profile(label: &str) -> Profiles {
        let parent = env::var_os("BB_THREAD_STORAGE")
            .map(PathBuf::from)
            .unwrap_or_else(env::temp_dir);
        let stamp = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap();
        let root = parent.join(format!(
            "inf-profiles-{label}-{}-{}",
            std::process::id(),
            stamp.as_nanos()
        ));
        ensure(&root).unwrap();
        Profiles {
            root: root.canonicalize().unwrap(),
            current: None,
            launching: Arc::default(),
        }
    }

    #[test]
    fn profile_names_are_portable_single_path_components() {
        assert!(valid("lab_server-02"));
        assert!(valid(&"x".repeat(40)));
        for name in [
            "",
            ".",
            "..",
            "a/b",
            r"a\b",
            "/tmp",
            "a:b",
            "X",
            "а",
            "com1",
            "nul",
            "x ",
            &"x".repeat(41),
        ] {
            assert!(!valid(name), "{name:?}");
        }
    }

    #[test]
    fn named_profiles_share_a_parent_but_never_open_a_busy_core() {
        let mut profiles = main_profile("busy");
        assert!(profiles.list().unwrap().is_empty());
        assert_eq!(profiles.target(None).unwrap_err().code, "profile_busy");
        let lab = profiles.target(Some("lab")).unwrap();
        let sibling = profiles.target(Some("alpha")).unwrap();
        ensure(&profiles.root.join("networks/.hidden")).unwrap();
        assert_eq!(profiles.list().unwrap(), ["alpha", "lab"]);
        let lock = File::create_new(lab.join("profile.lock")).unwrap();
        lock.try_lock().unwrap();
        assert_eq!(
            profiles.target(Some("lab")).unwrap_err().code,
            "profile_busy"
        );
        drop(lock);
        assert_eq!(profiles.target(Some("lab")).unwrap(), lab);
        profiles.current = Some("lab".into());
        assert_eq!(
            profiles.target(Some("lab")).unwrap_err().code,
            "profile_busy"
        );
        assert_eq!(profiles.target(Some("alpha")).unwrap(), sibling);
        assert_eq!(profiles.target(None).unwrap(), profiles.root);
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlinks_at_each_managed_component() {
        use std::os::unix::fs::symlink;
        let profiles = main_profile("alias");
        let networks = profiles.root.join("networks");
        let outside = profiles.root.join("outside");
        ensure(&outside).unwrap();
        ensure(&networks).unwrap();
        symlink(&outside, networks.join("alias")).unwrap();
        assert!(profiles.list().unwrap().is_empty());
        assert!(profiles.target(Some("alias")).is_err());
        let lab = profiles.target(Some("lab")).unwrap();
        symlink(&outside, lab.join("profile.lock")).unwrap();
        assert!(profiles.target(Some("lab")).is_err());
        let other = main_profile("root");
        symlink(&outside, other.root.join("networks")).unwrap();
        assert!(other.list().is_err());
        assert!(other.target(Some("escape")).is_err());
        assert!(!outside.join("escape").exists());
    }
}
