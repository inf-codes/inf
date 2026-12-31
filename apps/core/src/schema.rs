//! Closed JSON object inputs shared by UI, CLI and plugin-to-plugin calls.
use crate::{Error, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Input {
    #[serde(rename = "type")]
    kind: String,
    additional_properties: bool,
    properties: BTreeMap<String, Field>,
    #[serde(default)]
    required: Vec<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Field {
    #[serde(rename = "type")]
    kind: Kind,
    #[serde(skip_serializing_if = "Option::is_none")]
    items: Option<Items>,
    #[serde(rename = "enum", default, skip_serializing_if = "Vec::is_empty")]
    choices: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    max_length: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    minimum: Option<i64>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Items {
    #[serde(rename = "type")]
    kind: Kind,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    String,
    Integer,
    Boolean,
    Number,
    Object,
    Array,
}

impl Input {
    pub fn valid(&self) -> bool {
        self.kind == "object"
            && !self.additional_properties
            && self
                .required
                .iter()
                .all(|n| self.properties.contains_key(n))
            && self.properties.iter().all(|(name, field)| {
                name.starts_with(|c: char| c.is_ascii_lowercase())
                    && name.chars().all(|c| c.is_ascii_alphanumeric())
                    && (field.choices.is_empty() || matches!(field.kind, Kind::String))
                    && (field.max_length.is_none() || matches!(field.kind, Kind::String))
                    && (field.minimum.is_none() || matches!(field.kind, Kind::Integer))
                    && field.items.as_ref().is_none_or(|items| {
                        matches!(field.kind, Kind::Array) && matches!(items.kind, Kind::String)
                    })
            })
    }

    pub fn check(&self, value: &Value) -> Result<()> {
        let args = value
            .as_object()
            .ok_or_else(|| Error::invalid("Expected input object"))?;
        for key in &self.required {
            if !args.contains_key(key) {
                return Err(Error::invalid(format!("Missing field {key}")));
            }
        }
        for (key, value) in args {
            let field = self
                .properties
                .get(key)
                .ok_or_else(|| Error::invalid(format!("Unknown field {key}")))?;
            let valid = match field.kind {
                Kind::String => value.as_str().is_some_and(|s| {
                    (field.choices.is_empty() || field.choices.iter().any(|v| v == s))
                        && field.max_length.is_none_or(|max| s.chars().count() <= max)
                }),
                Kind::Integer => value.as_i64().is_some_and(|n| {
                    n.unsigned_abs() <= 9_007_199_254_740_991
                        && field.minimum.is_none_or(|min| n >= min)
                }),
                Kind::Boolean => value.is_boolean(),
                Kind::Number => value.is_number(),
                Kind::Object => value.is_object(),
                Kind::Array => value.as_array().is_some_and(|values| {
                    field.items.is_none() || values.iter().all(Value::is_string)
                }),
            };
            if !valid {
                return Err(Error::invalid(format!("Invalid field {key}")));
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn optional_string_items_apply_only_to_array_fields() {
        let schema = |field: Value| {
            serde_json::from_value::<Input>(json!({
                "type":"object","additionalProperties":false,"properties":{"steps":field}
            }))
            .unwrap()
        };
        let field = json!({"type":"array","items":{"type":"string"}});
        let input = schema(field.clone());
        assert!(input.valid());
        assert_eq!(json!(input)["properties"]["steps"], field);
        assert!(input.check(&json!({"steps":["one","two"]})).is_ok());
        assert!(input.check(&json!({"steps":["one",2]})).is_err());
        assert!(!schema(json!({"type":"string","items":{"type":"string"}})).valid());
        assert!(!schema(json!({"type":"array","items":{"type":"object"}})).valid());
        assert!(
            schema(json!({"type":"array"}))
                .check(&json!({"steps":[1,2]}))
                .is_ok()
        );
    }
}
