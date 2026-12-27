use base64::prelude::{BASE64_STANDARD, Engine as _};
use inf_codes_sync::{ActionError, Outcome};
use serde_json::json;
use std::{
    collections::VecDeque,
    sync::{Condvar, Mutex},
    time::Duration,
};

// Allocate only as output arrives. A slow phone must never stop the PTY reader.
const RETAIN: usize = 256 * 1024;
const CHUNK: usize = 48 * 1024;

#[derive(Default)]
struct Buffer {
    bytes: VecDeque<u8>,
    end: u64,
    exit: Option<u32>,
    closed: bool,
}

#[derive(Default)]
pub(super) struct Output {
    buffer: Mutex<Buffer>,
    changed: Condvar,
}

impl Output {
    pub fn append(&self, bytes: &[u8]) {
        let mut buffer = self.buffer.lock().expect("terminal buffer");
        let keep = RETAIN.saturating_sub(bytes.len());
        let discard = buffer.bytes.len().saturating_sub(keep);
        buffer.bytes.drain(..discard);
        buffer
            .bytes
            .extend(&bytes[bytes.len().saturating_sub(RETAIN)..]);
        buffer.end += bytes.len() as u64;
        self.changed.notify_all();
    }

    pub fn finish(&self, code: u32) {
        self.buffer.lock().expect("terminal buffer").exit = Some(code);
        self.changed.notify_all();
    }

    pub fn close(&self) {
        self.buffer.lock().expect("terminal buffer").closed = true;
        self.changed.notify_all();
    }

    // Cursors belong to readers, not sessions. Repeating a read is harmless.
    pub fn read(&self, cursor: u64, wait_ms: u16) -> Outcome {
        if wait_ms > 2000 {
            return Err(ActionError::InvalidPayload);
        }
        let buffer = self.buffer.lock().expect("terminal buffer");
        if cursor > buffer.end {
            return Err(ActionError::InvalidPayload);
        }
        let (buffer, _) = self
            .changed
            .wait_timeout_while(buffer, Duration::from_millis(wait_ms.into()), |b| {
                !b.closed && b.exit.is_none() && cursor == b.end
            })
            .expect("terminal buffer");
        if buffer.closed {
            return Err(ActionError::Unavailable);
        }
        let first = buffer.end - buffer.bytes.len() as u64;
        let start = cursor.max(first);
        let offset = (start - first) as usize;
        let bytes: Vec<u8> = buffer.bytes.range(offset..).take(CHUNK).copied().collect();
        let next = start + bytes.len() as u64;
        let more = next < buffer.end;
        let exit = buffer.exit;
        drop(buffer);
        Ok(json!({
            "data": BASE64_STANDARD.encode(bytes),
            "next": next,
            "more": more,
            "reset": cursor < first,
            "exitCode": exit,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn readers_have_independent_offsets_and_detect_overruns() {
        let log = Output::default();
        log.append(&[0x1b, 0xff]);
        assert_eq!(log.read(0, 0).unwrap()["data"], "G/8=");
        assert_eq!(log.read(0, 0).unwrap()["next"], 2);
        assert_eq!(log.read(3, 0), Err(ActionError::InvalidPayload));
        assert_eq!(log.read(2, 2001), Err(ActionError::InvalidPayload));
        log.append(&vec![b'a'; RETAIN + 11]);
        log.append(&[0, 0xfe]);
        log.finish(7);
        let mut cursor = 2;
        let mut bytes = vec![];
        loop {
            let item = log.read(cursor, 0).unwrap();
            assert_eq!(item["reset"], cursor == 2);
            assert_eq!(item["exitCode"], 7);
            let block = BASE64_STANDARD
                .decode(item["data"].as_str().unwrap())
                .unwrap();
            assert!(block.len() <= CHUNK);
            bytes.extend(block);
            cursor = item["next"].as_u64().unwrap();
            if item["more"] == false {
                break;
            }
        }
        assert_eq!(cursor, (RETAIN + 15) as u64);
        assert_eq!(bytes.len(), RETAIN);
        assert_eq!(&bytes[RETAIN - 2..], &[0, 0xfe]);
        log.close();
        assert_eq!(log.read(cursor, 2000), Err(ActionError::Unavailable));
    }
}
