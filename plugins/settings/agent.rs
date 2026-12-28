use super::{ID, OPTIONAL_ROLES, ROLES};
use inf_codes_providers::DynamicTool;
use inf_codes_sync::{Action, ActionError, Host};
use serde_json::{Value, json};

pub(crate) const TOOL: &str = "create_theme";

pub(crate) fn instructions(host: &Host) -> Option<String> {
    crate::plugins::enabled(host, ID).ok()?;
    Some(include_str!("instructions.md").trim().to_owned())
}

pub(crate) fn definition() -> DynamicTool {
    let properties = ROLES
        .into_iter()
        .chain(OPTIONAL_ROLES)
        .map(|role| (role, json!({"type":"string","pattern":"^#[0-9a-fA-F]{6}$"})));
    DynamicTool {
        name: TOOL,
        description: "Only when the user asks for an inf.codes app theme, design and save a new named palette in Settings > Appearance for this device group. Supply opaque #RRGGBB colors. Use primary for buttons, secondary for muted text and selection for highlighted surfaces. Optional control and separator default to border. Optional focus defaults to primary. Text and focus contrast adjust automatically. Never include private data. This does not select or overwrite a theme.",
        input_schema: json!({
            "type":"object", "additionalProperties":false,
            "properties":{
                "name":{"type":"string","minLength":1,"maxLength":48,"description":"Unique name using letters, numbers, spaces, dots, underscores, parentheses or hyphens."},
                "colors":{"type":"object","additionalProperties":false,
                    "required": ROLES,"properties": Value::from_iter(properties)}
            },
            "required":["name","colors"]
        }),
        native_capability: "supportsNativeInfTheme",
    }
}

pub(crate) fn create(host: &Host, arguments: Value) -> Result<Value, &'static str> {
    let local = host.subscribe();
    let scope = local.borrow().plugins[ID]["scope"].clone();
    // Never pass through a target, verb or identity supplied by the model.
    let saved = host
        .dispatch(Action {
            plugin: ID.into(),
            action: "theme".into(),
            payload: json!({"scope":scope, "operation":"create", "theme":arguments}),
        })
        .map_err(|error| match error {
            ActionError::Busy => "That name is taken. Choose a different theme name.",
            ActionError::InvalidPayload => {
                "Check the name and the eleven required #RRGGBB colors. Only control, separator and focus are optional colors."
            }
            _ => "Could not save this theme on the current computer.",
        })?;
    Ok(
        json!({"name":saved["entry"]["theme"]["name"], "location":"Settings > Appearance", "applied":false}),
    )
}
