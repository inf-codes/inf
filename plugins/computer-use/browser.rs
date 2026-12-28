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

pub(super) fn export(root: &Path, live: impl Fn() -> bool) -> Result<String, Problem> {
    ensure_live(&live)?;
    installer::ensure_root(root)?;
    let mut hash = Sha256::new();
    for (name, bytes) in FILES {
        hash.update(name);
        hash.update(bytes);
    }
    let name = format!("extension-{}", &hex::encode(hash.finalize())[..12]);
    let path = root.join(&name);
    let exists = installer::directory(&path);
    for folder in ["", "_locales", "_locales/en", "_locales/ru"] {
        let directory = path.join(folder);
        ensure_live(&live)?;
        if !exists {
            installer::create_directory(&directory)?;
        } else if !installer::directory(&directory) {
            return Err(Problem::Changed);
        }
    }
    for (file, bytes) in FILES {
        ensure_live(&live)?;
        let dest = path.join(file);
        if !exists {
            installer::write_new(&dest, bytes, false)?;
        } else if !installer::matches_file(&dest, bytes) {
            return Err(Problem::Changed);
        }
    }
    let node = root.parent().ok_or(Problem::Storage)?;
    let group = node.parent().ok_or(Problem::Storage)?;
    let relative = path
        .strip_prefix(
            group
                .parent()
                .and_then(Path::parent)
                .ok_or(Problem::Storage)?,
        )
        .map_err(|_| Problem::Storage)?;
    Ok(relative.to_string_lossy().into_owned())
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
    use std::{fs::OpenOptions, io::Write};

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
        let path = home.join(&folder);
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
