//! Optional single-document bridge. It has no persistent listener or shared
//! secret. The one-use pairing code stays out of URLs and network messages.
use super::{
    Problem, installer, random_id,
    tools::{Element, Invocation, Output, Tool, ensure_live},
};
use futures_util::{SinkExt, StreamExt};
use inf_codes_sync::ActionError;
use ring::hmac;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    net::{Ipv4Addr, TcpListener},
    path::Path,
    time::Duration,
};
use tokio::{net::TcpStream, time::timeout};
use tokio_tungstenite::{
    WebSocketStream, accept_hdr_async_with_config,
    tungstenite::{
        Message,
        handshake::server::{ErrorResponse, Request, Response},
        http::StatusCode,
        protocol::WebSocketConfig,
    },
};

const FILES: &[(&str, &[u8])] = &[
    ("manifest.json", include_bytes!("extension/manifest.json")),
    ("popup.html", include_bytes!("extension/popup.html")),
    ("popup.js", include_bytes!("extension/popup.js")),
    ("worker.js", include_bytes!("extension/worker.js")),
    ("page.js", include_bytes!("extension/page.js")),
    (
        "_locales/en/messages.json",
        include_bytes!("extension/_locales/en/messages.json"),
    ),
    (
        "_locales/ru/messages.json",
        include_bytes!("extension/_locales/ru/messages.json"),
    ),
];

const DIRECTORIES: [(&str, usize); 4] = [
    ("", 6),
    ("_locales", 2),
    ("_locales/en", 1),
    ("_locales/ru", 1),
];

fn extension_name() -> String {
    let mut hash = Sha256::new();
    for (name, bytes) in FILES {
        hash.update(name);
        hash.update(bytes);
    }
    format!("extension-{}", &hex::encode(hash.finalize())[..12])
}

#[derive(Debug, Eq, PartialEq)]
pub(super) struct Folder(same_file::Handle);

impl Folder {
    pub(super) fn relative() -> String {
        format!("computer-use/{}", extension_name())
    }

    fn identity(path: &Path) -> Result<Self, Problem> {
        if !installer::directory(path) {
            return Err(Problem::Changed);
        }
        same_file::Handle::from_path(path)
            .map(Self)
            .map_err(|_| Problem::Changed)
    }

    pub(super) fn verify(&self, root: &Path) -> Result<std::path::PathBuf, Problem> {
        let path = root.join(extension_name());
        if !installer::directory(root) || &Self::identity(&path)? != self {
            return Err(Problem::Changed);
        }
        for (folder, count) in DIRECTORIES {
            let directory = if folder.is_empty() {
                path.clone()
            } else {
                path.join(folder)
            };
            if !installer::directory(&directory) {
                return Err(Problem::Changed);
            }
            let mut entries = std::fs::read_dir(&directory).map_err(|_| Problem::Changed)?;
            // Bound the walk and reject extra entries, including links.
            for _ in 0..count {
                entries
                    .next()
                    .and_then(Result::ok)
                    .ok_or(Problem::Changed)?;
            }
            if entries.next().is_some() {
                return Err(Problem::Changed);
            }
        }
        if !FILES
            .iter()
            .all(|(name, bytes)| installer::matches_file(&path.join(name), bytes))
            || !installer::directory(root)
            || &Self::identity(&path)? != self
        {
            return Err(Problem::Changed);
        }
        Ok(path)
    }
}

pub(super) fn export(root: &Path, live: impl Fn() -> bool) -> Result<Folder, Problem> {
    ensure_live(&live)?;
    installer::ensure_root(root)?;
    let path = root.join(extension_name());
    if !installer::directory(&path) {
        installer::create_directory(&path)?;
        for (folder, _) in DIRECTORIES.iter().skip(1) {
            ensure_live(&live)?;
            installer::create_directory(&path.join(folder))?;
        }
        for (file, bytes) in FILES {
            ensure_live(&live)?;
            installer::write_new(&path.join(file), bytes, false)?;
        }
    }
    ensure_live(&live)?;
    let folder = Folder::identity(&path)?;
    folder.verify(root)?;
    Ok(folder)
}

