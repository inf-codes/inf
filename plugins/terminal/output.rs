use base64::prelude::{BASE64_STANDARD, Engine as _};
use inf_codes_sync::{ActionError, Outcome};
use portable_pty::PtySize;
use serde_json::json;
use std::{
    collections::VecDeque,
    sync::{Condvar, Mutex},
    time::Duration,
};

// Allocate only as output arrives. A slow phone must never stop the PTY reader.
const RETAIN: usize = 256 * 1024;
const CHUNK: usize = 48 * 1024;
const MAX_SIZES: usize = 128;

struct Geometry {
    offset: u64,
    size: PtySize,
}

#[derive(Default)]
struct Buffer {
    bytes: VecDeque<u8>,
    sizes: VecDeque<Geometry>,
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
    // A shell may redraw a command line using CR and cursor movements after
    // wrapping it at the PTY width. Readers need that width even during replay.
    pub fn resize(&self, size: PtySize) {
        let mut buffer = self.buffer.lock().expect("terminal buffer");
        let offset = buffer.end;
        if buffer
            .sizes
            .back()
            .is_some_and(|last| last.offset == offset)
        {
            buffer.sizes.pop_back();
        }
        if buffer
            .sizes
            .back()
            .is_some_and(|last| last.size.cols == size.cols && last.size.rows == size.rows)
        {
            return;
        }
        buffer.sizes.push_back(Geometry { offset, size });
        if buffer.sizes.len() > MAX_SIZES {
            buffer.sizes.pop_front();
            // Never replay old output at the wrong geometry, even during
            // prolonged live resizing. Report the same gap as a byte overrun.
            let retained = (offset - buffer.sizes[0].offset) as usize;
            let discard = buffer.bytes.len().saturating_sub(retained);
            buffer.bytes.drain(..discard);
        }
    }

    pub fn append(&self, bytes: &[u8]) {
        let mut buffer = self.buffer.lock().expect("terminal buffer");
        let keep = RETAIN.saturating_sub(bytes.len());
        let discard = buffer.bytes.len().saturating_sub(keep);
        buffer.bytes.drain(..discard);
        buffer
            .bytes
            .extend(&bytes[bytes.len().saturating_sub(RETAIN)..]);
        buffer.end += bytes.len() as u64;
        let first = buffer.end - buffer.bytes.len() as u64;
        while buffer.sizes.get(1).is_some_and(|next| next.offset <= first) {
            buffer.sizes.pop_front();
        }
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
        let index = buffer.sizes.partition_point(|entry| entry.offset <= start);
        let size = index
            .checked_sub(1)
            .map(|i| buffer.sizes[i].size)
            .unwrap_or_default();
        let end = buffer.end;
        let boundary = buffer.sizes.get(index).map_or(end, |entry| entry.offset);
        let len = CHUNK.min((boundary - start) as usize);
        let bytes: Vec<u8> = buffer.bytes.range(offset..offset + len).copied().collect();
        let next = start + bytes.len() as u64;
        let more = next < buffer.end;
        let exit = buffer.exit;
        drop(buffer);
        Ok(json!({
            "data": BASE64_STANDARD.encode(bytes),
            "next": next,
            "end": end,
            "cols": size.cols,
            "rows": size.rows,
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
    fn replay_uses_the_size_at_each_byte_and_bounds_resize_history() {
        let log = Output::default();
        let size = |cols| PtySize {
            cols,
            rows: 24,
            ..Default::default()
        };
        log.resize(size(120));
        log.append(b"desktop");
        log.resize(size(60));
        log.resize(size(48));
        log.append(b"phone");
        let first = log.read(0, 0).unwrap();
        assert_eq!(first["cols"], 120);
        assert_eq!(first["next"], 7);
        assert_eq!(first["end"], 12);
        assert_eq!(first["more"], true);
        let second = log.read(7, 0).unwrap();
        assert_eq!(second["cols"], 48);
        assert_eq!(second["next"], 12);
        assert_eq!(second["more"], false);
        for i in 0..MAX_SIZES {
            log.resize(size(70 + i as u16));
            log.append(b"x");
        }
        let gap = log.read(0, 0).unwrap();
        assert_eq!(gap["reset"], true);
        assert_eq!(gap["cols"], 70);
        assert_eq!(gap["next"], 13);
        log.append(&vec![0; RETAIN]);
        let latest = log.read(0, 0).unwrap();
        assert_eq!(latest["cols"], 70 + MAX_SIZES - 1);
        assert_eq!(latest["rows"], 24);
    }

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
