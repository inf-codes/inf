use anyhow::{Context, Result};
use s5_relay::Relay;
use std::env;
use tokio::net::TcpListener;

#[tokio::main]
async fn main() -> Result<()> {
    let pairs = env::var("S5_RELAY_PAIRS")
        .context("Set S5_RELAY_PAIRS or run bun run relay:pair at the repository root")?;
    let relay = Relay::new(&pairs)?;
    let host = env::var("S5_RELAY_HOST").unwrap_or_else(|_| "127.0.0.1".into());
    let port = env::var("S5_RELAY_PORT")
        .unwrap_or_else(|_| "8787".into())
        .parse()?;

    let listener = TcpListener::bind((host, port)).await?;
    println!("Listening on {}", listener.local_addr()?);
    relay.serve(listener).await
}
