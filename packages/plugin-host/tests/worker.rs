//! Re-exec this test just like the CLI or embedded desktop executable.
use inf_plugin_host::{PROVIDER_WATCHDOG, PluginResult, invoke, invoke_with_timeout, worker_main};
use serde_json::{Value, json};
use std::env;

fn run(source: &str, callback: impl FnMut(&str, Value) -> PluginResult) -> PluginResult {
    invoke(
        &env::current_exe().unwrap(),
        source,
        "probe",
        json!({"title":"☃\n\""}),
        callback,
    )
}

fn no_calls(method: &str, _: Value) -> PluginResult {
    panic!("Unexpected host call {method}");
}

fn main() {
    if env::args().nth(1).as_deref() == Some("--plugin-worker") {
        return worker_main().unwrap();
    }
    let output = run(
        r#"
        export default async (name, params) => {
            const result = JSON.parse(__infCall("chats.list", JSON.stringify(params)));
            return {name, data:await Promise.resolve(result.value)};
        }"#,
        |name, params| {
            assert_eq!(name, "chats.list");
            assert_eq!(params, json!({"title":"☃\n\""}));
            Ok(json!([{"id":"chat"}]))
        },
    )
    .unwrap();
    assert_eq!(output, json!({"name":"probe","data":[{"id":"chat"}]}));

    let denied = json!({"code":"permission_denied","message":"Missing chats.read"});
    let err = run(r#"
        export default async () => {
            const result = JSON.parse(__infCall("chats.list", "{}"));
            if (!result.ok) throw Object.assign(new Error(result.error.message), { code: result.error.code });
        }"#, |_, _| Err(denied.clone())).unwrap_err();
    assert_eq!(err, denied);

    let isolated = run(r#"
        export default () => [typeof process, typeof require, typeof Bun, typeof Deno, typeof fetch, typeof console, typeof std];
    "#, no_calls).unwrap();
    assert_eq!(isolated, json!(vec!["undefined"; 7]));
    for source in [
        "import 'node:fs'; export default () => null",
        "export default 7",
        "export default () => new Promise(() => {})",
        "export default () => new ArrayBuffer(64 * 1024 * 1024)",
        "export default () => { const a = {}; a.a = a; return a; }",
    ] {
        assert!(
            run(source, no_calls).is_err(),
            "unexpected success: {source}"
        );
    }

    let attachment = run("export default () => 'x'.repeat(2400000)", no_calls).unwrap();
    assert_eq!(attachment.as_str().unwrap().len(), 2400000);
    let oversized = run("export default () => 'x'.repeat(4 * 1024 * 1024)", no_calls)
        .expect_err("Request over the 4 MiB wire limit");
    assert_eq!(oversized["code"], "plugin_host");
    let mut calls = 0;
    let limit = run(
        r#"export default () => { for (;;) __infCall("test", "{}") }"#,
        |_, _| {
            calls += 1;
            Ok(Value::Null)
        },
    )
    .unwrap_err();
    assert_eq!(limit["code"], "plugin_limit");
    assert_eq!(calls, 256);

    let hung = run("export default () => { for (;;) {} }", no_calls).unwrap_err();
    assert_eq!(hung["code"], "plugin_timeout");
    // The long watchdog must not give a busy provider 48 hours of JS.
    // Bound the loop itself so a broken interrupt fails the test promptly.
    let busy = invoke_with_timeout(
        &env::current_exe().unwrap(),
        "export default () => { const end = Date.now() + 8000; while (Date.now() < end) {} return true; }",
        "provider.run",
        json!({}),
        PROVIDER_WATCHDOG,
        no_calls,
    )
    .unwrap_err();
    assert_eq!(busy["code"], "plugin_timeout");
    assert_eq!(run("export default () => true", no_calls), Ok(json!(true)));
    println!("Passed QuickJS worker process checks");
}
