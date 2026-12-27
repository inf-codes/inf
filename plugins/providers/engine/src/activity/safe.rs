use base64::{Engine as _, engine::general_purpose::STANDARD};
use url::{Host, Url};

const MARKERS: &[&str] = &[
    "password",
    "passwd",
    "token",
    "api_key",
    "api-key",
    "apikey",
    "authorization",
    "basic ",
    "bearer ",
    "cookie",
    "private key",
    "secret",
    "client_secret",
    "bb_",
    "inf_codes_",
    "sk-",
    "ghp_",
    "github_pat_",
    "xoxb-",
    "xoxp-",
    "akia",
    "/users/",
    "/home/",
    "\\users\\",
    "file://",
    "data:",
    "ssh://",
];

fn sensitive(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    MARKERS.iter().any(|marker| lower.contains(marker))
        || lower.split_ascii_whitespace().any(|word| {
            (word.contains("://")
                && (word.contains('@') || word.contains('?') || word.contains('#')))
                || word
                    .split(|c: char| {
                        !(c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '/' | '+'))
                    })
                    .any(|s| s.len() >= 48)
        })
}

pub(crate) fn redact(input: &str, limit: usize) -> String {
    let mut result = String::new();
    if input.contains("PRIVATE KEY-----") {
        return "[redacted]".into();
    }
    for line in input.split_inclusive('\n') {
        let remaining = limit.saturating_sub(result.len());
        if remaining == 0 {
            break;
        }
        let safe = if sensitive(line) {
            if line.ends_with('\n') {
                "[redacted]\n"
            } else {
                "[redacted]"
            }
        } else {
            line
        };
        result.extend(
            safe[..safe.floor_char_boundary(remaining.min(safe.len()))]
                .chars()
                .filter(|c| !c.is_control() || matches!(c, '\n' | '\t')),
        );
    }
    result
}

pub(super) fn relative(path: &str) -> Option<&str> {
    (!path.is_empty()
        && path.len() <= 256
        && !sensitive(path)
        && !path.contains(['\\', ':', '?', '#', '%'])
        && !path.chars().any(char::is_control)
        && path.split('/').all(|part| !matches!(part, "" | "." | "..")))
    .then_some(path)
}

pub(super) fn link(input: &str) -> Option<String> {
    if input.len() > 2048 || input.chars().any(char::is_control) {
        return None;
    }
    let mut url = Url::parse(input).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    let Host::Domain(host) = url.host()? else {
        return None;
    };
    if !host.contains('.')
        || host.ends_with(".local")
        || host.ends_with(".localhost")
        || host.ends_with(".internal")
    {
        return None;
    }
    url.set_query(None);
    url.set_fragment(None);
    if sensitive(url.as_str()) {
        return None;
    }
    Some(url.into())
}

pub(super) fn image(input: &str) -> Option<String> {
    if input.len() > 24 * 1024 {
        return None;
    }
    let (declared, payload) = match input.split_once(',') {
        Some((kind, b64)) => (Some(kind), b64),
        None => (None, input),
    };
    let bytes = STANDARD.decode(payload).ok()?;
    let mime = if bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        && bytes.get(12..16) == Some(b"IHDR")
        && bytes.ends_with(b"IEND\xaeB\x60\x82")
    {
        let width = u32::from_be_bytes(bytes.get(16..20)?.try_into().ok()?);
        let height = u32::from_be_bytes(bytes.get(20..24)?.try_into().ok()?);
        if !(1..=4096).contains(&width) || !(1..=4096).contains(&height) {
            return None;
        }
        "data:image/png;base64"
    } else if bytes.len() > 16 && bytes.starts_with(b"\xff\xd8\xff") && bytes.ends_with(b"\xff\xd9")
    {
        "data:image/jpeg;base64"
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") && bytes.len() > 24 {
        "data:image/webp;base64"
    } else {
        return None;
    };
    if declared.is_some_and(|s| s != mime) {
        return None;
    }
    Some(format!("{mime},{payload}"))
}
