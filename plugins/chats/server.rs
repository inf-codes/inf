use crate::storage::Store;
use anyhow::{Result, anyhow};
use inf_codes_providers::Attachment;
use inf_codes_sync::{ActionError, Host, Outcome};
use rusqlite::{Connection, Transaction, params};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

#[path = "attachments.rs"]
pub(crate) mod attachments;

const MAX_PAGE_BYTES: usize = 500 * 1024;
pub(crate) const TEXT_LIMIT: usize = 4096;
// This is an encoded byte limit. Each answer must fit on a page of its own.
pub(crate) const ASSISTANT_LIMIT: usize = 488 * 1024;
const PAGE_SIZE: usize = 20;

// A single trusted form submission may contain several full-length replies
// plus the selected labels. This limit never applies to a client-supplied prompt.
pub(crate) fn prompt_fits(text: &str, from_question: bool) -> bool {
    if from_question {
        text.len() <= 96 * 1024
    } else {
        text.chars().count() <= TEXT_LIMIT
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub(crate) struct Agent {
    pub provider: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Chat {
    pub id: String,
    pub title: String,
    // Saving even an unchanged title is an explicit user choice.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    manually_named: bool,
    pub updated_at: i64,
    #[serde(default)]
    pub message_count: i64,
    #[serde(default)]
    pub archived: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub pinned: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    // An empty chat has no provider journal yet. This initial selection
    // contains no grant and yields to the first real provider turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial_agent: Option<Agent>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Message {
    id: i64,
    text: String,
    created_at: i64,
    role: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    turn_id: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    has_control: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    origin: Option<Origin>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    attachments: Vec<attachments::Metadata>,
}

// Never expose a proposal, a proof or provider metadata in chat history.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Origin {
    task_id: String,
    sender_id: String,
    title: String,
}

pub(crate) enum Author<'a> {
    User(&'a [String]),
    Prompt {
        turn: &'a str,
        automation: Option<&'a crate::automations::Ticket>,
        attachments: &'a [String],
        retry_of: Option<&'a str>,
        from_question: bool,
    },
    Assistant(&'a str),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Create {
    title: String,
    project_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Archive {
    id: String,
    archived: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Pin {
    id: String,
    pinned: bool,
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
    #[serde(default)]
    text: String,
    #[serde(default)]
    attachments: Vec<String>,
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

pub(crate) fn title(raw: &str) -> Result<String, ActionError> {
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
    let (receipt, _) = append(
        store,
        host,
        &input.id,
        input.text,
        Author::User(&input.attachments),
        |tx, _| {
            if crate::providers::busy(tx, &input.id)? {
                return Err(ActionError::Busy);
            }
            Ok(())
        },
    )?;
    Ok(receipt)
}

pub(crate) fn project_id(store: &Store, id: &str) -> Result<Option<String>, ActionError> {
    let chats: Vec<Chat> = store.get("chats").map_err(|_| ActionError::Failed)?;
    let chat = chats
        .into_iter()
        .find(|row| row.id == id)
        .ok_or(ActionError::Unavailable)?;
    Ok(chat.project_id)
}

pub(crate) fn uses_project(db: &Connection, id: &str) -> Result<bool, ActionError> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM state, json_each(state.value) AS chat
         WHERE plugin='chats' AND json_extract(chat.value,'$.projectId')=?1)",
        [id],
        |row| row.get(0),
    )
    .map_err(|_| ActionError::Failed)
}

pub(crate) fn new_chat(
    raw_title: &str,
    project_id: Option<String>,
    initial_agent: Option<Agent>,
) -> Result<Chat, ActionError> {
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes).map_err(|_| ActionError::Failed)?;
    Ok(Chat {
        id: hex::encode(bytes),
        title: title(raw_title)?,
        manually_named: initial_agent.is_some(),
        updated_at: timestamp()?,
        message_count: 0,
        archived: false,
        pinned: false,
        project_id,
        initial_agent,
    })
}

pub(crate) fn named_chat(title: &str, project: Option<String>) -> Result<Chat, ActionError> {
    let mut chat = new_chat(title, project, None)?;
    chat.manually_named = true;
    Ok(chat)
}

// Trusted callers can bind a receipt to the same commit as the header.
// The ordinary create and edit handlers never accept a guard from the wire.
pub(crate) fn create(
    store: &Store,
    host: &Host,
    mut chat: Chat,
    guard: impl FnOnce(&Transaction<'_>) -> Result<(), ActionError>,
) -> Outcome {
    if let Some(id) = chat.project_id.as_deref() {
        crate::projects::resolve(store, id)?;
    }
    store.update_with_tx(host, "chats", |chats: &mut Vec<Chat>, tx| {
        if chats.iter().any(|row| row.id == chat.id) {
            return Err(ActionError::Busy);
        }
        if let Some(id) = chat.project_id.as_deref() {
            crate::projects::require_listed(tx, id)?;
        }
        guard(tx)?;
        chat.updated_at = timestamp()?;
        chats.insert(0, chat);
        Ok(json!(chats[0]))
    })
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Edit {
    Rename(String),
    Archive(bool),
    Pin(bool),
}

pub(crate) fn edit(
    store: &Store,
    host: &Host,
    id: &str,
    edit: Edit,
    guard: impl FnOnce(&Transaction<'_>, &Chat) -> Result<(), ActionError>,
) -> Outcome {
    store.update_with_tx(host, "chats", |chats: &mut Vec<Chat>, tx| {
        let chat = chats
            .iter_mut()
            .find(|row| row.id == id)
            .ok_or(ActionError::Unavailable)?;
        guard(tx, chat)?;
        match edit {
            Edit::Rename(name) => {
                let chat = touch(chats, id)?;
                chat.title = title(&name)?;
                chat.manually_named = true;
                return Ok(json!(chat));
            }
            Edit::Archive(archived) => {
                if crate::providers::busy(tx, id)? {
                    return Err(ActionError::Busy);
                }
                chat.archived = archived;
            }
            Edit::Pin(pinned) => chat.pinned = pinned,
        }
        Ok(json!(chat))
    })
}

// The provider runtime holds its lock until both views have committed. Failed
// writes leave the private transcript and both synchronized views untouched.
pub(crate) fn delete(
    store: &Store,
    host: &Host,
    id: &str,
    providers: Value,
    cleanup: impl FnOnce(&Transaction<'_>) -> Result<(), ActionError>,
) -> Outcome {
    store.update_related(
        host,
        "chats",
        Some(("providers", providers)),
        |chats: &mut Vec<Chat>, tx| {
            let index = chats
                .iter()
                .position(|chat| chat.id == id)
                .ok_or(ActionError::Unavailable)?;
            if crate::providers::busy(tx, id)? {
                return Err(ActionError::Busy);
            }
            cleanup(tx)?;
            attachments::purge(tx, id)?;
            tx.execute("DELETE FROM chat_messages WHERE chat_id=?1", [id])
                .map_err(|_| ActionError::Failed)?;
            if let Some(project) = chats.remove(index).project_id
                && !chats
                    .iter()
                    .any(|chat| chat.project_id.as_ref() == Some(&project))
            {
                crate::projects::forget_unlisted(tx, &project)?;
            }
            Ok(json!(true))
        },
    )
}

// A branch gets an independent transcript. The caller stages its provider
// identity and receipt in this transaction before any native fork is started.
pub(crate) fn fork(
    store: &Store,
    host: &Host,
    source: &str,
    id: &str,
    raw_title: &str,
    stage: impl FnOnce(&Transaction<'_>, &Value) -> Result<(), ActionError>,
) -> Outcome {
    let title = title(raw_title)?;
    store.update_with_tx(host, "chats", |chats: &mut Vec<Chat>, tx| {
        let parent = chats
            .iter()
            .find(|chat| chat.id == source)
            .ok_or(ActionError::Unavailable)?;
        if parent.archived {
            return Err(ActionError::Forbidden);
        }
        let chat = Chat {
            id: id.into(),
            title,
            manually_named: true,
            updated_at: timestamp()?,
            message_count: parent.message_count,
            archived: false,
            pinned: false,
            project_id: parent.project_id.clone(),
            initial_agent: None,
        };
        tx.execute(
            "INSERT INTO chat_messages(chat_id,id,text,created_at,role,turn_id)
             SELECT ?1,id,text,created_at,role,turn_id FROM chat_messages WHERE chat_id=?2",
            params![id, source],
        )
        .map_err(|_| ActionError::Failed)?;
        attachments::fork(tx, source, id)?;
        let receipt = json!(chat);
        stage(tx, &receipt)?;
        chats.insert(0, chat);
        Ok(receipt)
    })
}

pub(crate) fn encoded_len(text: &str) -> usize {
    // Exclude the quotes so independently serialized chunks can be summed.
    serde_json::to_string(text)
        .expect("serializable text")
        .len()
        - 2
}

/// A generated name changes only the header, never activity, ordering or
/// history. The guard and the first prompt are checked in the same transaction
/// as manual renames, deletions and plugin configuration writes.
pub(crate) fn set_generated_title(
    store: &Store,
    host: &Host,
    id: &str,
    turn: &str,
    name: String,
    current: impl FnOnce() -> bool,
) -> Outcome {
    store.update_with_tx(host, "chats", |chats: &mut Vec<Chat>, tx| {
        let chat = chats
            .iter_mut()
            .find(|chat| chat.id == id && !chat.manually_named && !chat.archived)
            .ok_or(ActionError::Unavailable)?;
        if !current()
            || !tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM chat_messages
             WHERE chat_id=?1 AND id=1 AND role='user' AND turn_id=?2)",
                    params![id, turn],
                    |row| row.get::<_, bool>(0),
                )
                .map_err(|_| ActionError::Failed)?
        {
            return Err(ActionError::Unavailable);
        }
        chat.title = title(&name)?;
        Ok(Value::Null)
    })
}

// Only the provider runtime can write an assistant message. Journal changes
// commit with the private message and the published counter, or not at all.
pub(crate) fn append(
    store: &Store,
    host: &Host,
    id: &str,
    text: String,
    author: Author<'_>,
    stage: impl FnOnce(&Transaction<'_>, i64) -> Result<(), ActionError>,
) -> Result<(Value, Vec<Attachment>), ActionError> {
    let from_question = matches!(
        author,
        Author::Prompt {
            from_question: true,
            ..
        }
    );
    let automation = match &author {
        Author::Prompt { automation, .. } => *automation,
        _ => None,
    };
    let (role, turn_id, ids, retry_of) = match author {
        Author::User(ids) => ("user", None, ids, None),
        Author::Prompt {
            turn,
            attachments,
            retry_of,
            ..
        } => ("user", Some(turn.to_owned()), attachments, retry_of),
        Author::Assistant(turn) => ("assistant", Some(turn.to_owned()), &[][..], None),
    };
    // Only the provider journal can append an image-only assistant reply.
    if (role == "user"
        && ((text.trim().is_empty() && ids.is_empty()) || !prompt_fits(&text, from_question)))
        || text.len() > ASSISTANT_LIMIT
        || encoded_len(&text) > ASSISTANT_LIMIT
    {
        return Err(ActionError::InvalidPayload);
    }
    let mut files = Vec::new();
    let receipt = store.update_with_tx(host, "chats", |chats: &mut Vec<Chat>, tx| {
        if let Some(ticket) = automation
            && let Some(name) = &ticket.create
        {
            if chats.iter().any(|chat| chat.id == id) {
                return Err(ActionError::Busy);
            }
            chats.push(Chat {
                id: id.into(),
                title: title(name)?,
                manually_named: true,
                updated_at: timestamp()?,
                message_count: 0,
                archived: false,
                pinned: false,
                project_id: ticket.project.clone(),
                initial_agent: None,
            });
        }
        let chat = touch(chats, id)?;
        if let Some(previous) = automation.and_then(|ticket| ticket.previous.as_ref()) {
            let matches: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM chat_messages WHERE chat_id=?1 AND id=?2 AND turn_id=?3)",
                params![id, chat.message_count, previous], |r| r.get(0),
            ).map_err(|_| ActionError::Failed)?;
            if !matches {
                return Err(ActionError::Busy);
            }
        }
        if chat.archived {
            return Err(ActionError::Forbidden);
        }
        if role == "user" && turn_id.is_some() {
            chat.initial_agent = None;
        }
        chat.message_count = chat
            .message_count
            .checked_add(1)
            .ok_or(ActionError::Failed)?;
        let mut message = Message {
            id: chat.message_count,
            text,
            created_at: chat.updated_at,
            role: role.to_owned(),
            turn_id,
            has_control: false,
            origin: None,
            attachments: Vec::new(),
        };
        tx.execute(
            "INSERT INTO chat_messages(chat_id, id, text, created_at, role, turn_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                chat.id,
                message.id,
                message.text,
                message.created_at,
                message.role,
                message.turn_id
            ],
        )
        .map_err(|_| ActionError::Failed)?;
        if !ids.is_empty() {
            files = attachments::commit(tx, id, message.id, ids, retry_of)?;
            message.attachments =
                attachments::list(tx, id, message.id).map_err(|_| ActionError::Failed)?;
        }
        stage(tx, message.id)?;
        Ok(json!(message))
    })?;
    Ok((receipt, files))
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
    let (mut messages, has_more) = store
        .with_connection(|db| {
            let mut query = db.prepare(
                "SELECT id, text, created_at, role, turn_id,
                        role='assistant' AND inf_control IS NOT NULL,
                        CASE WHEN role='user' THEN inf_control END
                 FROM chat_messages
                 WHERE chat_id = ?1 AND id < ?2 ORDER BY id DESC LIMIT ?3",
            )?;
            let rows = query.query_map(params![page.id, before, limit as i64 + 1], |row| {
                let id = row.get(0)?;
                let role: String = row.get(3)?;
                let attachments = if role == "user" {
                    attachments::list(db, &page.id, id)?
                } else {
                    Vec::new()
                };
                Ok(Message {
                    id,
                    text: row.get(1)?,
                    created_at: row.get(2)?,
                    role,
                    turn_id: row.get(4)?,
                    has_control: row.get(5)?,
                    origin: row
                        .get::<_, Option<String>>(6)?
                        .and_then(|raw| serde_json::from_str(&raw).ok()),
                    attachments,
                })
            })?;
            // A long assistant answer can be substantially bigger than a prompt.
            // Stop before crossing the packet limit without loading all 20 rows.
            let mut messages = Vec::new();
            let mut total = 0;
            for row in rows {
                let message = row?;
                total += serde_json::to_vec(&message)
                    .expect("serializable message")
                    .len()
                    + 1;
                if total > MAX_PAGE_BYTES || messages.len() == limit {
                    return Ok((messages, true));
                }
                messages.push(message);
            }
            Ok((messages, false))
        })
        .map_err(|_| ActionError::Failed)?;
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
                role TEXT NOT NULL DEFAULT 'user',
                turn_id TEXT,
                inf_control TEXT,
                PRIMARY KEY (chat_id, id)
             ) WITHOUT ROWID;",
        )?;
        if !db.column_exists(None, "chat_messages", "role")? {
            db.execute_batch(
                "ALTER TABLE chat_messages ADD COLUMN role TEXT NOT NULL DEFAULT 'user'",
            )?;
        }
        if !db.column_exists(None, "chat_messages", "turn_id")? {
            db.execute_batch("ALTER TABLE chat_messages ADD COLUMN turn_id TEXT")?;
        }
        if !db.column_exists(None, "chat_messages", "inf_control")? {
            db.execute_batch("ALTER TABLE chat_messages ADD COLUMN inf_control TEXT")?;
        }
        db.execute_batch(
            "CREATE INDEX IF NOT EXISTS chats_by_turn ON chat_messages(turn_id,id,chat_id)
             WHERE turn_id IS NOT NULL",
        )?;
        Ok(())
    })?;
    attachments::install(host, store.clone())?;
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
        let chat = new_chat(&input.title, input.project_id, None)?;
        create(&create_store, host, chat, |_| Ok(()))
    })?;

    let archive_store = store.clone();
    host.register("chats", "archive", move |host, payload| {
        let input: Archive = parse(payload)?;
        edit(
            &archive_store,
            host,
            &input.id,
            Edit::Archive(input.archived),
            |_, _| Ok(()),
        )
    })?;
    let pin_store = store.clone();
    host.register("chats", "pin", move |host, payload| {
        if !payload.is_object() {
            return Err(ActionError::InvalidPayload);
        }
        let input: Pin = parse(payload)?;
        edit(
            &pin_store,
            host,
            &input.id,
            Edit::Pin(input.pinned),
            |_, _| Ok(()),
        )?;
        Ok(json!({"id":input.id,"pinned":input.pinned}))
    })?;
    let rename_store = store.clone();
    host.register("chats", "rename", move |host, payload| {
        let input: Rename = parse(payload)?;
        edit(
            &rename_store,
            host,
            &input.id,
            Edit::Rename(input.title),
            |_, _| Ok(()),
        )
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
    fn existing_pins_survive_an_owner_restart_in_and_out_of_the_archive() {
        let home = tempfile::Builder::new()
            .prefix("inf-chat-list-")
            .tempdir()
            .unwrap()
            .keep();
        let open = || Arc::new(Store::open(&home, &inf_codes_sync::Config::local()).unwrap());
        // A saved pin from before project grouping, without a message counter.
        open()
            .with_connection(|db| {
                db.execute(
                    "INSERT INTO state(plugin, value) VALUES ('chats', ?1)",
                    [json!([{
                        "id": "legacy", "title": "Notes", "updatedAt": 17, "pinned": true
                    }])
                    .to_string()],
                )
            })
            .unwrap();
        for archived in [true, false] {
            let host = setup(&open());
            let row = &host.snapshot().plugins["chats"][0];
            assert_eq!(row["pinned"], true);
            assert_eq!(row["archived"], !archived);
            host.dispatch(Action {
                plugin: "chats".into(),
                action: "archive".into(),
                payload: json!({"id": "legacy", "archived": archived}),
            })
            .unwrap();
        }
        let snapshot = setup(&open()).snapshot();
        let saved = &snapshot.plugins["chats"][0];
        assert_eq!(saved["pinned"], true);
        assert_eq!(saved["archived"], false);
        assert_eq!(saved["updatedAt"], 17);
    }

    #[test]
    fn named_empty_chats_keep_their_choice_and_rollback_stale_guards() {
        let store = Arc::new(Store::memory().unwrap());
        let host = setup(&store);
        let agent = Agent {
            provider: "local".into(),
            model: Some("example".into()),
        };
        let chat = new_chat("  Notes  ", None, Some(agent.clone())).unwrap();
        let id = chat.id.clone();
        assert_eq!(
            create(&store, &host, chat.clone(), |_| Err(ActionError::Forbidden)),
            Err(ActionError::Forbidden)
        );
        assert_eq!(host.snapshot().plugins["chats"], json!([]));
        create(&store, &host, chat, |_| Ok(())).unwrap();
        let host = setup(&store);
        let row = &host.snapshot().plugins["chats"][0];
        assert_eq!(row["title"], "Notes");
        assert_eq!(row["manuallyNamed"], true);
        assert_eq!(row["initialAgent"], json!(agent));
        assert_eq!(
            edit(&store, &host, &id, Edit::Pin(true), |_, _| Err(
                ActionError::Busy
            )),
            Err(ActionError::Busy)
        );
        assert_eq!(setup(&store).snapshot().plugins["chats"][0], *row);
        append(
            &store,
            &host,
            &id,
            "First".into(),
            Author::Prompt {
                turn: "chosen",
                automation: None,
                attachments: &[],
                retry_of: None,
                from_question: false,
            },
            |_, _| Ok(()),
        )
        .unwrap();
        assert!(
            host.snapshot().plugins["chats"][0]
                .get("initialAgent")
                .is_none()
        );
        for field in ["initialAgent", "hasControl", "manuallyNamed"] {
            assert_eq!(
                host.dispatch(Action {
                    plugin: "chats".into(),
                    action: "create".into(),
                    payload: json!({"title":"Other", (field):true}),
                }),
                Err(ActionError::InvalidPayload)
            );
        }
    }

    #[test]
    fn generated_names_require_the_local_first_turn_and_survive_a_reopen() {
        let node = |turn: &str| {
            let store = Arc::new(Store::memory().unwrap());
            store
                .with_connection(|db| {
                    db.execute(
                        "INSERT INTO state(plugin, value) VALUES ('chats', ?1)",
                        [json!([{"id":"same","title":"Draft","updatedAt":1}]).to_string()],
                    )
                })
                .unwrap();
            let host = setup(&store);
            append(
                &store,
                &host,
                "same",
                "Prompt".into(),
                Author::Prompt {
                    turn,
                    attachments: &[],
                    retry_of: None,
                    from_question: false,
                    automation: None,
                },
                |_, _| Ok(()),
            )
            .unwrap();
            (store, host)
        };
        let (a, first) = node("turn-a");
        let (b, second) = node("turn-b");
        let apply = |store: &Store, host: &Host, turn: &str| {
            set_generated_title(store, host, "same", turn, "Local title".into(), || true)
        };
        assert_eq!(apply(&b, &second, "turn-a"), Err(ActionError::Unavailable));
        apply(&a, &first, "turn-a").unwrap();
        assert_eq!(
            setup(&a).snapshot().plugins["chats"][0]["title"],
            "Local title"
        );
        assert_eq!(second.snapshot().plugins["chats"][0]["title"], "Draft");
        second
            .dispatch(Action {
                plugin: "chats".into(),
                action: "rename".into(),
                payload: json!({"id":"same","title":"Draft"}),
            })
            .unwrap();
        assert_eq!(
            apply(&b, &setup(&b), "turn-b"),
            Err(ActionError::Unavailable)
        );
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
                attachments: Vec::new(),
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
    fn existing_private_history_migrates_as_user_messages_without_forging_assistant_roles() {
        let store = Arc::new(Store::memory().unwrap());
        store
            .with_connection(|db| {
                db.execute_batch(
                    "CREATE TABLE chat_messages (
                    chat_id TEXT NOT NULL, id INTEGER NOT NULL, text TEXT NOT NULL,
                    created_at INTEGER NOT NULL, PRIMARY KEY (chat_id, id)
                ) WITHOUT ROWID;
                INSERT INTO chat_messages VALUES ('old',1,'saved',81);",
                )?;
                db.execute(
                    "INSERT INTO state(plugin, value) VALUES ('chats', ?1)",
                    [
                        json!([{"id":"old","title":"old","updatedAt":81,"messageCount":1}])
                            .to_string(),
                    ],
                )
            })
            .unwrap();
        let host = setup(&store);
        assert_eq!(
            host.dispatch(Action {
                plugin: "chats".into(),
                action: "send".into(),
                payload: json!({"id":"old","text":"fake","role":"assistant"}),
            }),
            Err(ActionError::InvalidPayload)
        );
        let history = setup(&store)
            .dispatch(Action {
                plugin: "chats".into(),
                action: "messages".into(),
                payload: json!({"id":"old"}),
            })
            .unwrap();
        assert_eq!(
            history["messages"],
            json!([{"id":1,"text":"saved","createdAt":81,"role":"user"}])
        );
    }

    #[test]
    fn page_budget_includes_escaped_text_and_preserves_a_cursor_for_older_answers() {
        let store = Arc::new(Store::memory().unwrap());
        let host = setup(&store);
        let chat = host
            .dispatch(Action {
                plugin: "chats".into(),
                action: "create".into(),
                payload: json!({"title":"Large"}),
            })
            .unwrap();
        let id = chat["id"].as_str().unwrap();
        for turn_id in ["first", "second"] {
            append(
                &store,
                &host,
                id,
                "\u{1}".repeat(64 * 1024),
                Author::Assistant(turn_id),
                |_, _| Ok(()),
            )
            .unwrap();
        }
        let page = |before| {
            messages(
                &store,
                &host,
                Page {
                    id: id.into(),
                    before,
                    limit: None,
                },
            )
            .unwrap()
        };
        let latest = page(None);
        assert_eq!(latest["hasMore"], true);
        assert_eq!(latest["messages"].as_array().unwrap().len(), 1);
        assert_eq!(latest["messages"][0]["turnId"], "second");
        assert!(serde_json::to_vec(&latest).unwrap().len() < 512 * 1024);
        let older = page(latest["messages"][0]["id"].as_i64());
        assert_eq!(older["hasMore"], false);
        assert_eq!(older["messages"][0]["turnId"], "first");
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
            attachments: Vec::new(),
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
