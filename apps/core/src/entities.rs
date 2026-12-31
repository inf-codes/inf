use crate::{
    Core, Error, Result,
    database::{emit, id},
};
use rusqlite::{Connection, OptionalExtension, Params, params};
use serde_json::{Value, json};
use std::{path::Path, process::Command};

const PROJECTS: &str = "SELECT json_object('id',id,'name',name,'path',path) FROM projects";
const WORKSPACES: &str = "SELECT json_object('id',id,'projectId',project_id,'nodeId',node_id,'path',path) FROM workspaces";
const CHATS: &str = "SELECT json_object('id',id,'workspaceId',workspace_id,'title',title,'revision',revision) FROM chats";
const MESSAGES: &str = "SELECT json_object('id',id,'chatId',chat_id,'turnId',turn_id,'role',role,'text',text) FROM messages";
const TURNS: &str = "SELECT json_object('id',id,'chatId',chat_id,'providerId',provider_id,
    'executionNodeId',execution_node_id,'status',status,'question',question,
    'interactionId',interaction_id,'error',error) FROM turns";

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
    let row: String = c.query_row(&format!("{sql} WHERE id=?"), [key], |r| r.get(0))?;
    Ok(serde_json::from_str(&row)?)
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
fn repository(input: &Value) -> Result<(String, String)> {
    let path = Path::new(field(input, "path")?);
    if !path.is_absolute() {
        return Err(Error::invalid("Expected an absolute working directory"));
    }
    let path = path.canonicalize()?;
    let mut cmd = Command::new("git");
    for (name, _) in std::env::vars_os() {
        if name.to_string_lossy().starts_with("GIT_") {
            cmd.env_remove(name);
        }
    }
    let output = cmd
        .arg("-C")
        .arg(&path)
        .args([
            "rev-parse",
            "--path-format=absolute",
            "--show-toplevel",
            "--git-common-dir",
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
    if root != path || lines.next().is_some() || !common.is_dir() {
        return Err(invalid());
    }
    Ok((
        path.to_str().ok_or_else(invalid)?.into(),
        common.to_str().ok_or_else(invalid)?.into(),
    ))
}

impl Core {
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
        Ok(json!({
            "identity":{"networkId":network,"deviceId":device,"nodeId":node},
            "projects":list(&c,PROJECTS,[])?, "workspaces":list(&c,WORKSPACES,[])?,
            "chats":list(&c,CHATS,[])?, "messages":list(&c,MESSAGES,[])?,
            "turns":list(&c,TURNS,[])?, "cursor":cursor,"plugins":self.plugin_info()
        }))
    }

    pub(crate) fn entity(&self, method: &str, p: &Value) -> Result<Value> {
        let db = &self.0.db;
        match method {
            "projects.create" => {
                let (path, common) = repository(p)?;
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
                let (path, common) = repository(p)?;
                db.write(|c|{
                    let expected:String=c.query_row("SELECT git_dir FROM projects WHERE id=?",[project],|r| r.get(0))?;
                    if common!=expected {return Err(Error::new("repository_mismatch","Working tree belongs to a different project"))}
                    if let Some((key,owner))=c.query_row("SELECT id,project_id FROM workspaces WHERE path=?",[&path],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).optional()?{
                        if owner!=project{return Err(Error::new("workspace_conflict","Path already attached to another project"))}
                        return get(c,WORKSPACES,&key);
                    }
                    let key=id();
                    c.execute("INSERT INTO workspaces(id,project_id,node_id,path) SELECT ?,?,node_id,? FROM identity",params![key,project,path])?;
                    let workspace=get(c,WORKSPACES,&key)?;
                    emit(c,"workspace.attached",&workspace)?;
                    Ok(workspace)
                })
            }
            "chats.create" => db.write(|c| {
                let workspace = field(p, "workspaceId")?;
                get(c, WORKSPACES, workspace)?;
                let title = optional(p, "title")?.unwrap_or_default();
                let key = id();
                c.execute(
                    "INSERT INTO chats(id,workspace_id,title) VALUES(?,?,?)",
                    params![key, workspace, title],
                )?;
                let chat = get(c, CHATS, &key)?;
                emit(c, "chat.created", &chat)?;
                Ok(chat)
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
            "chats.get" => get(&*db.read()?, CHATS, field(p, "chatId")?),
            "chats.list" => list(
                &*db.read()?,
                &format!("{CHATS} WHERE ?1 IS NULL OR workspace_id=?1"),
                [optional(p, "workspaceId")?],
            ),
            "messages.list" => list(
                &*db.read()?,
                &format!("{MESSAGES} WHERE chat_id=?"),
                [field(p, "chatId")?],
            ),
            "turns.get" => turn(&*db.read()?, field(p, "turnId")?),
            _ => Err(Error::new("method_not_found", "Unknown entity operation")),
        }
    }
}
