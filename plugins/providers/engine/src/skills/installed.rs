//! Starting a Claude or Pi session for autocomplete could run repository
//! hooks, MCP servers or extensions. Read only standard installed metadata.
use super::{Kind, ProviderConfig, Value, json, name_ok};
use crate::workspace::Folder;
use anyhow::{Result, ensure};
use std::{
    collections::BTreeSet,
    env,
    io::{self, BufRead, BufReader, Read},
    path::{Path, PathBuf},
};

#[derive(Default)]
struct Visibility {
    hidden: BTreeSet<String>,
    disabled: bool,
}

impl Visibility {
    fn settings(&mut self, folder: &Folder, file: &str, kind: Kind) -> Result<()> {
        let Some(file) = optional(folder.file(file))? else {
            return Ok(());
        };
        ensure!(file.metadata()?.len() <= 256 * 1024, "settings too large");
        let data: Value = serde_json::from_reader(file.take(256 * 1024))?;
        ensure!(data.is_object(), "invalid settings");
        if kind == Kind::Pi {
            self.disabled |= data["enableSkillCommands"] == false;
        } else if let Some(overrides) = data["skillOverrides"].as_object() {
            for (name, value) in overrides {
                if value == "off" {
                    self.hidden.insert(name.clone());
                }
            }
        }
        Ok(())
    }
}

fn optional<T>(result: io::Result<T>) -> io::Result<Option<T>> {
    match result {
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        other => other.map(Some),
    }
}

// Accept ordinary scalar frontmatter and indented description blocks. Never
// evaluate dynamic substitutions, follow YAML references or use body text.
fn metadata(folder: &Folder, fallback: &str, kind: Kind) -> Option<(String, String)> {
    let file = folder.file("SKILL.md").ok()?;
    let mut lines = BufReader::new(file.take(16 * 1024)).lines();
    if lines.next()?.ok()?.trim() != "---" {
        return None;
    }
    let mut name = fallback.to_owned();
    let mut description = String::new();
    let mut block = false;
    for line in lines {
        let line = line.ok()?;
        if line.trim_end() == "---" {
            return (name_ok(&name) && (kind != Kind::Pi || !description.is_empty()))
                .then_some((name, description));
        }
        if line.starts_with(char::is_whitespace) {
            if block {
                if !description.is_empty() {
                    description.push(' ');
                }
                description.push_str(line.trim());
            }
            continue;
        }
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        block = false;
        let (key, value) = line.split_once(':')?;
        let value = value.split(" #").next()?.trim().trim_matches(['"', '\'']);
        match key.trim().trim_matches(['"', '\'']) {
            "name" => name = value.into(),
            "description" if value.starts_with(['>', '|']) => block = true,
            "description" => description = value.into(),
            "user-invocable" if kind == Kind::Claude && value != "true" => return None,
            "<<" => return None,
            _ => {}
        }
    }
    None
}

fn visit(
    folder: &Folder,
    kind: Kind,
    visibility: &Visibility,
    depth: u8,
    remaining: &mut usize,
    rows: &mut Vec<Value>,
) -> io::Result<()> {
    for entry in folder.entries()? {
        if *remaining == 0 || rows.len() >= 512 {
            break;
        }
        *remaining -= 1;
        let Some((dir, true)) = entry else { continue };
        if dir.starts_with('.') || dir == "node_modules" {
            continue;
        }
        let Ok(child) = folder.child(&dir) else {
            continue;
        };
        if let Some((name, description)) = metadata(&child, &dir, kind) {
            if !visibility.hidden.contains(&name) && !visibility.hidden.contains(&dir) {
                rows.push(json!({"name":name,"description":description}));
            }
        } else if kind == Kind::Pi && depth < 5 {
            let _ = visit(&child, kind, visibility, depth + 1, remaining, rows);
        }
    }
    Ok(())
}

