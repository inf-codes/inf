use super::{Result, Value, id, invalid_output, json};
use std::collections::VecDeque;

const MIN_CAPTURE: usize = 512 * 1024;
const MAX_RETAINED: usize = 32 * 1024 * 1024;
pub(super) const MAX_LINE: usize = MAX_RETAINED;
pub(super) const MAX_STREAM: usize = 128 * 1024 * 1024;

// Keep large provider outputs out of the JS heap and IPC frames. A handle
// is single use and belongs to exactly one live stdio process.
#[derive(Default)]
pub(super) struct Images {
    pending: VecDeque<(String, String)>,
}

fn candidate(raw: &str) -> Option<(&str, &'static str)> {
    if raw.len() < MIN_CAPTURE {
        return None;
    }
    let data = [
        "data:image/png;base64,",
        "data:image/jpeg;base64,",
        "data:image/webp;base64,",
    ]
    .iter()
    .find_map(|prefix| raw.strip_prefix(prefix))
    .unwrap_or(raw);
    // This is a transport hint. turn.image validates the actual bytes and MIME.
    let mime = if data.starts_with("iVBORw0KGg") {
        "image/png"
    } else if data.starts_with("/9j/") {
        "image/jpeg"
    } else if data.starts_with("UklGR") {
        "image/webp"
    } else {
        return None;
    };
    Some((data, mime))
}

impl Images {
    pub(super) fn take(&mut self, key: &str) -> Option<String> {
        let index = self.pending.iter().position(|(id, _)| id == key)?;
        self.pending.remove(index).map(|(_, data)| data)
    }

    pub(super) fn parse(&mut self, frame: &[u8]) -> Result<Value> {
        // Only grant extra space for image strings, never for a larger JSON tree.
        let budget = super::MAX_LINE - 256;
        if frame.len() > budget {
            let image_bytes: usize = frame
                .split(|b| *b == b'"')
                .filter(|s| s.len() >= MIN_CAPTURE)
                .filter_map(|s| candidate(std::str::from_utf8(s).ok()?))
                .map(|(data, _)| data.len())
                .sum();
            if frame.len() - image_bytes > budget {
                return Err(invalid_output());
            }
        }
        let mut message: Value = serde_json::from_slice(frame).map_err(|_| invalid_output())?;
        if frame.len() >= MIN_CAPTURE {
            self.extract(&mut message);
            if serde_json::to_vec(&message)?.len() > budget {
                return Err(invalid_output());
            }
        }
        Ok(message)
    }

    fn extract(&mut self, value: &mut Value) {
        match value {
            Value::Object(object) => object.values_mut().for_each(|v| self.extract(v)),
            Value::Array(items) => items.iter_mut().for_each(|v| self.extract(v)),
            Value::String(raw) => {
                let Some((data, mime)) = candidate(raw) else {
                    return;
                };
                let key = id();
                let bytes = data.len();
                let mut retained: usize = self.pending.iter().map(|(_, s)| s.len()).sum();
                while retained + bytes > MAX_RETAINED {
                    if let Some((_, old)) = self.pending.pop_front() {
                        retained -= old.len();
                    } else {
                        return;
                    }
                }
                let prefix = raw.len() - bytes;
                raw.drain(..prefix);
                self.pending.push_back((key.clone(), std::mem::take(raw)));
                *value = json!({"imageRef":key,"mime":mime});
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn handles_are_local_to_a_process_and_consumed_once() {
        let mut images = Images::default();
        let data = format!("iVBORw0KGgo{}", "A".repeat(super::super::MAX_LINE));
        let frame =
            json!({"items":[{"result":format!("data:image/png;base64,{data}")}]}).to_string();
        let parsed = images.parse(frame.as_bytes()).unwrap();
        let item = &parsed["items"][0]["result"];
        assert_eq!(item["mime"], "image/png");
        let key = item["imageRef"].as_str().unwrap();
        assert!(Images::default().take(key).is_none());
        assert_eq!(images.take(key), Some(data));
        assert!(images.take(key).is_none());
    }

    #[test]
    fn ordinary_messages_still_have_the_normal_limit() {
        let frame = json!({"text":"x".repeat(super::super::MAX_LINE)}).to_string();
        assert!(Images::default().parse(frame.as_bytes()).is_err());
    }
}
