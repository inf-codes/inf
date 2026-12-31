use crate::{
    PluginResult,
    wire::{self, Event, Request},
};
use rquickjs::{
    CatchResultExt, CaughtError, Context, Ctx, Function, Module, Runtime, promise::MaybePromise,
};
use serde_json::{Value, json};
use std::{io, time::Instant};

pub fn main() -> io::Result<()> {
    let request = wire::receive(&mut io::stdin().lock())?;
    let result = execute(request);
    wire::send(io::stdout().lock(), Event::End { result })
}

fn execute(request: Request) -> PluginResult {
    let deadline = Instant::now() + wire::TIMEOUT;
    let runtime = Runtime::new().map_err(engine_error)?;
    runtime.set_memory_limit(32 * 1024 * 1024);
    runtime.set_max_stack_size(512 * 1024);
    runtime.set_interrupt_handler(Some(Box::new(move || Instant::now() >= deadline)));
    let context = Context::full(&runtime).map_err(engine_error)?;
    context.with(|ctx| {
        let output = dispatch(&ctx, request).catch(&ctx).map_err(|error| {
            if Instant::now() >= deadline {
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

fn dispatch<'js>(ctx: &Ctx<'js>, request: Request) -> rquickjs::Result<String> {
    ctx.globals()
        .set("__infCall", Function::new(ctx.clone(), call_host)?)?;
    // No module loader, network, OS bindings, environment or filesystem.
    let (module, ready) = Module::declare(ctx.clone(), "server.js", request.source)?.eval()?;
    ready.finish::<()>()?;
    let handler: Function = module.get("default")?;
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
