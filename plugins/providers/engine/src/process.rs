use crate::{
    Control, Event, Kind, Model, Pending, ProviderConfig, Run, Turn, acp, catalog::valid_option,
    claude, codex,
};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{
    env,
    ffi::OsStr,
    path::{Path, PathBuf},
    process::Stdio,
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::{mpsc, oneshot, watch},
    time::timeout,
};

const STARTUP: Duration = Duration::from_secs(25);
const IDLE: Duration = Duration::from_secs(900);
const GRACE: Duration = Duration::from_millis(350);
const MAX_LINE: u64 = 4 * 1024 * 1024;

fn internal_key(key: &OsStr) -> bool {
    let key = key.to_string_lossy().to_ascii_uppercase();
    key.starts_with("BB_")
        || key.starts_with("INF_CODES_")
        || matches!(
            key.as_str(),
            "CLAUDECODE"
                | "CLAUDE_CODE_ENTRYPOINT"
                | "CODEX_THREAD_ID"
                | "CODEX_INTERNAL_ORIGINATOR_OVERRIDE"
        )
}

pub(crate) struct Client {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    pub cwd: String,
    pub interrupt: Option<Value>,
    tx: mpsc::Sender<Event>,
    control: Control,
    listing: bool,
    next: u64,
}

impl Client {
    fn open(
        entry: &ProviderConfig,
        cwd: &Path,
        turn: Option<&Turn>,
        tx: mpsc::Sender<Event>,
        control: Control,
    ) -> Result<Self> {
        let cwd = cwd
            .to_str()
            .context("invalid provider workspace")?
            .to_owned();
        let mut cmd = Command::new(&entry.command);
        cmd.args(&entry.args)
            .current_dir(&cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        cmd.envs(&entry.env);
        for key in env::vars_os()
            .map(|(key, _)| key)
            .chain(entry.env.keys().map(Into::into))
        {
            if internal_key(&key) {
                cmd.env_remove(key);
            }
        }
        #[cfg(windows)]
        cmd.creation_flags(0x0800_0000);
        match entry.kind {
            Kind::Codex => {
                cmd.arg("app-server");
            }
            Kind::Claude => claude::configure(&mut cmd, turn),
            Kind::Acp if entry.id == "acp-opencode" => {
                cmd.env("OPENCODE_CLIENT", "acp")
                    .env("OPENCODE_ENABLE_QUESTION_TOOL", "false");
            }
            Kind::Acp => {}
        }
        let mut child = cmd.spawn().context("provider launch failed")?;
        let stdin = child.stdin.take().context("missing provider stdin")?;
        let stdout = BufReader::new(child.stdout.take().context("missing provider stdout")?);
        Ok(Self {
            child,
            stdin,
            stdout,
            cwd,
            tx,
            control,
            listing: turn.is_none(),
            interrupt: None,
            next: 0,
        })
    }

    pub fn id(&mut self) -> u64 {
        self.next += 1;
        self.next
    }

    pub async fn emit(&self, event: Event) -> Result<()> {
        if !self.listing {
            self.tx
                .send(event)
                .await
                .map_err(|_| anyhow::anyhow!("cancelled"))?;
        }
        Ok(())
    }

    pub async fn permission(&mut self, tool: &str, description: &str) -> Result<bool> {
        static ID: AtomicU64 = AtomicU64::new(1);
        // Model discovery is deliberately noninteractive and cannot grant tools.
        // Never allow an operation whose complete description would be truncated.
        if self.listing
            || *self.control.cancel.borrow()
            || tool.chars().count() > 100
            || description.trim().is_empty()
            || description.chars().count() > 4096
        {
            return Ok(false);
        }
        let id = ID.fetch_add(1, Ordering::Relaxed).to_string();
        let (reply, rx) = oneshot::channel();
        {
            let mut slot = self.control.pending.lock().expect("pending approval");
            ensure!(slot.is_none(), "concurrent approval");
            *slot = Some(Pending {
                id: id.clone(),
                reply,
            });
        }
        self.emit(Event::Permission {
            id: id.clone(),
            tool: tool.into(),
            description: description.into(),
        })
        .await?;
        let allow = tokio::select! {
            _ = self.child.wait() => Err(anyhow::anyhow!("provider disconnected")),
            answer = timeout(Duration::from_secs(300), rx) => {
                Ok(answer.is_ok_and(|r| r.unwrap_or(false)))
            }
        };
        self.control
            .pending
            .lock()
            .expect("pending approval")
            .take();
        self.emit(Event::PermissionResolved { id }).await?;
        allow
    }

    pub async fn send(&mut self, message: Value) -> Result<()> {
        let mut bytes = serde_json::to_vec(&message)?;
        bytes.push(b'\n');
        timeout(STARTUP, async {
            self.stdin.write_all(&bytes).await?;
            self.stdin.flush().await
        })
        .await
        .context("provider session timed out")?
        .context("provider input closed")
    }

    pub async fn read(&mut self) -> Result<Value> {
        let mut bytes = Vec::new();
        let mut bounded = (&mut self.stdout).take(MAX_LINE + 1);
        let count = timeout(IDLE, bounded.read_until(b'\n', &mut bytes))
            .await
            .context("provider idle timeout")?
            .context("provider output failed")?;
        ensure!(count > 0, "provider disconnected");
        ensure!(count as u64 <= MAX_LINE, "provider output too large");
        let value: Value = serde_json::from_slice(&bytes).context("invalid provider response")?;
        ensure!(value.is_object(), "invalid provider response");
        Ok(value)
    }

    pub async fn request(&mut self, method: &str, params: Value) -> Result<u64> {
        let id = self.id();
        self.send(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))
            .await?;
        Ok(id)
    }

