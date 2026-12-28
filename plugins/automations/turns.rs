//! Narrow entry point into the same provider admission, queue and journal
//! as interactive sends. A schedule cannot choose its own provider grant.
use super::{Request, Runtime, Target, TurnStatus};
use crate::automations::{Agent, Ticket};
use inf_codes_sync::{ActionError, Host, Outcome};
use std::sync::Arc;

impl Runtime {
    pub(crate) fn scheduled(
        self: &Arc<Self>,
        host: &Host,
        ticket: Ticket,
        agent: &Agent,
        chat: &str,
        request_id: &str,
        text: &str,
    ) -> Outcome {
        let state = self.state.lock().expect("provider state");
        if let Some(previous) = &ticket.previous
            && !state
                .turns
                .get(chat)
                .is_some_and(|turn| turn.id == *previous && turn.status == TurnStatus::Completed)
        {
            return Err(ActionError::Busy);
        }
        let request = Request {
            id: chat.into(),
            text: text.into(),
            request_id: request_id.into(),
            provider: agent.provider.clone(),
            model: agent.model.clone(),
            effort: agent.effort.clone(),
            service_tier: agent.service_tier.clone(),
            prompt_mode: agent.prompt_mode.clone(),
            session_options: agent.session_options.clone(),
            permission_mode: None,
            attachments: vec![],
            skills: vec![],
            retry_of: None,
            from_question: false,
            automation: Some(ticket),
            control: None,
        };
        self.start_locked(host, request, state)
    }

    pub(crate) fn cancel_scheduled(&self, host: &Host, chat: &str, turn: &str) {
        let _ = self.cancel(
            host,
            Target {
                id: chat.into(),
                turn_id: turn.into(),
            },
        );
    }
}
