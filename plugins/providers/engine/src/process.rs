mod tools;
pub use tools::DynamicTool;
pub(crate) use tools::tool_result;

use crate::{
    Control, Event, Interaction, Kind, Model, Pending, ProviderConfig, Run, Turn, acp, bridge,
    catalog::valid_option, claude, codex,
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
// Full-size generations can exceed the normal JSON-RPC envelope. Only a
// running Codex transport reads larger replies. Outgoing requests stay capped.
const MAX_CODEX_LINE: u64 = 12 * 1024 * 1024;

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

pub(crate) struct Launch {
    pub entry: ProviderConfig,
    pub worker: Option<Command>,
}

impl Launch {
    pub fn supports_permission_mode(&self, mode: crate::PermissionMode) -> bool {
        bridge::permission_modes(self.entry.kind, self.worker.is_some()).contains(&mode)
    }
}

pub(crate) struct Client {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    pub cwd: String,
    pub interrupt: Option<Value>,
    tx: mpsc::Sender<Event>,
    pub control: Control,
    tools: tools::Tools,
    listing: bool,
    next: u64,
    line: Vec<u8>,
    read_limit: u64,
}

impl Client {
    fn open(
        entry: &ProviderConfig,
        worker: Option<Command>,
        cwd: &Path,
        turn: Option<&Turn>,
        tx: mpsc::Sender<Event>,
        control: Control,
    ) -> Result<Self> {
        let cwd = cwd
            .to_str()
            .context("invalid provider workspace")?
            .to_owned();
        let is_bridge = worker.is_some();
        let mut cmd = worker.unwrap_or_else(|| Command::new(&entry.command));
        if is_bridge {
            let directory = entry
                .command
                .parent()
                .context("missing provider directory")?;
            let path = env::var_os("PATH").unwrap_or_default();
            let paths = std::iter::once(directory.to_path_buf())
                .chain(env::split_paths(&path).filter(|p| p.is_absolute() && p != directory));
            cmd.env("PATH", env::join_paths(paths)?);
        } else {
            cmd.args(&entry.args);
        }
        cmd.current_dir(&cwd)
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
        // Recreate only this turn's local CLI context. Never propagate the
        // parent app's tokens, pairing configuration or arbitrary overrides.
        if let Some(turn) = turn
            && let Some(context) = &turn.context
            && context.cli
            && let Some(chat) = &turn.thread_id
        {
            cmd.env(
                "INF_CODES_CLI",
                crate::sidecar::executable().unwrap_or_else(|| "inf.codes".into()),
            )
            .env("INF_CODES_AGENT_CHAT", chat)
            .env("INF_CODES_AGENT_TURN", &context.turn_id)
            .env("INF_CODES_AGENT_NODE", &context.node);
            if let Some(path) = &context.rpc_file {
                cmd.env("INF_CODES_AGENT_RPC", path);
            }
            if let Some(path) = &context.thread_storage {
                cmd.env("INF_CODES_THREAD_STORAGE", path);
            }
        }
        #[cfg(windows)]
        cmd.creation_flags(0x0800_0000);
        if !is_bridge {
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
                Kind::Pi => bail!("Pi bridge unavailable"),
            }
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
            tools: Default::default(),
            listing: turn.is_none(),
            interrupt: None,
            next: 0,
            line: Vec::new(),
            read_limit: if turn.is_some() && entry.kind == Kind::Codex {
                MAX_CODEX_LINE
            } else {
                MAX_LINE
            },
        })
    }

    pub fn id(&mut self) -> u64 {
        self.next += 1;
        self.next
    }

    pub async fn emit(&self, event: Event) -> Result<()> {
        if !self.listing {
            let event = match event {
                Event::Tool { id, name, status } => Event::Tool {
                    id: crate::activity::redact(&id, 128),
                    name: crate::activity::redact(&name, 240),
                    status: crate::activity::redact(&status, 48),
                },
                other => other,
            };
            self.tx
                .send(event)
                .await
                .map_err(|_| anyhow::anyhow!("cancelled"))?;
        }
        Ok(())
    }

    pub async fn permission(&mut self, tool: &str, description: &str) -> Result<bool> {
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
        let answer = self
            .interaction(Interaction::Approval, |id| Event::Permission {
                id,
                tool: tool.into(),
                description: description.into(),
            })
            .await?;
        Ok(answer == true)
    }

    pub async fn question(&mut self, questions: Value) -> Result<Value> {
        ensure!(
            !self.listing && !*self.control.cancel.borrow(),
            "unexpected question"
        );
        self.interaction(Interaction::Question(questions.clone()), |id| {
            Event::Question { id, questions }
        })
        .await
    }

    fn pending(&self, kind: Interaction) -> Result<(String, oneshot::Receiver<Value>)> {
        static ID: AtomicU64 = AtomicU64::new(1);
        let id = ID.fetch_add(1, Ordering::Relaxed).to_string();
        let (reply, rx) = oneshot::channel();
        {
            let mut slot = self.control.pending.lock().expect("pending approval");
            ensure!(slot.is_none(), "concurrent approval");
            *slot = Some(Pending {
                id: id.clone(),
                kind,
                reply,
            });
        }
        Ok((id, rx))
    }

    async fn interaction(
        &mut self,
        kind: Interaction,
        event: impl FnOnce(String) -> Event,
    ) -> Result<Value> {
        let (id, rx) = self.pending(kind)?;
        self.emit(event(id.clone())).await?;
        let allow = tokio::select! {
            _ = self.child.wait() => Err(anyhow::anyhow!("provider disconnected")),
            answer = timeout(Duration::from_secs(300), rx) => {
                Ok(answer.ok().and_then(Result::ok).unwrap_or(Value::Null))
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
        ensure!(
            bytes.len() < MAX_LINE as usize,
            "provider request too large"
        );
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
        loop {
            if let Some(message) = self.read_or_reply().await? {
                return Ok(message);
            }
        }
    }

    /// Return control to the bridge after a tool reply so it can immediately
    /// resume live steering, even when the provider hasn't sent another frame.
    pub(crate) async fn read_or_reply(&mut self) -> Result<Option<Value>> {
        // A live steer can interrupt this read halfway through a JSON line.
        // Keep the prefix on the client until the next complete frame.
        let mut bounded = (&mut self.stdout).take(self.read_limit + 1 - self.line.len() as u64);
        let read = bounded.read_until(b'\n', &mut self.line);
        let count = if let Some(call) = &mut self.tools.pending {
            // A user-facing tool owns its deadline. Keep reading provider events,
            // including withdrawal, disconnection and a completed turn.
            tokio::select! {
                biased;
                reply = &mut call.reply => {
                    let request = self.tools.pending.take().expect("pending tool").request;
                    self.respond(&request, reply.context("tool cancelled")?).await?;
                    return Ok(None);
                }
                line = read => line,
            }
        } else {
            timeout(IDLE, read).await.context("provider idle timeout")?
        }
        .context("provider output failed")?;
        ensure!(count > 0, "provider disconnected");
        ensure!(
            self.line.len() as u64 <= self.read_limit,
            "provider output too large"
        );
        let value: Value =
            serde_json::from_slice(&self.line).context("invalid provider response")?;
        self.line.clear();
        ensure!(value.is_object(), "invalid provider response");
        Ok(Some(value))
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
            offered: Default::default(),
            pending: Default::default(),
            steer: Default::default(),
        },
        rx,
    )
}

