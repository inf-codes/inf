//! Stdio driver for apps/app-frontend/tests/browser-stream.bench.ts.
//! The relay, its traffic shaper and the mobile proxy only use loopback.
#[path = "../../../../plugins/browser/phone.rs"]
mod browser;
#[path = "../../../../plugins/browser/http.rs"]
mod http;
use anyhow::{Context, Result};
use base64::prelude::{BASE64_URL_SAFE_NO_PAD, Engine as _};
use inf_codes_relay::Relay;
use inf_codes_runtime::Server;
use inf_codes_sync::{Action, Config, Network};
use serde_json::{Value, json};
use std::{
    io::{BufRead, stdin},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::{mpsc, watch},
    time::{Instant, sleep_until},
};
use url::Url;

// Pipelined propagation delay, serialized transmission time. Limit the
// simulated link to 32 x 16 KiB queued in each direction and backpressure TCP.
async fn forward(
    mut source: impl AsyncRead + Unpin,
    mut destination: impl AsyncWrite + Unpin,
    delay: Duration,
    rate: u64,
    bytes: &AtomicU64,
) -> Result<()> {
    let (tx, mut rx) = mpsc::channel::<(Instant, Vec<u8>)>(32);
    let read = async {
        let mut next = Instant::now();
        loop {
            let mut data = vec![0; 16 * 1024];
            let n = source.read(&mut data).await?;
            if n == 0 {
                return Ok(());
            }
            data.truncate(n);
            next = Instant::now().max(next) + Duration::from_secs_f64(n as f64 / rate as f64);
            tx.send((next + delay, data)).await?;
        }
    };
    let write = async {
        while let Some((at, data)) = rx.recv().await {
            sleep_until(at).await;
            destination.write_all(&data).await?;
            bytes.fetch_add(data.len() as u64, Ordering::Relaxed);
        }
        Ok(())
    };
    tokio::select! {
        result = read => result,
        result = write => result,
    }
}

#[tokio::main(worker_threads = 4)]
async fn main() -> Result<()> {
    let mut args = std::env::args().skip(1);
    let delay = Duration::from_micros(args.next().context("RTT in ms")?.parse::<u64>()? * 500);
    let rate = args
        .next()
        .context("bytes per second")?
        .parse::<u64>()?
        .max(1);
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let relay = listener.local_addr()?;
    let proxy = TcpListener::bind("127.0.0.1:0").await?;
    let shaped = proxy.local_addr()?;
    let down = Arc::new(AtomicU64::default());
    let counter = down.clone();
    let (disconnect, mut reset) = watch::channel(());
    tokio::spawn(async move {
        while let Ok((mut phone, _)) = proxy.accept().await {
            let Ok(mut upstream) = TcpStream::connect(relay).await else {
                continue;
            };
            let _ = phone.set_nodelay(true);
            let _ = upstream.set_nodelay(true);
            let (a, b) = phone.split();
            let (c, d) = upstream.split();
            let up = AtomicU64::default();
            tokio::select! {
                _ = forward(a, d, delay, rate, &up) => {},
                _ = forward(c, b, delay, rate, &counter) => {},
                _ = reset.changed() => {},
            }
        }
    });
    let random = || {
        let mut bytes = [0; 32];
        getrandom::fill(&mut bytes).unwrap();
        hex::encode(bytes)
    };
    let (left, right, key) = (random(), random(), random());
    let service = Relay::new(&json!([{"left":left,"right":right}]).to_string())?;
    tokio::spawn(service.serve(listener));
    let config = |id, kind, addr, other, peer, token| {
        json!({
            "id":id, "kind":kind, "relay":format!("ws://{addr}/v1/state"), "group":"a".repeat(32),
            "peers":[{"id":other,"kind":peer,"token":token,"key":key}]
        })
    };
    let pc: Config =
        serde_json::from_value(config("mac", "server", relay, "phone", "phone", left))?;
    let server = Server::in_memory(pc)?;
    let link = BASE64_URL_SAFE_NO_PAD
        .encode(config("phone", "phone", shaped, "mac", "server", right).to_string());
    let phone = Arc::new(Network::mobile(&Url::parse(&format!(
        "inf.codes://pair#{link}"
    ))?)?);
    tokio::spawn(server.network.clone().run());
    tokio::spawn(phone.clone().run());
    let mut views = phone.subscribe();
    tokio::spawn(async move {
        while views.changed().await.is_ok() {
            println!("{}", json!({"view":*views.borrow_and_update()}));
        }
    });
    let mut local = server.network.subscribe();
    tokio::spawn(async move {
        while local.changed().await.is_ok() {
            println!("{}", json!({"desktop":*local.borrow_and_update()}));
        }
    });
    // The blocking reader occupies the main thread only. No RPC listener or
    // pairing data crosses the boundary to the browser automation process.
    let mut preview = None;
    for line in stdin().lock().lines() {
        let mut request: Value = serde_json::from_str(&line?)?;
        let id = request["id"].as_u64().context("missing request id")?;
        match request["op"].as_str() {
            Some("reset") => disconnect.send(())?,
            Some("openLocalSite") => {
                let offer = serde_json::from_value(request["offer"].take())?;
                let url = request["url"].as_str().context("missing site")?;
                let result = browser::open_direct(&phone, "mac", url, offer).await.map(
                    |(value, grant)| {
                        let result =
                            json!({"uri":value.uri,"key":value.key,"url":value.url,"grant":grant});
                        preview = Some(value);
                        result
                    },
                );
                println!("{}", json!({"id":id,"result":result}));
                continue;
            }
            Some("openBrowser") => {
                let grant = request["grant"].as_str().context("missing grant")?;
                let result = browser::open(&phone, "mac", grant).await.map(|value| {
                    let result = json!({"uri":value.uri,"key":value.key,"url":value.url});
                    preview = Some(value);
                    result
                });
                println!("{}", json!({"id":id,"result":result}));
                continue;
            }
            Some("closeBrowser") => drop(preview.take()),
            Some("bytes") => {
                println!(
                    "{}",
                    json!({"id":id,"result":{"Ok":down.load(Ordering::Relaxed)}})
                );
                continue;
            }
            Some("stop") => break,
            _ => {
                let action: Action = serde_json::from_value(request["action"].take())?;
                anyhow::ensure!(matches!(
                    (action.plugin.as_str(), action.action.as_str()),
                    ("chats", "create" | "send")
                        | ("node", "ping")
                        | ("browser", "share" | "revoke")
                ));
                let network = if request["op"] == "desktop" {
                    server.network.clone()
                } else {
                    phone.clone()
                };
                tokio::spawn(async move {
                    let result = network.dispatch("mac", action).await;
                    println!("{}", json!({"id":id,"result":result}));
                });
                continue;
            }
        }
        println!("{}", json!({"id":id,"result":{"Ok":true}}));
    }
    Ok(())
}
