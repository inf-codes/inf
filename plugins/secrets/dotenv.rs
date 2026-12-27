//! Parse only the spans that need replacing. Never put source lines in errors.
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

pub(super) const VALUE_LIMIT: usize = 16 * 1024;
pub(super) type Values = BTreeMap<String, String>;
pub(super) type Version = BTreeMap<String, [u8; 32]>;

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Error {
    InvalidValue,
    Ambiguous,
    Conflict,
    File,
}

pub(super) struct Edit {
    pub content: String,
    pub added: usize,
    pub updated: usize,
    pub unchanged: usize,
}

pub(super) fn valid_name(name: &str) -> bool {
    (1..=128).contains(&name.len())
        && !name.as_bytes()[0].is_ascii_digit()
        && name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
}

fn encode(value: &str) -> Result<String, Error> {
    if value.is_empty()
        || value.len() > VALUE_LIMIT
        || value.chars().any(|c| c.is_control() && c != '\t')
    {
        return Err(Error::InvalidValue);
    }
    if !value.contains('\'') {
        return Ok(format!("'{value}'"));
    }
    // Double-quoted dotenv strings interpret literal \n and \r as line breaks.
    if !value.contains(['"', '$', '\x60'])
        && !value.contains("\\n")
        && !value.contains("\\r")
        && !value.ends_with('\\')
    {
        return Ok(format!("\"{value}\""));
    }
    if !value.contains(char::is_whitespace)
        && !value.starts_with(['\'', '"', '\x60'])
        && !value.contains(['#', '$', '\x60', '\\', ';', '|', '&', '<', '>', '(', ')'])
    {
        return Ok(value.to_owned());
    }
    Err(Error::InvalidValue)
}

fn value_span(raw: &str) -> Result<&str, Error> {
    let Some(quote @ ('\'' | '"' | '\x60')) = raw.chars().next() else {
        // A hash inside an unquoted token can be part of the credential.
        // Never preserve a fragment of the old value as a trailing comment.
        for (index, _) in raw.match_indices('#') {
            if index == 0 || raw[..index].ends_with(char::is_whitespace) {
                return Ok(raw[..index].trim_end());
            }
        }
        return Ok(raw.trim_end());
    };
    let mut escaped = false;
    for (index, c) in raw.char_indices().skip(1) {
        if escaped {
            escaped = false;
        } else if c == '\\' && quote == '"' {
            escaped = true;
        } else if c == quote {
            let tail = raw[index + 1..].trim_start();
            if tail.is_empty() || tail.starts_with('#') {
                return Ok(&raw[..=index]);
            }
            break;
        }
    }
    // An apparent assignment on a later line may belong to this value.
    Err(Error::Ambiguous)
}

// Absolute byte ranges retain the original BOM, export prefix, whitespace,
// comments, mixed line endings and the absence of a final newline.
fn assignments<'a>(
    content: &'a str,
    names: &[String],
) -> Result<BTreeMap<&'a str, std::ops::Range<usize>>, Error> {
    let mut spans = BTreeMap::new();
    let mut offset = 0;
    for line in content.split_inclusive('\n') {
        offset += line.len();
        let text = line.strip_suffix('\n').unwrap_or(line);
        let text = text.strip_suffix('\r').unwrap_or(text);
        if text.contains(['\0', '\r']) {
            return Err(Error::Ambiguous);
        }
        let start = text.trim_start_matches('\u{feff}').trim_start();
        let start = start
            .strip_prefix("export")
            .filter(|s| s.starts_with(char::is_whitespace))
            .map(str::trim_start)
            .unwrap_or(start);
        let Some((key, raw)) = start.split_once(['=', ':']) else {
            continue;
        };
        let name = key.trim_end();
        if name.is_empty()
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
        {
            continue;
        }
        if start.as_bytes()[key.len()] == b':' && !raw.starts_with(char::is_whitespace) {
            continue;
        }
        let raw = raw.trim_start();
        let value = value_span(raw)?;
        if names.iter().any(|n| n == name) {
            let from = offset - line.len() + text.len() - raw.len();
            if spans.insert(name, from..from + value.len()).is_some() {
                return Err(Error::Ambiguous);
            }
        }
    }
    Ok(spans)
}

pub(super) fn version(content: &str, names: &[String]) -> Result<Version, Error> {
    Ok(assignments(content, names)?
        .into_iter()
        .map(|(name, range)| (name.to_owned(), Sha256::digest(&content[range]).into()))
        .collect())
}

pub(super) fn reconcile(
    content: &str,
    names: &[String],
    values: &Values,
    expected: &Version,
) -> Result<Edit, Error> {
    if values.len() != names.len() || !names.iter().all(|name| values.contains_key(name)) {
        return Err(Error::InvalidValue);
    }
    let spans = assignments(content, names)?;
    if spans.len() != expected.len()
        || spans.iter().any(|(name, range)| {
            expected.get(*name) != Some(&Sha256::digest(&content[range.clone()]).into())
        })
    {
        return Err(Error::Conflict);
    }

    let mut edit = Edit {
        content: String::with_capacity(content.len()),
        added: 0,
        updated: 0,
        unchanged: 0,
    };
    let mut changes = Vec::new();
    for (&name, range) in &spans {
        let encoded = encode(&values[name])?;
        let original = &content[range.clone()];
        if original == encoded {
            edit.unchanged += 1;
        } else {
            changes.push((range, encoded));
            edit.updated += 1;
        }
    }
    changes.sort_by_key(|(range, _)| range.start);
    let mut cursor = 0;
    for (range, encoded) in changes {
        edit.content.push_str(&content[cursor..range.start]);
        edit.content.push_str(&encoded);
        if range.is_empty() && content[range.end..].starts_with('#') {
            edit.content.push(' ');
        }
        cursor = range.end;
    }
    edit.content.push_str(&content[cursor..]);
    let eol = if content.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    for name in names {
        if !spans.contains_key(name.as_str()) {
            if !edit.content.is_empty() && !edit.content.ends_with('\n') {
                edit.content.push_str(eol);
            }
            edit.content.push_str(name);
            edit.content.push('=');
            edit.content.push_str(&encode(&values[name])?);
            edit.content.push_str(eol);
            edit.added += 1;
        }
    }
    Ok(edit)
}
