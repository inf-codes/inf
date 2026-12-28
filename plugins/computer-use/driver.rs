//! One directly supervised MCP child per check or connection. The provider
//! cannot reach its transport, enumerate the host or call other driver tools.
use super::{
    Problem, installer,
    tools::{self, Element, Invocation, Output, Tool, ensure_live},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::Serialize;
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::Path, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    time::timeout,
};

const MAX_LINE: u64 = 6 * 1024 * 1024;
const PROTOCOL: &str = "2025-06-18";

#[cfg(test)]
#[path = "driver_tests.rs"]
mod tests;

#[derive(Default, Serialize)]
pub(super) struct Health {
    pub permissions: BTreeMap<&'static str, bool>,
    pub tools: Vec<Tool>,
}

impl Health {
    pub fn ready(&self) -> bool {
        !self.permissions.is_empty()
            && self.permissions.values().all(|v| *v)
            && !self.tools.is_empty()
    }
}

#[derive(Clone, PartialEq, Eq)]
pub(super) struct Window {
    pid: u32,
    id: u64,
    app: String,
    title: String,
}

fn number(value: &Value) -> Option<u64> {
    value
        .as_u64()
        .or_else(|| value.as_str()?.parse().ok())
        .filter(|n| *n != 0)
}

impl Window {
    fn parse(item: &Value) -> Option<Self> {
        let pid = u32::try_from(number(&item["pid"])?).ok()?;
        let id = number(&item["window_id"])?;
        let app = item["app_name"].as_str()?.trim();
        let title = item["title"].as_str()?.trim();
        if pid == std::process::id()
            || item["is_on_screen"] != true
            || item["minimized"] == true
            || item["on_current_space"] == false
            || item["layer"].as_i64().is_some_and(|layer| layer != 0)
            || item["kind"].as_str().is_some_and(|kind| kind != "normal")
            || !tools::safe_text(app, 96)
            || !tools::safe_text(title, 256)
        {
            return None;
        }
        // Defense in depth for well-known system surfaces. Unknown apps still
        // require an explicit window choice and a fresh review for every call.
        let name = app.to_lowercase();
        if matches!(
            name.as_str(),
            "inf" | "inf.codes" | "cmd" | "cmd.exe" | "arc" | "zen" | "settings" | "opera"
        ) || [
            "chrome",
            "chromium",
            "safari",
            "firefox",
            "edge",
            "brave",
            "vivaldi",
            "browser",
            "terminal",
            "iterm",
            "powershell",
            "conhost",
            "alacritty",
            "wezterm",
            "kitty",
            "keychain",
            "password",
            "keepass",
            "bitwarden",
            "loginwindow",
            "securityagent",
            "credential",
            "system settings",
            "system preferences",
            "systemsettings",
            "control panel",
            "user account control",
            "consent.exe",
            "pinentry",
            "polkit",
        ]
        .iter()
        .any(|fragment| name.contains(fragment))
        {
            return None;
        }
        Some(Self {
            pid,
            id,
            app: app.into(),
            title: title.into(),
        })
    }

    pub fn label(&self) -> String {
        if self.app == self.title {
            format!("{} (#{})", self.app, self.id)
        } else {
            format!("{} · {} (#{})", self.app, self.title, self.id)
        }
    }

    fn matches_result(&self, value: &Value) -> bool {
        number(&value["pid"]) == Some(self.pid.into())
            && number(&value["window_id"]) == Some(self.id)
    }
}

pub(super) struct Driver {
    process: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    next: u64,
}

impl Driver {
    pub async fn start(root: &Path, live: &impl Fn() -> bool) -> Result<Self, Problem> {
        let release = installer::current().ok_or(Problem::Driver)?;
        let folder = root.to_path_buf();
        let path = tokio::task::spawn_blocking(move || release.verify(&folder))
            .await
            .map_err(|_| Problem::Driver)??;
        ensure_live(live)?;
        Self::spawn(root, &path)
    }

