use anyhow::{Context, Result};
use inf_codes_relay::Relay;
use std::{env, fs};
use tokio::net::TcpListener;

#[tokio::main]
async fn main() -> Result<()> {
    let pairs = match env::var("INF_CODES_RELAY_PAIRS") {
        Ok(pairs) => pairs,
        Err(_) => {
            let path = env::var_os("INF_CODES_RELAY_CONFIG")
                .or_else(|| env::args_os().nth(1))
                .context("Pass the relay configuration file or set INF_CODES_RELAY_PAIRS")?;
            fs::read_to_string(path)
                .context("Could not read the relay configuration. Run bun run relay:pair first")?
        }
    };
    let relay = Relay::new(&pairs)?;
    let host = env::var("INF_CODES_RELAY_HOST").unwrap_or_else(|_| "127.0.0.1".into());
    let port = env::var("INF_CODES_RELAY_PORT")
        .unwrap_or_else(|_| "8787".into())
        .parse()?;

    let listener = TcpListener::bind((host, port)).await?;
    println!("Listening on {}", listener.local_addr()?);
    relay.serve(listener).await
}
