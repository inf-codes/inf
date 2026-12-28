use super::*;
use inf_codes_sync::{Action, Config};

#[cfg(unix)]
#[path = "integration.rs"]
mod integration;

fn call(host: &Host, plugin: &str, action: &str, payload: Value) -> Outcome {
    host.dispatch(Action {
        plugin: plugin.into(),
        action: action.into(),
        payload,
    })
}

#[test]
fn handlers_fail_closed_when_disabled() {
    let node = crate::Server::in_memory(Config::local()).unwrap();
    let host = &node.host;
    assert_eq!(call(host, ID, "list", Value::Null), Ok(json!([])));
    call(host, "plugins", "disable", json!({"id":ID})).unwrap();
    for action in [
        "list", "history", "proposal", "preview", "create", "pause", "edit", "resume", "restart",
        "delete",
    ] {
        assert_eq!(
            call(host, ID, action, Value::Null),
            Err(ActionError::Unavailable)
        );
    }
}