    pub async fn respond(&mut self, id: &Value, result: Value) -> Result<()> {
        self.send(json!({"jsonrpc":"2.0","id":id,"result":result}))
            .await
    }

    pub async fn unsupported(&mut self, id: &Value) -> Result<()> {
        self.send(json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Unsupported request"}})).await
    }

    async fn stop(&mut self, interrupt: bool) {
        if interrupt && let Some(message) = self.interrupt.take() {
            let _ = timeout(GRACE, self.send(message)).await;
        }
        let _ = self.stdin.shutdown().await;
        if timeout(GRACE, self.child.wait()).await.is_err() {
            let _ = self.child.kill().await;
        }
    }

    pub async fn session(&self, id: &str) -> Result<()> {
        ensure!(valid_option(id, 256), "invalid provider session");
        self.emit(Event::Session { id: id.into() }).await
    }
}

fn control() -> (Control, watch::Receiver<bool>) {
    let (cancel, rx) = watch::channel(false);
    (
        Control {
            cancel,
            pending: Default::default(),
        },
        rx,
    )
}

pub(crate) async fn models(entry: ProviderConfig, cwd: PathBuf) -> Result<Vec<Model>> {
    let (tx, _) = mpsc::channel(1);
    let mut client = Client::open(&entry, &cwd, None, tx, control().0)?;
    let result = timeout(STARTUP, async {
        match entry.kind {
            Kind::Codex => codex::models(&mut client).await,
            Kind::Claude => claude::models(&mut client).await,
            Kind::Acp => acp::models(&mut client).await,
        }
    })
    .await;
    client.stop(false).await;
    let mut list = result.context("model listing timed out")??;
    let mut ids = std::collections::BTreeSet::new();
    list.retain(|m| valid_option(&m.id, 256) && ids.insert(m.id.clone()));
    if list.len() > 2048 {
        bail!("provider model catalog too large");
    }
    Ok(list)
}

pub(crate) fn start(entry: ProviderConfig, cwd: PathBuf, turn: Turn) -> Result<Run> {
    let handle = tokio::runtime::Handle::try_current().context("missing provider runtime")?;
    let (control, mut cancelled) = control();
    let (tx, events) = mpsc::channel(64);
    let mut client = Client::open(&entry, &cwd, Some(&turn), tx.clone(), control.clone())?;
    handle.spawn(async move {
        let result = tokio::select! {
            biased;
            _=cancelled.changed()=>Event::Cancelled,
            _=tx.closed()=>Event::Cancelled,
            result=async{
                match entry.kind {
                    Kind::Codex=>codex::run(&mut client,&turn).await,
                    Kind::Claude=>claude::run(&mut client,&turn).await,
                    Kind::Acp=>acp::run(&mut client,&turn).await,
                }
            }=>match result {
                Ok(())=>Event::Done,
                Err(error)=>Event::Failed{message:failure_code(&error).into()},
            }
        };
        client
            .control
            .pending
            .lock()
            .expect("pending approval")
            .take();
        client.stop(!matches!(result, Event::Done)).await;
        let _ = tx.send(result).await;
    });
    Ok(Run { events, control })
}

fn failure_code(error: &anyhow::Error) -> &'static str {
    match error.to_string().as_str() {
        "provider idle timeout" | "provider session timed out" => "timeout",
        "ACP session resume unavailable" | "resume_unavailable" => "resume_unavailable",
        "auth_required" => "auth_required",
        "ACP session mismatch" | "session_mismatch" => "session_mismatch",
        "unknown ACP model" | "invalid_model" => "invalid_model",
        "provider disconnected" | "provider input closed" | "provider output failed" => {
            "provider_disconnected"
        }
        _ => "provider_failed",
    }
}

pub(crate) async fn setup<T>(future: impl Future<Output = Result<T>>) -> Result<T> {
    timeout(STARTUP, future)
        .await
        .context("provider session timed out")?
}

pub(crate) fn text<'v>(value: &'v Value, name: &str) -> Option<&'v str> {
    value.get(name)?.as_str().filter(|s| !s.is_empty())
}

pub(crate) fn items(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}

pub(crate) fn usage(value: &Value, input: &str, output: &str) -> Option<Event> {
    let input = value[input].as_u64()?;
    let output = value[output].as_u64()?;
    Some(Event::Usage { input, output })
}

pub(crate) fn result(message: Value) -> Result<Value> {
    ensure!(message.get("error").is_none(), "provider request failed");
    message
        .get("result")
        .cloned()
        .context("missing provider result")
}
