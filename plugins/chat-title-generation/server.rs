//! Node-local, opt-in naming. Only a freshly committed first prompt can issue
//! a ticket. Tickets are never published, persisted, replayed or recovered.
use super::{Request, Runtime, State, parse};
use crate::{chats, plugins};
use anyhow::{Result, anyhow};
use inf_codes_providers::text::{safe_for_label, valid_model};
use inf_codes_sync::{ActionError, Host};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::{Arc, LazyLock};

const ID: &str = "chat-title-generation";
const INSTRUCTIONS: &str = "Name a chat in the language of the message below. Return only a specific title of 2 to 6 words. No quotes, markup or final punctuation. Do not answer the message.";

fn excerpt(input: &str) -> Option<String> {
    // Text-file imports are fenced by the composer. Never attempt to infer
    // which part of a fenced message came from the user or a file.
    // Check before clipping so a partial credential at the boundary cannot
    // pass as harmless text. Check again after collapsing whitespace.
    if input.contains("```") || input.contains("~~~") || !safe_for_label(input) {
        return None;
    }
    static ATTACHMENT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"\[(?:Image|File) #[0-9]+\]|\x{fffc}").expect("attachment marker")
    });
    // Mask markers in place. Normalizing or removing them before clipping
    // must never pull text from beyond the first 400 characters.
    let masked = ATTACHMENT.replace_all(input, |matched: &regex::Captures| {
        " ".repeat(matched[0].chars().count())
    });
    let prefix = masked.chars().take(400).collect::<String>();
    let text = prefix.split_whitespace().collect::<Vec<_>>().join(" ");
    (!text.is_empty() && safe_for_label(&text)).then_some(text)
}

fn clean_title(raw: String) -> Option<String> {
    let name = raw.trim().trim_matches(['"', '«', '»', '“', '”']).trim();
    if !name.chars().any(char::is_alphanumeric)
        || name.chars().count() > 64
        || name.split_whitespace().count() > 10
        || name.contains(['<', '>', '`', '[', ']', '{', '}'])
        || name.contains("://")
        || name.chars().any(|c| c.is_control() ||
            matches!(c, '\u{061c}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}'))
    {
        return None;
    }
    let title = name.split_whitespace().collect::<Vec<_>>().join(" ");
    safe_for_label(&title).then_some(title)
}

#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Settings {
    revision: u64,
    enabled: bool,
    #[serde(deserialize_with = "Option::deserialize")]
    provider: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    model: Option<String>,
}

pub(super) struct Ticket {
    chat: String,
    turn: String,
    text: String,
    provider: String,
    model: String,
    revision: u64,
    connection: u64,
    installation: (u64, String),
}

impl Ticket {
    fn current(&self, host: &Host, state: &State) -> bool {
        state.text_connection(&self.provider) == Ok(self.connection)
            && state.text_catalog.offered(&self.provider, &self.model) != Some(false)
            && plugins::enabled(host, ID).as_ref() == Ok(&self.installation)
            && host.subscribe().borrow().plugins.get(ID).is_some_and(|s| {
                s["enabled"] == true
                    && s["revision"] == self.revision
                    && s["provider"] == self.provider
                    && s["model"] == self.model
            })
    }
}

impl State {
    pub(super) fn plan_title(&self, host: &Host, request: &Request, turn: &str) -> Option<Ticket> {
        if request.automation.is_some()
            || request.retry_of.is_some()
            || request.from_question
            || self.turns.contains_key(&request.id)
        {
            return None;
        }
        let (revision, provider, model) = {
            let view = host.subscribe();
            let snapshot = view.borrow();
            let data = snapshot.plugins.get(ID)?;
            if data["enabled"] != true
                || !snapshot
                    .plugins
                    .get("chats")?
                    .as_array()?
                    .iter()
                    .any(|chat| {
                        chat["id"] == request.id
                            && chat["messageCount"] == 0
                            && chat["manuallyNamed"] != true
                            && chat["archived"] != true
                    })
            {
                return None;
            }
            (
                data["revision"].as_u64()?,
                data["provider"].as_str()?.to_owned(),
                data["model"].as_str()?.to_owned(),
            )
        };
        let installation = plugins::enabled(host, ID).ok()?;
        let connection = self.text_connection(&provider).ok()?;
        if self.text_catalog.offered(&provider, &model) == Some(false) {
            return None;
        }
        Some(Ticket {
            chat: request.id.clone(),
            turn: turn.to_owned(),
            text: excerpt(&request.text)?,
            provider,
            model,
            revision,
            connection,
            installation,
        })
    }
}