type Socket = WebSocketStream<TcpStream>;

pub(super) struct Pairing {
    listener: TcpListener,
    key: hmac::Key,
}

pub(super) struct Tab {
    socket: Socket,
    pub origin: String,
}

async fn send(socket: &mut Socket, payload: Value) -> Result<(), Problem> {
    socket
        .send(Message::text(payload.to_string()))
        .await
        .map_err(|_| Problem::Tab)
}

async fn read(socket: &mut Socket) -> Result<Value, Problem> {
    let Some(Ok(Message::Text(text))) = socket.next().await else {
        return Err(Problem::Tab);
    };
    serde_json::from_str(&text).map_err(|_| Problem::Tab)
}

fn extension_origin(value: &str) -> bool {
    value
        .strip_prefix("chrome-extension://")
        .is_some_and(|id| id.len() == 32 && id.bytes().all(|c| (b'a'..=b'p').contains(&c)))
}

impl Pairing {
    pub fn new() -> Result<(Self, String), ActionError> {
        let listener =
            TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|_| ActionError::Unavailable)?;
        listener
            .set_nonblocking(true)
            .map_err(|_| ActionError::Unavailable)?;
        let port = listener
            .local_addr()
            .map_err(|_| ActionError::Unavailable)?
            .port();
        let secret = random_id()?;
        let key = hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes());
        Ok((Self { listener, key }, format!("{port}:{secret}")))
    }

    pub async fn accept(self) -> Result<Tab, Problem> {
        let listener =
            tokio::net::TcpListener::from_std(self.listener).map_err(|_| Problem::Tab)?;
        for _ in 0..8 {
            let (stream, address) = listener.accept().await.map_err(|_| Problem::Tab)?;
            if !address.ip().is_loopback() {
                continue;
            }
            if let Ok(Ok(tab)) =
                timeout(Duration::from_secs(5), Self::pair(stream, &self.key)).await
            {
                return Ok(tab);
            }
        }
        Err(Problem::Tab)
    }

    async fn pair(stream: TcpStream, key: &hmac::Key) -> Result<Tab, Problem> {
        let address = stream.local_addr().map_err(|_| Problem::Tab)?.to_string();
        let config = WebSocketConfig::default()
            .max_message_size(Some(64 * 1024))
            .max_frame_size(Some(64 * 1024));
        let check = |request: &Request, response: Response| {
            let headers = request.headers();
            if headers.get("host").and_then(|v| v.to_str().ok()) == Some(address.as_str())
                && headers
                    .get("origin")
                    .and_then(|v| v.to_str().ok())
                    .is_some_and(extension_origin)
                && request.uri() == "/inf"
            {
                return Ok(response);
            }
            let mut denied = ErrorResponse::new(None);
            *denied.status_mut() = StatusCode::FORBIDDEN;
            Err(denied)
        };
        let mut socket = accept_hdr_async_with_config(stream, check, Some(config))
            .await
            .map_err(|_| Problem::Tab)?;
        let nonce = random_id().map_err(|_| Problem::Tab)?;
        let proof = hex::encode(hmac::sign(key, format!("Inf:host:{nonce}").as_bytes()).as_ref());
        send(&mut socket, json!({"nonce":nonce,"proof":proof})).await?;
        let reply = read(&mut socket).await?;
        let origin = reply["origin"]
            .as_str()
            .filter(|v| v.len() <= 300)
            .ok_or(Problem::Tab)?;
        let url = url::Url::parse(origin).map_err(|_| Problem::Tab)?;
        if !matches!(url.scheme(), "http" | "https") || url.origin().ascii_serialization() != origin
        {
            return Err(Problem::Tab);
        }
        let signature =
            hex::decode(reply["proof"].as_str().ok_or(Problem::Tab)?).map_err(|_| Problem::Tab)?;
        hmac::verify(
            key,
            format!("Inf:tab:{nonce}:{origin}").as_bytes(),
            &signature,
        )
        .map_err(|_| Problem::Tab)?;
        send(&mut socket, json!({"connected":true})).await?;
        Ok(Tab {
            socket,
            origin: origin.to_owned(),
        })
    }
}

