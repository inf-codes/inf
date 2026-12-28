//! Trusted provider extension. A tool request never supplies a destination,
//! an RPC name, a permission decision or an executable.
#[path = "contract.rs"]
mod contract;
#[cfg(test)]
#[path = "tests.rs"]
mod tests;

use super::{
    Request, Runtime, State, TurnStatus,
    interactions::{Answer, Question},
    parse, random_id,
};
use crate::plugins;
use anyhow::{Result, anyhow};
use inf_codes_providers::{DynamicTool, Kind};
use inf_codes_sync::{ActionError, Host, Outcome};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    sync::{Arc, MutexGuard},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::time::{Instant, timeout_at};

const ID: &str = "ask-user-question";
const TOOL: &str = "AskUserQuestion";
const DISABLED: &str = "The question tool was disabled. The user has not responded.";
const TIMEOUT: &str =
    "The question expired without an answer. Use your best judgment or ask again later.";
const DISMISSED: &str = "The user dismissed the question without answering. Use your best judgment or ask in your reply.";
const TIMEOUTS: [u32; 7] = [30, 60, 240, 480, 1440, 4320, 10080];

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Settings {
    timeout_minutes: u32,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            timeout_minutes: TIMEOUTS[0],
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Pending {
    id: &'static str,
    expires_at: u64,
    #[serde(skip)]
    deadline: Instant,
    #[serde(skip)]
    installation: (u64, String),
}

impl Pending {
    fn check(&self, host: &Host) -> Result<(), ActionError> {
        if Instant::now() >= self.deadline || plugins::enabled(host, ID)? != self.installation {
            return Err(ActionError::Unavailable);
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Dismiss {
    id: String,
    turn_id: String,
    question_id: String,
}

pub(super) fn tools(host: &Host, kind: Kind) -> Vec<DynamicTool> {
    if kind == Kind::Claude || plugins::enabled(host, ID).is_err() {
        return vec![];
    }
    vec![contract::definition()]
}

impl Runtime {
    pub(super) fn register_user_questions(self: &Arc<Self>, host: &mut Host) -> Result<()> {
        let settings: Settings = self.store.get(ID)?;
        host.publish(ID, json!(settings))
            .map_err(|_| anyhow!("Invalid question settings"))?;
        let store = self.store.clone();
        host.register(ID, "configure", move |host, payload| {
            plugins::enabled(host, ID)?;
            let next: Settings = parse(payload)?;
            if !TIMEOUTS.contains(&next.timeout_minutes) {
                return Err(ActionError::InvalidPayload);
            }
            store.update(host, ID, |settings: &mut Settings| {
                plugins::enabled(host, ID)?;
                *settings = next;
                Ok(json!(settings))
            })
        })?;
        let runtime = self.clone();
        host.register(ID, "dismiss", move |host, payload| {
            plugins::enabled(host, ID)?;
            let req: Dismiss = parse(payload)?;
            let mut state = runtime.state.lock().expect("provider state");
            let pending = state
                .turns
                .get(&req.id)
                .filter(|turn| turn.id == req.turn_id)
                .and_then(|turn| turn.question.as_ref())
                .filter(|question| question.id == req.question_id)
                .and_then(|question| question.plugin.as_ref())
                .ok_or(ActionError::Unavailable)?;
            pending.check(host)?;
            state.close_question(host, &req.id, &req.question_id, DISMISSED)
        })
    }

    fn form(
        &self,
        host: &Host,
        name: &str,
        id: &str,
        args: Value,
    ) -> Result<Question, &'static str> {
        if name != TOOL {
            return Err("Unknown tool.");
        }
        let installation = plugins::enabled(host, ID).map_err(|_| DISABLED)?;
        let settings: Settings = self
            .store
            .get(ID)
            .map_err(|_| "Question settings unavailable.")?;
        let duration = Duration::from_secs(u64::from(settings.timeout_minutes) * 60);
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default();
        let pending = Pending {
            id: ID,
            expires_at: (now + duration).as_millis() as u64,
            deadline: Instant::now() + duration,
            installation,
        };
        contract::parse(id.into(), args, pending)
    }

    pub(super) fn ask_user(
        self: &Arc<Self>,
        state: &mut State,
        host: &Host,
        chat: &str,
        id: String,
        name: &str,
        args: Value,
    ) {
        let question = match self.form(host, name, &id, args) {
            Ok(form) => form,
            Err(message) => {
                state.running[chat].tool_result(&id, Err(message));
                return;
            }
        };
        let pending = question.plugin.clone().expect("question tool");
        let turn = state.turns.get_mut(chat).expect("live turn");
        turn.question = Some(question);
        turn.status = TurnStatus::Waiting;
        if state.publish(host).is_err() {
            let _ = state.close_question(
                host,
                chat,
                &id,
                "The question could not be displayed. Ask in your reply.",
            );
            return;
        }
        let runtime = self.clone();
        let host = host.clone();
        let chat = chat.to_string();
        tokio::spawn(async move {
            // Catch both local toggles and changes replicated from another device.
            // A re-enable cannot resurrect a request from an older installation.
            let mut view = host.subscribe();
            let changed = view.wait_for(|snapshot| {
                let entry = &snapshot.plugins["plugins"][ID];
                snapshot.plugins["providers"]["turns"][&chat]["question"]["id"] != id
                    || entry["status"] != "enabled"
                    || entry["revision"] != pending.installation.0
                    || entry["writer"] != pending.installation.1
            });
            let reason = if timeout_at(pending.deadline, changed).await.is_err() {
                TIMEOUT
            } else {
                DISABLED
            };
            let mut state = runtime.state.lock().expect("provider state");
            let _ = state.close_question(&host, &chat, &id, reason);
        });
    }

    pub(super) fn answer_user_question(
        self: &Arc<Self>,
        host: &Host,
        mut state: MutexGuard<'_, State>,
        req: Answer,
    ) -> Outcome {
        let turn = &state.turns[&req.id];
        let form = turn.question.as_ref().expect("checked question");
        form.plugin.as_ref().expect("question tool").check(host)?;
        if json!(req.answers).to_string().len() > 32 * 1024 {
            return Err(ActionError::InvalidPayload);
        }
        let result = contract::result(form, &req.answers);

        if turn.status == TurnStatus::Completed {
            // The provider already ended this turn. Only an explicit answer may
            // continue the same session, with a fresh request and default rights.
            // Do not attribute model-authored prompts or previews to the user.
            let summary = form
                .questions
                .iter()
                .enumerate()
                .map(|(index, field)| {
                    let answer = result["answers"][&field.prompt]
                        .as_str()
                        .expect("translated answer");
                    if form.questions.len() == 1 {
                        answer.to_owned()
                    } else {
                        format!("{}. {answer}", index + 1)
                    }
                })
                .collect::<Vec<_>>()
                .join("\n");
            let request = Request {
                id: req.id,
                text: summary,
                from_question: true,
                request_id: random_id()?,
                provider: turn.provider.clone(),
                model: turn.model.clone(),
                effort: turn.effort.clone(),
                service_tier: turn.service_tier.clone(),
                prompt_mode: turn.prompt_mode.clone(),
                session_options: turn.session_options.clone(),
                attachments: vec![],
                skills: vec![],
                automation: None,
                control: None,
                permission_mode: None,
                retry_of: None,
            };
            self.start_locked(host, request, state)?;
            return Ok(json!(true));
        }
        if !state
            .control(&req.id, &req.turn_id)?
            .tool_result(&req.question_id, Ok(result))
        {
            return Err(ActionError::Unavailable);
        }
        let turn = state.turns.get_mut(&req.id).expect("live turn");
        turn.question = None;
        turn.status = TurnStatus::Running;
        turn.history
            .record(json!({"type":"answered","id":req.question_id}));
        state.publish(host)?;
        Ok(json!(true))
    }
}

impl State {
    pub(super) fn close_question(
        &mut self,
        host: &Host,
        chat: &str,
        id: &str,
        reason: &str,
    ) -> Outcome {
        let turn = self
            .turns
            .get_mut(chat)
            .filter(|turn| {
                turn.question
                    .as_ref()
                    .is_some_and(|q| q.plugin.is_some() && q.id == id)
            })
            .ok_or(ActionError::Unavailable)?;
        if let Some(control) = self.running.get(chat) {
            control.tool_result(id, Err(reason));
            turn.status = TurnStatus::Running;
        }
        turn.question = None;
        self.publish(host)?;
        Ok(json!(true))
    }
}