impl Runtime {
    pub(super) fn register_titles(self: &Arc<Self>, host: &mut Host) -> Result<()> {
        let settings: Settings = self.store.get(ID)?;
        host.publish(ID, json!(settings))
            .map_err(|_| anyhow!("Invalid title settings"))?;
        self.register_text_models(host, ID)?;

        let runtime = self.clone();
        host.register(ID, "update", move |host, payload| {
            plugins::enabled(host, ID)?;
            let mut next: Settings = parse(payload)?;
            let state = runtime.state.lock().expect("provider state");
            runtime.store.update(host, ID, |saved: &mut Settings| {
                plugins::enabled(host, ID)?;
                if saved.revision != next.revision {
                    return Err(ActionError::Busy);
                }
                if next.provider != saved.provider || next.model != saved.model {
                    if let Some(id) = &next.provider {
                        state.text_connection(id)?;
                        if let Some(model) = &next.model
                            && (!valid_model(model)
                                || state.text_catalog.offered(id, model) != Some(true))
                        {
                            return Err(ActionError::InvalidPayload);
                        }
                    } else if next.model.is_some() {
                        return Err(ActionError::InvalidPayload);
                    }
                }
                next.revision = saved.revision.checked_add(1).ok_or(ActionError::Failed)?;
                *saved = next;
                Ok(json!(saved))
            })
        })
    }

