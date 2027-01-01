//! Fixed desktop-only operations. Picking a file never authorizes or runs it.
use inf_core::{Error, Result};
use serde_json::{Value, json};
use tauri::WebviewWindow;
use tauri_plugin_dialog::DialogExt;

fn invalid() -> Error {
    Error::new("invalid_params", "Unknown settings action")
}

fn pane(params: &Value) -> Result<&'static str> {
    match params {
        p if p == &json!({"pane":"accessibility"}) => {
            Ok("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
        }
        p if p == &json!({"pane":"screenRecording"}) => {
            Ok("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
        }
        _ => Err(invalid()),
    }
}

pub(super) fn call(window: &WebviewWindow, method: &str, params: Value) -> Result<Value> {
    match method {
        "binaries.pick" if params == json!({}) => {
            let Some(file) = window
                .dialog()
                .file()
                .set_parent(window)
                .blocking_pick_file()
            else {
                return Ok(Value::Null);
            };
            let path = file.into_path().map_err(|_| invalid())?;
            if !path.is_absolute() {
                return Err(invalid());
            }
            Ok(json!(path.to_str().ok_or_else(invalid)?))
        }
        "privacy.open" => {
            let url = pane(&params)?;
            if cfg!(target_os = "macos")
                && std::process::Command::new("/usr/bin/open")
                    .arg(url)
                    .status()
                    .is_ok_and(|s| s.success())
            {
                return Ok(Value::Null);
            }
            Err(Error::new(
                "settings_unavailable",
                "Open Privacy & Security in System Settings",
            ))
        }
        _ => Err(invalid()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_known_privacy_panes() {
        assert!(
            pane(&json!({"pane":"accessibility"}))
                .unwrap()
                .ends_with("Privacy_Accessibility")
        );
        assert!(
            pane(&json!({"pane":"screenRecording"}))
                .unwrap()
                .ends_with("Privacy_ScreenCapture")
        );
        assert!(pane(&json!({"pane":"accessibility","url":"https://example.org"})).is_err());
        assert!(pane(&json!({"pane":"file:///tmp/file"})).is_err());
    }
}
