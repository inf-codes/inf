use crate::{
    Core, Error, Result,
    database::{emit, id},
};
use rusqlite::{Connection, OptionalExtension, Params, params};
use serde_json::{Value, json};
use std::{path::Path, process::Command};

const PROJECTS: &str = "SELECT json_object('id',id,'name',name,'path',path) FROM projects";
const WORKSPACES: &str =
    "SELECT json_object('id',id,'projectId',project_id,'nodeId',node_id,'path',path,
 'isWorktree',json(iif(is_worktree,'true','false'))) FROM workspaces";
const CHATS: &str =
    "SELECT json_patch(json_object('id',id,'workspaceId',workspace_id,'title',title,'revision',revision,
  'pinned',json(iif(pinned,'true','false')),'archived',json(iif(archived,'true','false')),
  'updatedAt',updated_at,'createdAt',created_at),json_object('parentChatId',parent_chat_id))
  FROM chats WHERE deleted=0";
const MESSAGES: &str =
    "SELECT json_object('id',id,'chatId',chat_id,'turnId',turn_id,'role',role,'text',text)
  FROM messages WHERE chat_id IN (SELECT id FROM chats WHERE deleted=0)";
// Snapshots carry attachment metadata only. Bytes are fetched per turn.
const TURNS: &str = "SELECT json_patch(json_object('id',id,'chatId',chat_id,'providerId',provider_id,
    'executionNodeId',execution_node_id,'initiator',initiator,'status',status,'question',question,'createdAt',created_at,
    'interactionId',interaction_id,'error',error,
    'model',json_extract(options,'$.model'),'effort',json_extract(options,'$.effort'),
    'permission',json_extract(options,'$.permission'),'promptMode',json_extract(options,'$.promptMode'),
    'sessionOptions',json_extract(options,'$.sessionOptions'),'serviceTier',json_extract(options,'$.serviceTier'),
    'retryOf',json_extract(options,'$.retryOf'),
    'attachmentsChunked',json(iif(json_type(options,'$.attachments[0].uploadId') IS NOT NULL,'true','false')),
    'attachments',json((SELECT json_group_array(json_object('name',value->>'name','mime',value->>'mime'))
        FROM json_each(turns.options,'$.attachments'))),
    'images',json(coalesce(report->'images',
        (SELECT json_group_array(json_object('name',value->>'name','mime',value->>'mime'))
         FROM json_each(turns.images))))),
    iif(octet_length(images)>=3600000, json_set(report,'$.imagesChunked',json('true')), report))
    FROM turns WHERE chat_id IN (SELECT id FROM chats WHERE deleted=0)";

fn list(c: &Connection, sql: &str, params: impl Params) -> Result<Value> {
    let mut stmt = c.prepare(&format!("{sql} ORDER BY rowid"))?;
    let mut rows = stmt.query(params)?;
    let mut items = Vec::new();
    while let Some(row) = rows.next()? {
        items.push(serde_json::from_str(&row.get::<_, String>(0)?)?);
    }
    Ok(Value::Array(items))
}

fn get(c: &Connection, sql: &str, key: &str) -> Result<Value> {
    let join = if matches!(sql, CHATS | TURNS | MESSAGES) {
        "AND"
    } else {
        "WHERE"
    };
    let row: String = c.query_row(&format!("{sql} {join} id=?"), [key], |r| r.get(0))?;
    Ok(serde_json::from_str(&row)?)
}

pub(crate) fn chat(c: &Connection, key: &str) -> Result<Value> {
    get(c, CHATS, key)
}

pub(crate) fn turn(c: &Connection, key: &str) -> Result<Value> {
    get(c, TURNS, key)
}

pub(crate) fn field<'a>(input: &'a Value, key: &str) -> Result<&'a str> {
    input[key]
        .as_str()
        .filter(|s| !s.trim().is_empty() && s.len() <= 256 * 1024)
        .ok_or_else(|| Error::invalid(format!("Expected non-empty string '{key}' up to 256 KiB")))
}

fn optional<'a>(input: &'a Value, key: &str) -> Result<Option<&'a str>> {
    input.get(key).map(|_| field(input, key)).transpose()
}

