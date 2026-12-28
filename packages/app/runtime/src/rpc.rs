use crate::{Server, storage};
use anyhow::{Context, Result, ensure};
use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
};
use inf_codes_sync::{Action, ActionError, Outcome};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    fs::{File, OpenOptions},
    io::Write,
    net::TcpListener,
    sync::Arc,
};

pub struct Listener {
    socket: TcpListener,
    bearer: String,
    _lease: File,
}

impl Listener {
    pub fn bind(node: &str) -> Result<Self> {
        let dir = storage::home()?.join("run");
        storage::private_dir(&dir)?;
        let mut options = OpenOptions::new();
        options.create(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let lease = options.open(dir.join(format!("{node}.lock")))?;
        lease
            .try_lock()
            .context("A node with this name is already running")?;
        let socket = TcpListener::bind(("127.0.0.1", 0))?;
        socket.set_nonblocking(true)?;
        let port = socket.local_addr()?.port();
        let mut secret = [0; 32];
        getrandom::fill(&mut secret).map_err(|_| anyhow::anyhow!("Could not create RPC token"))?;
        let token = hex::encode(secret);
        let path = dir.join(format!("{node}.json"));
        ensure!(!path.is_symlink(), "Invalid RPC configuration path");
        let mut file = options.truncate(true).open(path)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
        }
        file.write_all(json!({"port": port, "token":token}).to_string().as_bytes())?;
        Ok(Self {
            socket,
            bearer: format!("Bearer {token}"),
            _lease: lease,
        })
    }

    pub async fn serve(self, server: Arc<Server>) -> Result<()> {
        let socket = tokio::net::TcpListener::from_std(self.socket)?;
        let router = Router::new()
            .route("/rpc", post(request))
            .layer(DefaultBodyLimit::max(1024 * 1024))
            .with_state(Api {
                server,
                bearer: self.bearer,
            });
        axum::serve(socket, router).await?;
        Ok(())
    }
}

#[derive(Clone)]
struct Api {
    server: Arc<Server>,
    bearer: String,
}

