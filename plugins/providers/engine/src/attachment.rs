use crate::Turn;
use anyhow::{Result, ensure};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::{Value, json};

#[cfg(test)]
mod tests;

pub const MAX_ATTACHMENTS: usize = 16;
pub const MAX_ATTACHMENT_BYTES: usize = 1_800_000;

/// The UI supplies only a display name, a MIME type and inline bytes.
#[derive(Clone)]
pub struct Attachment {
    pub name: String,
    pub mime_type: String,
    pub data: Vec<u8>,
}

/// Validate before persisting uploads and again before starting the CLI.
/// These checks identify file signatures; no image decoder runs on the host.
pub fn validate_attachments(attachments: &[Attachment]) -> Result<()> {
    ensure!(attachments.len() <= MAX_ATTACHMENTS, "too many attachments");
    let mut budget = MAX_ATTACHMENT_BYTES;
    for file in attachments {
        let name = &file.name;
        ensure!(
            name.len() <= 255
                && !matches!(name.trim(), "" | "." | "..")
                && !name.contains(['/', '\\', ':'])
                && !name.chars().any(char::is_control),
            "invalid attachment name"
        );
        let bytes = file.data.as_slice();
        ensure!(bytes.len() <= budget, "attachment limit exceeded");
        budget -= bytes.len();
        let valid = match file.mime_type.as_str() {
            "text/plain" => !bytes.contains(&0) && std::str::from_utf8(bytes).is_ok(),
            mime => raster_mime(bytes) == Some(mime),
        };
        ensure!(valid, "invalid attachment content");
    }
    Ok(())
}

pub fn raster_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
        && bytes.len() >= 45
        && bytes[16..20] != [0; 4]
        && bytes[20..24] != [0; 4]
        && bytes.ends_with(b"IEND\xaeB\x60\x82")
    {
        Some("image/png")
    } else if bytes.len() > 16 && bytes.starts_with(b"\xff\xd8\xff") && bytes.ends_with(b"\xff\xd9")
    {
        Some("image/jpeg")
    } else if bytes.len() >= 20
        && bytes.starts_with(b"RIFF")
        && bytes[4..8] == ((bytes.len() - 8) as u32).to_le_bytes()
        && &bytes[8..15] == b"WEBPVP8"
        && matches!(bytes[15], b' ' | b'L' | b'X')
    {
        Some("image/webp")
    } else {
        None
    }
}

#[derive(Clone, Copy)]
pub(crate) enum Format {
    Bridge,
    BridgeAcp,
    Codex,
    Claude,
    Acp,
}

impl Format {
    pub(crate) fn text(self, value: &str) -> Value {
        match self {
            Self::Bridge | Self::BridgeAcp => json!({"type":"text","text":value,"mentions":[]}),
            Self::Codex => json!({"type":"text","text":value,"text_elements":[]}),
            _ => json!({"type":"text","text":value}),
        }
    }

    fn image(self, file: &Attachment) -> Value {
        let encoded = STANDARD.encode(&file.data);
        let mime = &file.mime_type;
        match self {
            Self::Bridge | Self::BridgeAcp | Self::Codex => {
                json!({"type":"image","url":format!("data:{mime};base64,{encoded}")})
            }
            Self::Claude => {
                json!({"type":"image","source":{"type":"base64","media_type":mime,"data":encoded}})
            }
            Self::Acp => json!({"type":"image","mimeType":mime,"data":encoded}),
        }
    }
}

impl Turn {
    pub(crate) fn input(&self, format: Format) -> Result<Value> {
        let command = self
            .skills
            .first()
            .filter(|_| matches!(format, Format::Claude))
            .map(|skill| skill.command(&self.prompt))
            .transpose()?;
        let prompt = command.as_deref().unwrap_or(&self.prompt);
        if matches!(format, Format::Claude) && self.attachments.is_empty() && self.context.is_none()
        {
            return Ok(json!(prompt));
        }
        let mut parts = Vec::with_capacity(self.attachments.len() + 1);
        if command.is_some() {
            parts.push(format.text(prompt));
        }
        if matches!(format, Format::Acp | Format::BridgeAcp | Format::Claude)
            && let Some(context) = &self.context
        {
            parts.push(format.text(&format!(
                "[inf.codes context]\n{}\n[End of context]\n",
                context.instructions
            )));
        }
        if command.is_none() && !prompt.trim().is_empty() {
            let mut part = format.text(prompt);
            if matches!(format, Format::Bridge) && !self.skills.is_empty() {
                part["mentions"] = Value::Array(
                    self.skills
                        .iter()
                        .map(crate::SkillMention::bridge)
                        .collect(),
                );
            }
            parts.push(part);
        }
        for file in &self.attachments {
            parts.push(if file.mime_type == "text/plain" {
                let contents = std::str::from_utf8(&file.data)?;
                format.text(&format!("[Attached text file: {}]\n{contents}", file.name))
            } else {
                format.image(file)
            });
        }
        Ok(Value::Array(parts))
    }
}
