use inf_codes_providers::text::safe_for_label;
use regex::{Regex, RegexSet};
use rusqlite::Connection;
use sha2::{Digest, Sha256};
use std::borrow::Cow;
use std::sync::LazyLock;

pub(super) const INSTRUCTIONS: &str = include_str!("instructions.md");
pub(super) const MAX_REPLY: u16 = 240;

// The timeline redactor already handles paths, long opaque values and common
// credentials. Also exclude whole assignments, short key prefixes and tokens
// split over multiple lines. Free text can still contain unmarked secrets.
static EXCLUDE: LazyLock<RegexSet> = LazyLock::new(|| {
    RegexSet::new([
        r"(?i)(?:api[\s_-]*key|pass(?:code|phrase)|private[\s_-]*key|client[\s_-]*id|credentials?)",
        r"(?i)(?:парол|токен|секрет|ключ\s+(?:api|доступа)|код\s+подтверждения)",
        r"(?i)(?:\bbearer\s|\bbasic\s|gh[pousr]_|gitlab_pat_|glpat-|xox[a-z]-|xapp-|base64|ssh-|-----begin)",
        r"(?i)\b(?:hf_|npm_|pypi-|ya29\.|AIza|ASIA[A-Z0-9]{16}|[spr]k_(?:test|live)_|whsec_|inf[_-]codes[_-])",
        r"\beyJ[\w-]*\.[\w-]+\.[\w-]+|\b\d{6,12}:[a-zA-Z0-9_-]{30,}",
        r"(?i)\b[a-f0-9]{32,}\b|\[redacted\]",
        // A provider display card can identify an external automation.
        r#""display_automation"\s*:"#,
        r"[\p{Cf}\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u2028\u2029\ufffc]",
        r"(?i)\b(?:[a-z][a-z0-9+.-]*://)\S*[@?#]",
        r"\b[\w.-]+:[^\s/@]+@[\w.-]+",
        r#"(?i)\b[\w.-]*(?:key|pwd|auth|session(?:[_-]?id)?|signature|pin)["']?\s*[:=]"#,
        r"(?:^|\s)[A-Z_]{3,}=\S+",
    ]).expect("fixed message exclusions")
});

fn safe(text: &str) -> bool {
    !text.is_empty() && !EXCLUDE.is_match(text) && safe_for_label(text)
}

static ATTACHMENT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\[(?:File|Image) #[0-9]+\]").expect("attachment marker"));

fn message<'a>(role: &str, text: &'a str) -> Option<Cow<'a, str>> {
    // The composer can import a file as a fenced block with its name on
    // the preceding line. Do not infer where a user's own words end.
    let prefix = text.split("```").next()?.split("~~~").next()?;
    if role == "user" && prefix.len() != text.len() {
        return None;
    }
    // A reply may include code or logs. Quote only the prose before them.
    let plain = ATTACHMENT.replace_all(prefix, " ");
    safe(plain.trim()).then_some(plain)
}

static UNSUITABLE: LazyLock<RegexSet> = LazyLock::new(|| {
    RegexSet::new([
        r"(?:^|\s)[@$/]",
        r#"^["'\x60\[{<]|[\r\n]"#,
        r"(?i)^(?:(?:null|none|undefined)\b|assistant:|user:|suggestion:|system:|\[redacted\])",
    ])
    .expect("fixed suggestion checks")
});

pub(super) fn usable(text: &str) -> bool {
    !text.is_empty()
        && text == text.trim()
        && text.chars().count() <= usize::from(MAX_REPLY)
        && !text.chars().any(char::is_control)
        && !UNSUITABLE.is_match(text)
        && !ATTACHMENT.is_match(text)
        && safe(text)
}

pub(super) struct History {
    pub last: i64,
    messages: Vec<(&'static str, String)>,
}

pub(super) fn key(identity: &str, data: &str) -> String {
    let mut hash = Sha256::new();
    hash.update(identity);
    hash.update([0]);
    hash.update(data);
    hex::encode(hash.finalize())
}

// Measure in Unicode characters after JSON escaping, but cut the source at
// byte boundaries. This keeps whole codepoints and never splits an escape.
fn fitting_bytes(chars: impl Iterator<Item = char>, mut remaining: usize) -> usize {
    chars
        .take_while(|ch| {
            let cost = match ch {
                '"' | '\\' | '\t' | '\n' | '\r' => 2,
                ch if ch.is_control() => 6,
                _ => 1,
            };
            if remaining < cost {
                return false;
            }
            remaining -= cost;
            true
        })
        .map(char::len_utf8)
        .sum()
}

fn record(role: &str, text: &str, limit: usize) -> Option<String> {
    const OMITTED: &str = " [content omitted] ";
    let budget = limit.checked_sub(role.len() + 7)?;
    let clipped;
    let message = if fitting_bytes(text.chars(), budget) == text.len() {
        text
    } else {
        // Keep the opening and favor the end, where the agent may have
        // offered a choice or asked a question.
        let keep = budget.checked_sub(OMITTED.len())?;
        if keep < 10 {
            return None;
        }
        let head = fitting_bytes(text.chars(), keep / 5);
        let tail = fitting_bytes(text.chars().rev(), keep - keep / 5);
        clipped = format!("{}{OMITTED}{}", &text[..head], &text[text.len() - tail..]);
        &clipped
    };
    Some(serde_json::to_string(&(role, message)).expect("strings"))
}

pub(super) fn history(
    db: &Connection,
    chat: &str,
    turn: &str,
) -> rusqlite::Result<Option<History>> {
    let mut query = db.prepare_cached(
        "SELECT id,role,text,turn_id FROM chat_messages
         WHERE chat_id=?1 ORDER BY id DESC LIMIT 400",
    )?;
    let mut rows = query.query([chat])?;
    let mut last = 0;
    let mut scanned = 0;
    let mut messages = Vec::new();
    while let Some(row) = rows.next()? {
        let role = row.get_ref(1)?.as_str()?;
        if last == 0 {
            if role != "assistant" || row.get::<_, Option<String>>(3)?.as_deref() != Some(turn) {
                return Ok(None);
            }
            last = row.get(0)?;
        }
        let role = match role {
            "user" => "user",
            "assistant" => "assistant",
            _ => continue,
        };
        let text = row.get_ref(2)?.as_str()?.trim();
        scanned += text.len();
        if scanned > 2 * 1024 * 1024 {
            break;
        }
        messages.push((role, text.to_owned()));
    }
    Ok((last != 0).then_some(History { last, messages }))
}

impl History {
    // Redaction, escaping and budgeting happen after releasing the DB lock.
    pub fn input(self, limit: usize) -> Option<String> {
        let mut records = Vec::new();
        let mut remaining = limit;
        let mut user = false;
        for (role, text) in self.messages {
            let max = if role == "user" { 16_000 } else { 20_000 };
            let Some(text) = message(role, &text) else {
                // Do not invent a reply to an older turn if the latest exchange
                // was unsafe to quote.
                if records.is_empty() || (role == "user" && !user) {
                    return None;
                }
                continue;
            };
            let budget = if records.is_empty() {
                limit * 3 / 4
            } else {
                remaining
            };
            let Some(line) = record(role, text.trim(), budget.min(max)) else {
                break;
            };
            remaining -= line.chars().count();
            records.push(line);
            user |= role == "user";
            if remaining < 24 {
                break;
            }
            remaining -= 1;
        }
        if !user {
            return None;
        }
        records.reverse();
        Some(records.join("\n"))
    }
}
