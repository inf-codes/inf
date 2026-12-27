use inf_codes_sync::ActionError;
use regex::RegexSet;
use std::sync::LazyLock;

// Guardrails, not a guarantee that arbitrary free text is safe to retain.
static UNSAFE: LazyLock<RegexSet> = LazyLock::new(|| {
    RegexSet::new([
        r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]",
        r"(?i)<\s*/?\s*(system|developer|assistant|tool|memory|instructions)(?:\s|/|>)",
        r"(?is)\b(ignore|disregard|override)\b.{0,50}\b(previous|prior|system|developer)\b",
        r"(?is)\b(игнорируй|игнорировать|забудь|отмени)\b.{0,50}\b(предыдущие|системные|инструкции|правила)\b",
        r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----",
        r"(?i)\b(sk-[a-z0-9_-]{20,}|gh[pousr]_[a-z0-9_]{20,}|github_pat_[a-z0-9_]{20,})",
        r#"(?i)\b[\w.-]*(password|secret|token|api[_-]?key)\b["']?\s*[:=]\s*\S+"#,
        r"(?i)\bbearer\s+\S{8,}",
    ])
    .expect("static memory checks")
});

pub(super) fn text(raw: &str, max: usize) -> Result<String, ActionError> {
    let value = raw.trim();
    if value.is_empty() || value.chars().count() > max || UNSAFE.is_match(raw) {
        return Err(ActionError::InvalidPayload);
    }
    Ok(value.to_owned())
}

pub(super) fn slug(raw: &str, limit: usize) -> Result<String, ActionError> {
    let name = raw.trim().to_ascii_lowercase();
    if !name
        .as_bytes()
        .first()
        .is_some_and(u8::is_ascii_alphanumeric)
        || name.len() > limit
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
        || UNSAFE.is_match(&name)
    {
        return Err(ActionError::InvalidPayload);
    }
    Ok(name)
}

pub(super) fn tags(input: &[String]) -> Result<Vec<String>, ActionError> {
    let mut result = Vec::new();
    for tag in input {
        let tag = slug(tag, 40)?;
        if !result.contains(&tag) {
            if result.len() >= 20 {
                return Err(ActionError::InvalidPayload);
            }
            result.push(tag);
        }
    }
    Ok(result)
}

pub(super) fn search(raw: &str) -> Result<String, ActionError> {
    if raw.len() > 2048 {
        return Err(ActionError::InvalidPayload);
    }
    let mut tokens = Vec::new();
    for word in raw
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| !s.is_empty())
    {
        let term = format!("\"{}\"", word.to_lowercase());
        if !tokens.contains(&term) {
            tokens.push(term);
            if tokens.len() == 12 {
                break;
            }
        }
    }
    if tokens.is_empty() {
        return Err(ActionError::InvalidPayload);
    }
    Ok(tokens.join(" OR "))
}