    fn spawn(root: &Path, path: &Path) -> Result<Self, Problem> {
        // Cua resolves config, cache, package and state roots independently.
        // Keep all of them private to this owner, even beside another Cua install.
        let home = root.join("runtime");
        installer::ensure_root(&home)?;
        let mut command = Command::new(path);
        command
            .args(["mcp", "--embedded", "--direct", "--legacy-mcp"])
            .current_dir(path.parent().ok_or(Problem::Changed)?)
            .env_clear()
            .env("DO_NOT_TRACK", "1")
            .env("CUA_DRIVER_RS_TELEMETRY_ENABLED", "false")
            .env("CUA_DRIVER_RS_UPDATE_CHECK", "false")
            .env("HOME", &home)
            .env("USERPROFILE", &home)
            .env("LOCALAPPDATA", &home)
            .env("CUA_DRIVER_RS_HOME", &home)
            .env("CUA_DRIVER_PERMISSION_MODE", "standard");
        // Preserve the OS session without passing provider keys, search paths,
        // driver grants, loader overrides or unrelated driver configuration.
        for key in [
            "SystemRoot",
            "WINDIR",
            "TEMP",
            "TMP",
            "TMPDIR",
            "XDG_RUNTIME_DIR",
            "DISPLAY",
            "WAYLAND_DISPLAY",
            "XAUTHORITY",
            "DBUS_SESSION_BUS_ADDRESS",
            "LANG",
            "LC_CTYPE",
        ] {
            if let Some(value) = std::env::var_os(key) {
                command.env(key, value);
            }
        }
        let mut process = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|_| Problem::Driver)?;
        let input = process.stdin.take().ok_or(Problem::Driver)?;
        let output = BufReader::new(process.stdout.take().ok_or(Problem::Driver)?);
        Ok(Self {
            process,
            input,
            output,
            next: 0,
        })
    }

    pub async fn closed(&mut self) {
        let _ = self.process.wait().await;
    }

    async fn write(&mut self, message: Value) -> Result<(), Problem> {
        let mut bytes = serde_json::to_vec(&message).map_err(|_| Problem::Protocol)?;
        bytes.push(b'\n');
        self.input
            .write_all(&bytes)
            .await
            .map_err(|_| Problem::Lost)
    }

    async fn request(&mut self, method: &str, params: Value) -> Result<Value, Problem> {
        self.next += 1;
        let id = self.next;
        self.write(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))
            .await?;
        for _ in 0..8 {
            let mut line = Vec::new();
            let count = (&mut self.output)
                .take(MAX_LINE + 1)
                .read_until(b'\n', &mut line)
                .await
                .map_err(|_| Problem::Lost)?;
            if count == 0 {
                return Err(Problem::Lost);
            }
            if count as u64 > MAX_LINE || !line.ends_with(b"\n") {
                return Err(Problem::Protocol);
            }
            let mut message: Value =
                serde_json::from_slice(&line).map_err(|_| Problem::Protocol)?;
            if message["jsonrpc"] != "2.0" {
                return Err(Problem::Protocol);
            }
            if message.get("id").is_none()
                && message["method"]
                    .as_str()
                    .is_some_and(|m| m.starts_with("notifications/"))
            {
                continue;
            }
            if message["id"] != id
                || !message["result"].is_object()
                || message.get("error").is_some()
            {
                return Err(Problem::Protocol);
            }
            return Ok(message["result"].take());
        }
        Err(Problem::Protocol)
    }

    async fn call(
        &mut self,
        name: &str,
        args: Value,
        live: &impl Fn() -> bool,
    ) -> Result<Value, Problem> {
        ensure_live(live)?;
        let result = self
            .request("tools/call", json!({"name":name,"arguments":args}))
            .await?;
        ensure_live(live)?;
        if result["isError"] == true
            || result["structuredContent"]["status"] == "refused"
            || !result["structuredContent"]["refusal"].is_null()
        {
            return Err(if name == "check_permissions" {
                Problem::Permission
            } else {
                Problem::Window
            });
        }
        Ok(result)
    }

    pub async fn handshake(&mut self, live: &impl Fn() -> bool) -> Result<Health, Problem> {
        let response = self
            .request(
                "initialize",
                json!({
                    "protocolVersion":PROTOCOL,"capabilities":{},
                    "clientInfo":{"name":"Inf","version":env!("CARGO_PKG_VERSION")}
                }),
            )
            .await?;
        if response["protocolVersion"] != PROTOCOL
            || response["serverInfo"]["name"] != "cua-driver"
            || response["serverInfo"]["version"] != installer::version()
        {
            return Err(Problem::Protocol);
        }
        self.write(json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
            .await?;
        let listed = self.request("tools/list", json!({})).await?;
        let list = listed["tools"].as_array().ok_or(Problem::Protocol)?;
        let has = |name: &str| {
            list.iter()
                .any(|t| t["name"] == name && t["inputSchema"]["type"] == "object")
        };
        if !has("check_permissions") || !has("list_windows") || !has("get_window_state") {
            return Err(Problem::Protocol);
        }
        let tools = tools::WINDOW
            .into_iter()
            .filter(|tool| tool.mcp().is_some_and(has))
            .collect();
        let permissions = self.permissions(live).await?;
        Ok(Health { permissions, tools })
    }

    async fn permissions(
        &mut self,
        live: &impl Fn() -> bool,
    ) -> Result<BTreeMap<&'static str, bool>, Problem> {
        let args = if cfg!(target_os = "macos") {
            json!({"prompt":false,"probe_direct_capture":false})
        } else {
            json!({"prompt":false})
        };
        let response = self.call("check_permissions", args, live).await?;
        let p = &response["structuredContent"];
        if p["secure_event_input_enabled"] == true {
            return Err(Problem::SecureInput);
        }
        Ok(match std::env::consts::OS {
            "macos" => BTreeMap::from([
                ("accessibility", p["accessibility"] == true),
                ("screen", p["screen_recording"] == true),
            ]),
            "linux" => BTreeMap::from([
                ("display", p["x11"] == true || p["wayland_enabled"] == true),
                ("atspi", p["atspi"] == true),
            ]),
            "windows" => BTreeMap::from([
                ("interactive", number(&p["source"]["session_id"]).is_some()),
                ("uia", p["uia"] == true),
            ]),
            _ => return Err(Problem::Driver),
        })
    }

    pub async fn windows(&mut self, live: &impl Fn() -> bool) -> Result<Vec<Window>, Problem> {
        let response = self
            .call("list_windows", json!({"on_screen_only":true}), live)
            .await?;
        let visible = response["structuredContent"]["windows"]
            .as_array()
            .ok_or(Problem::Protocol)?;
        Ok(visible.iter().filter_map(Window::parse).take(100).collect())
    }

    pub async fn verify_window(
        &mut self,
        window: &Window,
        live: &impl Fn() -> bool,
    ) -> Result<(f64, f64), Problem> {
        let response = self
            .call(
                "list_windows",
                json!({"on_screen_only":true,"pid":window.pid}),
                live,
            )
            .await?;
        let item = response["structuredContent"]["windows"]
            .as_array()
            .and_then(|list| {
                list.iter()
                    .find(|item| Window::parse(item).as_ref() == Some(window))
            })
            .ok_or(Problem::Window)?;
        let dimension = |name: &str| {
            item["bounds"][name]
                .as_f64()
                .filter(|value| (1.0..=65536.0).contains(value))
                .ok_or(Problem::Window)
        };
        Ok((dimension("width")?, dimension("height")?))
    }

    pub async fn execute(
        &mut self,
        window: &Window,
        request: &Invocation,
        live: &impl Fn() -> bool,
    ) -> Result<Output, Problem> {
        if !self.permissions(live).await?.values().all(|v| *v) {
            return Err(Problem::Permission);
        }
        let (width, height) = self.verify_window(window, live).await?;
        let target = json!({"kind":"window","pid":window.pid,"window_id":window.id});
        let tool = request.tool;
        let args = match tool {
            Tool::Read | Tool::Screenshot => json!({
                "pid":window.pid,"window_id":window.id,"tree_format":"elements","max_elements":120,
                "include_accessibility_tree":tool == Tool::Read,"include_screenshot":tool == Tool::Screenshot,
                "max_image_dimension":1024
            }),
            Tool::Click => {
                json!({"target":target,"delivery_mode":"background","element_token":request.token})
            }
            Tool::Type => {
                json!({"target":target,"delivery_mode":"background","element_token":request.token,"text":request.parameter,"literal":true})
            }
            Tool::Key => {
                json!({"target":target,"delivery_mode":"background","key":request.parameter})
            }
            Tool::Scroll => {
                json!({"target":target,"delivery_mode":"background","x":width/2.0,"y":height/2.0,
                "direction":request.parameter,"amount":3})
            }
            _ => return Err(Problem::Cancelled),
        };
        let result = self
            .call(tool.mcp().ok_or(Problem::Cancelled)?, args, live)
            .await?;
        if matches!(tool, Tool::Read | Tool::Screenshot)
            && !window.matches_result(&result["structuredContent"])
        {
            return Err(Problem::Window);
        }
        match tool {
            Tool::Read => {
                let rows = result["structuredContent"]["elements"]
                    .as_array()
                    .ok_or(Problem::Window)?;
                Ok(Output::Elements(
                    rows.iter().take(120).filter_map(element).collect(),
                ))
            }
            Tool::Screenshot => screenshot(&result),
            _ => Ok(Output::Done),
        }
    }
}

