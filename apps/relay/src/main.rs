use anyhow::{Context, Result, bail};
use inf_codes_relay::Relay;
use std::{env, fs};
use tokio::net::TcpListener;

#[tokio::main]
async fn main() -> Result<()> {
    let public = match env::var("INF_CODES_RELAY_PUBLIC").as_deref() {
        Ok("1") => true,
        Ok("0") | Err(env::VarError::NotPresent) => false,
        _ => bail!("Expected INF_CODES_RELAY_PUBLIC=0 or 1"),
    };
    let pairs = match env::var("INF_CODES_RELAY_PAIRS") {
        Ok(pairs) => pairs,
        Err(env::VarError::NotPresent) => match env::var_os("INF_CODES_RELAY_CONFIG")
            .or_else(|| env::args_os().nth(1))
        {
            Some(path) => fs::read_to_string(path).context("Could not read relay configuration")?,
            None if public => "[]".into(),
            None => bail!("Pass the relay configuration file or set INF_CODES_RELAY_PAIRS"),
        },
        Err(_) => bail!("Invalid INF_CODES_RELAY_PAIRS"),
    };
    let relay = if public {
        Relay::public(&pairs)?
    } else {
        Relay::new(&pairs)?
    };
    let host = env::var("INF_CODES_RELAY_HOST").unwrap_or_else(|_| "127.0.0.1".into());
    let port = env::var("INF_CODES_RELAY_PORT")
        .unwrap_or_else(|_| "8787".into())
        .parse()?;

    let listener = TcpListener::bind((host, port)).await?;
    println!("Listening on {}", listener.local_addr()?);
    relay.serve(listener).await
}
