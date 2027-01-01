// Desktop-only bridge. Never accept these calls over a network connection.
use inf_core::Error;
use serde_json::{Value, json};
use std::collections::{VecDeque, hash_map::DefaultHasher};
use std::hash::{Hash, Hasher};
use std::sync::Mutex;
use tauri::{Manager, WebviewWindow, plugin::PermissionState};
use tauri_plugin_notification::NotificationExt;

#[derive(Default)]
struct Inbox(Mutex<VecDeque<Value>>);

fn unavailable() -> Error {
    Error::new(
        "notifications_unavailable",
        "Desktop notifications are unavailable",
    )
}

pub(super) fn setup(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    app.manage(Inbox::default());
    let app_handle = app.handle().clone();
    app.notification().on_action(move |action| {
        if action.action_id() != "tap" {
            return;
        }
        let Some(target) = action.notification().and_then(|n| n.extra().get("target")) else {
            return;
        };
        if let Ok(mut pending) = app_handle.state::<Inbox>().0.lock() {
            if pending.len() >= 32 {
                pending.pop_front();
            }
            pending.push_back(target.clone());
        }
        if let Some(window) = app_handle.get_webview_window("main") {
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    })?;
    Ok(())
}

pub(super) fn call(window: &WebviewWindow, method: &str, params: Value) -> Result<Value, Error> {
    super::updates::local(window).map_err(|_| unavailable())?;
    let service = window.notification();
    match method {
        "notifications.status" | "notifications.request" => {
            let permission = if method == "notifications.request" {
                service.request_permission()
            } else {
                service.permission_state()
            };
            Ok(json!({"permission":match permission {
                Ok(PermissionState::Granted)=>"granted",
                Ok(PermissionState::Denied)=>"denied",
                Ok(_)=>"default",
                Err(_)=>"unavailable",
            }}))
        }
        "notifications.take" => Ok(window
            .state::<Inbox>()
            .0
            .lock()
            .map_err(|_| unavailable())?
            .pop_front()
            .unwrap_or(Value::Null)),
        "notifications.show" | "notifications.dismiss" => {
            let field = |key: &str| {
                params[key]
                    .as_str()
                    .filter(|v| v.len() <= 256 && !v.chars().any(char::is_control))
                    .ok_or_else(unavailable)
            };
            let (node, chat) = (field("nodeId")?, field("chatId")?);
            let mut hasher = DefaultHasher::new();
            (node, chat).hash(&mut hasher);
            let tag = (hasher.finish() & 0x7fff_ffff) as i32;
            if method == "notifications.dismiss" {
                service
                    .remove_active(vec![tag])
                    .map_err(|_| unavailable())?;
            } else {
                let target = json!({"id":field("id")?,"nodeId":node,"chatId":chat});
                service
                    .builder()
                    .id(tag)
                    .title(window.package_info().name.clone())
                    .body(field("body")?)
                    .extra("target", target)
                    .show()
                    .map_err(|_| unavailable())?;
            }
            Ok(Value::Null)
        }
        _ => Err(unavailable()),
    }
}