impl Tab {
    pub async fn closed(&mut self) {
        while let Ok(Ok(value)) = timeout(Duration::from_secs(45), read(&mut self.socket)).await {
            if value["ping"] != true {
                break;
            }
        }
    }

    pub async fn execute(
        &mut self,
        request: &Invocation,
        live: &impl Fn() -> bool,
    ) -> Result<Output, Problem> {
        let id = random_id().map_err(|_| Problem::Tab)?;
        ensure_live(live)?;
        send(&mut self.socket, json!({
            "id":id, "tool":request.tool, "parameter":request.parameter, "control":request.token,
        })).await?;
        let result = loop {
            let reply = read(&mut self.socket).await?;
            if reply["ping"] != true {
                break reply;
            }
        };
        ensure_live(live)?;
        if result["id"] != id || result["ok"] != true {
            return Err(Problem::Tab);
        }
        if request.tool == Tool::TabRead {
            let rows = result["controls"]
                .as_array()
                .filter(|rows| rows.len() <= 80)
                .ok_or(Problem::Tab)?;
            let controls = rows
                .iter()
                .enumerate()
                .filter_map(|(i, item)| {
                    let role = item["role"]
                        .as_str()
                        .filter(|role| matches!(*role, "button" | "textbox"))?;
                    Element::new(role, item["label"].as_str()?, Some(i.to_string()))
                })
                .collect();
            return Ok(Output::Elements(controls));
        }
        Ok(Output::Done)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Server, storage::Store};
    use inf_codes_providers::Engine;
    use inf_codes_sync::{Action, Config};
    use std::{
        fs::{self, OpenOptions},
        io::Write,
        path::PathBuf,
    };

    fn owner(group: &str) -> (Server, PathBuf) {
        let home = std::env::temp_dir().join(format!("inf-folder-{}", random_id().unwrap()));
        let mut config = Config::local();
        config.group = group.repeat(32);
        let store = Store::open(&home, &config).unwrap();
        let node = store.node().unwrap().0.to_owned();
        (
            Server::new(config, store, Engine::empty(), None, |_| Ok(())).unwrap(),
            node,
        )
    }

    fn prepare(server: &Server) -> (String, String) {
        let view = &server.host.snapshot().plugins["computer-use"];
        let response = server
            .host
            .dispatch(Action {
                plugin: "computer-use".into(),
                action: "extension".into(),
                payload: json!({"owner":view["owner"],"scope":view["scope"]}),
            })
            .unwrap();
        let id = response["prepared"].as_str().unwrap();
        assert_eq!(response, json!({"folder":Folder::relative(),"prepared":id}));
        assert!(
            !server.host.snapshot().plugins["computer-use"]
                .to_string()
                .contains(id)
        );
        (view["scope"].as_str().unwrap().into(), id.into())
    }

    #[test]
    fn native_folder_calls_recheck_owner_scope_generation_and_lifetime() {
        let (server, node) = owner("a");
        let capability = server.computer_use_folder();
        let denied = |owner, scope, id| {
            assert!(capability.open(owner, scope, id, |_| panic!()).is_err());
        };
        denied("desktop", "unknown", "unknown");
        let (scope, first) = prepare(&server);
        let (_, receipt) = prepare(&server);
        denied("desktop", &scope, &first);
        denied("other", &scope, &receipt);
        denied("desktop", "old", &receipt);
        let (other, _) = owner("b");
        let (other_scope, other_id) = prepare(&other);
        denied("desktop", &other_scope, &other_id);
        assert!(
            other
                .computer_use_folder()
                .open("desktop", &scope, &receipt, |_| panic!())
                .is_err()
        );
        let toggle = |id, action: &str| {
            server
                .host
                .dispatch(Action {
                    plugin: "plugins".into(),
                    action: action.into(),
                    payload: json!({"id":id}),
                })
                .unwrap();
        };
        assert_eq!(server.storage.path().unwrap(), node);
        toggle("storage", "disable");
        assert!(server.storage.path().is_err());
        let mut opened = Vec::new();
        capability
            .open("desktop", &scope, &receipt, |path| {
                opened.push(path.to_owned());
                Ok(())
            })
            .unwrap();
        assert_eq!(opened, [node.join(Folder::relative())]);
        toggle("storage", "enable");
        toggle("computer-use", "disable");
        denied("desktop", &scope, &receipt);
        assert_eq!(server.storage.path().unwrap(), node);
        toggle("computer-use", "enable");
        denied("desktop", &scope, &receipt);
        let (_, final_id) = prepare(&server);
        drop(server);
        denied("desktop", &scope, &final_id);
    }