fn element(row: &Value) -> Option<Element> {
    if row["is_password"] == true
        || row["in_web_content"] == true
        || row["subrole"] == "AXSecureTextField"
    {
        return None;
    }
    // Normalize AX, UIA and AT-SPI names without forwarding arbitrary role
    // descriptions, control values or native element tokens to the model.
    let raw = row["role"]
        .as_str()?
        .trim_start_matches("AX")
        .to_ascii_lowercase();
    let role = match raw.as_str() {
        "button" | "push button" | "toggle button" => "button",
        "checkbox" | "check box" => "checkbox",
        "radiobutton" | "radio button" => "radio",
        "tab" | "page tab" | "tabitem" => "tab",
        "menuitem" | "menu item" => "menuitem",
        "combobox" | "combo box" => "combobox",
        "entry" | "textfield" | "textbox" => "textbox",
        "edit" if row["is_password"] == false => "textbox",
        "link" | "slider" | "switch" => &raw,
        _ => return None,
    };
    let label = ["label", "title", "placeholder"]
        .iter()
        .filter_map(|field| row[*field].as_str())
        .find(|value| !value.trim().is_empty())?;
    if role == "textbox" && row["value"] == label {
        return None;
    }
    // Keep Cua's original snapshot handle. Never re-target a changed control
    // by matching a label, row number or coordinates after driver refusal.
    let token = row["element_token"]
        .as_str()
        .filter(|value| row["enabled"] != false && snapshot_token(value))
        .map(String::from);
    Element::new(role, label, token)
}

