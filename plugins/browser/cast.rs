use inf_codes_sync::{ActionError, Outcome};
use serde_json::{Value, json};
use std::{collections::VecDeque, sync::mpsc::Sender, time::Duration};
use tokio::time::Instant;

struct Reader {
    after: u64,
    deadline: Instant,
    reply: Sender<Outcome>,
}

// Each viewer has its own cursor. Slow readers skip old frames instead of
// blocking input or accumulating an unbounded queue on the relay.
#[derive(Default)]
pub(super) struct Cast {
    pub idle: Option<Instant>,
    cursor: u64,
    frames: VecDeque<String>,
    readers: VecDeque<Reader>,
}

impl Cast {
    pub fn clear(&mut self) {
        self.frames.clear();
    }

    pub fn push(&mut self, data: String) {
        if self.idle.is_none() || self.frames.back() == Some(&data) {
            return;
        }
        self.cursor += 1;
        self.frames.push_back(data);
        while self.frames.len() > 12 || self.frames.iter().map(String::len).sum::<usize>() > 900_000
        {
            self.frames.pop_front();
        }
    }

    pub fn read(&mut self, after: u64, reply: Sender<Outcome>) {
        if self.readers.len() >= 16 {
            let _ = reply.send(Err(ActionError::Busy));
            return;
        }
        let now = Instant::now();
        self.idle = Some(now + Duration::from_secs(2));
        self.readers.push_back(Reader {
            after,
            deadline: now + Duration::from_millis(450),
            reply,
        });
    }

    pub fn deadline(&self) -> Option<Instant> {
        self.readers.front().map(|r| r.deadline).or(self.idle)
    }

    fn ready(&self, reader: &Reader) -> bool {
        reader.deadline <= Instant::now()
            || (!self.frames.is_empty() && reader.after != self.cursor)
    }

    pub fn has_ready(&self) -> bool {
        self.readers.iter().any(|r| self.ready(r))
    }

    pub fn flush(&mut self, metadata: Option<Value>) {
        for _ in 0..self.readers.len() {
            let reader = self.readers.pop_front().unwrap();
            if !self.ready(&reader) {
                self.readers.push_back(reader);
                continue;
            }
            let Some(mut data) = metadata.clone() else {
                let _ = reader.reply.send(Err(ActionError::Failed));
                continue;
            };
            let count = self.cursor.saturating_sub(reader.after);
            let take = if data.get("url").is_none() {
                0
            } else if reader.after == 0 || count > self.frames.len() as u64 {
                1
            } else {
                count as usize
            };
            data["cursor"] = json!(self.cursor);
            data["images"] = Value::Array(
                self.frames
                    .iter()
                    .skip(self.frames.len().saturating_sub(take))
                    .cloned()
                    .map(Value::String)
                    .collect(),
            );
            let _ = reader.reply.send(Ok(data));
        }
    }
}
