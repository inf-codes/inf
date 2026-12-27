use crate::storage::Store;
use anyhow::{Result, anyhow};
use inf_codes_sync::{ActionError, Host, Outcome};
use rusqlite::params;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

// Even with 6-byte JSON escapes, one page fits the 512 KiB plugin result cap.
const TEXT_LIMIT: usize = 4096;
const PAGE_SIZE: usize = 20;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Chat {
    id: String,
    title: String,
    updated_at: i64,
    #[serde(default)]
    message_count: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Message {
    id: i64,
    text: String,
    created_at: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Create {
    title: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Rename {
    id: String,
    title: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SendMessage {
    id: String,
    text: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Page {
    id: String,
    before: Option<i64>,
    limit: Option<usize>,
}

fn parse<T: DeserializeOwned>(payload: Value) -> Result<T, ActionError> {
    serde_json::from_value(payload).map_err(|_| ActionError::InvalidPayload)
}

fn title(raw: &str) -> Result<String, ActionError> {
    let title = raw.trim();
    if title.is_empty() || title.chars().count() > 240 {
        return Err(ActionError::InvalidPayload);
    }
    Ok(title.to_owned())
}

fn timestamp() -> Result<i64, ActionError> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|time| time.as_millis() as i64)
        .map_err(|_| ActionError::Failed)
}

fn touch<'a>(chats: &'a mut [Chat], id: &str) -> Result<&'a mut Chat, ActionError> {
    let position = chats
        .iter()
        .position(|chat| chat.id == id)
        .ok_or(ActionError::Unavailable)?;
    chats[..=position].rotate_right(1);
    chats[0].updated_at = timestamp()?;
    Ok(&mut chats[0])
}

fn send(store: &Store, host: &Host, input: SendMessage) -> Outcome {
    if input.text.trim().is_empty() || input.text.chars().count() > TEXT_LIMIT {
        return Err(ActionError::InvalidPayload);
    }
    store.update_with_tx(host, "chats", |chats: &mut Vec<Chat>, tx| {
        let chat = touch(chats, &input.id)?;
        chat.message_count = chat
            .message_count
            .checked_add(1)
            .ok_or(ActionError::Failed)?;
        let message = Message {
            id: chat.message_count,
            text: input.text,
            created_at: chat.updated_at,
        };
        tx.execute(
            "INSERT INTO chat_messages(chat_id, id, text, created_at) VALUES (?1, ?2, ?3, ?4)",
            params![chat.id, message.id, message.text, message.created_at],
        )
        .map_err(|_| ActionError::Failed)?;
        Ok(json!(message))
    })
}

fn messages(store: &Store, host: &Host, page: Page) -> Outcome {
    let limit = page.limit.unwrap_or(PAGE_SIZE);
    let before = page.before.unwrap_or(i64::MAX);
    if !(1..=PAGE_SIZE).contains(&limit) || before < 1 {
        return Err(ActionError::InvalidPayload);
    }
    let snapshot = host.snapshot();
    if !snapshot.plugins["chats"]
        .as_array()
        .is_some_and(|chats| chats.iter().any(|chat| chat["id"] == page.id))
    {
        return Err(ActionError::Unavailable);
    }
    // Read one extra row to distinguish the first page from a full last page.
    let mut messages = store
        .with_connection(|db| {
            let mut query = db.prepare(
                "SELECT id, text, created_at FROM chat_messages
                 WHERE chat_id = ?1 AND id < ?2 ORDER BY id DESC LIMIT ?3",
            )?;
            query
                .query_map(params![page.id, before, limit as i64 + 1], |row| {
                    Ok(Message {
                        id: row.get(0)?,
                        text: row.get(1)?,
                        created_at: row.get(2)?,
                    })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()
        })
        .map_err(|_| ActionError::Failed)?;
    let has_more = messages.len() > limit;
    messages.truncate(limit);
    messages.reverse();
    Ok(json!({ "messages": messages, "hasMore": has_more }))
}

pub fn install(host: &mut Host, store: Arc<Store>) -> Result<()> {
    // Only titles and counters belong in replicated state. History lives on the
    // owning node and requires its own permission, independently of chats.list.
    store.with_connection(|db| {
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS chat_messages (
                chat_id TEXT NOT NULL,
                id INTEGER NOT NULL,
                text TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                PRIMARY KEY (chat_id, id)
             ) WITHOUT ROWID;",
        )
    })?;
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

    let create_store = store.clone();
    host.register("chats", "create", move |host, payload| {
        let input: Create = parse(payload)?;
        let title = title(&input.title)?;
        let mut bytes = [0; 16];
        getrandom::fill(&mut bytes).map_err(|_| ActionError::Failed)?;
        create_store.update(host, "chats", |chats: &mut Vec<Chat>| {
            let chat = Chat {
                id: hex::encode(bytes),
                title,
                updated_at: timestamp()?,
                message_count: 0,
            };
            chats.insert(0, chat);
            Ok(json!(chats[0]))
        })
    })?;

    let rename_store = store.clone();
    host.register("chats", "rename", move |host, payload| {
        let input: Rename = parse(payload)?;
        let title = title(&input.title)?;
        rename_store.update(host, "chats", |chats: &mut Vec<Chat>| {
            let chat = touch(chats, &input.id)?;
            chat.title = title;
            Ok(json!(chat))
        })
    })?;

    let send_store = store.clone();
    host.register("chats", "send", move |host, payload| {
        send(&send_store, host, parse(payload)?)
    })?;
    host.register("chats", "messages", move |host, payload| {
        messages(&store, host, parse(payload)?)
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use inf_codes_sync::Action;

    fn setup(store: &Arc<Store>) -> Host {
        let mut host = Host::default();
        install(&mut host, store.clone()).unwrap();
        host
    }

    #[test]
    fn legacy_headers_get_a_counter_and_reopening_the_store_keeps_private_history() {
        let store = Arc::new(Store::memory().unwrap());
        store
            .with_connection(|db| {
                db.execute(
                    "INSERT INTO state(plugin, value) VALUES ('chats', ?1)",
                    [json!([{"id": "legacy", "title": "first", "updatedAt": 17}]).to_string()],
                )
            })
            .unwrap();
        let host = setup(&store);
        assert_eq!(host.snapshot().plugins["chats"][0]["messageCount"], 0);
        let message = send(
            &store,
            &host,
            SendMessage {
                id: "legacy".into(),
                text: "saved".into(),
            },
        )
        .unwrap();
        let reopened = setup(&store);
        assert_eq!(reopened.snapshot().plugins["chats"][0]["messageCount"], 1);
        let result = reopened
            .dispatch(Action {
                plugin: "chats".into(),
                action: "messages".into(),
                payload: json!({"id":"legacy"}),
            })
            .unwrap();
        assert_eq!(result["messages"], json!([message]));
    }

    #[test]
    fn rejected_header_transaction_rolls_back_both_private_message_and_public_counter() {
        let store = Arc::new(Store::memory().unwrap());
        let host = setup(&store);
        let chat = host
            .dispatch(Action {
                plugin: "chats".into(),
                action: "create".into(),
                payload: json!({"title":"before"}),
            })
            .unwrap();
        let before = host.snapshot();
        store
            .with_connection(|db| {
                db.execute_batch(
                    "CREATE TRIGGER reject_update BEFORE UPDATE ON state
             BEGIN SELECT RAISE(ABORT, 'reject'); END;",
                )
            })
            .unwrap();
        let input = SendMessage {
            id: chat["id"].as_str().unwrap().into(),
            text: "rejected".into(),
        };
        assert_eq!(send(&store, &host, input), Err(ActionError::Failed));
        assert_eq!(host.snapshot(), before);
        let count: i64 = store
            .with_connection(|db| {
                db.query_row("SELECT count(*) FROM chat_messages", [], |row| row.get(0))
            })
            .unwrap();
        assert_eq!(count, 0);
    }
}