// Only inspect working-copy metadata. A linked worktree shares its common
// directory with the main checkout, but has its own canonical root.
fn git() -> Command {
    let mut cmd = Command::new("git");
    for (name, _) in std::env::vars_os() {
        if name.to_string_lossy().starts_with("GIT_") {
            cmd.env_remove(name);
        }
    }
    cmd
}

fn repository(input: &Value) -> Result<(String, String, bool)> {
    let path = Path::new(field(input, "path")?);
    if !path.is_absolute() {
        return Err(Error::invalid("Expected an absolute working directory"));
    }
    let path = path.canonicalize()?;
    let output = git()
        .arg("-C")
        .arg(&path)
        .args([
            "rev-parse",
            "--path-format=absolute",
            "--show-toplevel",
            "--git-common-dir",
            "--absolute-git-dir",
        ])
        .output()?;
    let invalid = || {
        Error::new(
            "invalid_repository",
            "Select the root of a local Git working tree",
        )
    };
    if !output.status.success() {
        return Err(invalid());
    }
    let stdout = std::str::from_utf8(&output.stdout).map_err(|_| invalid())?;
    let mut lines = stdout.lines();
    let root = Path::new(lines.next().ok_or_else(invalid)?).canonicalize()?;
    let common = Path::new(lines.next().ok_or_else(invalid)?).canonicalize()?;
    let git_dir = Path::new(lines.next().ok_or_else(invalid)?).canonicalize()?;
    if root != path || lines.next().is_some() || !common.is_dir() {
        return Err(invalid());
    }
    Ok((
        path.to_str().ok_or_else(invalid)?.into(),
        common.to_str().ok_or_else(invalid)?.into(),
        git_dir != common,
    ))
}

struct History {
    turns: Vec<Value>,
    messages: Vec<Value>,
    oldest: Option<String>,
}

