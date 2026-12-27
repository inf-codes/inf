use super::{Runtime, TurnStatus, valid};
use inf_codes_sync::{ActionError, Host, Outcome};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

pub(super) fn options_allowed(options: &Value) -> bool {
    options.as_object().is_some_and(|options| {
        options.iter().all(|(name, value)| {
            matches!(
                name.as_str(),
                "reasoning"
                    | "reasoning_effort"
                    | "thought_level"
                    | "effort"
                    | "verbosity"
                    | "speed"
                    | "service_tier"
                    | "fast"
                    | "thinking"
                    | "thinking_level"
                    | "reasoning_summary"
            ) && (value.is_boolean() || value.as_str().is_some_and(|s| valid(s, 64)))
        })
    })
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Question {
    pub id: String,
    questions: Vec<Field>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Field {
    id: String,
    prompt: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    short_label: Option<String>,
    #[serde(default)]
    allow_free_text: bool,
    #[serde(default)]
    multi_select: bool,
    #[serde(default = "required")]
    required: bool,
    #[serde(default)]
    options: Vec<Choice>,
}

fn required() -> bool {
    true
}

#[derive(Clone, Serialize, Deserialize)]
struct Choice {
    label: String,
    value: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Answer {
    id: String,
    turn_id: String,
    question_id: String,
    answers: BTreeMap<String, Response>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Response {
    selected: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    free_text: Option<String>,
}

impl Question {
    pub(super) fn parse(id: String, data: Value) -> Option<Self> {
        if id.is_empty() || id.len() > 256 || serde_json::to_vec(&data).ok()?.len() > 32 * 1024 {
            return None;
        }
        let questions: Vec<Field> = serde_json::from_value(data).ok()?;
        let mut ids = BTreeSet::new();
        if !(1..=10).contains(&questions.len())
            || questions.iter().any(|q| {
                let mut values = BTreeSet::new();
                q.id.is_empty()
                    || !ids.insert(&q.id)
                    || q.prompt.trim().is_empty()
                    || (!q.allow_free_text && q.options.is_empty())
                    || q.options.len() > 4
                    || q.options.iter().any(|value| {
                        value.label.trim().is_empty()
                            || value.value.is_empty()
                            || !values.insert(&value.value)
                    })
            })
        {
            return None;
        }
        Some(Self { id, questions })
    }

    fn accepts(&self, answers: &BTreeMap<String, Response>) -> bool {
        answers
            .keys()
            .all(|key| self.questions.iter().any(|q| &q.id == key))
            && self.questions.iter().all(|q| {
                let Some(answer) = answers.get(&q.id) else {
                    return !q.required;
                };
                let count = answer.selected.len() + usize::from(answer.free_text.is_some());
                let mut seen = BTreeSet::new();
                (!q.required || count > 0)
                    && (q.multi_select || count <= 1)
                    && answer.free_text.as_ref().is_none_or(|text| {
                        q.allow_free_text && !text.trim().is_empty() && text.len() <= 4096
                    })
                    && answer.selected.iter().all(|selected| {
                        seen.insert(selected)
                            && q.options.iter().any(|option| &option.value == selected)
                    })
            })
    }
}

impl Runtime {
    pub(super) fn answer(&self, host: &Host, req: Answer) -> Outcome {
        let mut state = self.state.lock().expect("provider state");
        let control = state.control(&req.id, &req.turn_id)?;
        let question = state.turns[&req.id]
            .question
            .as_ref()
            .filter(|question| question.id == req.question_id)
            .ok_or(ActionError::Unavailable)?;
        if !question.accepts(&req.answers) {
            return Err(ActionError::InvalidPayload);
        }
        if !control.answer(&req.question_id, json!(req.answers)) {
            return Err(ActionError::Unavailable);
        }
        let turn = state.turns.get_mut(&req.id).expect("live turn");
        turn.history
            .record(json!({"type":"answered","id":req.question_id}));
        turn.question = None;
        turn.status = TurnStatus::Running;
        state.publish(host)?;
        Ok(json!(true))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn question_answers_must_match_required_fields_selection_count_and_available_values() {
        let fields = json!([
            {"id":"one","prompt":"Pick one","options":[{"label":"A","value":"a"},{"label":"B","value":"b"}]},
            {"id":"extra","prompt":"Details","allowFreeText":true,"required":false},
            {"id":"many","prompt":"Pick many","multiSelect":true,"options":[{"label":"X","value":"x"},{"label":"Y","value":"y"}]}
        ]);
        let question = Question::parse("q1".into(), fields.clone()).unwrap();
        let accepts = |value| question.accepts(&serde_json::from_value(value).unwrap());
        let valid = json!({"one":{"selected":["a"]},"many":{"selected":["x","y"]}});
        assert!(accepts(valid.clone()));
        for invalid in [
            json!({"selected":[]}),
            json!({"selected":["a","b"]}),
            json!({"selected":["other"]}),
            json!({"selected":[],"freeText":"not allowed"}),
        ] {
            let mut answer = valid.clone();
            answer["one"] = invalid;
            assert!(!accepts(answer));
        }
        let mut answer = valid.clone();
        answer["many"]["selected"] = json!(["x", "x"]);
        assert!(!accepts(answer));
        let mut answer = valid;
        answer["extra"] = json!({"selected":[],"freeText":"ok"});
        assert!(accepts(answer.clone()));
        answer["unexpected"] = json!({"selected":[]});
        assert!(!accepts(answer));
        assert!(!accepts(json!({})));
        assert!(Question::parse("q2".into(), json!([fields[0], fields[0]])).is_none());
        assert!(
            Question::parse("q3".into(), json!([{"id":"invalid","prompt":"No options"}])).is_none()
        );
    }
}
