//! Transactional chat metadata, immutable branch history and typed turn data.
use crate::{
    Core, Error, Result,
    database::{emit, id},
    entities::{chat, field, turn},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::{Duration, Instant};

pub(crate) mod uploads;

const IMAGE_CHUNK: usize = 1024 * 1024;
const IMAGE_LIMIT: usize = 24 * IMAGE_CHUNK;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Attachment<'a> {
    name: String,
    mime: &'a str,
    data: &'a str,
}

fn validate_name(name: &str) -> Result<()> {
    if name.trim().is_empty()
        || name.len() > 512
        || name.contains(['/', '\\'])
        || name.chars().any(char::is_control)
    {
        return Err(Error::invalid("Invalid attachment name"));
    }
    Ok(())
}

fn valid_image(mime: &str, bytes: &[u8]) -> bool {
    match mime {
        "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/jpeg" => bytes.starts_with(&[0xff, 0xd8, 0xff]),
        "image/webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
        _ => false,
    }
}

fn validate_file(file: &Value, image_only: bool) -> Result<usize> {
    let file = Attachment::deserialize(file)?;
    validate_name(&file.name)?;
    let bytes = STANDARD
        .decode(file.data)
        .map_err(|_| Error::invalid("Invalid attachment encoding"))?;
    let valid = match file.mime {
        "text/plain" if !image_only => {
            !bytes.is_empty() && std::str::from_utf8(&bytes).is_ok() && !bytes.contains(&0)
        }
        _ => valid_image(file.mime, &bytes),
    };
    if !valid {
        return Err(Error::invalid("Invalid attachment type or contents"));
    }
    Ok(bytes.len())
}

// A caller that inspected a conversation can bind a subsequent write to the
// same last turn. Run this inside the transaction performing the mutation.
pub(crate) fn check_position(c: &rusqlite::Connection, chat_id: &str, p: &Value) -> Result<()> {
    let Some(value) = p.get("expectedLastTurnId") else {
        return Ok(());
    };
    let expected = if value.is_null() {
        None
    } else {
        Some(field(p, "expectedLastTurnId")?)
    };
    let actual: Option<String> = c
        .query_row(
            "SELECT id FROM turns WHERE chat_id=? ORDER BY rowid DESC LIMIT 1",
            [chat_id],
            |row| row.get(0),
        )
        .optional()?;
    if expected != actual.as_deref() {
        return Err(Error::new("revision_conflict", "Conversation has advanced"));
    }
    Ok(())
}

pub(crate) fn options(
    p: &Value,
    retry_of: Option<&str>,
    tool_owner: Option<&str>,
) -> Result<String> {
    let mut result = json!({});
    // This scope is derived by Core, never copied from submitted JSON.
    if let Some(owner) = tool_owner {
        result["toolOwner"] = json!(owner);
    }
    if let Some(source) = retry_of {
        result["retryOf"] = json!(source);
    }
    if let Some(reference) = p.get("contextRef") {
        result["contextRef"] = reference.clone();
    }
    if p.get("permission").is_some_and(|v| {
        !matches!(
            v.as_str(),
            Some("read-only" | "workspace-write" | "auto" | "full")
        )
    }) || p.get("promptMode").is_some_and(|v| v != "plan")
    {
        return Err(Error::invalid("Unknown turn mode"));
    }
    if let Some(options) = p.get("sessionOptions") {
        if !options.as_object().is_some_and(|o| {
            o.len() <= 16
                && o.iter().all(|(k, v)| {
                    k.len() <= 64
                        && !k.is_empty()
                        && (v.is_boolean()
                            || v.as_str()
                                .is_some_and(|s| s.len() <= 64 && !s.chars().any(char::is_control)))
                })
        }) {
            return Err(Error::invalid("Invalid session options"));
        }
        result["sessionOptions"] = options.clone();
    }
    for key in ["model", "effort", "permission", "promptMode", "serviceTier"] {
        if p.get(key).is_some() {
            let val = field(p, key)?;
            if val.len() > 192 || val.chars().any(char::is_control) {
                return Err(Error::invalid("Invalid provider option"));
            }
            result[key] = json!(val);
        }
    }
    if let Some(raw) = p.get("attachments") {
        let files = raw
            .as_array()
            .filter(|a| a.len() <= 16)
            .ok_or_else(|| Error::invalid("Expected up to 16 files"))?;
        let staged = files
            .first()
            .is_some_and(|file| file.get("uploadId").is_some());
        for file in files {
            if staged {
                uploads::Reference::deserialize(file)?;
            } else if validate_file(file, false)? > uploads::MAX_BYTES {
                return Err(Error::invalid("Each attachment can be up to 35 MB"));
            }
        }
        if !files.is_empty() {
            result["attachments"] = raw.clone();
        }
    }
    Ok(serde_json::to_string(&result)?)
}