// Slice on turn boundaries so approvals, tool output and replies travel together.
// A page is limited by its serialized size as well as by row count.
fn history(c: &Connection, chat: Option<&str>, before: i64, limit: usize) -> Result<History> {
    let filter = if chat.is_some() {
        " AND chat_id=?2"
    } else {
        ""
    };
    let mut query =
        c.prepare_cached(&format!("{TURNS} AND rowid<?1{filter} ORDER BY rowid DESC"))?;
    let mut rows = if let Some(id) = chat {
        query.query(params![before, id])?
    } else {
        query.query([before])?
    };
    let mut messages = Vec::new();
    let mut turns = Vec::new();
    let mut oldest = None;
    let mut bytes = 0;
    let mut message_query =
        c.prepare_cached(&format!("{MESSAGES} AND turn_id=? ORDER BY rowid DESC"))?;
    while let Some(row) = rows.next()? {
        let raw: String = row.get(0)?;
        let item: Value = serde_json::from_str(&raw)?;
        let id = field(&item, "id")?;
        if turns.len() >= limit {
            oldest = Some(id.to_owned());
            break;
        }
        let mut group = message_query
            .query_map([id], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let size = raw.len() + group.iter().map(|m| m.len() + 1).sum::<usize>() + 1;
        if !turns.is_empty() && bytes + size > 2 * 1024 * 1024 {
            oldest = Some(id.to_owned());
            break;
        }
        bytes += size;
        for data in group.drain(..) {
            messages.push(serde_json::from_str::<Value>(&data)?)
        }
        turns.push(item);
    }
    turns.reverse();
    messages.reverse();
    Ok(History {
        turns,
        messages,
        oldest,
    })
}

impl Core {
    fn permits_worktree(&self, root: &str, common: &str) -> bool {
        let scratch = self.0.resources.workspace_root().join("scratch");
        !Path::new(root).starts_with(&scratch) && !Path::new(common).starts_with(&scratch)
    }

    fn create_worktree(&self, input: &Value) -> Result<Value> {
        let project_id = field(input, "projectId")?;
        let slug = field(input, "slug")?;
        if input.as_object().is_none_or(|o| o.len() != 2)
            || slug.len() > 63
            || slug.starts_with('-')
            || slug.ends_with('-')
            || !slug
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
        {
            return Err(Error::invalid(
                "Expected projectId and a short lowercase worktree slug",
            ));
        }
        let (root, expected): (String, String) = self.0.db.read()?.query_row(
            "SELECT path, git_dir FROM projects WHERE id=?",
            [project_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        if !self.permits_worktree(&root, &expected) {
            return Err(Error::invalid("Scratch projects cannot create worktrees"));
        }
        let (path, common, _) = repository(&json!({"path":root}))?;
        if path != root || common != expected || Path::new(&root).file_name().is_none() {
            return Err(Error::new(
                "repository_mismatch",
                "The project working tree changed",
            ));
        }
        let destination = format!("{root}-{slug}");
        if Path::new(&destination).try_exists()? || Path::new(&destination).is_symlink() {
            return Err(Error::new(
                "workspace_conflict",
                "Worktree destination already exists",
            ));
        }
        // Never reuse a branch or replace a directory, even on retries. Leave
        // any failed Git operation for inspection instead of removing data.
        let result = git()
            .env("GIT_TERMINAL_PROMPT", "0")
            .args([
                "-C",
                &root,
                "-c",
                "core.hooksPath=/dev/null",
                "worktree",
                "add",
                "--no-track",
                "-b",
                &format!("inf/{slug}"),
                "--",
                &destination,
                "HEAD",
            ])
            .output()?;
        if !result.status.success() {
            return Err(Error::new(
                "git_error",
                "Could not create a new worktree and branch",
            ));
        }
        self.entity(
            "workspaces.attach",
            &json!({"projectId":project_id,"path":destination}),
        )
    }

    pub(crate) fn snapshot(&self) -> Result<Value> {
        let c = self.0.db.read()?;
        let (network, device, node): (String, String, String) = c.query_row(
            "SELECT network_id,device_id,node_id FROM identity",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        let cursor = c.query_row("SELECT coalesce(max(seq),0) FROM events", [], |r| {
            r.get::<_, i64>(0)
        })?;
        let mut page = history(&c, None, i64::MAX, 100)?;
        let mut chats = list(&c, CHATS, [])?;
        if let Some(cutoff) = page.oldest
            && let Some(entries) = chats.as_array_mut()
        {
            // Other chats may fill the history budget while a tool is waiting
            // for input. A live turn is always the last turn in its chat.
            let boundary: i64 =
                c.query_row("SELECT rowid FROM turns WHERE id=?", [cutoff], |row| {
                    row.get(0)
                })?;
            let active = "status IN ('running','waiting_for_input')";
            let mut live = c.prepare_cached(&format!(
                "{TURNS} AND rowid<=? AND {active} ORDER BY rowid DESC"
            ))?;
            let mut older_turns = Vec::new();
            let mut older_messages = Vec::new();
            let mut messages =
                c.prepare_cached(&format!("{MESSAGES} AND turn_id=? ORDER BY rowid DESC"))?;
            for raw in live.query_map([boundary], |row| row.get::<_, String>(0))? {
                let item: Value = serde_json::from_str(&raw?)?;
                for row in
                    messages.query_map([field(&item, "id")?], |row| row.get::<_, String>(0))?
                {
                    older_messages.push(serde_json::from_str::<Value>(&row?)?);
                }
                older_turns.push(item);
            }
            page.turns.splice(0..0, older_turns.into_iter().rev());
            page.messages.splice(0..0, older_messages.into_iter().rev());
            let mut query = c.prepare_cached(&format!(
                "SELECT 1 FROM turns WHERE chat_id=? AND rowid<=? AND NOT ({active}) LIMIT 1"
            ))?;
            for chat in entries {
                if query.exists(params![field(chat, "id")?, boundary])? {
                    chat["hasMore"] = json!(true);
                }
            }
        }
        // The client must not infer the private scratch repository from a
        // display name. Keep git_dir local and recheck the project on create.
        let projects = c
            .prepare_cached("SELECT id,name,path,git_dir FROM projects ORDER BY rowid")?
            .query_map([], |row| {
                let root: String = row.get(2)?;
                let common: String = row.get(3)?;
                Ok(json!({
                    "id":row.get::<_, String>(0)?, "name":row.get::<_, String>(1)?,
                    "path":root, "canCreateWorktree": self.permits_worktree(&root, &common)
                }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let snapshot = json!({
            "identity":{"networkId":network,"deviceId":device,"nodeId":node},
            "official":self.0.official.status(),
            "viewsRevision":crate::views::revision(&c)?,
            "projects":projects, "workspaces":list(&c,WORKSPACES,[])?,
            "chats":chats,"messages":page.messages,"turns":page.turns, "cursor":cursor,"plugins":self.plugin_info(&c)?
        });
        Ok(snapshot)
    }

    pub(crate) fn entity(&self, method: &str, p: &Value) -> Result<Value> {
        let db = &self.0.db;
        match method {
            "projects.list" => list(&*db.read()?, PROJECTS, []),
            "workspaces.list" => list(
                &*db.read()?,
                &format!("{WORKSPACES} WHERE (?1 IS NULL OR project_id=?1)"),
                [optional(p, "projectId")?],
            ),
            "workspaces.create" => self.create_worktree(p),
            "projects.scratch" => {
                // Use a private, persistent working tree. Never initialize the
                // user's current directory or write into a selected checkout.
                let path = self.0.resources.workspace_root().join("scratch");
                crate::database::private_directory(&path)?;
                let git_dir = path.join(".git");
                if !git_dir.try_exists()? && !git_dir.is_symlink() {
                    let result = git()
                        .arg("-C")
                        .arg(&path)
                        .args(["init", "--quiet", "--template="])
                        .output()?;
                    if !result.status.success() {
                        return Err(Error::new("git_error", "Could not prepare scratch folder"));
                    }
                }
                if git_dir.is_symlink() || !git_dir.is_dir() {
                    return Err(Error::invalid("Invalid scratch repository"));
                }
                self.entity(
                    "projects.create",
                    &json!({"path":path,"name":field(p,"name")?}),
                )
            }
            "projects.create" => {
                let (path, common, _) = repository(p)?;
                let name = optional(p, "name")?.unwrap_or_else(|| {
                    path.rsplit(std::path::MAIN_SEPARATOR)
                        .next()
                        .unwrap_or(&path)
                });
                db.write(|c| {
                    if let Some(key) = c
                        .query_row("SELECT id FROM projects WHERE git_dir=?", [&common], |r| {
                            r.get::<_, String>(0)
                        })
                        .optional()?
                    {
                        return get(c, PROJECTS, &key);
                    }
                    let key = id();
                    c.execute(
                        "INSERT INTO projects(id,name,path,git_dir) VALUES(?,?,?,?)",
                        params![key, name, path, common],
                    )?;
                    let project = get(c, PROJECTS, &key)?;
                    emit(c, "project.created", &project)?;
                    Ok(project)
                })
            }
            "workspaces.attach" => {
                let project = field(p, "projectId")?;
                let (path, common, linked) = repository(p)?;
                db.write(|c| {
                    let expected: String = c.query_row("SELECT git_dir FROM projects WHERE id=?", [project], |r| r.get(0))?;
                    if common != expected {
                        return Err(Error::new("repository_mismatch", "Working tree belongs to a different project"));
                    }
                    let prior = c.query_row(
                        "SELECT id,project_id,is_worktree FROM workspaces WHERE path=?", [&path],
                        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, bool>(2)?))
                    ).optional()?;
                    let key = if let Some((key,owner,was_linked)) = prior {
                        if owner != project {
                            return Err(Error::new("workspace_conflict","Path already attached to another project"));
                        }
                        if linked == was_linked {
                            return get(c,WORKSPACES,&key);
                        }
                        c.execute("UPDATE workspaces SET is_worktree=? WHERE id=?", params![linked,key])?;
                        key
                    } else {
                        let key = id();
                        c.execute("INSERT INTO workspaces(id,project_id,node_id,path,is_worktree) SELECT ?,?,node_id,?,? FROM identity",params![key,project,path,linked])?;
                        key
                    };
                    let workspace = get(c,WORKSPACES,&key)?;
                    emit(c,"workspace.attached",&workspace)?;
                    Ok(workspace)
                })
            }
            "chats.create" | "chats.createChild" => db.write(|c| {
                let workspace = field(p, "workspaceId")?;
                let parent = optional(p, "parentChatId")?;
                if (method == "chats.createChild") != parent.is_some() {
                    return Err(Error::invalid("Unexpected or missing parentChatId"));
                }
                let title = optional(p, "title")?.unwrap_or_default();
                let operation = optional(p, "operationId")?;
                let initiator = optional(p, "initiator")?.unwrap_or_default();
                // A retry can arrive after the parent has been archived or deleted.
                if let Some(op) = operation
                    && let Some((existing, original)) = c
                        .query_row(
                            "SELECT chat_id,title FROM chat_creations WHERE initiator=? AND operation_id=?",
                            params![initiator, op],
                            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                        )
                        .optional()?
                {
                    let current = chat(c, &existing)?;
                    if current["workspaceId"] != workspace
                        || current["parentChatId"].as_str() != parent
                        || original != title
                    {
                        return Err(Error::new("operation_conflict", "Chat request changed"));
                    }
                    return Ok(current);
                }
                if let Some(parent_id) = parent {
                    let active = c
                        .prepare("SELECT 1 FROM chats WHERE id=? AND workspace_id=? AND deleted=0 AND archived=0")?
                        .exists(params![parent_id, workspace])?;
                    if !active {
                        return Err(Error::invalid("Expected an active parent chat in this workspace"));
                    }
                } else {
                    get(c, WORKSPACES, workspace)?;
                }
                let key = id();
                c.execute(
                    "INSERT INTO chats(id,workspace_id,title,parent_chat_id) VALUES(?,?,?,?)",
                    params![key, workspace, title, parent],
                )?;
                if let Some(op) = operation {
                    c.execute(
                        "INSERT INTO chat_creations VALUES(?,?,?,?)",
                        params![initiator, op, key, title],
                    )?;
                }
                let created = chat(c, &key)?;
                emit(c, "chat.created", &created)?;
                Ok(created)
            }),
            "chats.rename" => db.write(|c| {
                let key = field(p, "chatId")?;
                let revision = p["expectedRevision"]
                    .as_i64()
                    .ok_or_else(|| Error::invalid("Missing expectedRevision"))?;
                let n = c.execute(
                    "UPDATE chats SET title=?,revision=revision+1 WHERE id=? AND revision=?",
                    params![field(p, "title")?, key, revision],
                )?;
                let chat = get(c, CHATS, key)?;
                if n == 0 {
                    return Err(Error::new("revision_conflict", "Chat has changed"));
                }
                emit(c, "chat.renamed", &chat)?;
                Ok(chat)
            }),
            "chats.update" => self.update_chat(p),
            "turns.attachments" => self.attachments(p),
            "turns.queued" => list(
                &*db.read()?,
                "SELECT json_object('id',id,'text',input,'providerId',provider_id,
                        'paused',json(CASE WHEN paused THEN 'true' ELSE 'false' END))
                 FROM pending_turns WHERE chat_id=?",
                [field(p, "chatId")?],
            ),
            "turns.dequeue" => self.dequeue(p),
            "chats.get" => get(&*db.read()?, CHATS, field(p, "chatId")?),
            "chats.list" => list(
                &*db.read()?,
                &format!("{CHATS} AND (?1 IS NULL OR workspace_id=?1)"),
                [optional(p, "workspaceId")?],
            ),
            "messages.page"=>{
                let c=db.read()?;
                let key=field(p,"chatId")?;
                chat(&c,key)?;
                let limit=match p.get("limit"){Some(v)=>v.as_u64().filter(|n|(1..=100).contains(n)).ok_or_else(||Error::invalid("Limit must be 1 to 100"))?,None=>20};
                let before=if let Some(cursor)=optional(p,"beforeTurnId")?{
                    c.query_row("SELECT rowid FROM turns WHERE id=? AND chat_id=?",params![cursor,key],|r|r.get(0))?
                }else{i64::MAX};
                let page=history(&c,Some(key),before,limit as usize)?;
                Ok(json!({"turns":page.turns,"messages":page.messages,"hasMore":page.oldest.is_some()}))
            }
            "messages.list" => list(
                &*db.read()?,
                &format!("{MESSAGES} AND chat_id=?"),
                [field(p, "chatId")?],
            ),
            "turns.get" => crate::turns::receipt(&*db.read()?, field(p, "turnId")?),
            "turns.last" => {
                let c = db.read()?;
                let chat_id = field(p, "chatId")?;
                chat(&c, chat_id)?;
                let key: Option<String> = c.query_row(
                    "SELECT id FROM turns WHERE chat_id=? ORDER BY rowid DESC LIMIT 1",
                    [chat_id], |r| r.get(0),
                ).optional()?;
                key.map_or(Ok(Value::Null), |id| turn(&c, &id))
            }
            _ => Err(Error::new("method_not_found", "Unknown entity operation")),
        }
    }
}
