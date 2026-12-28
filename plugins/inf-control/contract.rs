//! The model only sees scoped references and a small projection of the
//! owner's public headers. Neither paths nor arbitrary host methods are input.
use super::{Grant, Runtime, Source, ToolResult, valid};
use crate::chats::{self, Agent, Chat, Edit};
use crate::projects::worktrees;
use inf_codes_sync::{ActionError, Host};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;

const PAGE: usize = 16;
pub(super) const INVALID: &str =
    "Check inf_control arguments. Use only the fields for this action.";
pub(super) const UNAVAILABLE: &str = "Inf Control is unavailable for this turn.";
pub(super) const STALE: &str =
    "The target changed or is unavailable. Check it again before acting.";
pub(super) const AMBIGUOUS: &str =
    "Several targets have this name. Ask the user which one, then use its exact returned ID.";
const NO_MODEL: &str =
    "The provider or model is unavailable for this project. Check providers and models.";

#[derive(Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub(super) enum Command {
    List {
        query: Option<String>,
        archived: Option<bool>,
        project: Option<String>,
        offset: Option<usize>,
    },
    Info {
        chat: Option<String>,
    },
    Projects {
        query: Option<String>,
        offset: Option<usize>,
    },
    Providers {
        query: Option<String>,
        offset: Option<usize>,
    },
    Models {
        provider: Option<String>,
        project: Option<String>,
        query: Option<String>,
        offset: Option<usize>,
    },
    Worktrees {
        project: Option<String>,
        offset: Option<usize>,
    },
    Create {
        title: String,
        project: Option<String>,
        provider: Option<String>,
        model: Option<String>,
        worktree: Option<String>,
    },
    Rename {
        chat: String,
        title: String,
    },
    Open {
        chat: String,
    },
    Pin {
        chat: String,
    },
    Unpin {
        chat: String,
    },
    Archive {
        chat: String,
    },
    Restore {
        chat: String,
    },
    Start {
        title: String,
        message: String,
        project: Option<String>,
        provider: Option<String>,
        model: Option<String>,
        worktree: Option<String>,
    },
    Send {
        chat: String,
        message: String,
    },
    Tasks {
        offset: Option<usize>,
    },
    Reply {
        task: Option<String>,
        message: String,
        // Keep pre-upgrade request keys stable for ordinary replies.
        #[serde(default, rename = "final", skip_serializing_if = "std::ops::Not::not")]
        final_report: bool,
    },
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub(super) struct Project {
    pub id: String,
    pub name: String,
}

