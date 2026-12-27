use super::{Command, Event, Request, cast::Cast, key_code, local_url};
use crate::{plugins, storage};
use anyhow::{Context, Result, bail, ensure};
use futures_util::{SinkExt, StreamExt};
use inf_codes_sync::{ActionError, Host};
use serde_json::{Value, json};
use std::{
    env, fs,
    path::PathBuf,
    process::{Child, Stdio},
    sync::mpsc,
    time::Duration,
};
use tokio::{
    net::TcpStream,
    sync::mpsc::Receiver,
    time::{Instant, sleep, sleep_until, timeout},
};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async, tungstenite::Message};
use url::Url;

fn executable() -> Option<PathBuf> {
    let custom = env::var_os("INF_CODES_CHROME").map(PathBuf::from);
    let mut paths: Vec<_> = custom.into_iter().filter(|p| p.is_absolute()).collect();
    #[cfg(target_os = "macos")]
    for name in ["Google Chrome", "Chromium", "Microsoft Edge"] {
        paths.push(format!("/Applications/{name}.app/Contents/MacOS/{name}").into());
    }
    #[cfg(windows)]
    for base in ["PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"] {
        if let Some(dir) = env::var_os(base) {
            for file in [
                r"Google\Chrome\Application\chrome.exe",
                r"Microsoft\Edge\Application\msedge.exe",
            ] {
                paths.push(PathBuf::from(&dir).join(file));
            }
        }
    }
    #[cfg(target_os = "linux")]
    for path in [
        "/usr/bin/google-chrome",
        "/usr/bin/google-chrome-stable",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
        "/snap/bin/chromium",
    ] {
        paths.push(path.into());
    }
    paths.into_iter().find(|p| p.is_file())
}

struct Profile {
    dir: PathBuf,
    child: Option<Child>,
    temporary: bool,
    _lease: fs::File,
}

impl Drop for Profile {
    fn drop(&mut self) {
        if let Some(child) = self.child.as_mut() {
            let _ = child.kill();
            let _ = child.wait();
        }
        if self.temporary {
            let _ = storage::move_to_trash(&self.dir);
        }
    }
}

struct Tab {
    _profile: Profile,
    socket: WebSocketStream<MaybeTlsStream<TcpStream>>,
    session: Option<String>,
    sequence: u64,
    narrow: bool,
    size: (u32, u32),
    cast: Cast,
    blocked: bool,
    port: u16,
}