fn merge(old: &mut Value, fields: &Value) {
    if let (Some(dst), Some(src)) = (old.as_object_mut(), fields.as_object()) {
        dst.extend(src.clone())
    }
}

fn trim(items: &mut Vec<Value>, count: usize, limit: usize) -> Result<()> {
    while items.len() > count || serde_json::to_vec(items)?.len() > limit {
        items.remove(0);
    }
    Ok(())
}

impl Core {
    pub(crate) fn update_chat(&self, p: &Value) -> Result<Value> {
        let key = field(p, "chatId")?;
        let revision = p["expectedRevision"]
            .as_i64()
            .ok_or_else(|| Error::invalid("Missing revision"))?;
        let flag = |name: &str| {
            p.get(name)
                .map(|v| {
                    v.as_bool()
                        .ok_or_else(|| Error::invalid("Expected boolean"))
                })
                .transpose()
        };
        let (pinned, archived, deleted) = (flag("pinned")?, flag("archived")?, flag("deleted")?);
        if pinned.is_none() && archived.is_none() && deleted != Some(true) {
            return Err(Error::invalid("Expected chat change"));
        }
        let result = self.0.db.write(|c|{
            let current=chat(c,key)?;
            check_position(c,key,p)?;
            if current["revision"]!=revision {return Err(Error::new("revision_conflict","Chat has changed"))}
            if (archived==Some(true) || deleted==Some(true)) && c.prepare("SELECT 1 FROM turns WHERE chat_id=?1 AND status IN ('running','waiting_for_input') UNION ALL SELECT 1 FROM pending_turns WHERE chat_id=?1")?.exists([key])? {
                return Err(Error::new("chat_busy","Stop the active turn and remove queued messages first"));
            }
            // Tombstones hide content from new reads without destroying history or operation receipts.
            c.execute("UPDATE chats SET pinned=coalesce(?,pinned), archived=coalesce(?,archived), deleted=coalesce(?,deleted), revision=revision+1 WHERE id=?",params![pinned,archived,deleted,key])?;
            let result=if deleted==Some(true){json!({"id":key,"deleted":true})}else{chat(c,key)?};
            emit(c,"chat.updated",&result)?;
            Ok(result)
        })?;
        if archived == Some(true) || deleted == Some(true) {
            self.0.resources.idle.discard_chat(key);
        }
        Ok(result)
    }