    #[test]
    fn native_folder_calls_refuse_replaced_directory_lease_and_changed_files() {
        for change in ["folder", "lease", "file", "extra", "hardlink", "symlink"] {
            let (server, node) = owner("a");
            let (scope, receipt) = prepare(&server);
            let path = node.join(Folder::relative());
            let worker = path.join("worker.js");
            match change {
                "folder" => {
                    fs::rename(&path, node.join("original")).unwrap();
                    // Even a byte-identical copy requires a fresh receipt.
                    export(&node.join("computer-use"), || true).unwrap();
                }
                "lease" => {
                    let lease = node.join("server.lock");
                    fs::rename(&lease, node.join("original.lock")).unwrap();
                    installer::write_new(&lease, b"", false).unwrap();
                    assert!(server.storage.path().is_err());
                }
                "file" => {
                    OpenOptions::new()
                        .append(true)
                        .open(worker)
                        .unwrap()
                        .write_all(b"X")
                        .unwrap();
                }
                "extra" => installer::write_new(&path.join("extra"), b"", false).unwrap(),
                "hardlink" => fs::hard_link(worker, node.join("alias")).unwrap(),
                #[cfg(unix)]
                "symlink" => {
                    let locale = path.join("_locales/en");
                    fs::rename(&locale, node.join("original")).unwrap();
                    std::os::unix::fs::symlink(node.join("original"), locale).unwrap();
                }
                _ => continue,
            }
            assert!(
                server
                    .computer_use_folder()
                    .open("desktop", &scope, &receipt, |_| panic!())
                    .is_err(),
                "{change}"
            );
        }
    }

    #[test]
    fn export_stays_on_the_owner_and_checks_the_embedded_extension_on_reuse() {
        let home = std::env::temp_dir().join(format!("inf-extension-{}", random_id().unwrap()));
        let node = home.join("groups").join("group").join("owner");
        crate::storage::private_dir(&node).unwrap();
        let root = node.join("computer-use");
        assert_eq!(export(&root, || false), Err(Problem::Cancelled));
        assert!(!root.exists());
        let folder = export(&root, || true).unwrap();
        assert_eq!(export(&root, || true).unwrap(), folder);
        let path = node.join(Folder::relative());
        assert_eq!(folder.verify(&root).unwrap(), path);
        assert_eq!(path.parent(), Some(root.as_path()));
        let manifest: Value =
            serde_json::from_slice(&std::fs::read(path.join("manifest.json")).unwrap()).unwrap();
        assert_eq!(manifest["permissions"], json!(["activeTab", "scripting"]));
        for field in [
            "key",
            "update_url",
            "host_permissions",
            "content_scripts",
            "externally_connectable",
        ] {
            assert!(manifest.get(field).is_none());
        }
        let script = path.join("worker.js");
        OpenOptions::new()
            .append(true)
            .open(&script)
            .unwrap()
            .write_all(b"X")
            .unwrap();
        assert_eq!(export(&root, || true), Err(Problem::Changed));
        assert!(std::fs::read(script).unwrap().ends_with(b"X"));
    }
}
