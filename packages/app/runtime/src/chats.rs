use crate::storage::Store;
use anyhow::{Result, anyhow};
use inf_codes_sync::{ActionError, Host};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Chat {
    id: String,
    title: String,
    updated_at: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    id: Option<String>,
    title: String,
}

pub fn install(host: &mut Host, store: Arc<Store>) -> Result<()> {
    let chats: Vec<Chat> = store.get("chats")?;
    host.publish("chats", json!(chats))
        .map_err(|_| anyhow!("Invalid chat data"))?;
    host.register("chats", "list", |host, payload| {
        if !payload.is_null() {
            return Err(ActionError::InvalidPayload);
        }
        Ok(host
            .snapshot()
            .plugins
            .remove("chats")
            .unwrap_or(Value::Null))
    })?;

    for method in ["create", "rename"] {
        let store = store.clone();
        host.register("chats", method, move |host, payload| {
            let edit: Edit =
                serde_json::from_value(payload).map_err(|_| ActionError::InvalidPayload)?;
            let title = edit.title.trim().to_owned();
            if title.is_empty()
                || title.chars().count() > 240
                || (method == "rename") != edit.id.is_some()
            {
                return Err(ActionError::InvalidPayload);
            }
            store.update(host, "chats", |chats: &mut Vec<Chat>| {
                let updated_at = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map_err(|_| ActionError::Failed)?
                    .as_millis() as u64;
                let id = if let Some(id) = edit.id {
                    let old = chats
                        .iter()
                        .position(|chat| chat.id == id)
                        .ok_or(ActionError::Unavailable)?;
                    chats.remove(old);
                    id
                } else {
                    let mut bytes = [0; 16];
                    getrandom::fill(&mut bytes).map_err(|_| ActionError::Failed)?;
                    hex::encode(bytes)
                };
                chats.insert(
                    0,
                    Chat {
                        id,
                        title,
                        updated_at,
                    },
                );
                Ok(json!(chats[0]))
            })
        })?;
    }
    Ok(())
}
