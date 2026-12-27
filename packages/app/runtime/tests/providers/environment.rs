use super::*;

#[test]
fn env_is_write_only_scoped_and_applied_to_the_next_process() {
    let owner = server_with(
        Kind::Acp,
        &format!(
            r#"test "$FIXTURE_FLAG" = 'dummy-value' && test "$FAKE_PRIVATE_KEY" = hidden || exit 9
{AGENT}"#
        ),
    );
    let host = &owner.host;
    let select = json!({"id":"test"});
    let names = || host.dispatch(providers("env", select.clone()));
    let models = || host.dispatch(providers("models", select.clone()));
    let save = |name: &str, value: Value| {
        host.dispatch(providers(
            "set-env",
            json!({"id":"test","name":name,"value":value}),
        ))
    };
    assert_eq!(names().unwrap(), json!([]));
    assert!(models().is_err());
    for name in [
        "",
        "9bad",
        "BAD=VAR",
        "PATH",
        "dyld_insert_libraries",
        "Node_options",
        "BB_SESSION",
        "INF_CODES_HOME",
    ] {
        assert_eq!(save(name, json!("x")), Err(ActionError::InvalidPayload));
    }
    for value in [
        json!(""),
        json!("bad\0value"),
        json!(false),
        json!("x".repeat(8193)),
    ] {
        assert_eq!(
            save("FIXTURE_FLAG", value),
            Err(ActionError::InvalidPayload)
        );
    }
    assert_eq!(
        save("FIXTURE_FLAG", json!("initial")).unwrap(),
        json!(["FIXTURE_FLAG"])
    );
    assert_eq!(
        save("FIXTURE_FLAG", json!("dummy-value")).unwrap(),
        json!(["FIXTURE_FLAG"])
    );
    assert_eq!(names().unwrap(), json!(["FIXTURE_FLAG"]));
    assert_eq!(models().unwrap()[0]["id"], "demo");
    assert_eq!(
        server()
            .host
            .dispatch(providers("env", select.clone()))
            .unwrap(),
        json!([])
    );
    let snapshot = host.snapshot().plugins["providers"].to_string();
    assert!(!snapshot.contains("dummy-value") && !snapshot.contains("FIXTURE_FLAG"));
    assert_eq!(
        host.dispatch(providers(
            "set-env",
            json!({"id":"test","name":"FIXTURE_FLAG"})
        )),
        Err(ActionError::InvalidPayload)
    );
    assert_eq!(
        host.dispatch(providers("env", json!({"id":"other"}))),
        Err(ActionError::Unavailable)
    );
    assert_eq!(save("FIXTURE_FLAG", Value::Null).unwrap(), json!([]));
    assert!(models().is_err());
    host.dispatch(providers("disable", select.clone())).unwrap();
    assert_eq!(names(), Err(ActionError::Forbidden));
    assert_eq!(
        save("FIXTURE_FLAG", json!("test")),
        Err(ActionError::Forbidden)
    );
}

#[test]
fn limits_obey_plugin_state_independently_of_models_and_concurrency() {
    let owner = bridge_server();
    let host = &owner.host;
    let usage = || host.dispatch(providers("usage", json!({"id":"test"})));
    let toggle = |method| {
        host.dispatch(action("plugins", method, json!({"id":"provider-limits"})))
            .unwrap()
    };
    assert_eq!(usage().unwrap()["usage"]["status"], "ok");
    toggle("disable");
    assert_eq!(usage(), Err(ActionError::Unavailable));
    assert!(
        host.dispatch(providers("commands", json!({"id":"test"})))
            .is_ok()
    );
    toggle("enable");
    assert_eq!(usage().unwrap()["usage"]["windows"][0]["usedPercent"], 28.0);
}