pub(crate) async fn query(launch: Launch, cwd: &Path, query: bridge::Query<'_>) -> Result<Value> {
    let Launch { entry, worker } = launch;
    if worker.is_none() {
        return match query {
            bridge::Query::Commands => Ok(json!([])),
            bridge::Query::Fork { .. } => bail!("fork unsupported"),
            _ => Ok(json!({"supported":false})),
        };
    }
    let (tx, _) = mpsc::channel(1);
    let mut client = Client::open(&entry, worker, cwd, None, tx, control().0)?;
    let result = setup(bridge::query(&mut client, &entry, query)).await;
    client.stop(false).await;
    result
}

pub(crate) async fn codex_skills(entry: ProviderConfig, cwd: &Path) -> Result<Vec<Value>> {
    // Start from the application directory, not in an untrusted repository.
    // The target workspace is a parameter of skills/list. Never start a thread.
    let (tx, _) = mpsc::channel(1);
    let mut client = Client::open(&entry, None, &env::current_dir()?, None, tx, control().0)?;
    let cwd = cwd.to_str().context("invalid workspace")?;
    let result = setup(codex::skills(&mut client, Some(cwd))).await;
    client.stop(false).await;
    result
}

pub(crate) async fn models(launch: Launch, cwd: PathBuf) -> Result<Vec<Model>> {
    let Launch { entry, worker } = launch;
    let is_bridge = worker.is_some();
    let (tx, _) = mpsc::channel(1);
    let mut client = Client::open(&entry, worker, &cwd, None, tx, control().0)?;
    let result = timeout(STARTUP, async {
        if is_bridge {
            return bridge::models(&mut client, &entry).await;
        }
        match entry.kind {
            Kind::Codex => codex::models(&mut client).await,
            Kind::Claude => claude::models(&mut client).await,
            Kind::Acp => acp::models(&mut client).await,
            Kind::Pi => bail!("Pi bridge unavailable"),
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

pub(crate) fn start(launch: Launch, cwd: PathBuf, turn: Turn) -> Result<Run> {
    crate::validate_attachments(&turn.attachments)?;
    let Launch { entry, worker } = launch;
    let is_bridge = worker.is_some();
    let handle = tokio::runtime::Handle::try_current().context("missing provider runtime")?;
    let (control, mut cancelled) = control();
    let (tx, events) = mpsc::channel(64);
    let mut client = Client::open(
        &entry,
        worker,
        &cwd,
        Some(&turn),
        tx.clone(),
        control.clone(),
    )?;
    handle.spawn(async move {
        let result = tokio::select! {
            biased;
            _=cancelled.changed()=>Event::Cancelled,
            _=tx.closed()=>Event::Cancelled,
            result=async{
                if is_bridge {return bridge::run(&mut client,&entry,&turn).await;}
                match entry.kind {
                    Kind::Codex=>codex::run(&mut client,&turn).await,
                    Kind::Claude=>claude::run(&mut client,&turn).await,
                    Kind::Acp=>acp::run(&mut client,&turn).await,
                    Kind::Pi=>bail!("Pi bridge unavailable"),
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
        client.control.steer.lock().expect("steer").take();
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
        "image_input_unsupported" => "image_input_unsupported",
        "codex_tools_unavailable" => "codex_tools_unavailable",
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

pub(crate) fn result(mut message: Value) -> Result<Value> {
    ensure!(message.get("error").is_none(), "provider request failed");
    message
        .get_mut("result")
        .map(Value::take)
        .context("missing provider result")
}
