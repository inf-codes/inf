//! A tool or a complete fallback reply can only prepare a draft. The
//! provider journal binds the card to an original, successful assistant turn.
use super::{ID, Installation, MAX_PLAN, Plan, failed, now, parse};
use crate::{chats, plugins};
use inf_codes_providers::DynamicTool;
use inf_codes_sync::{ActionError, Host, Outcome};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};

pub(crate) const TOOL: &str = "propose_automation";
const OPEN: &str = "```automations\n";
const CLOSE: &str = "\n```";

pub(crate) fn definition() -> DynamicTool {
    DynamicTool {
        name: TOOL,
        description: "Use this Inf tool for messages or reminders to send later, one-time tasks and recurring workflows. Draft one card with ordered steps for the user to confirm. This never saves a task. Supply an IANA timezone or local for the reviewing device.",
        input_schema: serde_json::from_str(include_str!("schema.json"))
            .expect("automation tool schema"),
        native_capability: "supportsNativeInfAutomations",
    }
}

fn draft(value: Value) -> Result<Plan, &'static str> {
    let plan: Plan = parse(value).map_err(|_| "Check the automation fields.")?;
    plan.validate()
        .map_err(|_| "Use a short title and 1 to 8 nonempty instructions.")?;
    // The local zone is supplied by the reviewing device before confirmation.
    let (zone, at) = if plan.timezone == "local" {
        ("UTC", 0)
    } else {
        (plan.timezone.as_str(), now())
    };
    plan.schedule
        .next(zone, at)
        .map_err(|_| "Check the date, timezone and five-field cron expression.")?;
    Ok(plan)
}

#[derive(Clone, Default)]
pub(crate) struct Offer {
    installation: Option<Installation>,
    pending: Option<Plan>,
    allow_text: bool,
}

impl Offer {
    pub(crate) fn instructions(&mut self, host: &Host, prompt: &str) -> Option<&'static str> {
        self.installation = plugins::enabled(host, ID).ok();
        // Quoted cards are ordinary user content. Even an exact assistant
        // echo must not make a pasted block eligible for confirmation.
        self.allow_text = !prompt.contains("```automations");
        self.installation
            .as_ref()
            .map(|_| include_str!("instructions.md").trim())
    }

    pub(crate) fn propose(&mut self, host: &Host, args: Value) -> Result<Value, &'static str> {
        if self.installation.is_none() || self.installation != plugins::enabled(host, ID).ok() {
            return Err("Automations are unavailable for this turn.");
        }
        if self.pending.is_some() {
            return Err("There is already a draft for this turn.");
        }
        self.pending = Some(draft(args)?);
        Ok(
            json!({"scheduled":false,"status":"awaiting_user_confirmation","card":"Inf will show the draft. Ask the user to confirm in Inf. Do not claim a save, call any scheduler or repeat the block."}),
        )
    }

    pub(crate) fn finish(&mut self, host: &Host, answer: &mut String) -> Option<Installation> {
        let installation = self.installation.take()?;
        if installation != plugins::enabled(host, ID).ok()? {
            return None;
        }
        // A provider display hint may refer to a real external task. Keep the
        // answer intact, even if a draft was also returned during this turn.
        if answer.trim_end().lines().next_back().is_some_and(|line| {
            (line.starts_with("genui ")
                || line.starts_with("genui\t")
                || line.starts_with("\u{e200}genui\u{e202}"))
                && line.contains("\"display_automation\"")
        }) {
            return None;
        }
        let block = answer
            .trim()
            .strip_prefix(OPEN)
            .and_then(|s| s.strip_suffix(CLOSE));
        let plan = if let Some(plan) = self.pending.take() {
            plan
        } else {
            // Do not turn quotes, snippets, incomplete text or chat history into cards.
            let body = block.filter(|s| self.allow_text && s.len() <= MAX_PLAN)?;
            draft(serde_json::from_str(body).ok()?).ok()?
        };
        let prefix = if block.is_some() || answer.trim().is_empty() {
            String::new()
        } else {
            format!("{}\n\n", answer.trim_end())
        };
        let reply = format!("{prefix}{OPEN}{}{CLOSE}", json!(plan));
        if chats::encoded_len(&reply) > chats::ASSISTANT_LIMIT {
            return None;
        }
        *answer = reply;
        Some(installation)
    }
}

pub(super) fn proposal(
    db: &Connection,
    source: &str,
    turn: &str,
    installation: &Installation,
) -> Outcome {
    // Forked transcripts can include the same turn ID. Require the exact
    // originating journal and never resolve via the ancestry fallback.
    let (text, confirmed) = db.query_row(
        "SELECT m.text, EXISTS(SELECT 1 FROM automation_receipts WHERE request_id=('proposal:' || t.turn_id))
         FROM provider_turns t JOIN chat_messages m ON m.chat_id=t.chat_id AND m.turn_id=t.turn_id
         WHERE t.chat_id=?1 AND t.turn_id=?2 AND t.active=0 AND m.role='assistant'
         AND json_extract(t.state,'$.status')='completed' AND json_extract(t.state,'$.forkOf') IS NULL
         AND json_extract(t.state,'$.automationProposal')=?3",
        params![source,turn,json!(installation).to_string()],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?)),
    ).optional().map_err(failed)?.ok_or(ActionError::Unavailable)?;
    let (_, body) = text
        .strip_suffix(CLOSE)
        .and_then(|s| s.rsplit_once(OPEN))
        .ok_or(ActionError::Unavailable)?;
    let agent = super::source(db, source, turn)?;
    Ok(json!({"body":body,"confirmed":confirmed,"agent":agent}))
}
