use anyhow::{Result, anyhow};
use s5_sync::{ActionError, Host};
use serde_json::json;
use std::env::consts::{ARCH, OS};

/// Native plugins shared by the desktop and headless server.
pub fn host(id: &str) -> Result<Host> {
    let mut host = Host::default();
    let info = json!({ "id": id, "platform": OS, "arch": ARCH });
    host.publish("node", info.clone())
        .map_err(|_| anyhow!("Invalid node metadata"))?;
    host.register("node", "ping", move |_, payload| {
        if !payload.is_null() {
            return Err(ActionError::InvalidPayload);
        }
        Ok(info.clone())
    })?;
    Ok(host)
}

#[cfg(test)]
mod tests {
    use super::*;
    use s5_sync::Action;

    #[test]
    fn ping_returns_the_same_identity_as_the_snapshot() {
        let host = host("mac").unwrap();
        let ping = |payload| Action {
            plugin: "node".into(),
            action: "ping".into(),
            payload,
        };
        assert_eq!(
            host.dispatch(ping(json!(null))).unwrap(),
            host.snapshot().plugins["node"]
        );
        assert_eq!(
            host.dispatch(ping(json!({"command": "other"}))),
            Err(ActionError::InvalidPayload)
        );
    }
}
