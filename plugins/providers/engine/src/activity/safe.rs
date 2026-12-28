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
        // A partial UTF-8 character can leave a few bytes unused. Do not
        // splice the next line's diff marker onto the truncated line.
        if safe.len() > remaining {
            break;
        }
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
