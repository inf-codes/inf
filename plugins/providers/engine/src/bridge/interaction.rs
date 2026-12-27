use crate::process::{Client, items, text};
use anyhow::Result;
use serde_json::{Value, json};
use std::collections::BTreeSet;

fn valid_questions(data: &Value) -> bool {
    let questions = items(data);
    let mut ids = BTreeSet::new();
    (1..=10).contains(&questions.len())
        && data.to_string().len() <= 32 * 1024
        && questions.iter().all(|q| {
            let opts = items(&q["options"]);
            let mut values = BTreeSet::new();
            text(q, "id").is_some_and(|id| id.len() <= 128 && ids.insert(id))
                && text(q, "prompt").is_some_and(|s| s.len() <= 4096)
                && opts.len() <= 4
                && (q["allowFreeText"] == true || !opts.is_empty())
                && opts.iter().all(|opt| {
                    text(opt, "label").is_some()
                        && text(opt, "value").is_some_and(|v| values.insert(v))
                })
        })
}

pub(crate) fn valid_answers(data: &Value, answers: &Value) -> bool {
    let Some(map) = answers.as_object() else {
        return false;
    };
    let questions = items(data);
    if map.len() > questions.len()
        || answers.to_string().len() > 32 * 1024
        || !map
            .keys()
            .all(|id| questions.iter().any(|q| q["id"] == **id))
    {
        return false;
    }
    questions.iter().all(|q| {
        let Some(id) = text(q, "id") else {
            return false;
        };
        let Some(answer) = map.get(id) else {
            return q["required"] == false;
        };
        let Some(fields) = answer.as_object() else {
            return false;
        };
        if fields.keys().any(|k| k != "freeText" && k != "selected") {
            return false;
        }
        let Some(selected) = answer["selected"].as_array() else {
            return false;
        };
        let free = text(answer, "freeText").is_some_and(|s| !s.trim().is_empty());
        if let Some(value) = fields.get("freeText")
            && (q["allowFreeText"] != true || !value.is_string())
        {
            return false;
        }
        let options = items(&q["options"]);
        let mut values = BTreeSet::new();
        (q["required"] == false || !selected.is_empty() || free)
            && (q["multiSelect"] == true || selected.len() + usize::from(free) <= 1)
            && selected.iter().all(|s| {
                s.as_str()
                    .is_some_and(|v| values.insert(v) && options.iter().any(|o| o["value"] == v))
            })
    })
}

async fn approval(client: &mut Client, payload: &Value, active: bool) -> Result<Value> {
    let subject = &payload["subject"];
    let kind = text(subject, "kind").unwrap_or_default();
    if !active
        || !matches!(
            kind,
            "command" | "tool_use" | "file_change" | "permission_grant"
        )
        || !items(&payload["availableDecisions"])
            .iter()
            .any(|d| d == "allow_once")
    {
        return Ok(json!({"decision":"deny"}));
    }
    let tool = text(subject, "tool").unwrap_or(kind);
    let mut description = match kind {
        "command" => [text(subject, "command"), text(subject, "cwd")]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join("\n"),
        "permission_grant" => subject["permissions"].to_string(),
        _ => subject.to_string(),
    };
    if let Some(reason) = text(payload, "reason") {
        description.push('\n');
        description.push_str(reason);
    }
    if !client.permission(tool, &description).await? {
        return Ok(json!({"decision":"deny"}));
    }
    let granted = if kind == "permission_grant" {
        subject["permissions"].clone()
    } else {
        Value::Null
    };
    Ok(json!({"decision":"allow_once","grantedPermissions":granted}))
}

pub(super) async fn handle(
    client: &mut Client,
    id: &Value,
    method: &str,
    params: &Value,
    active: bool,
) -> Result<()> {
    if method == "item/tool/call" {
        return client
            .respond(id, json!({"success":false,"contentItems":[]}))
            .await;
    }
    if method != "interaction/request" {
        return client.unsupported(id).await;
    }
    let payload = &params["payload"];
    let response = match text(payload, "kind") {
        Some("approval") => approval(client, payload, active).await?,
        Some("user_question") if active && valid_questions(&payload["questions"]) => {
            let answer = client.question(payload["questions"].clone()).await?;
            if !answer.is_object() {
                return client.unsupported(id).await;
            }
            json!({"kind":"user_answer","answers":answer})
        }
        _ => return client.unsupported(id).await,
    };
    client.respond(id, response).await
}
