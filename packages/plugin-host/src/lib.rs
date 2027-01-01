//! One isolated QuickJS subprocess per invocation. Core authorizes every callback.
use serde_json::Value;
use std::{
    io,
    path::Path,
    time::{Duration, Instant},
};

mod wire;
mod worker;

pub use wire::TOOL_WATCHDOG;

pub type PluginResult = Result<Value, Value>;

/// Time allowed for a live provider session, including its native process.
pub const PROVIDER_TIMEOUT: Duration = Duration::from_secs(48 * 60 * 60);
/// Give the adapter time to report an expired native operation and shut down.
pub const PROVIDER_WATCHDOG: Duration = PROVIDER_TIMEOUT.saturating_add(wire::TIMEOUT);

/// Long sessions retain the previous five-minute quotas. Idle time cannot
/// accumulate credit for a larger burst, and individual frames stay bounded.
pub const STREAM_WINDOW: Duration = Duration::from_secs(5 * 60);

pub struct StreamBudget {
    limit: usize,
    remaining: usize,
    renew_at: Option<Instant>,
}

impl StreamBudget {
    pub fn new(limit: usize, streaming: bool) -> Self {
        Self {
            limit,
            remaining: limit,
            renew_at: streaming.then(|| Instant::now() + STREAM_WINDOW),
        }
    }

    pub fn consume(&mut self, amount: usize) -> bool {
        self.consume_at(amount, Instant::now())
    }

    fn consume_at(&mut self, amount: usize, now: Instant) -> bool {
        if self.renew_at.is_some_and(|end| now >= end) {
            self.renew_at = Some(now + STREAM_WINDOW);
            self.remaining = self.limit;
        }
        let Some(left) = self.remaining.checked_sub(amount) else {
            return false;
        };
        self.remaining = left;
        true
    }
}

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
/// streaming an agent response. Only live provider methods can run for hours.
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
