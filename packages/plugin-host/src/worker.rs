use crate::{
    PluginResult,
    wire::{self, Event, Request},
};
use rquickjs::{
    CatchResultExt, CaughtError, Context, Ctx, Function, Module, Runtime, promise::MaybePromise,
};
use serde_json::{Value, json};
use std::{
    cell::Cell,
    io,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};

pub fn main() -> io::Result<()> {
    let request = wire::receive(&mut io::stdin().lock())?;
    let result = execute(request);
    wire::send(io::stdout().lock(), Event::End { result })
}

fn execute(request: Request) -> PluginResult {
    let start = Instant::now();
    let deadline = start + wire::TIMEOUT;
    let waits = Arc::new(AtomicU64::new(0));
    let budget = waits.clone();
    let expired =
        move || Instant::now() >= deadline + Duration::from_micros(budget.load(Ordering::Relaxed));
    let runtime = Runtime::new().map_err(engine_error)?;
    runtime.set_memory_limit(32 * 1024 * 1024);
    runtime.set_max_stack_size(512 * 1024);
    runtime.set_interrupt_handler(Some(Box::new(expired.clone())));
    let context = Context::full(&runtime).map_err(engine_error)?;
    context.with(|ctx| {
        let output = dispatch(&ctx, request, start, waits)
            .catch(&ctx)
            .map_err(|error| {
                if expired() {
                    return wire::timeout_error();
                }
                if let CaughtError::Exception(ex) = error {
                    let code = ex
                        .as_object()
                        .get::<_, String>("code")
                        .unwrap_or_else(|_| "plugin_error".into());
                    let message = ex.message().unwrap_or_else(|| "Plugin failed".into());
                    return json!({ "code": code, "message": message });
                }
                json!({ "code": "plugin_error", "message": error.to_string() })
            })?;
        serde_json::from_str(&output).map_err(|_| {
            json!({
                "code": "plugin_error", "message": "Result must be serializable JSON"
            })
        })
    })
}

fn engine_error(error: rquickjs::Error) -> Value {
    json!({ "code": "plugin_host", "message": error.to_string() })
}

fn dispatch<'js>(
    ctx: &Ctx<'js>,
    request: Request,
    start: Instant,
    waits: Arc<AtomicU64>,
) -> rquickjs::Result<String> {
    let renew_at = Cell::new(start + crate::STREAM_WINDOW);
    let bridge = move |method: String, params: String| {
        let started = Instant::now();
        let reply = call_host(method, params);
        let now = Instant::now();
        // Renew only on return from the host. A busy JS loop always hits
        // the interrupt handler within five seconds, even after a long wait.
        if request.streaming && now >= renew_at.get() {
            renew_at.set(now + crate::STREAM_WINDOW);
            waits.store((now - start).as_micros() as u64, Ordering::Relaxed);
        } else {
            waits.fetch_add((now - started).as_micros() as u64, Ordering::Relaxed);
        }
        reply
    };
    ctx.globals()
        .set("__infCall", Function::new(ctx.clone(), bridge)?)?;
    // No module loader, network, OS bindings, environment or filesystem.
    let (module, ready) = Module::declare(ctx.clone(), "server.js", request.source)?.eval()?;
    ready.finish::<()>()?;
    let handler: Function = module.get("default")?;
    // The host reserves the empty method for a startup check before installation.
    // Plugin manifests cannot export it.
    if request.method.is_empty() {
        return Ok("null".into());
    }
    let params = ctx.json_parse(request.params.to_string())?;
    let output: MaybePromise = handler.call((request.method, params))?;
    let value = output.finish::<rquickjs::Value>()?;
    match ctx.json_stringify(value)? {
        Some(json) => json.to_string(),
        None => Ok("null".into()),
    }
}

fn call_host(method: String, params: String) -> rquickjs::Result<String> {
    let params: Value = serde_json::from_str(&params).map_err(io::Error::from)?;
    wire::send(io::stdout().lock(), Event::Call { method, params })?;
    let reply: Value = wire::receive(&mut io::stdin().lock())?;
    Ok(reply.to_string())
}
