//! Skill catalogs and explicit selections. Paths never cross the node boundary.
mod installed;

use crate::{
    Kind, ProviderConfig,
    activity::redact,
    process::{self, text},
};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeSet, path::Path};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct SkillMention {
    pub name: String,
    /// UTF-16 position in the submitted text, after expanding file markers.
    pub start: usize,
}

fn name_ok(name: &str) -> bool {
    name.len() <= 128
        && name.starts_with(|c: char| c.is_alphanumeric() || c == '_')
        && name
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'))
}

impl SkillMention {
    pub(crate) fn bridge(&self) -> Value {
        json!({"start":self.start, "end":self.start + 1 + self.name.encode_utf16().count(),
            "resource":{"kind":"command","trigger":"$","source":"skill","origin":"user",
                "name":self.name,"label":self.name,"argumentHint":null}})
    }

    /// The direct Claude transport accepts one leading slash command.
    pub(crate) fn command(&self, prompt: &str) -> Result<String> {
        let mut units: Vec<_> = prompt.encode_utf16().collect();
        let end = self.start + 1 + self.name.encode_utf16().count();
        ensure!(end <= units.len(), "invalid skill position");
        units.drain(self.start..end);
        Ok(format!("/{} {}", self.name, String::from_utf16(&units)?))
    }
}

pub fn valid_skills(kind: Kind, prompt: &str, skills: &[SkillMention]) -> bool {
    if skills.is_empty() {
        return true;
    }
    let limit = match kind {
        Kind::Codex => 16,
        Kind::Claude | Kind::Pi => 1,
        Kind::Acp => 0,
    };
    if skills.len() > limit {
        return false;
    }
    let units: Vec<_> = prompt.encode_utf16().collect();
    let mut end = 0;
    for skill in skills {
        if !name_ok(&skill.name) || skill.start < end || skill.start >= units.len() {
            return false;
        }
        let marker = format!("${}", skill.name);
        if !units[skill.start..]
            .iter()
            .copied()
            .take(marker.encode_utf16().count())
            .eq(marker.encode_utf16())
        {
            return false;
        }
        end = skill.start + marker.encode_utf16().count();
        let adjacent = |offset: usize| units.get(offset).and_then(|u| char::from_u32(*u as u32));
        if skill.start > 0
            && !adjacent(skill.start - 1).is_some_and(|c| c.is_whitespace() || c == ']')
            || adjacent(end)
                .is_some_and(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'))
        {
            return false;
        }
    }
    true
}

pub(crate) async fn list(entry: ProviderConfig, cwd: &Path) -> Result<Value> {
    let kind = entry.kind;
    match kind {
        Kind::Codex => Ok(catalog(kind, &process::codex_skills(entry, cwd).await?)),
        Kind::Pi | Kind::Claude if entry.args.is_empty() => {
            let rows = installed::read(&entry, cwd)?;
            let mut result = catalog(kind, &rows);
            result["localOnly"] = json!(true);
            Ok(result)
        }
        // Custom CLI arguments can change or disable native skill sources.
        _ => Ok(json!({"supported":false})),
    }
}

fn catalog(kind: Kind, rows: &[Value]) -> Value {
    let mut seen = BTreeSet::new();
    let skills: Vec<_> = rows
        .iter()
        .filter_map(|row| {
            let name = text(row, "name")?;
            if !name_ok(name) || !seen.insert(name) {
                return None;
            }
            let description = text(&row["interface"], "shortDescription")
                .or_else(|| text(row, "description"))
                .unwrap_or_default();
            let description = redact(description, 512)
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            Some(json!({"name":name, "description":description}))
        })
        .take(512)
        .collect();
    json!({"supported":true,"multiple":kind == Kind::Codex,"skills":skills})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn never_relays_paths_or_provider_fields() {
        let rows = [
            json!({"name":"bad/path"}),
            json!({"name":"review","description":"Review code",
                "sourceInfo":{"path":"private"},"body":"private"}),
            json!({"name":"shared","description":"API_KEY=private"}),
        ];
        assert_eq!(
            catalog(Kind::Pi, &rows),
            json!({"supported":true,"multiple":false,
            "skills":[{"name":"review","description":"Review code"},{"name":"shared","description":"[redacted]"}]})
        );
    }

    #[test]
    fn only_explicit_non_overlapping_markers_at_utf16_offsets_are_valid() {
        let prompt = "🔍 $test $test";
        let first = SkillMention {
            start: 3,
            name: "test".into(),
        };
        let second = SkillMention {
            start: 9,
            ..first.clone()
        };
        let both = [first.clone(), second];
        assert!(valid_skills(Kind::Codex, prompt, &both));
        for kind in [Kind::Acp, Kind::Claude, Kind::Pi] {
            assert!(!valid_skills(kind, prompt, &both));
        }
        assert!(!valid_skills(Kind::Codex, prompt, &[first.clone(), first]));
        assert!(!valid_skills(
            Kind::Codex,
            prompt,
            &[SkillMention {
                start: usize::MAX,
                name: "test".into()
            }]
        ));
        assert!(!valid_skills(
            Kind::Codex,
            prompt,
            &[SkillMention {
                start: 2,
                name: "test".into()
            }]
        ));
        assert!(
            serde_json::from_value::<SkillMention>(
                json!({"start":3,"name":"test","path":"private"})
            )
            .is_err()
        );
    }
}