    pub(super) fn start_title(self: &Arc<Self>, ticket: Ticket) {
        // A saturated node keeps the ordinary title. Never delay a user turn,
        // queue a second generation, or retain the host lease during I/O.
        let Ok(slot) = self.text_slots.clone().try_acquire_owned() else {
            return;
        };
        let runtime = Arc::downgrade(self);
        let owner = self.limits.connection().0.clone();
        tokio::spawn(async move {
            let _slot = slot;
            let (worker, mut updates) = {
                let (Some(runtime), Some(host)) = (runtime.upgrade(), owner.upgrade()) else {
                    return;
                };
                let Some(worker) = runtime.engine.text_worker(&ticket.provider) else {
                    return;
                };
                if !ticket.current(&host, &runtime.state.lock().expect("provider state")) {
                    return;
                }
                (worker, host.subscribe())
            };
            // Dropping the worker kills the private child, including on host
            // shutdown. A ticket is still rechecked under the commit lock.
            let invalid = updates.wait_for(|snapshot| {
                let config = snapshot.plugins.get(ID);
                let installation = snapshot
                    .plugins
                    .get("plugins")
                    .and_then(|plugins| plugins.get(ID));
                !config.is_some_and(|s| s["revision"] == ticket.revision)
                    || !installation.is_some_and(|p| {
                        p["status"] == "enabled"
                            && p["revision"] == ticket.installation.0
                            && p["writer"] == ticket.installation.1
                    })
                    || !snapshot
                        .plugins
                        .get("chats")
                        .and_then(Value::as_array)
                        .is_some_and(|rows| {
                            rows.iter().any(|chat| {
                                chat["id"] == ticket.chat
                                    && chat["manuallyNamed"] != true
                                    && chat["archived"] != true
                            })
                        })
            });
            let result = tokio::select! {
                biased;
                _ = invalid => return,
                result = worker.brief(&ticket.model, INSTRUCTIONS, &ticket.text) => result,
            };
            let Some(name) = result.and_then(clean_title) else {
                return;
            };
            let (Some(runtime), Some(host)) = (runtime.upgrade(), owner.upgrade()) else {
                return;
            };
            let state = runtime.state.lock().expect("provider state");
            let _ = chats::set_generated_title(
                &runtime.store,
                &host,
                &ticket.chat,
                &ticket.turn,
                name,
                || ticket.current(&host, &state),
            );
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{concurrency_limit, storage::Store};
    use inf_codes_providers::Engine;
    use inf_codes_sync::Action;

    #[test]
    fn bounded_plain_text_only() {
        assert_eq!(
            excerpt("  [Image #1]   Notes\n[File #2]  ").unwrap(),
            "Notes"
        );
        assert!(excerpt("[File #2]\u{fffc}").is_none());
        assert_eq!(excerpt(&"ф".repeat(900)).unwrap(), "ф".repeat(400));
        assert_eq!(
            excerpt(&format!("Topic{}[Image #1]private", " ".repeat(391))).unwrap(),
            "Topic"
        );
        assert!(excerpt(&format!("{}private", " ".repeat(400))).is_none());
        assert!(excerpt(&format!("{}\nfile.txt\n```\nbody\n```", "a".repeat(500))).is_none());
        assert!(excerpt("Topic\nfile.txt\n```\nsecret\n```").is_none());
        assert_eq!(
            clean_title("  \"Планы  на май\" ".into()).unwrap(),
            "Планы на май"
        );
        for invalid in [
            "",
            "🧨",
            "Line\nnext",
            "A\u{202e}B",
            "<b>A</b>",
            "https://example.test",
            "Code `x`",
            &"x".repeat(65),
        ] {
            assert!(clean_title(invalid.into()).is_none());
        }
    }

    #[test]
    fn sensitive_messages_and_replies_cannot_be_echoed_in_a_generated_name() {
        for value in [
            "sk-synthetic",
            "ghp_synthetic",
            "xoxb-synthetic",
            "Bearer synthetic",
            "API_KEY=synthetic",
            "Authorization: Basic synthetic",
            "https://example.test/?access_token=synthetic",
        ] {
            assert!(excerpt(&format!("Review\n{value}")).is_none());
            assert!(clean_title(format!("Review {value}")).is_none());
        }
        assert!(excerpt(&format!("{}sk-synthetic", "а".repeat(398))).is_none());
        assert!(excerpt("Bearer\tsynthetic").is_none());
    }

    #[test]
    fn reopening_settings_does_not_discover_models_or_repair_a_missing_provider() {
        let store = Arc::new(Store::memory().unwrap());
        let open = || {
            let mut host = Host::default();
            let limits = concurrency_limit::install(&mut host, store.clone()).unwrap();
            crate::chats::install(&mut host, store.clone()).unwrap();
            super::super::install(&mut host, store.clone(), Engine::empty(), limits).unwrap();
            crate::Plugins::new(store.clone(), "owner")
                .register(&mut host)
                .unwrap();
            host
        };
        let selection = json!({"enabled":true, "provider":"codex","model":"small","revision":6});
        store
            .update(&open(), ID, |value: &mut Settings| {
                *value = parse(selection.clone())?;
                Ok(Value::Null)
            })
            .unwrap();
        let host = open();
        assert_eq!(host.snapshot().plugins[ID], selection);
        let mut next = selection.clone();
        next["enabled"] = Value::Bool(false);
        let change = Action {
            plugin: ID.into(),
            action: "update".into(),
            payload: next.clone(),
        };
        host.dispatch(change.clone()).unwrap();
        next["revision"] = json!(7);
        let reopened = open();
        assert_eq!(reopened.snapshot().plugins[ID], next);
        assert_eq!(reopened.dispatch(change), Err(ActionError::Busy));
    }
}