impl Project {
    pub fn check(&self, db: &Connection) -> Result<(), ActionError> {
        db.query_row(
            "SELECT 1 FROM projects WHERE id=?1 AND name=?2 AND listed",
            [&self.id, &self.name],
            |_| Ok(()),
        )
        .map_err(|_| ActionError::Unavailable)
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub(super) enum Change {
    Create,
    Edit(Edit),
    Start(String),
    Send {
        message: String,
        task: Option<String>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        final_report: bool,
    },
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub(super) struct Plan {
    pub chat: Chat,
    pub project: Option<Project>,
    pub agent: Option<Agent>,
    pub change: Change,
    pub worktree: Option<worktrees::Plan>,
}

impl Plan {
    pub fn fresh(&self) -> bool {
        matches!(self.change, Change::Start(_) | Change::Create)
    }

    pub fn message(&self) -> Option<&str> {
        match &self.change {
            Change::Start(text) | Change::Send { message: text, .. } => Some(text),
            _ => None,
        }
    }

    pub fn action(&self) -> &'static str {
        match &self.change {
            Change::Create => "create",
            Change::Start(_) => "start",
            Change::Send { task: Some(_), .. } => "reply",
            Change::Send { .. } => "send",
            Change::Edit(Edit::Rename(_)) => "rename",
            Change::Edit(Edit::Pin(true)) => "pin",
            Change::Edit(Edit::Pin(false)) => "unpin",
            Change::Edit(Edit::Archive(true)) => "archive",
            Change::Edit(Edit::Archive(false)) => "restore",
        }
    }
}

pub(super) enum Prepared {
    Replay { result: Value, link: Option<String> },
    Read(Value, Vec<Chat>),
    Open(Chat),
    Change(Box<Plan>),
}

fn unique<T>(mut matches: impl Iterator<Item = T>) -> ToolResult<T> {
    let first = matches.next().ok_or(STALE)?;
    if matches.next().is_some() {
        return Err(AMBIGUOUS);
    }
    Ok(first)
}

fn name(raw: &str) -> ToolResult<String> {
    if raw.chars().any(unsafe_char) {
        return Err(INVALID);
    }
    chats::title(raw).map_err(|_| INVALID)
}

fn unsafe_char(c: char) -> bool {
    c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

fn message(raw: &str) -> ToolResult<String> {
    if raw.trim().is_empty()
        || !chats::prompt_fits(raw, false)
        || raw
            .chars()
            .any(|c| unsafe_char(c) && !matches!(c, '\n' | '\r' | '\t'))
    {
        return Err(INVALID);
    }
    Ok(raw.to_owned())
}

pub(super) fn page(kind: &str, rows: Vec<Value>, offset: Option<usize>) -> Value {
    let total = rows.len();
    let offset = offset.unwrap_or_default().min(total);
    let upto = (offset + PAGE).min(total);
    json!({ "kind":kind, "items": &rows[offset..upto], "total":total,
        "nextOffset":(upto < total).then_some(upto) })
}

fn filter(query: &Option<String>) -> ToolResult<impl Fn(&str) -> bool> {
    let query = query.as_deref().unwrap_or("").trim().to_lowercase();
    if query.chars().count() > 240 || query.chars().any(unsafe_char) {
        return Err(INVALID);
    }
    Ok(move |text: &str| query.is_empty() || text.to_lowercase().contains(&query))
}

impl Grant {
    pub fn reference(&self, kind: &str, id: &str) -> String {
        format!("{kind}/{}/{}/{id}", self.node, &self.scope[..16])
    }
}

pub(super) struct Index<'a> {
    pub grant: &'a Grant,
    pub chats: Vec<Chat>,
    pub projects: Vec<Project>,
    providers: Vec<Value>,
    turns: BTreeMap<String, Value>,
}

impl<'a> Index<'a> {
    pub fn read(host: &Host, grant: &'a Grant) -> ToolResult<Self> {
        grant.check(host).map_err(|_| UNAVAILABLE)?;
        let view = host.subscribe();
        let data = &view.borrow().plugins;
        let providers = data.get("providers").ok_or(UNAVAILABLE)?;
        let items = providers["items"].as_array().ok_or(UNAVAILABLE)?;
        let providers_list = items
            .iter()
            .filter(|item| item["enabled"] == true && item["available"] == true)
            .map(|item| json!({"id":item["id"], "name":item["name"], "kind":item["kind"]}))
            .collect();
        let turns = providers["turns"]
            .as_object()
            .into_iter()
            .flatten()
            .map(|(id, row)| {
                let status = json!({
                    "provider": row["provider"], "model": row["model"], "status": row["status"]
                });
                (id.clone(), status)
            })
            .collect();
        Ok(Self {
            grant,
            chats: serde_json::from_value(data.get("chats").ok_or(UNAVAILABLE)?.clone())
                .map_err(|_| UNAVAILABLE)?,
            projects: serde_json::from_value(data.get("projects").ok_or(UNAVAILABLE)?.clone())
                .map_err(|_| UNAVAILABLE)?,
            providers: providers_list,
            turns,
        })
    }

    pub fn chat(&self, id: &str) -> ToolResult<&Chat> {
        self.chats.iter().find(|c| c.id == id).ok_or(STALE)
    }

    fn target(&self, current: &str, target: &str) -> ToolResult<&Chat> {
        if target == "current" {
            return self.chat(current);
        }
        let title = name(target)?.to_lowercase();
        unique(self.chats.iter().filter(|row| {
            if target.starts_with("chat/") {
                self.grant.reference("chat", &row.id) == target
            } else {
                row.title.to_lowercase() == title
            }
        }))
    }

    pub fn project_by_id(&self, id: Option<&str>) -> Option<&Project> {
        self.projects.iter().find(|p| Some(p.id.as_str()) == id)
    }

    fn project(&self, current: &Chat, request: &Option<String>) -> ToolResult<Option<Project>> {
        let target = request.as_deref().unwrap_or("current");
        if target == "none" {
            return Ok(None);
        }
        if target == "current" {
            return current
                .project_id
                .as_deref()
                .map(|id| self.project_by_id(Some(id)).cloned().ok_or(STALE))
                .transpose();
        }
        let title = name(target)?.to_lowercase();
        unique(
            self.projects
                .iter()
                .filter(|row| {
                    if target.starts_with("project/") {
                        self.grant.reference("project", &row.id) == target
                    } else {
                        row.name.to_lowercase() == title
                    }
                })
                .cloned(),
        )
        .map(Some)
    }

    pub fn agent(&self, chat: &Chat) -> Option<Agent> {
        let Some(turn) = self.turns.get(&chat.id) else {
            return chat.initial_agent.clone();
        };
        Some(Agent {
            provider: turn["provider"].as_str()?.into(),
            model: turn["model"].as_str().map(String::from),
        })
    }

    pub fn summary(&self, chat: &Chat) -> Value {
        let agent = self.agent(chat);
        let project = self.project_by_id(chat.project_id.as_deref());
        json!({
            "id":self.grant.reference("chat", &chat.id),
            "title":chat.title, "messageCount":chat.message_count, "updatedAt":chat.updated_at,
            "projectId":project.map(|p| self.grant.reference("project", &p.id)),
            "project":project.map(|p| &p.name),
            "pinned":chat.pinned, "archived":chat.archived,
            "provider":agent.as_ref().map(|a| &a.provider), "model":agent.and_then(|a| a.model),
            "status":self.turns.get(&chat.id).map(|t| &t["status"]),
        })
    }

    pub fn prepare(
        &self,
        runtime: &Runtime,
        host: &Host,
        source: &Source,
        input: &Command,
    ) -> ToolResult<Prepared> {
        use Command::*;
        let current = self.chat(&source.chat)?;
        let trees = || {
            source
                .worktrees
                .as_ref()
                .ok_or("Worktrees is disabled on this computer.")
        };
        let target = |value: &str| self.target(&current.id, value);
        let read = |result| Ok(Prepared::Read(result, vec![]));
        let edit = |value: &str, edit| {
            let chat = target(value)?.clone();
            Ok(Prepared::Change(Box::new(Plan {
                project: self.project_by_id(chat.project_id.as_deref()).cloned(),
                chat,
                change: Change::Edit(edit),
                worktree: None,
                agent: None,
            })))
        };
        // A message wakes only its two endpoints. It never gives a worker
        // access to unrelated chats or another project's model catalog.
        if source.task.is_some()
            && !matches!(input, Tasks { .. } | Reply { .. } | Info { chat: None })
            && !matches!(input, Info {chat: Some(id)} if id == "current")
        {
            return Err("This is an assigned task. Use reply to address its sender.");
        }
        match input {
            Info { chat } => {
                let row = target(chat.as_deref().unwrap_or("current"))?;
                Ok(Prepared::Read(
                    page("chats", vec![self.summary(row)], None),
                    vec![row.clone()],
                ))
            }
            List {
                query,
                archived,
                project,
                offset,
            } => {
                let matches = filter(query)?;
                let selected = if project.is_some() {
                    self.project(current, project)?
                } else {
                    None
                };
                let rows = self
                    .chats
                    .iter()
                    .filter(|row| {
                        let folder = self.project_by_id(row.project_id.as_deref());
                        archived.is_none_or(|value| row.archived == value)
                            && (project.is_none()
                                || row.project_id.as_ref() == selected.as_ref().map(|p| &p.id))
                            && (matches(&row.title)
                                || matches(&self.grant.reference("chat", &row.id))
                                || folder.is_some_and(|p| matches(&p.name)))
                    })
                    .collect::<Vec<_>>();
                let seen = rows
                    .iter()
                    .skip(offset.unwrap_or_default())
                    .take(PAGE)
                    .map(|c| (*c).clone())
                    .collect();
                let result = page(
                    "chats",
                    rows.into_iter().map(|c| self.summary(c)).collect(),
                    *offset,
                );
                Ok(Prepared::Read(result, seen))
            }
            Projects { query, offset } => {
                let matches = filter(query)?;
                read(page(
                    "projects",
                    self.projects
                        .iter()
                        .filter(|p| {
                            matches(&p.name) || matches(&self.grant.reference("project", &p.id))
                        })
                        .map(|p| json!({"id":self.grant.reference("project",&p.id),"name":p.name}))
                        .collect(),
                    *offset,
                ))
            }
            Providers { query, offset } => {
                let matches = filter(query)?;
                read(page(
                    "providers",
                    self.providers
                        .iter()
                        .filter(|item| {
                            ["id", "name"]
                                .iter()
                                .any(|key| item[*key].as_str().is_some_and(&matches))
                        })
                        .cloned()
                        .collect(),
                    *offset,
                ))
            }
            Models {
                provider,
                project,
                query,
                offset,
            } => {
                let project = self.project(current, project)?;
                let provider = provider.as_deref().unwrap_or(&source.agent.provider);
                let matches = filter(query)?;
                let models = runtime.control_models(provider, project.as_ref())?;
                read(page(
                    "models",
                    models
                        .into_iter()
                        .filter(|item| {
                            ["id", "name"]
                                .iter()
                                .any(|key| item[*key].as_str().is_some_and(&matches))
                        })
                        .collect(),
                    *offset,
                ))
            }
            Worktrees { project, offset } => {
                let project = self.project(current, project)?.ok_or(STALE)?;
                read(page(
                    "worktrees",
                    trees()?
                        .list(&runtime.store, host, &project.id)
                        .map_err(|_| STALE)?,
                    *offset,
                ))
            }
            Create {
                title,
                project,
                provider,
                model,
                worktree,
            }
            | Start {
                title,
                project,
                provider,
                model,
                worktree,
                ..
            } => {
                let title = name(title)?;
                let project = self.project(current, project)?;
                let mut agent = Agent {
                    provider: provider
                        .clone()
                        .unwrap_or_else(|| source.agent.provider.clone()),
                    model: model.clone().or_else(|| {
                        provider
                            .as_ref()
                            .is_none_or(|p| p == &source.agent.provider)
                            .then(|| source.agent.model.clone())
                            .flatten()
                    }),
                };
                let change = if let Start { message: text, .. } = input {
                    Change::Start(message(text)?)
                } else {
                    Change::Create
                };
                if !self.providers.iter().any(|p| p["id"] == agent.provider) {
                    return Err(NO_MODEL);
                }
                if agent != source.agent
                    || model.is_some()
                    || project.as_ref().map(|p| &p.id) != current.project_id.as_ref()
                    || (agent.model.is_none()
                        && (matches!(change, Change::Start(_)) || worktree.is_some()))
                {
                    runtime.validate_agent(&mut agent, project.as_ref())?;
                }
                let tree = worktree.as_ref().map(|key| {
                    let project = project.as_ref().ok_or(STALE)?;
                    trees()?.plan(&runtime.store, host, &project.id, key)
                        .map_err(|_| "Check Worktrees, the Git project, branch name and destination.")
                }).transpose()?;
                let chat = chats::new_chat(
                    &title,
                    project.as_ref().map(|p| p.id.clone()),
                    Some(agent.clone()),
                )
                .map_err(|_| INVALID)?;
                Ok(Prepared::Change(Box::new(Plan {
                    chat,
                    project,
                    agent: Some(agent),
                    change,
                    worktree: tree,
                })))
            }
            Send {
                chat,
                message: text,
            } => {
                let row = target(chat)?;
                let agent = self
                    .agent(row)
                    .or_else(|| (row.message_count == 0).then(|| source.agent.clone()))
                    .ok_or(NO_MODEL)?;
                self.delivery(current, row, agent, message(text)?, None, false)
            }
            Reply {
                task,
                message: text,
                final_report,
            } => {
                if *final_report && (source.task.is_none() || source.coordinator) {
                    return Err(INVALID);
                }
                let (task, recipient) = runtime.destination(source, task.as_deref())?;
                let row = self.chat(&recipient.id)?;
                recipient
                    .check(row, self.agent(row).as_ref())
                    .map_err(|_| STALE)?;
                self.delivery(
                    current,
                    row,
                    recipient.agent,
                    message(text)?,
                    Some(task),
                    *final_report,
                )
            }
            Tasks { offset } => read(runtime.control_tasks(source, *offset)?),
            Open { chat } => Ok(Prepared::Open(target(chat)?.clone())),
            Rename { chat, title } => edit(chat, Edit::Rename(name(title)?)),
            Pin { chat } => edit(chat, Edit::Pin(true)),
            Unpin { chat } => edit(chat, Edit::Pin(false)),
            Archive { chat } => edit(chat, Edit::Archive(true)),
            Restore { chat } => edit(chat, Edit::Archive(false)),
        }
    }

    fn delivery(
        &self,
        current: &Chat,
        row: &Chat,
        agent: Agent,
        text: String,
        task: Option<String>,
        final_report: bool,
    ) -> ToolResult<Prepared> {
        if row.id == current.id
            || row.archived
            || !self.providers.iter().any(|p| p["id"] == agent.provider)
        {
            return Err(STALE);
        }
        let project = row
            .project_id
            .as_deref()
            .map(|id| self.project_by_id(Some(id)).cloned().ok_or(STALE))
            .transpose()?;
        Ok(Prepared::Change(Box::new(Plan {
            chat: row.clone(),
            project,
            agent: Some(agent),
            worktree: None,
            change: Change::Send {
                message: text,
                task,
                final_report,
            },
        })))
    }
}

impl Runtime {
    fn control_models(&self, provider: &str, project: Option<&Project>) -> ToolResult<Vec<Value>> {
        if !valid(provider, 64) {
            return Err(NO_MODEL);
        }
        let result = self
            .query(
                "models",
                super::super::CatalogQuery {
                    id: provider.into(),
                    chat_id: None,
                    project_id: project.map(|p| p.id.clone()),
                },
            )
            .map_err(|_| NO_MODEL)?;
        Ok(result
            .as_array()
            .ok_or(NO_MODEL)?
            .iter()
            .filter_map(|row| {
                let id = row["id"].as_str().filter(|id| valid(id, 256))?;
                let label = row["name"].as_str().filter(|s| valid(s, 256)).unwrap_or(id);
                Some(json!({"id":id,"name":label,"default":row["default"] == true}))
            })
            .collect())
    }

    pub(super) fn validate_agent(
        &self,
        agent: &mut Agent,
        project: Option<&Project>,
    ) -> ToolResult<()> {
        let models = self.control_models(&agent.provider, project)?;
        if let Some(id) = &agent.model {
            if !models.iter().any(|m| m["id"] == *id) {
                return Err(NO_MODEL);
            }
        } else {
            let selected = models
                .iter()
                .find(|m| m["default"] == true)
                .or_else(|| (models.len() == 1).then(|| &models[0]))
                .ok_or(NO_MODEL)?;
            agent.model = selected["id"].as_str().map(String::from);
        }
        Ok(())
    }
}
