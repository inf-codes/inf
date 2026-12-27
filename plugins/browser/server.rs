//! One shared, isolated tab per computer. Only its opaque identity is replicated.
#[path = "cast.rs"]
mod cast;
#[path = "chrome.rs"]
mod chrome;
#[cfg(test)]
#[path = "tests.rs"]
mod tests;

use crate::plugins;
use anyhow::{Result, anyhow};
use inf_codes_sync::{ActionError, Host, Outcome};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    sync::{Arc, Mutex, mpsc},
    time::Duration,
};
use tokio::sync::mpsc as queue;
use url::{Host as Address, Url};

fn local_url(input: &str) -> Option<String> {
    if input.len() > 4096 || input.chars().any(char::is_control) || input.contains('\\') {
        return None;
    }
    let url = Url::parse(input).ok()?;
    let local = match url.host()? {
        Address::Domain(name) => name == "localhost",
        Address::Ipv4(ip) => ip.is_loopback(),
        Address::Ipv6(ip) => ip.is_loopback(),
    };
    (local
        && matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none()
        && url.port() != Some(0))
    .then(|| url.into())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Open {
    url: String,
    #[serde(default)]
    narrow: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Target {
    id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Frame {
    id: String,
    previous: Option<String>,
    after: Option<u64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    id: String,
    event: Event,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
enum Event {
    Navigate { url: String },
    Reload,
    Back,
    Forward,
    Viewport { narrow: bool, ratio: Option<f64> },
    Click { x: f64, y: f64 },
    Scroll { x: f64, y: f64, dx: f64, dy: f64 },
    Text { text: String },
    Key { key: String },
}

fn key_code(key: &str) -> Option<u8> {
    Some(match key {
        "Backspace" => 8,
        "Tab" => 9,
        "Enter" => 13,
        "Escape" => 27,
        " " => 32,
        "End" => 35,
        "Home" => 36,
        "ArrowLeft" => 37,
        "ArrowUp" => 38,
        "ArrowRight" => 39,
        "ArrowDown" => 40,
        "Delete" => 46,
        _ => return None,
    })
}

impl Event {
    fn valid(&self) -> bool {
        let point = |x, y| (0.0..=1.0).contains(&x) && (0.0..=1.0).contains(&y);
        match self {
            Self::Navigate { url } => local_url(url).is_some(),
            Self::Viewport {
                ratio: Some(ratio), ..
            } => (0.1..=10.0).contains(ratio),
            Self::Click { x, y } => point(*x, *y),
            Self::Scroll { x, y, dx, dy } => {
                point(*x, *y) && dx.abs() <= 4096.0 && dy.abs() <= 4096.0
            }
            Self::Text { text } => !text.is_empty() && text.len() <= 8192,
            Self::Key { key } => key_code(key).is_some(),
            _ => true,
        }
    }
}

enum Command {
    Frame(Option<String>),
    Stream(u64),
    Input(Event),
}

struct Request {
    command: Command,
    reply: mpsc::Sender<Outcome>,
}

struct Session {
    id: String,
    send: queue::Sender<Request>,
}

type Browser = Arc<Mutex<Option<Session>>>;

fn parse<T: serde::de::DeserializeOwned>(data: Value) -> Result<T, ActionError> {
    serde_json::from_value(data).map_err(|_| ActionError::InvalidPayload)
}

fn request(browser: &Browser, id: String, command: Command) -> Outcome {
    let (reply, result) = mpsc::channel();
    {
        let guard = browser.lock().expect("browser");
        let session = guard
            .as_ref()
            .filter(|s| s.id == id)
            .ok_or(ActionError::Unavailable)?;
        session
            .send
            .try_send(Request { command, reply })
            .map_err(|_| ActionError::Busy)?;
    }
    result
        .recv_timeout(Duration::from_secs(12))
        .map_err(|_| ActionError::OutcomeUnknown)?
}

fn close(host: &Host, browser: &Browser, id: &str) -> Outcome {
    let mut slot = browser.lock().expect("browser");
    if slot.as_ref().is_none_or(|s| s.id != id) {
        return Err(ActionError::Unavailable);
    }
    slot.take();
    host.publish("browser", json!({"id": null}))?;
    Ok(json!(true))
}

pub(super) fn install(host: &mut Host) -> Result<()> {
    let browser: Browser = Arc::default();
    host.publish("browser", json!({"id": null}))
        .map_err(|_| anyhow!("Browser metadata"))?;
    // The worker must not keep its own sender (or other plugins) alive.
    let publisher = host.clone();
    let owner = browser.clone();
    host.register("browser", "open", move |host, data| {
        let version = plugins::enabled(host, "browser")?;
        let Open { url, narrow } = parse(data)?;
        let url = local_url(&url).ok_or(ActionError::InvalidPayload)?;
        let mut slot = owner.lock().expect("browser");
        if slot.is_some() {
            return Err(ActionError::Busy);
        }
        let mut random = [0; 16];
        getrandom::fill(&mut random).map_err(|_| ActionError::Failed)?;
        let id = hex::encode(random);
        let (send, receive) = queue::channel(16);
        let (ready, result) = mpsc::channel();
        let worker = publisher.clone();
        let generation = version.clone();
        let weak = Arc::downgrade(&owner);
        let key = id.clone();
        std::thread::Builder::new()
            .name("browser".into())
            .spawn(move || {
                if let Ok(runtime) = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                {
                    let _ = runtime.block_on(chrome::run(
                        &worker, generation, url, narrow, ready, receive,
                    ));
                }
                if let Some(owner) = weak.upgrade() {
                    let _ = close(&worker, &owner, &key);
                }
            })
            .map_err(|_| ActionError::Failed)?;
        *slot = Some(Session {
            id: id.clone(),
            send,
        });
        drop(slot);
        result
            .recv_timeout(Duration::from_secs(15))
            .map_err(|_| ActionError::Failed)??;
        let mut slot = owner.lock().expect("browser");
        if slot.as_ref().is_none_or(|s| s.id != id) || plugins::enabled(host, "browser")? != version
        {
            return Err(ActionError::Unavailable);
        }
        let info = json!({"id": id});
        if let Err(error) = host.publish("browser", info.clone()) {
            slot.take();
            return Err(error);
        }
        Ok(info)
    })?;
    let owner = browser.clone();
    host.register_query("browser", "frame", move |host, data| {
        let version = plugins::enabled(host, "browser")?;
        let Frame {
            id,
            previous,
            after,
        } = parse(data)?;
        let command = match (after, previous) {
            (Some(cursor), None) => Command::Stream(cursor),
            (None, digest) => Command::Frame(digest),
            _ => return Err(ActionError::InvalidPayload),
        };
        let frame = request(&owner, id, command)?;
        if plugins::enabled(host, "browser")? != version {
            return Err(ActionError::Unavailable);
        }
        Ok(frame)
    })?;
    let owner = browser.clone();
    host.register("browser", "input", move |host, data| {
        plugins::enabled(host, "browser")?;
        let Input { id, event } = parse(data)?;
        if !event.valid() {
            return Err(ActionError::InvalidPayload);
        }
        request(&owner, id, Command::Input(event))
    })?;
    host.register("browser", "close", move |host, data| {
        plugins::enabled(host, "browser")?;
        let Target { id } = parse(data)?;
        close(host, &browser, &id)
    })?;
    Ok(())
}
