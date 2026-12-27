use super::{Pending, TOOL};
use crate::providers::interactions::{Choice, Field, Question, Response};
use inf_codes_providers::DynamicTool;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

const INVALID: &str = "Use 1-10 distinct questions. Each needs a question, a short header and 2-4 distinct choices with labels and descriptions.";
const TOO_LARGE: &str =
    "This form is too large to display. Shorten the descriptions or omit previews.";
const FORM_LIMIT: usize = 60 * 1024;

pub(super) fn definition() -> DynamicTool {
    DynamicTool {
        name: TOOL,
        description: "Ask for a decision only the user can make when it affects your next step. Resolve routine choices from the request and available context. Offer genuine alternatives, putting your recommendation first and marking it (Recommended). Users can enter their own answer. Use previews for concrete comparisons like code or layouts.",
        input_schema: serde_json::from_str(include_str!("schema.json")).expect("question schema"),
        native_capability: "supportsNativeUserQuestion",
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    questions: Vec<Prompt>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Prompt {
    question: String,
    header: String,
    options: Vec<OptionInput>,
    #[serde(default)]
    multi_select: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OptionInput {
    label: String,
    description: String,
    #[serde(default)]
    preview: String,
}

pub(super) fn parse(id: String, input: Value, plugin: Pending) -> Result<Question, &'static str> {
    if serde_json::to_vec(&input).map_err(|_| INVALID)?.len() > FORM_LIMIT {
        return Err(TOO_LARGE);
    }
    let input: Input = serde_json::from_value(input).map_err(|_| INVALID)?;
    if !(1..=10).contains(&input.questions.len()) {
        return Err(INVALID);
    }
    let mut prompts = BTreeSet::new();
    let mut questions = Vec::new();
    for (index, prompt) in input.questions.into_iter().enumerate() {
        if prompt.options.len() < 2 {
            return Err(
                "The user did not see this question. With only one real choice, explain your approach and proceed. Do not invent a second choice.",
            );
        }
        if prompt.options.len() > 4
            || prompt.question.trim().is_empty()
            || prompt.header.trim().is_empty()
            || !prompts.insert(prompt.question.trim().to_owned())
        {
            return Err(INVALID);
        }
        let mut labels = BTreeSet::new();
        let mut options = Vec::new();
        for (number, option) in prompt.options.into_iter().enumerate() {
            if option.label.trim().is_empty()
                || option.description.trim().is_empty()
                || !labels.insert(option.label.trim().to_owned())
                || option.preview.encode_utf16().count() > 4096
            {
                return Err(INVALID);
            }
            let preview = option.preview.trim();
            options.push(Choice {
                label: option.label,
                description: Some(option.description),
                value: format!("q{index}o{number}"),
                preview: (!prompt.multi_select && !preview.is_empty()).then(|| preview.to_owned()),
            });
        }
        questions.push(Field {
            id: format!("q{index}"),
            prompt: prompt.question,
            short_label: Some(prompt.header),
            allow_free_text: true,
            multi_select: prompt.multi_select,
            required: true,
            options,
        });
    }
    let form = Question {
        id,
        questions,
        plugin: Some(plugin),
    };
    if serde_json::to_vec(&form).map_err(|_| INVALID)?.len() > FORM_LIMIT {
        return Err(TOO_LARGE);
    }
    Ok(form)
}

/// The model sees the original prompts and labels, never local UI identifiers.
/// The caller checks all answers against this exact form before translating them.
pub(super) fn result(form: &Question, answers: &BTreeMap<String, Response>) -> Value {
    let mut output = json!({"answers":{}});
    let mut questions = Vec::new();
    for field in &form.questions {
        let answer = &answers[&field.id];
        let selected = answer
            .selected
            .iter()
            .filter_map(|id| field.options.iter().find(|option| option.value == *id))
            .collect::<Vec<_>>();
        let mut text = selected
            .iter()
            .map(|option| option.label.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        if let Some(note) = answer.free_text.as_deref().map(str::trim) {
            if !selected.is_empty() {
                text.push_str("; ");
                output["annotations"][&field.prompt]["notes"] = json!(note);
            } else if form.questions.len() == 1 {
                output["response"] = json!(note);
            }
            text.push_str(note);
        }
        if let Some(preview) = selected.first().and_then(|option| option.preview.as_ref()) {
            output["annotations"][&field.prompt]["preview"] = json!(preview);
        }
        output["answers"][&field.prompt] = json!(text);
        let options = field
            .options
            .iter()
            .map(|option| {
                let mut item = json!({"label":option.label,"description":option.description});
                if let Some(preview) = &option.preview {
                    item["preview"] = json!(preview);
                }
                item
            })
            .collect::<Vec<_>>();
        questions.push(json!({
            "question":field.prompt, "header":field.short_label,
            "options":options, "multiSelect":field.multi_select
        }));
    }
    output["questions"] = Value::Array(questions);
    output
}