fn snapshot_token(value: &str) -> bool {
    let Some((id, row)) = value.strip_prefix('s').and_then(|v| v.split_once(':')) else {
        return false;
    };
    id.len() == 8
        && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        && (1..=10).contains(&row.len())
        && row.bytes().all(|b| b.is_ascii_digit())
}

fn screenshot(result: &Value) -> Result<Output, Problem> {
    let item = result["content"]
        .as_array()
        .and_then(|items| items.iter().find(|i| i["type"] == "image"))
        .ok_or(Problem::Window)?;
    let data = item["data"]
        .as_str()
        .filter(|v| v.len() <= 3 * 1024 * 1024)
        .ok_or(Problem::Window)?;
    let bytes = STANDARD.decode(data).map_err(|_| Problem::Window)?;
    let mime = inf_codes_providers::raster_mime(&bytes)
        .filter(|m| item["mimeType"] == *m)
        .ok_or(Problem::Window)?;
    Ok(Output::Image(format!("data:{mime};base64,{data}")))
}

// A timeout closes the child. Never replay a possibly delivered action.
pub(super) async fn bounded<T>(
    future: impl Future<Output = Result<T, Problem>>,
) -> Result<T, Problem> {
    timeout(Duration::from_secs(20), future)
        .await
        .map_err(|_| Problem::Timeout)?
}
