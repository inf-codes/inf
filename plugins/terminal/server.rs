//! Terminals belong to this node. Neither a chat nor a client connection owns a PTY.
#[path = "output.rs"]
mod output;
#[path = "process.rs"]
mod process;
#[cfg(test)]
#[path = "tests.rs"]
mod tests;

use crate::{plugins, projects, storage::Store};
use anyhow::{Result, anyhow};
use base64::prelude::{BASE64_STANDARD, Engine as _};
use inf_codes_sync::{ActionError, Host, Outcome};
use output::Output;
use portable_pty::PtySize;
use process::{Input, Process};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    ops::Bound::{Excluded, Unbounded},
    path::Path,
    sync::{Arc, Mutex},
};

const MAX_INPUT: usize = 16 * 1024;
const PAGE: usize = 512;

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Open {
    project_id: Option<String>,
    cols: Option<u16>,
    rows: Option<u16>,
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct List {
    after: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Target {
    id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Rename {
    id: String,
    title: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Resize {
    id: String,
    cols: u16,
    rows: u16,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Write {
    id: String,
    text: Option<String>,
    data: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Read {
    id: String,
    #[serde(default)]
    cursor: u64,
    #[serde(default)]
    wait_ms: u16,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Info {
    id: String,
    title: String,
    project_id: Option<String>,
    exit_code: Option<u32>,
}

struct Session {
    info: Info,
    process: Option<Process>,
    output: Arc<Output>,
}

#[derive(Default)]
struct Catalog {
    sessions: BTreeMap<String, Session>,
    created: u64,
    revision: u64,
}

struct Terminals {
    publisher: Host,
    catalog: Mutex<Catalog>,
    command: fn(Option<&Path>) -> portable_pty::CommandBuilder,
}

fn parse<T: DeserializeOwned>(data: Value) -> Result<T, ActionError> {
    serde_json::from_value(data).map_err(|_| ActionError::InvalidPayload)
}

fn size(cols: u16, rows: u16) -> Result<PtySize, ActionError> {
    if !(2..=1000).contains(&cols) || !(1..=500).contains(&rows) {
        return Err(ActionError::InvalidPayload);
    }
    Ok(PtySize {
        cols,
        rows,
        ..PtySize::default()
    })
}

impl Terminals {
    // No command, output, path or tab title ever goes into a shared snapshot.
    fn publish(&self, catalog: &mut Catalog) -> Result<(), ActionError> {
        catalog.revision += 1;
        self.publisher.publish(
            "terminal",
            json!({
                "count":catalog.sessions.len(), "revision":catalog.revision,
            }),
        )
    }

    fn list(&self, query: List) -> Outcome {
        let catalog = self.catalog.lock().expect("terminal catalog");
        let from = query.after.as_deref().map_or(Unbounded, Excluded);
        let mut rows = catalog.sessions.range::<str, _>((from, Unbounded));
        let items: Vec<_> = rows
            .by_ref()
            .take(PAGE)
            .map(|(_, session)| &session.info)
            .collect();
        Ok(json!({"items":items, "more":rows.next().is_some()}))
    }

    fn open(self: &Arc<Self>, store: &Store, request: Open) -> Outcome {
        let size = size(request.cols.unwrap_or(80), request.rows.unwrap_or(24))?;
        let directory = request
            .project_id
            .as_deref()
            .map(|id| projects::resolve(store, id))
            .transpose()?;
        let cmd = (self.command)(directory.as_deref());
        let shell = cmd.get_shell();
        let name = Path::new(&shell)
            .file_name()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty() && s.len() <= 64 && !s.chars().any(char::is_control))
            .unwrap_or("shell");
        let mut random = [0; 16];
        getrandom::fill(&mut random).map_err(|_| ActionError::Failed)?;
        let mut catalog = self.catalog.lock().expect("terminal catalog");
        let number = catalog.created + 1;
        // Ordered for pagination. The nonce also prevents addressing a new
        // process with an old tab's ID after the server restarts.
        let id = format!("{number:016x}-{}", hex::encode(random));
        let output = Arc::new(Output::default());
        let owner = Arc::downgrade(self);
        let key = id.clone();
        let process = process::spawn(cmd, size, output.clone(), move |code| {
            if let Some(owner) = owner.upgrade() {
                let mut catalog = owner.catalog.lock().expect("terminal catalog");
                if let Some(session) = catalog.sessions.get_mut(&key) {
                    session.info.exit_code = Some(code);
                    session.process.take();
                    let _ = owner.publish(&mut catalog);
                }
            }
        })
        .map_err(|_| ActionError::Failed)?;
        let info = Info {
            id: id.clone(),
            title: format!("{name} #{number}"),
            project_id: request.project_id,
            exit_code: None,
        };
        let response = json!(info);
        catalog.created = number;
        catalog.sessions.insert(
            id.clone(),
            Session {
                info,
                process: Some(process),
                output,
            },
        );
        if let Err(error) = self.publish(&mut catalog) {
            catalog.sessions.remove(&id);
            return Err(error);
        }
        Ok(response)
    }

    fn input(&self, id: &str, input: Input) -> Outcome {
        let catalog = self.catalog.lock().expect("terminal catalog");
        let process = catalog
            .sessions
            .get(id)
            .and_then(|s| s.process.as_ref())
            .ok_or(ActionError::Unavailable)?;
        process.input.try_send(input).map_err(|error| match error {
            tokio::sync::mpsc::error::TrySendError::Full(_) => ActionError::Busy,
            tokio::sync::mpsc::error::TrySendError::Closed(_) => ActionError::Unavailable,
        })?;
        Ok(Value::Bool(true))
    }

    fn read(&self, request: Read) -> Outcome {
        let output = self
            .catalog
            .lock()
            .expect("terminal catalog")
            .sessions
            .get(&request.id)
            .ok_or(ActionError::Unavailable)?
            .output
            .clone();
        output.read(request.cursor, request.wait_ms)
    }

    fn rename(&self, request: Rename) -> Outcome {
        let title = request.title.trim();
        if title.is_empty() || title.chars().count() > 80 || title.chars().any(char::is_control) {
            return Err(ActionError::InvalidPayload);
        }
        let mut catalog = self.catalog.lock().expect("terminal catalog");
        let session = catalog
            .sessions
            .get_mut(&request.id)
            .ok_or(ActionError::Unavailable)?;
        session.info.title = title.into();
        let response = json!(session.info);
        self.publish(&mut catalog)?;
        Ok(response)
    }

    fn close(&self, request: Target) -> Outcome {
        let mut catalog = self.catalog.lock().expect("terminal catalog");
        let session = catalog
            .sessions
            .remove(&request.id)
            .ok_or(ActionError::Unavailable)?;
        session.output.close();
        drop(session);
        self.publish(&mut catalog)?;
        Ok(Value::Bool(true))
    }
}

pub(super) fn install(host: &mut Host, store: Arc<Store>) -> Result<()> {
    install_with(host, store, process::command)
}

fn install_with(
    host: &mut Host,
    store: Arc<Store>,
    command: fn(Option<&Path>) -> portable_pty::CommandBuilder,
) -> Result<()> {
    // Clone the publisher before adding the closures that own the registry.
    // The last host dropping must also close all of its shells.
    let registry = Arc::new(Terminals {
        publisher: host.clone(),
        catalog: Mutex::default(),
        command,
    });
    host.publish("terminal", json!({"revision":0,"count":0}))
        .map_err(|_| anyhow!("Invalid terminal metadata"))?;
    let owner = registry.clone();
    host.register_query("terminal", "list", move |host, data| {
        plugins::enabled(host, "terminal")?;
        owner.list(if data.is_null() {
            List::default()
        } else {
            parse(data)?
        })
    })?;
    let owner = registry.clone();
    host.register("terminal", "open", move |host, data| {
        plugins::enabled(host, "terminal")?;
        owner.open(
            &store,
            if data.is_null() {
                Open::default()
            } else {
                parse(data)?
            },
        )
    })?;
    let owner = registry.clone();
    host.register_query("terminal", "read", move |host, data| {
        let installation = plugins::enabled(host, "terminal")?;
        let frame = owner.read(parse(data)?)?;
        // A long poll may span a disable and even a subsequent re-enable.
        if plugins::enabled(host, "terminal")? != installation {
            return Err(ActionError::Unavailable);
        }
        Ok(frame)
    })?;
    let owner = registry.clone();
    host.register("terminal", "write", move |host, data| {
        plugins::enabled(host, "terminal")?;
        let request: Write = parse(data)?;
        let bytes = match (request.text, request.data) {
            (Some(text), None) => text.into_bytes(),
            (None, Some(data)) if data.len() <= MAX_INPUT.div_ceil(3) * 4 => BASE64_STANDARD
                .decode(data)
                .map_err(|_| ActionError::InvalidPayload)?,
            _ => return Err(ActionError::InvalidPayload),
        };
        if bytes.is_empty() || bytes.len() > MAX_INPUT {
            return Err(ActionError::InvalidPayload);
        }
        owner.input(&request.id, Input::Data(bytes))
    })?;
    let owner = registry.clone();
    host.register("terminal", "resize", move |host, data| {
        plugins::enabled(host, "terminal")?;
        let request: Resize = parse(data)?;
        owner.input(
            &request.id,
            Input::Resize(size(request.cols, request.rows)?),
        )
    })?;
    let owner = registry.clone();
    host.register("terminal", "rename", move |host, data| {
        plugins::enabled(host, "terminal")?;
        owner.rename(parse(data)?)
    })?;
    host.register("terminal", "close", move |host, data| {
        plugins::enabled(host, "terminal")?;
        registry.close(parse(data)?)
    })?;
    Ok(())
}
