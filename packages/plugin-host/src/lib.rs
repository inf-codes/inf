//! One isolated QuickJS subprocess per invocation. Core authorizes every callback.
use serde_json::Value;
use std::{io, path::Path, time::Duration};

mod wire;
mod worker;

pub type PluginResult = Result<Value, Value>;

/// Called before booting Core when the executable receives `--plugin-worker`.
pub fn worker_main() -> io::Result<()> {
    worker::main()
}

/// Dispatch a single exported method. The callback runs on the calling thread.
pub fn invoke(
    program: &Path,
    source: &str,
    method: &str,
    params: Value,
    callback: impl FnMut(&str, Value) -> PluginResult,
) -> PluginResult {
    invoke_with_timeout(program, source, method, params, wire::TIMEOUT, callback)
}

/// Allow Core to reserve more wall time for blocking operations such as
/// streaming an agent response. The JavaScript execution budget stays fixed.
pub fn invoke_with_timeout(
    program: &Path,
    source: &str,
    method: &str,
    params: Value,
    timeout: Duration,
    callback: impl FnMut(&str, Value) -> PluginResult,
) -> PluginResult {
    wire::invoke(program, source, method, params, timeout, callback)
}
