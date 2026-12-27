use crate::plugins::{Bundle, allowed_call};
use inf_codes_sync::{Action, ActionError, Host, Outcome};
use rquickjs::{Context, Function, Promise, Runtime};
use std::{
    cell::RefCell,
    time::{Duration, Instant},
};

thread_local! {
    static STACK: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
}

struct CallGuard;
impl CallGuard {
    fn enter(plugin: String) -> Result<Self, ActionError> {
        STACK.with_borrow_mut(|stack| {
            if stack.len() >= 8 || stack.contains(&plugin) {
                return Err(ActionError::Forbidden);
            }
            stack.push(plugin);
            Ok(Self)
        })
    }
}

impl Drop for CallGuard {
    fn drop(&mut self) {
        STACK.with_borrow_mut(|stack| {
            stack.pop();
        });
    }
}

/// Each invocation has a fresh JS context. No filesystem, process, network or
/// native Tauri bindings are installed. Every cross-plugin call is checked here.
pub fn invoke(host: &Host, bundle: &Bundle, request: Action) -> Outcome {
    let _guard = CallGuard::enter(request.plugin)?;
    let source = bundle.server.as_ref().ok_or(ActionError::Unavailable)?;
    let runtime = Runtime::new().map_err(|_| ActionError::Failed)?;
    runtime.set_memory_limit(16 * 1024 * 1024);
    runtime.set_max_stack_size(256 * 1024);
    let deadline = Instant::now() + Duration::from_millis(500);
    runtime.set_interrupt_handler(Some(Box::new(move || Instant::now() > deadline)));
    let context = Context::full(&runtime).map_err(|_| ActionError::Failed)?;
    let host = host.clone();
    let calls = bundle.manifest.calls.clone();
    let result = context
        .with(|ctx| -> rquickjs::Result<String> {
            let call = Function::new(ctx.clone(), move |raw: String| {
                let result = match serde_json::from_str::<Action>(&raw) {
                    Ok(action)
                        if allowed_call(&action.plugin, &action.action)
                            && calls.contains(&format!("{}.{}", action.plugin, action.action)) =>
                    {
                        host.dispatch(action)
                    }
                    Ok(_) => Err(ActionError::Forbidden),
                    Err(_) => Err(ActionError::InvalidPayload),
                };
                serde_json::to_string(&result).expect("serializable result")
            })?;
            let globals = ctx.globals();
            globals.set("__call", call)?;
            globals.set("__method", request.action)?;
            globals.set("__input", request.payload.to_string())?;
            let script = format!(
                r#"
            (async () => {{
              const module = {{ exports: {{}} }};
              ((module, exports) => {{ {source}
              }})(module, module.exports);
              const methods = module.exports.default ?? module.exports;
              if (!Object.hasOwn(methods, __method)) throw Error("unknown_method");
              const sdk = Object.freeze({{
                call(plugin, action, payload = null) {{
                  const reply = JSON.parse(__call(JSON.stringify({{ plugin, action, payload }})));
                  if ("Err" in reply) throw Error(reply.Err);
                  return reply.Ok;
                }}
              }});
              return JSON.stringify((await methods[__method](sdk, JSON.parse(__input))) ?? null);
            }})()
        "#
            );
            ctx.eval::<Promise<'_>, _>(script)?.finish()
        })
        .map_err(|_| ActionError::Failed)?;
    if result.len() > 512 * 1024 {
        return Err(ActionError::Failed);
    }
    serde_json::from_str(&result).map_err(|_| ActionError::Failed)
}