impl Tab {
    async fn launch(
        executable: PathBuf,
        url: String,
        narrow: bool,
        directory: Option<PathBuf>,
    ) -> Result<Self> {
        let temporary = directory.is_none();
        let dir = match directory {
            Some(path) => {
                storage::private_dir(&path)?;
                path
            }
            None => {
                let mut builder = tempfile::Builder::new();
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    builder.permissions(fs::Permissions::from_mode(0o700));
                }
                builder
                    .prefix("inf-browser-")
                    .disable_cleanup(true)
                    .tempdir()?
                    .keep()
            }
        };
        // An immediate reopen waits for the previous process to flush its profile.
        let lease = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(dir.join("inf.lock"))?;
        while let Err(error) = lease.try_lock() {
            if let fs::TryLockError::Error(err) = error {
                return Err(err.into());
            }
            sleep(Duration::from_millis(40)).await;
        }
        let path = dir.join("DevToolsActivePort");
        let previous = fs::read_to_string(&path).ok();
        let mut profile = Profile {
            dir,
            child: None,
            temporary,
            _lease: lease,
        };
        let mut data = std::ffi::OsString::from("--user-data-dir=");
        data.push(&profile.dir);
        profile.child = Some(
            std::process::Command::new(executable)
                .arg(data)
                .args([
                    "--headless",
                    "--force-device-scale-factor=3",
                    "--no-first-run",
                    "--no-default-browser-check",
                    "--disable-background-networking",
                    "--disable-extensions",
                    "--disable-sync",
                    "--remote-debugging-address=127.0.0.1",
                    "--remote-debugging-port=0",
                    "about:blank",
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()?,
        );
        let (port, socket) = loop {
            ensure!(profile.child.as_mut().unwrap().try_wait()?.is_none());
            if let Ok(file) = fs::read_to_string(&path)
                && previous.as_ref() != Some(&file)
                && let Some((port, endpoint)) = file.split_once('\n')
                && let Ok(port) = port.trim().parse::<u16>()
                && endpoint.starts_with("/devtools/browser/")
            {
                let (socket, _) =
                    connect_async(format!("ws://127.0.0.1:{port}{}", endpoint.trim())).await?;
                break (port, socket);
            }
            sleep(Duration::from_millis(40)).await;
        };
        let mut tab = Self {
            _profile: profile,
            socket,
            session: None,
            sequence: 0,
            narrow,
            size: (0, 0),
            cast: Cast::default(),
            blocked: false,
            port,
        };
        tab.call("Browser.setDownloadBehavior", json!({"behavior":"deny"}))
            .await?;
        let target = tab
            .call("Target.createTarget", json!({"url":"about:blank"}))
            .await?;
        let attached = tab
            .call(
                "Target.attachToTarget",
                json!({"targetId":target["targetId"],"flatten":true}),
            )
            .await?;
        tab.session = Some(
            attached["sessionId"]
                .as_str()
                .context("missing tab")?
                .into(),
        );
        tab.call("Page.enable", json!({})).await?;
        tab.call(
            "Fetch.enable",
            json!({"patterns":[{"resourceType":"Document"}]}),
        )
        .await?;
        tab.viewport(narrow, None).await?;
        // Wait for the navigation to commit before accepting the first capture.
        tab.call("Page.navigate", json!({"url":url})).await?;
        Ok(tab)
    }

    async fn send(&mut self, method: &str, params: Value) -> Result<u64> {
        self.sequence += 1;
        let mut message = json!({"id":self.sequence, "method":method, "params":params});
        if let Some(session) = &self.session {
            message["sessionId"] = json!(session);
        }
        self.socket.send(Message::text(message.to_string())).await?;
        Ok(self.sequence)
    }

    // Continue intercepting document requests even when neither client is viewing the tab.
    async fn receive(&mut self) -> Result<Value> {
        let message = self.socket.next().await.context("browser closed")??;
        if !message.is_text() {
            return Ok(Value::Null);
        }
        let mut packet: Value = serde_json::from_slice(&message.into_data())?;
        let params = &packet["params"];
        match packet["method"].as_str() {
            Some("Page.screencastFrame") => {
                self.send(
                    "Page.screencastFrameAck",
                    json!({"sessionId": params["sessionId"]}),
                )
                .await?;
                // Chrome can send the previous surface once after a resize.
                let metadata = &params["metadata"];
                let width = metadata["deviceWidth"].as_f64().unwrap_or_default();
                let height = metadata["deviceHeight"].as_f64().unwrap_or_default();
                if (width * self.size.1 as f64 - height * self.size.0 as f64).abs()
                    <= 2.0 * (width + height)
                    && let Value::String(data) = packet["params"]["data"].take()
                {
                    self.cast.push(data);
                }
            }
            Some("Page.frameNavigated") if params["frame"].get("parentId").is_none() => {
                self.cast.clear()
            }
            Some("Fetch.requestPaused") => {
                let id = &params["requestId"];
                let url = params["request"]["url"].as_str().unwrap_or_default();
                if local_url(url).is_some() && Url::parse(url)?.port() != Some(self.port) {
                    self.send("Fetch.continueRequest", json!({"requestId":id}))
                        .await?;
                } else {
                    self.blocked = true;
                    self.send(
                        "Fetch.failRequest",
                        json!({"requestId":id,"errorReason":"BlockedByClient"}),
                    )
                    .await?;
                }
            }
            Some("Page.javascriptDialogOpening") => {
                self.send("Page.handleJavaScriptDialog", json!({"accept":false}))
                    .await?;
            }
            Some(
                "Inspector.detached" | "Inspector.targetCrashed" | "Target.detachedFromTarget",
            ) => bail!("tab closed"),
            _ => {}
        }
        Ok(packet)
    }

    async fn call(&mut self, method: &str, params: Value) -> Result<Value> {
        let id = self.send(method, params).await?;
        loop {
            let mut packet = self.receive().await?;
            if packet["id"] == id {
                ensure!(packet.get("error").is_none(), "Chrome rejected {method}");
                return Ok(packet["result"].take());
            }
        }
    }

    async fn start_cast(&mut self) -> Result<()> {
        self.cast.idle = Some(Instant::now() + Duration::from_secs(2));
        self.call(
            "Page.startScreencast",
            json!({
                "format":"jpeg","quality": if self.narrow {85} else {76},"everyNthFrame":1,"maxWidth":1280,"maxHeight":1800
            }),
        )
        .await?;
        Ok(())
    }

    async fn stop_cast(&mut self) -> Result<()> {
        self.cast.idle = None;
        self.cast.clear();
        self.call("Page.stopScreencast", json!({})).await?;
        Ok(())
    }

    async fn viewport(&mut self, narrow: bool, ratio: Option<f64>) -> Result<()> {
        let mut width = if narrow { 390 } else { 1280 };
        let mut height = if narrow { 740 } else { 800 };
        if let Some(ratio) = ratio {
            height = (width as f64 / ratio).round() as u32;
            if height > 1920 {
                height = 1920;
                width = (height as f64 * ratio).round() as u32;
            }
        }
        if self.size == (width, height) && self.narrow == narrow {
            return Ok(());
        }
        let restart = self.cast.idle.is_some();
        if restart {
            self.stop_cast().await?;
        }
        self.call(
            "Emulation.setDeviceMetricsOverride",
            json!({
                "width":width, "height":height, "deviceScaleFactor":if narrow {3} else {1}, "mobile":false
            }),
        )
        .await?;
        self.size = (width, height);
        self.narrow = narrow;
        if restart {
            self.start_cast().await?;
        }
        Ok(())
    }

    async fn metadata(&mut self) -> Result<Value> {
        let history = self.call("Page.getNavigationHistory", json!({})).await?;
        let index = history["currentIndex"].as_u64().unwrap_or_default() as usize;
        let entries = history["entries"].as_array().context("missing history")?;
        let url = entries
            .get(index)
            .and_then(|v| v["url"].as_str())
            .unwrap_or_default();
        let local = local_url(url);
        if local.is_none() && url != "about:blank" {
            return Ok(json!({"blocked":true}));
        }
        Ok(json!({
            "url": local.unwrap_or_default(),
            "width":self.size.0, "height":self.size.1,
            "narrow": self.narrow,
            "back": index > 0 && local_entry(&entries[index - 1]),
            "forward": entries.get(index + 1).is_some_and(local_entry),
            "blocked": self.blocked,
        }))
    }

    async fn frame(&mut self, previous: Option<String>) -> Result<Value> {
        let mut metadata = self.metadata().await?;
        if metadata.get("url").is_none() {
            return Ok(metadata);
        }
        for quality in [78, 42, 15] {
            let mut frame = self
                .call(
                    "Page.captureScreenshot",
                    json!({"format":"jpeg","quality":quality,"optimizeForSpeed":true}),
                )
                .await?;
            let data = frame["data"].as_str().context("missing image")?;
            if data.len() > 900_000 {
                continue;
            }
            let digest = hex::encode(ring::digest::digest(&ring::digest::SHA256, data.as_bytes()));
            let unchanged = previous.as_ref() == Some(&digest);
            let image = if unchanged {
                Value::Null
            } else {
                frame["data"].take()
            };
            metadata["digest"] = json!(digest);
            metadata["image"] = image;
            return Ok(metadata);
        }
        bail!("oversized frame")
    }

    async fn input(&mut self, event: Event) -> Result<Value> {
        let (w, h) = self.size;
        let coords = |x: f64, y: f64| {
            (
                (x * w as f64).min((w - 1) as f64),
                (y * h as f64).min((h - 1) as f64),
            )
        };
        self.blocked = false;
        match event {
            Event::Control { .. } => bail!("expected a page gesture"),
            Event::Viewport { narrow, ratio } => self.viewport(narrow, ratio).await?,
            Event::Navigate { url } => {
                self.call(
                    "Page.navigate",
                    json!({"url":local_url(&url).context("invalid address")?}),
                )
                .await?;
            }
            Event::Reload => {
                self.send("Page.reload", json!({})).await?;
            }
            Event::Back | Event::Forward => {
                let history = self.call("Page.getNavigationHistory", json!({})).await?;
                let index = history["currentIndex"].as_i64().unwrap_or_default()
                    + if matches!(event, Event::Back) { -1 } else { 1 };
                let entry = &history["entries"][index as usize];
                if local_entry(entry) {
                    self.send(
                        "Page.navigateToHistoryEntry",
                        json!({"entryId":entry["id"]}),
                    )
                    .await?;
                }
            }
            Event::Click { x, y } => {
                let (x, y) = coords(x, y);
                self.call(
                    "Input.dispatchMouseEvent",
                    json!({"type":"mouseMoved","x":x,"y":y}),
                )
                .await?;
                for kind in ["mousePressed", "mouseReleased"] {
                    self.call(
                        "Input.dispatchMouseEvent",
                        json!({"type":kind,"x":x,"y":y,"button":"left","clickCount":1}),
                    )
                    .await?;
                }
            }
            Event::Scroll { x, y, dx, dy } => {
                let (x, y) = coords(x, y);
                self.call(
                    "Input.dispatchMouseEvent",
                    json!({"type":"mouseWheel","x":x,"y":y,"deltaX":dx,"deltaY":dy}),
                )
                .await?;
            }
            Event::Text { text } => {
                self.call("Input.insertText", json!({"text":text})).await?;
            }
            Event::Key { key } => {
                for kind in ["keyDown", "keyUp"] {
                    let text = match (kind, key.as_str()) {
                        ("keyDown", "Enter") => "\r",
                        ("keyDown", " ") => " ",
                        _ => "",
                    };
                    self.call("Input.dispatchKeyEvent", json!({"type":kind,"key":key,"windowsVirtualKeyCode":key_code(&key),"text":text})).await?;
                }
            }
        }
        Ok(json!(true))
    }
}

fn local_entry(value: &Value) -> bool {
    value["url"].as_str().and_then(local_url).is_some()
}

pub(super) async fn run(
    host: &Host,
    version: (u64, String),
    url: String,
    narrow: bool,
    ready: mpsc::Sender<Result<(), ActionError>>,
    mut requests: Receiver<Request>,
    profile: Option<PathBuf>,
) -> Result<()> {
    let Some(executable) = executable() else {
        let _ = ready.send(Err(ActionError::Unavailable));
        return Ok(());
    };
    let mut changes = host.subscribe();
    let mut tab = timeout(
        Duration::from_secs(12),
        Tab::launch(executable, url, narrow, profile),
    )
    .await??;
    ready.send(Ok(()))?;
    loop {
        if plugins::enabled(host, "browser").as_ref() != Ok(&version) || requests.is_closed() {
            break;
        }
        if tab.cast.has_ready() {
            let metadata = timeout(Duration::from_secs(3), tab.metadata())
                .await
                .ok()
                .and_then(Result::ok);
            tab.cast.flush(metadata);
        }
        if tab
            .cast
            .idle
            .is_some_and(|deadline| deadline <= Instant::now())
        {
            timeout(Duration::from_secs(3), tab.stop_cast()).await??;
        }
        let deadline = tab.cast.deadline();
        tokio::select! {
            _ = sleep_until(deadline.unwrap_or_else(Instant::now)), if deadline.is_some() => continue,
            _ = changes.changed() => continue,
            packet = tab.receive() => { packet?; }
            request = requests.recv() => {
                let Some(request) = request else { break };
                if requests.is_closed() || plugins::enabled(host, "browser").as_ref() != Ok(&version) {
                    break;
                }
                if let Command::Stream(after) = request.command {
                    if tab.cast.idle.is_none() && !matches!(timeout(Duration::from_secs(3),tab.start_cast()).await,Ok(Ok(()))) {
                        tab.cast.idle = None;
                        let _ = request.reply.send(Err(ActionError::Unavailable));
                    } else {
                        tab.cast.read(after,request.reply);
                    }
                    continue;
                }
                let outcome = timeout(Duration::from_secs(5), async {
                    match request.command {
                        // Chrome briefly detaches the old render process during navigation.
                        // Only the read is safe to retry.
                        Command::Frame(previous) => match tab.frame(previous.clone()).await {
                            Ok(frame) => Ok(frame),
                            Err(_) => {
                                sleep(Duration::from_millis(80)).await;
                                tab.frame(previous).await
                            }
                        },
                        Command::Stream(_) => unreachable!(),
                        Command::Input(event) => tab.input(event).await,
                    }
                }).await;
                let _ = request.reply.send(match outcome {
                    Ok(result) => result.map_err(|_| ActionError::Failed),
                    Err(_) => Err(ActionError::OutcomeUnknown),
                });
            }
        }
    }
    tab.session = None;
    let _ = timeout(Duration::from_secs(1), tab.send("Browser.close", json!({}))).await;
    if let Some(child) = tab._profile.child.as_mut() {
        for _ in 0..100 {
            if child.try_wait()?.is_some() {
                break;
            }
            sleep(Duration::from_millis(20)).await;
        }
    }
    Ok(())
}
