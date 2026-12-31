use crate::{Core, Error, Result};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    ffi::OsString,
    io::{self, BufRead, Read, Write},
    path::PathBuf,
};

#[derive(Deserialize)]
struct Request {
    id: Value,
    method: String,
    #[serde(default = "empty")]
    params: Value,
}
fn empty() -> Value {
    json!({})
}

pub fn is_worker() -> bool {
    std::env::args_os()
        .nth(1)
        .is_some_and(|v| v == "--plugin-worker")
}

pub fn serve(mut args: impl Iterator<Item = OsString>) -> io::Result<()> {
    if is_worker() {
        return inf_plugin_host::worker_main();
    }
    const HELP: &str = "inf-core --profile <directory> --plugins <catalog.json> [--listen]\nReads one JSON request per line on stdin. --listen keeps a local Unix socket alive without stdin.";
    let mut profile = None;
    let mut catalog = None;
    let mut listen_only = false;
    let usage = || io::Error::new(io::ErrorKind::InvalidInput, HELP);
    while let Some(arg) = args.next() {
        match arg.to_str() {
            Some("--help") => {
                println!("{HELP}");
                return Ok(());
            }
            Some("--profile") if profile.is_none() => {
                profile = Some(PathBuf::from(args.next().ok_or_else(usage)?))
            }
            Some("--plugins") if catalog.is_none() => {
                catalog = Some(PathBuf::from(args.next().ok_or_else(usage)?))
            }
            Some("--listen") => listen_only = true,
            _ => return Err(usage()),
        }
    }
    let profile = profile.ok_or_else(usage)?;
    let catalog = catalog.ok_or_else(usage)?;
    let core =
        Core::open(&profile, std::env::current_exe()?, &catalog).map_err(io::Error::other)?;
    if cfg!(unix) || listen_only {
        core.listen(&profile).map_err(io::Error::other)?;
    }
    if listen_only {
        loop {
            std::thread::park()
        }
    }
    exchange(&core, io::stdin().lock(), io::stdout().lock(), false)
}

fn dispatch(core: &Core, bytes: &[u8]) -> Value {
    let request = serde_json::from_slice::<Request>(bytes);
    let mut id = Value::Null;
    let response: Result<Value> = match request {
        Ok(req) if req.id.is_string() || req.id.is_number() => {
            id = req.id;
            core.call(&req.method, req.params)
        }
        _ => Err(Error::new(
            "invalid_request",
            "Expected id, method and optional params",
        )),
    };
    match response {
        Ok(result) => json!({"id":id,"result":result}),
        Err(error) => json!({"id":id,"error":error}),
    }
}

pub(crate) fn exchange(
    core: &Core,
    mut input: impl BufRead,
    mut output: impl Write,
    single: bool,
) -> io::Result<()> {
    const LIMIT: u64 = 2 * 1024 * 1024;
    loop {
        let mut frame = Vec::new();
        if input
            .by_ref()
            .take(LIMIT + 1)
            .read_until(b'\n', &mut frame)?
            == 0
        {
            break;
        }
        if frame.len() as u64 > LIMIT {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Request too large",
            ));
        }
        serde_json::to_writer(&mut output, &dispatch(core, &frame))?;
        output.write_all(b"\n")?;
        output.flush()?;
        if single {
            break;
        }
    }
    Ok(())
}