pub(super) fn read(entry: &ProviderConfig, cwd: &Path) -> Result<Vec<Value>> {
    let var = |key: &str| {
        entry
            .env
            .get(key)
            .map(PathBuf::from)
            .or_else(|| env::var_os(key).map(PathBuf::from))
    };
    let home = var(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).or_else(env::home_dir);
    let kind = entry.kind;
    let pi = kind == Kind::Pi;
    let project = Folder::open(cwd)?;
    let user = home
        .as_deref()
        .map(Folder::open)
        .map(optional)
        .transpose()?
        .flatten();
    let config = match var(if pi {
        "PI_CODING_AGENT_DIR"
    } else {
        "CLAUDE_CONFIG_DIR"
    }) {
        Some(dir) => optional(Folder::open(&dir))?,
        None => user.as_ref().and_then(|folder| {
            if pi {
                folder.child(".pi").ok()?.child("agent").ok()
            } else {
                folder.child(".claude").ok()
            }
        }),
    };
    let local = optional(project.child(if pi { ".pi" } else { ".claude" }))?;
    let mut visibility = Visibility::default();
    let mut roots = vec![];
    for folder in [config.as_ref(), local.as_ref()].into_iter().flatten() {
        visibility.settings(folder, "settings.json", kind)?;
        if !pi {
            visibility.settings(folder, "settings.local.json", kind)?;
        }
        if let Ok(root) = folder.child("skills") {
            roots.push(root);
        }
    }
    if pi {
        for folder in [Some(&project), user.as_ref()].into_iter().flatten() {
            if let Ok(root) = folder.child(".agents").and_then(|a| a.child("skills")) {
                roots.push(root);
            }
        }
    }
    let mut rows = vec![];
    if !visibility.disabled {
        let mut remaining = 2048;
        for root in roots {
            visit(&root, kind, &visibility, 0, &mut remaining, &mut rows)?;
        }
    }
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn only_visible_local_metadata_is_returned_without_running_an_agent() {
        let root = tempfile::tempdir().unwrap().keep().canonicalize().unwrap();
        let cwd = root.join("project");
        let home = root.join("home");
        let write = |path: &str, text: &str| {
            let path = root.join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        };
        let shared = "---\ndescription: >-\n  Shared\n  tool\n---\nprivate body";
        for path in [
            "project/.agents/skills/team/one/SKILL.md",
            "home/.agents/skills/two/SKILL.md",
            "home/.pi/agent/skills/three/SKILL.md",
            "project/.pi/skills/four/SKILL.md",
            "home/.claude/skills/personal/SKILL.md",
            "project/.claude/skills/disabled/SKILL.md",
            "project/.claude/skills/local/SKILL.md",
            "project/.claude/skills/hidden/SKILL.md",
        ] {
            write(path, shared);
        }
        write(
            "home/.claude/settings.json",
            r#"{"skillOverrides":{"disabled":"off"}}"#,
        );
        write(
            "project/.claude/settings.json",
            r#"{"skillOverrides":{"hidden":"off"}}"#,
        );
        write(
            "project/.claude/settings.local.json",
            r#"{"skillOverrides":{"local":"off"},"env":{"TOKEN":"private"}}"#,
        );
        write(
            "project/.claude/skills/background/SKILL.md",
            "---\nuser-invocable: false\ndescription: hidden\n---\n",
        );
        write(
            "project/.claude/skills/sample/SKILL.md",
            "---\nname: explicit\ndisable-model-invocation: true\ndescription: 'Run me'\n---\nprivate body",
        );
        write(
            "project/.claude/skills/broken/SKILL.md",
            "---\nname: malformed\n",
        );
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(
                home.join(".agents/skills/two"),
                cwd.join(".claude/skills/escape"),
            )
            .unwrap();
        }
        let query = |kind| {
            let mut entry = ProviderConfig {
                kind,
                command: root.join("missing"),
                ..Default::default()
            };
            for (key, dir) in [
                ("HOME", home.clone()),
                ("USERPROFILE", home.clone()),
                ("PI_CODING_AGENT_DIR", home.join(".pi/agent")),
                ("CLAUDE_CONFIG_DIR", home.join(".claude")),
            ] {
                entry.env.insert(key.into(), dir.to_str().unwrap().into());
            }
            let mut rows = read(&entry, &cwd).unwrap();
            rows.sort_by_key(|row| row["name"].to_string());
            rows
        };
        assert_eq!(
            query(Kind::Claude),
            vec![
                json!({"name":"explicit","description":"Run me"}),
                json!({"name":"personal","description":"Shared tool"})
            ]
        );
        assert_eq!(
            query(Kind::Pi),
            ["four", "one", "three", "two"]
                .map(|name| json!({"name":name,"description":"Shared tool"}))
        );
        write(
            "project/.pi/settings.json",
            r#"{"enableSkillCommands":false}"#,
        );
        assert!(query(Kind::Pi).is_empty());
    }
}
