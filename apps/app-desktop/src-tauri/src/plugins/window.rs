use anyhow::{Result, anyhow};
use inf_codes_sync::{ActionError, Host};
use serde_json::{Value, json};
use std::sync::Arc;
use tauri::{WebviewWindow, WindowEvent};

pub fn register(host: &mut Host, window: WebviewWindow) -> Result<()> {
    register_focus(host, move || {
        if window.is_minimized()? {
            window.unminimize()?;
        }
        window.show()?;
        window.set_focus()
    })
}

fn register_focus(
    host: &mut Host,
    focus: impl Fn() -> tauri::Result<()> + Send + Sync + 'static,
) -> Result<()> {
    host.register("window", "focus", move |_, payload| {
        if !payload.is_null() {
            return Err(ActionError::InvalidPayload);
        }
        focus().map_err(|_| ActionError::Failed)?;
        Ok(Value::Null)
    })
}

pub fn observe(host: &Arc<Host>, window: &WebviewWindow) -> Result<()> {
    host.publish("window", json!({ "focused": window.is_focused()? }))
        .map_err(|_| anyhow!("Invalid initial window state"))?;
    let host = Arc::downgrade(host);
    window.on_window_event(move |event| {
        if let WindowEvent::Focused(focused) = event
            && let Some(host) = host.upgrade()
        {
            let _ = host.publish("window", json!({ "focused": focused }));
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use inf_codes_sync::Action;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn only_a_parameterless_focus_call_can_control_the_window() {
        let calls = Arc::new(AtomicUsize::new(0));
        let counter = calls.clone();
        let mut host = Host::default();
        register_focus(&mut host, move || {
            counter.fetch_add(1, Ordering::SeqCst);
            Ok(())
        })
        .unwrap();
        let call = |action: &str, payload| {
            host.dispatch(Action {
                plugin: "window".into(),
                action: action.into(),
                payload,
            })
        };
        assert_eq!(call("close", Value::Null), Err(ActionError::Unavailable));
        assert_eq!(
            call("focus", json!("other")),
            Err(ActionError::InvalidPayload)
        );
        assert_eq!(call("focus", Value::Null), Ok(Value::Null));
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }
}