    pub(crate) fn fork(&self, p: &Value, initiator: &str) -> Result<Value> {
        let parent = field(p, "chatId")?;
        let until = field(p, "turnId")?;
        let op = field(p, "operationId")?;
        let title = field(p, "title")?;
        self.0.db.write(|c|{
            if let Some((source,existing))=c.query_row("SELECT f.turn_id,f.chat_id FROM chat_forks f JOIN turns t ON t.id=f.turn_id WHERE f.initiator=? AND f.operation_id=? AND t.chat_id=?",params![initiator,op,parent],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).optional()?{
                if source!=until{return Err(Error::new("operation_conflict","Fork request changed"))}
                return chat(c,&existing);
            }
            let source=chat(c,parent)?;
            let end:i64=c.query_row("SELECT rowid FROM turns WHERE id=? AND chat_id=? AND status='completed'",params![until,parent],|r|r.get(0))?;
            let branch=id();
            c.execute("INSERT INTO chats(id,workspace_id,title) VALUES(?,?,?)",params![branch,field(&source,"workspaceId")?,title])?;
            c.execute("INSERT INTO chat_forks(initiator,operation_id,turn_id,chat_id) VALUES(?,?,?,?)",params![initiator,op,until,branch])?;
            let mut query=c.prepare("SELECT id FROM turns WHERE chat_id=? AND rowid<=? ORDER BY rowid")?;
            for row in query.query_map(params![parent,end],|r|r.get::<_,String>(0))?{
                let old=row?;
                let key=id();
                // The internal 'fork' marker keeps branch history out of the
                // original request namespace. Preserve the original plugin
                // chain in the report across repeated copies for display.
                c.execute("INSERT INTO turns(id,chat_id,execution_node_id,provider_id,status,initiator,operation_id,input,answer,error,created_at,options,report,images)
                SELECT ?1,?2,execution_node_id,provider_id,status,'fork',?1,input,answer,error,created_at,options,
                  json_insert(report,'$.initiator',initiator),images FROM turns WHERE id=?3",params![key,branch,old])?;
                c.execute("INSERT INTO messages(id,chat_id,turn_id,role,text) SELECT lower(hex(randomblob(16))),?,?,role,text FROM messages WHERE turn_id=? ORDER BY rowid",params![branch,key,old])?;
            }
            let result=chat(c,&branch)?;
            emit(c,"chat.created",&result)?;
            Ok(result)
        })
    }

    pub(crate) fn attachments(&self, p: &Value) -> Result<Value> {
        let key = field(p, "turnId")?;
        let c = self.0.db.read()?;
        if p.get("index").is_some() || p.get("offset").is_some() {
            let (Some(index), Some(offset)) = (p["index"].as_u64(), p["offset"].as_u64()) else {
                return Err(Error::invalid("Expected attachment index and offset"));
            };
            if p["output"] != true {
                return uploads::input_chunk(&c, key, index, offset);
            }
            if index >= 16
                || offset >= IMAGE_LIMIT as u64
                || !offset.is_multiple_of(IMAGE_CHUNK as u64)
            {
                return Err(Error::invalid("Invalid image chunk"));
            }
            // Read one extra ASCII character to distinguish a final full chunk.
            let chunk = c.query_row(
                "SELECT images->>?2, images->>?3, substr(images->>?4,?5,?6)
                 FROM turns WHERE id=?1 AND chat_id IN (SELECT id FROM chats WHERE deleted=0)",
                params![
                    key,
                    format!("$[{index}].name"),
                    format!("$[{index}].mime"),
                    format!("$[{index}].data"),
                    offset as i64 + 1,
                    IMAGE_CHUNK as i64 + 1
                ],
                |r| {
                    Ok((
                        r.get::<_, Option<String>>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, Option<String>>(2)?,
                    ))
                },
            )?;
            let (Some(name), Some(mime), Some(mut data)) = chunk else {
                return Err(Error::invalid("Image is unavailable"));
            };
            if data.is_empty() || !data.is_ascii() {
                return Err(Error::invalid("Invalid image chunk"));
            }
            let more = data.len() > IMAGE_CHUNK;
            data.truncate(IMAGE_CHUNK);
            return Ok(json!([{"name":name,"mime":mime,"data":data,"more":more}]));
        }
        let data: Option<String> = c.query_row(
            "SELECT CASE WHEN NOT ?1 AND json_type(options,'$.attachments[0].uploadId') IS NOT NULL THEN NULL
                         WHEN NOT ?1 THEN coalesce(options->'attachments','[]')
                         WHEN octet_length(images)<3600000 THEN images END
             FROM turns WHERE id=?2 AND chat_id IN (SELECT id FROM chats WHERE deleted=0)",
            params![p["output"] == true, key],
            |r| r.get(0),
        )?;
        let data = data.ok_or_else(|| Error::new("output_limit", "Read attachments in chunks"))?;
        Ok(serde_json::from_str(&data)?)
    }

    pub(crate) fn image(&self, key: &str, file: &Value) -> Result<Value> {
        let encoded = file["data"]
            .as_str()
            .ok_or_else(|| Error::invalid("Expected image data"))?
            .len();
        if encoded > IMAGE_LIMIT {
            return Err(Error::new("output_limit", "Image limit reached"));
        }
        validate_file(file, true)?;
        self.0.db.write(|c| {
            // Store metadata beside the report so snapshots need not parse
            // multi-megabyte image payloads on every turn update.
            let changed = c.execute(
                "UPDATE turns SET images=json_insert(images,'$[#]',json(?1)),
                     report=json_set(report,'$.images',json_insert(coalesce(report->'images','[]'),
                         '$[#]',json_object('name',?5,'mime',?6)))
                 WHERE id=?2 AND status='running' AND json_array_length(images)<16
                   AND ?3 + (SELECT total(octet_length(value->>'data')) FROM json_each(turns.images)) <= ?4",
                params![file.to_string(), key, encoded as i64, IMAGE_LIMIT as i64, field(file, "name")?, field(file, "mime")?],
            )?;
            if changed == 0 {
                return Err(Error::new("output_limit", "Turn closed or image limit reached"));
            }
            emit(c, "turn.image", json!({"turnId":key}))?;
            Ok(Value::Null)
        })
    }

    pub(crate) fn report(&self, key: &str, p: &Value) -> Result<Value> {
        self.0.db.write(|c| {
            let raw: String = c.query_row(
                "SELECT report FROM turns WHERE id=? AND status='running'",
                [key],
                |r| r.get(0),
            )?;
            let mut report: Value = serde_json::from_str(&raw)?;
            if let Some(flag)=p.get("canSteer").and_then(Value::as_bool){report["canSteer"]=json!(flag)}
            if let Some(agent)=p.get("subagent"){
                field(agent,"name")?;
                field(agent,"status")?;
                let key=field(agent,"id")?;
                if !agent.as_object().is_some_and(|o|o.iter().all(|(k,v)|matches!(k.as_str(),"id"|"status"|"name"|"task"|"result")&&v.is_string())) || agent.to_string().len()>49152{return Err(Error::invalid("Invalid agent activity"))}
                if report["subagents"].is_null(){report["subagents"]=json!([])}
                let agents=report["subagents"].as_array_mut().ok_or_else(||Error::invalid("Invalid agents"))?;
                if let Some(old)=agents.iter_mut().find(|r|r["id"]==key){merge(old,agent)}else{agents.push(agent.clone())}
                trim(agents,32,128*1024)?;
            }
            if let Some(item) = p.get("activity") {
                let activity_id = field(item, "id")?;
                field(item, "kind")?;
                field(item, "title")?;
                if !item.as_object().is_some_and(|o|o.iter().all(|(k,v)|match k.as_str(){
                    "id"|"kind"|"title"|"status"|"detail"|"command"|"cwd"|"agentId"|"tool"=>v.is_string(),
                    "paths"=>v.as_array().is_some_and(|a|a.iter().all(Value::is_string)),
                    "exitCode"=>v.is_i64(),
                    "offset"|"startedAt"|"endedAt"|"order"=>v.is_u64(),
                    _=>false,
                })) || item.to_string().len()>65536{return Err(Error::invalid("Invalid activity"))}
                if report["activities"].is_null(){report["activities"]=json!([])}
                let items=report["activities"].as_array_mut().ok_or_else(||Error::invalid("Invalid activity list"))?;
                let now:i64=c.query_row("SELECT CAST(unixepoch('subsec')*1000 AS INTEGER)",[],|r|r.get(0))?;
                let old=items.iter().position(|v|v["id"]==activity_id);
                let mut activity=item.clone();
                if let Some(index)=old{
                    let mut prev=items[index].clone();
                    merge(&mut prev,item);
                    for k in ["offset","order","startedAt"]{if let Some(value)=items[index].get(k){prev[k]=value.clone()}}
                    activity=prev;
                }else{
                    // JavaScript slices the concatenated assistant transcript by UTF-16 code unit.
                    let mut query=c.prepare_cached("SELECT text FROM messages WHERE turn_id=? AND role='assistant' ORDER BY rowid")?;
                    let offset=query.query_map([key],|r|r.get::<_,String>(0))?.try_fold(0,|n,s|s.map(|s|n+s.encode_utf16().count()))?;
                    activity["offset"]=json!(offset);
                    activity["order"]=json!(items.last().and_then(|v|v["order"].as_u64()).map_or(items.len() as u64, |n|n+1));
                    if activity["startedAt"].is_null(){activity["startedAt"]=json!(now);}
                }
                if matches!(activity["status"].as_str(),Some("completed"|"failed"|"cancelled"|"declined"|"stopped"|"done"|"error")) && activity["endedAt"].is_null(){activity["endedAt"]=json!(now);}
                if let Some(index)=old{items[index]=activity}else{items.push(activity)}
                trim(items,256,256*1024)?;
            }
            if let Some(usage) = p.get("usage") {
                let used = usage["used"]
                    .as_u64()
                    .ok_or_else(|| Error::invalid("Invalid usage"))?;
                let limit = usage["limit"]
                    .as_u64()
                    .ok_or_else(|| Error::invalid("Invalid context limit"))?;
                report["usage"] = json!({"used":used,"limit":limit});
                for key in ["input","output"]{if let Some(n)=usage[key].as_u64(){report["usage"][key]=json!(n)}}
            }
            if p.get("model").is_some() {
                let model = field(p, "model")?;
                if model.len() > 192 {
                    return Err(Error::invalid("Invalid model name"));
                }
                report["model"] = json!(model);
            }
            c.execute(
                "UPDATE turns SET report=? WHERE id=?",
                params![report.to_string(), key],
            )?;
            emit(c, "turn.report", json!({"turnId":key}))?;
            Ok(Value::Null)
        })
    }

    // Interactive protocols must reply on the original connection. Keep that
    // worker alive without holding a SQLite transaction while the user decides.
    pub(crate) fn ask_until(
        &self,
        key: &str,
        p: &Value,
        deadline: Instant,
        active: impl Fn() -> bool,
    ) -> Result<Value> {
        let deadline = deadline.min(Instant::now() + Duration::from_secs(240));
        if Instant::now() >= deadline {
            return Err(Error::new("timeout", "Interaction expired"));
        }
        let question = field(p, "question")?;
        let choices = p.get("choices").cloned().unwrap_or(json!([]));
        if !choices.as_array().is_some_and(|a| {
            a.len() <= 32
                && a.iter().all(|v| {
                    v.as_str()
                        .is_some_and(|s| !s.trim().is_empty() && s.len() <= 512)
                })
        }) {
            return Err(Error::invalid("Invalid choices"));
        }
        let questions = p.get("questions");
        if let Some(value) = questions {
            crate::interactions::validate_questions(value)?;
            if choices != json!([]) {
                return Err(Error::invalid("Unexpected choices for a form"));
            }
        }
        let interaction = id();
        self.0.db.write(|c|{
            if !active() { return Err(Error::new("turn_closed", "Interaction closed")); }
            let n=c.execute("UPDATE turns SET live_question=1,status='waiting_for_input',interaction_id=?,question=?,answer=NULL,report=json_set(report,'$.choices',json(?)) WHERE id=? AND status='running'",params![interaction,question,choices.to_string(),key])?;
            if n==0{return Err(Error::new("turn_closed","Turn is no longer active"))}
            if let Some(value)=questions{c.execute("UPDATE turns SET report=json_set(report,'$.questions',json(?)) WHERE id=?",params![value.to_string(),key])?;}
            emit(c,"turn.waiting_for_input",turn(c,key)?)
        })?;
        loop {
            // A tool failure can be caught by the provider. Withdraw only this
            // pending form, and preserve a concurrent response or cancellation.
            if !active() || Instant::now() >= deadline {
                let withdrawn = self.0.db.write(|c| {
                    let changed = c.execute(
                        "UPDATE turns SET status='running', live_question=0, question=NULL, interaction_id=NULL,
                         report=json_remove(report,'$.choices','$.questions')
                         WHERE id=? AND interaction_id=? AND status='waiting_for_input' AND live_question=1",
                        params![key, interaction],
                    )?;
                    if changed == 1 {
                        emit(c, "turn.resumed", turn(c, key)?)?;
                    }
                    Ok(changed == 1)
                })?;
                if !active() {
                    return Err(Error::new("turn_closed", "Interaction closed"));
                }
                if withdrawn {
                    return Err(Error::new("timeout", "Interaction expired"));
                }
            }
            let (status, answer): (String, Option<String>) = self.0.db.read()?.query_row(
                "SELECT status,answer FROM turns WHERE id=?",
                [key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            match status.as_str() {
                "waiting_for_input" => std::thread::sleep(Duration::from_millis(80)),
                "running" if !active() => {
                    return Err(Error::new("turn_closed", "Interaction closed"));
                }
                "running" if questions.is_some() => {
                    return Ok(serde_json::from_str(answer.as_deref().unwrap_or("{}"))?);
                }
                "running" => return Ok(json!(answer)),
                _ => return Err(Error::new("turn_closed", "Interaction closed")),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn running_turn() -> Result<Core> {
        let profile = std::env::temp_dir().join(format!("inf-chat-{}", id()));
        crate::database::private_directory(&profile)?;
        let catalog = profile.join("plugins.json");
        std::fs::write(&catalog, "[]")?;
        let core = Core::open(&profile, std::env::current_exe()?, &catalog)?;
        core.0.db.write(|db| {
            db.execute_batch(
                "INSERT INTO projects VALUES('p','project','project','repo');
                 INSERT INTO workspaces(id,project_id,node_id,path) SELECT 'w','p',node_id,'path' FROM identity;
                 INSERT INTO chats(id,workspace_id,title) VALUES('c','w','chat');
                 INSERT INTO turns(id,chat_id,execution_node_id,provider_id,status,initiator,operation_id,input)
                 SELECT 't','c',node_id,'fixture','running','user','op','test' FROM identity;",
            )?;
            Ok(())
        })?;
        Ok(core)
    }

    #[test]
    fn generated_images_are_bounded_and_chunked_without_changing_inputs() -> Result<()> {
        let core = running_turn()?;
        let small = json!({"name":"a.png","mime":"image/png","data":"iVBORw0KGgo="});
        core.image("t", &small)?;
        let output = json!({"turnId":"t","output":true});
        assert_eq!(core.attachments(&output)?, json!([small]));
        assert!(
            turn(&*core.0.db.read()?, "t")?
                .get("imagesChunked")
                .is_none()
        );
        let data = format!("iVBORw0KGgoA{}", "A".repeat(4 * IMAGE_CHUNK - 12));
        core.image("t", &json!({"name":"b.png","mime":"image/png","data":data}))?;
        let snapshot = turn(&*core.0.db.read()?, "t")?;
        assert_eq!(snapshot["imagesChunked"], true);
        assert_eq!(
            snapshot["images"],
            json!([
                {"name":"a.png","mime":"image/png"}, {"name":"b.png","mime":"image/png"}
            ])
        );
        assert_eq!(core.attachments(&output).unwrap_err().code, "output_limit");
        assert_eq!(core.attachments(&json!({"turnId":"t"}))?, json!([]));
        for i in 0..4 {
            let chunk = core.attachments(&json!({
                "turnId":"t","output":true,"index":1,"offset":i*IMAGE_CHUNK
            }))?;
            assert_eq!(chunk[0]["name"], "b.png");
            assert_eq!(chunk[0]["mime"], "image/png");
            assert_eq!(chunk[0]["more"], i != 3);
            assert_eq!(
                chunk[0]["data"],
                &data[i * IMAGE_CHUNK..(i + 1) * IMAGE_CHUNK]
            );
        }
        for invalid in [
            json!({"turnId":"t","index":1,"offset":0}),
            json!({"turnId":"t","output":true,"index":0}),
            json!({"turnId":"t","output":true,"index":2,"offset":0}),
            json!({"turnId":"t","output":true,"index":1,"offset":1}),
            json!({"turnId":"t","output":true,"index":1,"offset":4*IMAGE_CHUNK}),
        ] {
            assert!(core.attachments(&invalid).is_err());
        }
        Ok(())
    }

    #[test]
    fn expired_tool_form_returns_control_without_an_answer() -> Result<()> {
        let core = running_turn()?;
        let result = core.ask_until(
            "t",
            &json!({"question":"Format","questions":[{"id":"format","prompt":"Format?",
                "required":true,"allowFreeText":true,"multiSelect":false,"options":[]}]}),
            Instant::now() + Duration::from_millis(40),
            || true,
        );
        assert_eq!(result.unwrap_err().code, "timeout");
        let db = core.0.db.read()?;
        let current = turn(&db, "t")?;
        assert_eq!(current["status"], "running");
        assert!(current["interactionId"].is_null() && current["question"].is_null());
        assert!(current.get("questions").is_none());
        assert!(!db.prepare("SELECT 1 FROM messages")?.exists([])?);
        Ok(())
    }
}
