//! Generated pixels have a separate, bounded path to storage. Raw item IDs,
//! file references and the provider's error text never enter the timeline.
use super::redact;
use crate::{Event, attachment::raster_mime, process::text};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::Serialize;
use serde_json::Value;
use std::fmt;

#[cfg(test)]
mod tests;

pub const MAX_IMAGES: usize = 8;
pub const MAX_IMAGE_BYTES: usize = 8 * 1024 * 1024;
const MAX_TURN_BYTES: usize = 16 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ImageStatus {
    Queued,
    Generating,
    Refining,
    Completed,
    Failed,
    Cancelled,
    Unavailable,
}

#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneratedImage {
    pub id: String,
    pub status: ImageStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    prompt: Option<String>,
    #[serde(flatten)]
    raster: Option<Raster>,
}

#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Raster {
    mime_type: &'static str,
    width: usize,
    height: usize,
    size: usize,
    #[serde(skip)]
    data: Vec<u8>,
}

impl fmt::Debug for GeneratedImage {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("GeneratedImage")
            .field("id", &self.id)
            .field("status", &self.status)
            .finish_non_exhaustive()
    }
}

impl GeneratedImage {
    pub fn bytes(&self) -> Option<&[u8]> {
        self.raster.as_ref().map(|r| r.data.as_slice())
    }
}

fn decode(input: &str, budget: usize) -> Option<Raster> {
    let (header, encoded) = match input.split_once(',') {
        Some((head, body)) => (Some(head), body),
        None => (None, input),
    };
    if encoded.len() > budget.div_ceil(3) * 4 {
        return None;
    }
    let data = STANDARD.decode(encoded).ok()?;
    let mime_type = raster_mime(&data)?;
    if data.len() > budget || header.is_some_and(|h| h != format!("data:{mime_type};base64")) {
        return None;
    }
    let imagesize::ImageSize { width, height } = imagesize::blob_size(&data).ok()?;
    if !(1..=4096).contains(&width) || !(1..=4096).contains(&height) {
        return None;
    }
    Some(Raster {
        mime_type,
        width,
        height,
        size: data.len(),
        data,
    })
}

#[derive(Default)]
pub(crate) struct Images {
    calls: Vec<Call>,
    bytes: usize,
}

struct Call {
    key: String,
    last: Option<ImageStatus>,
    prompt: Option<String>,
}

impl Images {
    pub(crate) fn update(
        &mut self,
        key: &str,
        item: &Value,
        status: Option<&str>,
        close: bool,
    ) -> Option<Event> {
        if key.is_empty() || key.len() > 512 || key.chars().any(char::is_control) {
            return None;
        }
        let index = self
            .calls
            .iter()
            .position(|c| c.key == key)
            .unwrap_or(self.calls.len());
        if index == MAX_IMAGES {
            return None;
        }
        if index == self.calls.len() {
            self.calls.push(Call {
                key: key.into(),
                last: None,
                prompt: None,
            });
        }
        let call = &mut self.calls[index];
        use ImageStatus::*;
        if matches!(
            call.last,
            Some(Completed | Failed | Cancelled | Unavailable)
        ) {
            return None;
        }
        let prompt = text(item, "revisedPrompt")
            .or_else(|| text(item, "prompt"))
            .and_then(|s| s.trim().lines().next())
            .map(|line| redact(line, 256))
            .filter(|s| {
                !s.is_empty() && s != "[redacted]" && !s.starts_with(['/', '\\', '{', '['])
            });
        let updated = prompt.is_some() && prompt != call.prompt;
        if updated {
            call.prompt = prompt;
        }
        let mut raster = None;
        let status = match status.or_else(|| text(item, "status")) {
            Some("declined" | "interrupted" | "cancelled" | "canceled") => Cancelled,
            Some("failed" | "error") => Failed,
            _ if !item["failure"].is_null() || !item["error"].is_null() => Failed,
            Some("queued" | "pending") if !close => Queued,
            Some("refining") if !close => Refining,
            _ if !close => Generating,
            Some("completed" | "complete" | "success") | None => {
                let budget = MAX_IMAGE_BYTES.min(MAX_TURN_BYTES - self.bytes);
                raster = text(item, "result").and_then(|raw| decode(raw, budget));
                if let Some(result) = &raster {
                    self.bytes += result.size;
                    Completed
                } else {
                    Unavailable
                }
            }
            _ => Failed,
        };
        if !updated && call.last == Some(status) {
            return None;
        }
        call.last = Some(status);
        Some(Event::Image {
            image: GeneratedImage {
                id: format!("image-{}", index + 1),
                status,
                prompt: call.prompt.clone(),
                raster,
            },
        })
    }
}
