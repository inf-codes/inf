use crate::storage::Store;
use anyhow::{Result, anyhow};
use inf_codes_sync::{Action, ActionError, Host, Outcome};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Deserialize, Serialize)]
struct Prompt {
    id: String,
    title: String,
    text: String,
    archived: bool,
    version: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    id: Option<String>,
    version: Option<u32>,
    title: String,
    text: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Archive {
    id: String,
    version: u32,
    archived: bool,
}

pub(crate) fn restore(host: &Host, store: &Store) -> Result<()> {
    let prompts: Vec<Prompt> = store.get("prompts")?;
    if !prompts.is_empty() {
        host.publish("prompts", json!(prompts))
            .map_err(|_| anyhow!("Invalid saved prompts"))?;
    }
    Ok(())
}

fn existing<'a>(
    list: &'a mut [Prompt],
    id: &str,
    version: u32,
) -> Result<&'a mut Prompt, ActionError> {
    let prompt = list
        .iter_mut()
        .find(|p| p.id == id)
        .ok_or(ActionError::Unavailable)?;
    if prompt.version != version {
        return Err(ActionError::Busy);
    }
    prompt.version = prompt.version.checked_add(1).ok_or(ActionError::Failed)?;
    Ok(prompt)
}

// The manager checks the enabled status and the declared method before entering.
pub(crate) fn invoke(store: &Store, host: &Host, request: Action) -> Outcome {
    if request.action == "list" {
        return if request.payload.is_null() {
            store
                .get::<Value>("prompts")
                .map(|list| if list.is_null() { json!([]) } else { list })
                .map_err(|_| ActionError::Failed)
        } else {
            Err(ActionError::InvalidPayload)
        };
    }
    store.update(host, "prompts", |list: &mut Vec<Prompt>| {
        if request.action == "archive" {
            let change: Archive =
                serde_json::from_value(request.payload).map_err(|_| ActionError::InvalidPayload)?;
            let prompt = existing(list, &change.id, change.version)?;
            prompt.archived = change.archived;
            return Ok(json!(prompt));
        }
        let edit: Edit =
            serde_json::from_value(request.payload).map_err(|_| ActionError::InvalidPayload)?;
        let title = edit.title.trim().to_owned();
        if title.is_empty()
            || title.chars().count() > 120
            || edit.text.trim().is_empty()
            || edit.text.chars().count() > 4096
        {
            return Err(ActionError::InvalidPayload);
        }
        let item = match (request.action.as_str(), edit.id, edit.version) {
            ("create", None, None) => {
                let mut bytes = [0; 16];
                getrandom::fill(&mut bytes).map_err(|_| ActionError::Failed)?;
                list.insert(
                    0,
                    Prompt {
                        id: hex::encode(bytes),
                        title,
                        text: edit.text,
                        archived: false,
                        version: 1,
                    },
                );
                json!(list[0])
            }
            ("update", Some(id), Some(version)) => {
                let prompt = existing(list, &id, version)?;
                prompt.title = title;
                prompt.text = edit.text;
                json!(prompt)
            }
            _ => return Err(ActionError::InvalidPayload),
        };
        // Leave most of the shared snapshot budget for the other plugins.
        if serde_json::to_vec(list)
            .map_err(|_| ActionError::Failed)?
            .len()
            > 256 * 1024
        {
            return Err(ActionError::InvalidPayload);
        }
        Ok(item)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Server;
    use inf_codes_sync::Config;

    #[test]
    fn prompts_are_always_available_and_stale_edits_are_rejected() {
        let server = Server::in_memory(Config::local()).unwrap();
        let change = |method: &str| {
            server.host.dispatch(Action {
                plugin: "plugins".into(),
                action: method.into(),
                payload: json!({"id":"prompts"}),
            })
        };
        let call = |action: &str, payload: Value| {
            server.host.dispatch(Action {
                plugin: "prompts".into(),
                action: action.into(),
                payload,
            })
        };
        assert_eq!(call("list", Value::Null), Ok(json!([])));
        assert_eq!(
            call("create", json!({"title":"name","text":" "})),
            Err(ActionError::InvalidPayload)
        );
        let created = call("create", json!({"title":"description","text":"first"})).unwrap();
        let id = &created["id"];
        let edit = json!({"id":id,"version":1,"title":"new","text":"updated"});
        assert_eq!(call("update", edit.clone()).unwrap()["version"], 2);
        assert_eq!(call("update", edit), Err(ActionError::Busy));
        call("archive", json!({"id":id,"version":2,"archived":true})).unwrap();
        assert_eq!(change("disable"), Err(ActionError::Protected));
        let stored = call("list", Value::Null).unwrap();
        assert_eq!(stored[0]["text"], "updated");
        assert_eq!(stored[0]["archived"], true);
        assert_eq!(
            call("archive", json!({"id":id,"version":3,"archived":false})).unwrap()["archived"],
            false
        );
    }
}
