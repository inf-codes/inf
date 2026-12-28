//! Codex resumes the dynamic tool catalog with which a thread was created.
//! Remember only the original tool names, never a grant or native session ID.
use super::{ComputerUse, parse, tools::Tool};
use crate::{providers, storage::Store};
use inf_codes_sync::{ActionError, Host, Outcome};
use rusqlite::OptionalExtension;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Check {
    chat_id: String,
    provider: String,
}

pub(super) fn prepare(store: &Store) -> rusqlite::Result<()> {
    store.with_connection(|db| {
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS computer_use_catalogs (
                turn_id TEXT PRIMARY KEY REFERENCES provider_turns(turn_id) ON DELETE CASCADE,
                fingerprint BLOB UNIQUE NOT NULL,
                tools TEXT NOT NULL
             ) WITHOUT ROWID;",
        )
    })
}

pub(super) fn codex(host: &Host, provider: &str) -> bool {
    host.subscribe()
        .borrow()
        .plugins
        .get("providers")
        .and_then(|p| p["items"].as_array())
        .is_some_and(|items| {
            items
                .iter()
                .any(|p| p["id"] == provider && p["kind"] == "codex")
        })
}

impl ComputerUse {
    fn fingerprint(&self, chat: &str, provider: &str, session: &str) -> Vec<u8> {
        Sha256::digest(json!([self.owner, chat, provider, session]).to_string()).to_vec()
    }

    pub(super) fn known(
        &self,
        chat: &str,
        provider: &str,
        session: &str,
    ) -> Result<Vec<Tool>, ActionError> {
        let key = self.fingerprint(chat, provider, session);
        let names = self
            .store
            .with_connection(|db| {
                db.query_row(
                    "SELECT tools FROM computer_use_catalogs WHERE fingerprint=?1",
                    [key],
                    |r| r.get::<_, String>(0),
                )
                .optional()
            })
            .map_err(|_| ActionError::Failed)?;
        Ok(names
            .and_then(|v| serde_json::from_str(&v).ok())
            .unwrap_or_default())
    }

    pub(super) fn remember(
        &self,
        chat: &str,
        provider: &str,
        session: &str,
        turn: &str,
        tools: &[Tool],
    ) {
        let key = self.fingerprint(chat, provider, session);
        // If this advisory record cannot be written, a later resume fails closed.
        let _ = self.store.with_connection(|db| {
            db.execute(
                "INSERT OR IGNORE INTO computer_use_catalogs(turn_id,fingerprint,tools)
                VALUES(?1,?2,?3)",
                rusqlite::params![turn, key, json!(tools).to_string()],
            )
        });
    }

    pub(super) fn available(
        &self,
        host: &Host,
        chat: &str,
        provider: &str,
    ) -> Result<Option<Vec<Tool>>, ActionError> {
        if codex(host, provider)
            && let Some(id) = providers::computer_use_session(&self.store, chat, provider)?
        {
            return self.known(chat, provider, &id).map(Some);
        }
        Ok(None)
    }

    pub(super) fn route(&self, host: &Host, payload: Value) -> Outcome {
        let input: Check = parse(payload)?;
        if !host
            .subscribe()
            .borrow()
            .plugins
            .get("chats")
            .and_then(Value::as_array)
            .is_some_and(|list| {
                list.iter()
                    .any(|chat| chat["id"] == input.chat_id && chat["archived"] == false)
            })
            || !codex(host, &input.provider)
        {
            return Err(ActionError::Forbidden);
        }
        Ok(json!({"catalog":self.available(host,&input.chat_id,&input.provider)?}))
    }
}