async fn request(State(api): State<Api>, headers: HeaderMap, body: Bytes) -> Response {
    if headers.contains_key("origin")
        || headers
            .get("authorization")
            .is_none_or(|header| header.as_bytes() != api.bearer.as_bytes())
    {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let input = match serde_json::from_slice::<Value>(&body) {
        Ok(value) => value,
        Err(_) => return Json(error(Value::Null, -32700, "Parse error")).into_response(),
    };
    match rpc(&api.server, input).await {
        Some(output) => Json(output).into_response(),
        None => StatusCode::NO_CONTENT.into_response(),
    }
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct Params {
    target: Option<String>,
    #[serde(default)]
    payload: Value,
}

impl Server {
    async fn call(&self, method: &str, params: Params) -> Outcome {
        let (plugin, action) = method.split_once('.').ok_or(ActionError::Unavailable)?;
        let local = self
            .network
            .subscribe()
            .borrow()
            .local
            .clone()
            .ok_or(ActionError::Offline)?;
        let target = params.target.unwrap_or_else(|| local.clone());
        let payload = params.payload;
        match (plugin, action) {
            ("plugins", "add") if target == local => {
                let bundle =
                    serde_json::from_value(payload).map_err(|_| ActionError::InvalidPayload)?;
                self.plugins.add(&self.host, bundle)
            }
            ("plugins", "import") if target == local => {
                let import =
                    serde_json::from_value(payload).map_err(|_| ActionError::InvalidPayload)?;
                self.plugins.import(&self.host, import)
            }
            // Serde accepts the catalog's one-field Selection as an object
            // or a positional sequence. Protect both before routing to a peer.
            ("plugins", "install" | "enable" | "disable" | "uninstall")
                if [&payload["id"], &payload[0]].into_iter().any(|id| {
                    matches!(id.as_str(), Some("inf-control" | "worktrees"))
                        || (id == "computer-use" && matches!(action, "install" | "enable"))
                }) =>
            {
                Err(ActionError::Forbidden)
            }
            // Agent processes can access the CLI. Keep credentials, site
            // and computer access and approval of recurring work in the built-in UI.
            ("automations", _)
            | ("inf-control", _)
            | ("worktrees", _)
            | ("browser", "share" | "revoke")
            | ("computer-use", _)
            | ("secrets", "submit")
            | ("providers", "env" | "set-env")
            | ("plugins", "add" | "import")
            | ("devices", "pair" | "cancel" | "revoke") => Err(ActionError::Forbidden),
            ("node", "view") if target == local && payload.is_null() => {
                Ok(json!(self.network.subscribe().borrow().clone()))
            }
            _ => {
                self.network
                    .dispatch(
                        &target,
                        Action {
                            plugin: plugin.into(),
                            action: action.into(),
                            payload,
                        },
                    )
                    .await
            }
        }
    }

    /// Acquire the per-node RPC lease synchronously so startup failures are visible.
    pub fn services(self) -> Result<impl Future<Output = Result<()>>> {
        let local = self
            .network
            .subscribe()
            .borrow()
            .local
            .clone()
            .context("Missing local node")?;
        let listener = Listener::bind(&local)?;
        let server = Arc::new(self);
        Ok(async move {
            tokio::select! {
                result = listener.serve(server.clone()) => result,
                _ = server.replicate() => Ok(()),
            }
        })
    }
}

fn error(id: Value, code: i32, message: &str) -> Value {
    json!({"jsonrpc":"2.0", "id":id, "error":{"code":code, "message":message}})
}

async fn rpc(server: &Server, input: Value) -> Option<Value> {
    match input {
        Value::Array(requests) if !requests.is_empty() && requests.len() <= 32 => {
            let mut replies = Vec::new();
            for item in requests {
                if let Some(reply) = single(server, item).await {
                    replies.push(reply);
                }
            }
            (!replies.is_empty()).then_some(Value::Array(replies))
        }
        other => single(server, other).await,
    }
}

async fn single(server: &Server, mut input: Value) -> Option<Value> {
    let Some(object) = input.as_object_mut() else {
        return Some(error(Value::Null, -32600, "Invalid Request"));
    };
    let id = object.remove("id");
    if object.get("jsonrpc").and_then(Value::as_str) != Some("2.0")
        || !object.get("method").is_some_and(Value::is_string)
        || id
            .as_ref()
            .is_some_and(|id| !(id.is_null() || id.is_string() || id.is_number()))
    {
        return Some(error(Value::Null, -32600, "Invalid Request"));
    }
    let params = object
        .remove("params")
        .map(serde_json::from_value::<Params>)
        .transpose();
    let result = match params {
        Ok(params) => {
            server
                .call(
                    object["method"].as_str().expect("checked method"),
                    params.unwrap_or_default(),
                )
                .await
        }
        Err(_) => Err(ActionError::InvalidPayload),
    };
    let id = id?;
    Some(match result {
        Ok(value) => json!({"jsonrpc":"2.0","id":id,"result":value}),
        Err(ActionError::Unavailable) => error(id, -32601, "Method not found"),
        Err(ActionError::InvalidPayload) => error(id, -32602, "Invalid params"),
        Err(reason) => json!({"jsonrpc":"2.0","id":id,"error":{"code":-32000, "message":reason}}),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use inf_codes_sync::Config;

    #[tokio::test]
    async fn local_rpc_cannot_authorize_schedules_or_manage_desktop_phone_grants() {
        let server = Server::in_memory(Config::local()).unwrap();
        for method in [
            "plugins.install",
            "plugins.enable",
            "plugins.disable",
            "plugins.uninstall",
        ] {
            for payload in [
                json!({"id":"computer-use"}),
                json!(["computer-use"]),
                json!({"id":"inf-control"}),
                json!(["inf-control"]),
                json!({"id":"worktrees"}),
                json!(["worktrees"]),
            ] {
                if (payload["id"] == "computer-use" || payload[0] == "computer-use")
                    && matches!(method, "plugins.disable" | "plugins.uninstall")
                {
                    continue;
                }
                for target in [None, Some("other".to_string())] {
                    let params = Params {
                        target,
                        payload: payload.clone(),
                    };
                    assert_eq!(
                        server.call(method, params).await,
                        Err(ActionError::Forbidden)
                    );
                }
            }
        }
        for method in [
            "devices.pair",
            "devices.cancel",
            "devices.revoke",
            "browser.share",
            "browser.revoke",
            "computer-use.status",
            "computer-use.route",
            "computer-use.new-chat",
            "computer-use.install",
            "computer-use.check",
            "computer-use.windows",
            "computer-use.extension",
            "computer-use.connect",
            "computer-use.review",
            "computer-use.decide",
            "computer-use.pause",
            "computer-use.resume",
            "computer-use.disconnect",
            "automations.list",
            "inf-control.review",
            "inf-control.confirm",
            "inf-control.decline",
            "inf-control.stop",
            "inf-control.inbox",
            "inf-control.graph",
            "inf-control.configure",
            "worktrees.status",
            "worktrees.list",
            "worktrees.preview",
            "worktrees.confirm",
            "worktrees.result",
            "automations.create",
            "automations.edit",
            "automations.restart",
            "automations.pause",
            "automations.resume",
            "automations.delete",
        ] {
            for target in [None, Some("other".to_string())] {
                let params = Params {
                    target,
                    payload: Value::Null,
                };
                assert_eq!(
                    server.call(method, params).await,
                    Err(ActionError::Forbidden)
                );
            }
        }
    }

    #[tokio::test]
    async fn secret_values_cannot_be_submitted_via_local_rpc() {
        let server = Server::in_memory(Config::local()).unwrap();
        for target in [None, Some("other".to_string())] {
            for method in ["secrets.submit", "providers.env", "providers.set-env"] {
                let params = Params {
                    target: target.clone(),
                    payload: json!({}),
                };
                assert_eq!(
                    server.call(method, params).await,
                    Err(ActionError::Forbidden)
                );
            }
        }
    }

    #[tokio::test]
    async fn only_a_local_import_can_bind_a_plugin_to_a_verified_marketplace_source() {
        let server = Server::in_memory(Config::local()).unwrap();
        let bundle = json!({
            "manifest":{"api":1, "id":"sample","version":"1.0.0","title":"Sample","slot":"root"},
            "app":"module.exports.default=()=>null"
        });
        let import = |source: &str, marketplace: &str| {
            json!({
                "bundle":bundle,
                "listing":{"source":source,"marketplace":marketplace,"description":"Small plugin","category":"Test","tags":[]}
            })
        };
        let call = async |method: &str, payload: Value, target: Option<String>| {
            server.call(method, Params { payload, target }).await
        };
        let valid = import("path:sample", "studio");
        assert_eq!(
            call("plugins.import", valid.clone(), Some("elsewhere".into())).await,
            Err(ActionError::Forbidden)
        );
        for (source, marketplace) in [
            ("path:x", "inf.codes"),
            ("path:/private", "other"),
            ("path:../private", "other"),
            ("https://example.com/p?key=no", "other"),
            ("builtin:sample", "other"),
        ] {
            assert_eq!(
                call("plugins.import", import(source, marketplace), None).await,
                Err(ActionError::InvalidPayload)
            );
        }
        let result = call("plugins.import", valid.clone(), None).await.unwrap();
        assert_eq!(result["status"], "available");
        assert_eq!(result["listing"]["marketplace"], "studio");
        assert_eq!(call("plugins.import", valid, None).await, Ok(result));
        let snapshot = server.host.snapshot();
        assert_eq!(
            call("plugins.add", bundle.clone(), None).await,
            Err(ActionError::Forbidden)
        );
        assert_eq!(
            call("plugins.import", import("path:different", "studio"), None).await,
            Err(ActionError::Forbidden)
        );
        assert_eq!(
            call("plugins.import", import("path:sample", "other"), None).await,
            Err(ActionError::Forbidden)
        );
        assert_eq!(snapshot, server.host.snapshot());
    }

    #[tokio::test]
    async fn rpc_checks_auth_and_rejects_browser_origins() {
        let state = Api {
            server: Arc::new(Server::in_memory(Config::local()).unwrap()),
            bearer: "Bearer test".into(),
        };
        let request_status = async |headers| {
            request(
                State(state.clone()),
                headers,
                Bytes::from_static(br#"{"id":1,"jsonrpc":"2.0","method":"node.ping"}"#),
            )
            .await
            .status()
        };
        let mut headers = HeaderMap::new();
        assert_eq!(
            request_status(headers.clone()).await,
            StatusCode::UNAUTHORIZED
        );
        headers.insert("authorization", "Bearer test".parse().unwrap());
        assert_eq!(request_status(headers.clone()).await, StatusCode::OK);
        headers.insert("origin", "null".parse().unwrap());
        assert_eq!(request_status(headers).await, StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn batch_rpc_correlates_responses_and_cannot_bypass_plugin_checks() {
        let server = Server::in_memory(Config::local()).unwrap();
        let replies = rpc(&server, json!([
            {"jsonrpc":"2.0","method":"node.ping","id":"hello"},
            {"jsonrpc":"2.0","method":"chats.create","params":{"payload":{"title":"CLI"}}},
            {"jsonrpc":"2.0","method":"chats.list","id":42},
            {"jsonrpc":"2.0","method":"plugins.disable","params":{"payload":{"id":"chats"}},"id":43},
            {"jsonrpc":"2.0","method":"plugins.add","params":{"target":"other"},"id":44},
            {"jsonrpc":"2.0","method":"chats.create","params":{"invalid":true},"id":45}
        ])).await.unwrap();
        assert_eq!(replies.as_array().unwrap().len(), 5);
        assert_eq!(replies[0]["id"], "hello");
        assert_eq!(replies[1]["result"][0]["title"], "CLI");
        assert_eq!(replies[2]["error"]["message"], "protected");
        assert_eq!(replies[3]["error"]["message"], "forbidden");
        assert_eq!(replies[4]["error"]["code"], -32602);
    }
}
