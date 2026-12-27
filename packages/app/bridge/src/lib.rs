use inf_codes_sync::{Action, ActionError, Network, Outcome};
use sha2::{Digest, Sha256};

#[cfg(feature = "desktop")]
mod desktop;
#[cfg(feature = "desktop")]
pub use desktop::{Bridge, LocalInstaller, builder};

/// Both webviews use the same gate. A mobile client must not expose the
/// server entry of a downloaded plugin either.
pub async fn dispatch(network: &Network, target: &str, action: Action) -> Outcome {
    if action.plugin == "plugins" && action.action == "bundle" {
        let digest = action.payload["digest"]
            .as_str()
            .ok_or(ActionError::InvalidPayload)?
            .to_owned();
        let bundle = network.dispatch(target, action).await?;
        return verified_app(&digest, bundle.as_str().ok_or(ActionError::Failed)?);
    }
    network.dispatch(target, action).await
}

// Keep server code out of the webview. Verify the exact bytes stored by the
// publishing host before exposing the compiled frontend entry.
fn verified_app(digest: &str, content: &str) -> Outcome {
    if hex::encode(Sha256::digest(content.as_bytes())) != digest {
        return Err(ActionError::Failed);
    }
    let mut bundle: serde_json::Value =
        serde_json::from_str(content).map_err(|_| ActionError::Failed)?;
    if !bundle["app"].is_string() {
        return Err(ActionError::Unavailable);
    }
    Ok(bundle["app"].take())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_webview_receives_only_the_verified_frontend_entry() {
        let bundle = r#"{"app":"frontend", "server":"backend"}"#;
        let digest = hex::encode(Sha256::digest(bundle.as_bytes()));
        assert_eq!(verified_app(&digest, bundle), Ok(json!("frontend")));
        assert_eq!(verified_app(&digest, "{}"), Err(ActionError::Failed));
    }
}
