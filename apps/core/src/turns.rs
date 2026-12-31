use crate::{
    Core, Error, Result,
    database::{emit, id},
    entities::{field, turn},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
enum Outcome {
    Completed,
    WaitingForInput { question: String },
    Running,
}

fn message(c: &Connection, chat: &str, turn: &str, role: &str, text: &str) -> Result<String> {
    let key = id();
    c.execute(
        "INSERT INTO messages(id,chat_id,turn_id,role,text) VALUES(?,?,?,?,?)",
        params![key, chat, turn, role, text],
    )?;
    emit(
        c,
        "message.created",
        json!({"id":key,"chatId":chat,"turnId":turn,"role":role,"text":text}),
    )?;
    Ok(key)
}

struct Submission<'a> {
    chat: &'a str,
    provider: &'a str,
    operation: &'a str,
    initiator: &'a str,
    text: &'a str,
    options: &'a str,
}

impl Submission<'_> {
    fn insert(&self, c: &Connection, key: &str) -> Result<Value> {
        let node:String=c.query_row("SELECT w.node_id FROM workspaces w JOIN chats c ON c.workspace_id=w.id WHERE c.id=? AND c.deleted=0 AND c.archived=0",[self.chat],|r|r.get(0))?;
        c.execute("INSERT INTO turns(id,chat_id,execution_node_id,provider_id,status,initiator,operation_id,input,options) VALUES(?,?,?,?,'running',?,?,?,?)",params![key,self.chat,node,self.provider,self.initiator,self.operation,self.text,self.options])?;
        message(c, self.chat, key, "user", self.text)?;
        let current = turn(c, key)?;
        emit(c, "turn.started", &current)?;
        Ok(current)
    }
}

// Claim the next request in the very transaction that completes its predecessor.
// A crash never resends input to an agent, even between claiming and launching.
fn advance(c: &Connection, previous: &str) -> Result<Option<String>> {
    let next=c.query_row("SELECT id,chat_id,provider_id,initiator,operation_id,input,options FROM pending_turns WHERE chat_id=(SELECT chat_id FROM turns WHERE id=?) ORDER BY rowid LIMIT 1",[previous],|row|Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?,row.get::<_,String>(2)?,row.get::<_,String>(3)?,row.get::<_,String>(4)?,row.get::<_,String>(5)?,row.get::<_,String>(6)?))).optional()?;
    let Some((id, chat, provider, initiator, operation, text, options)) = next else {
        return Ok(None);
    };
    Submission {
        chat: &chat,
        provider: &provider,
        initiator: &initiator,
        operation: &operation,
        text: &text,
        options: &options,
    }
    .insert(c, &id)?;
    c.execute("DELETE FROM pending_turns WHERE id=?", [&id])?;
    Ok(Some(id))
}

impl Core {
    /// Snapshot a settled message into a separate conversation. The sender
    /// provides a reference, never a self-asserted origin or message body.
    pub(crate) fn forward(&self, p: &Value, initiator: &str) -> Result<Value> {
        let target = field(p, "chatId")?;
        let source = field(p, "messageId")?;
        let operation = field(p, "operationId")?;
        // A forwarded note never starts a provider. Preserve its provenance
        // even when the adapter that produced the source has been retired.
        self.0.db.write(|c|{
            if let Some(key)=c.query_row("SELECT id FROM turns WHERE initiator=? AND operation_id=?",params![initiator,operation],|r|r.get::<_,String>(0)).optional()?{
                let stored=turn(c,&key)?;
                if stored["origin"]["messageId"]!=source || stored["chatId"]!=target{
                    return Err(Error::new("operation_conflict","Forward destination or message changed"))
                }
                return Ok(stored);
            }
            let (chat,title,text,provider):(String,String,String,String)=c.query_row("SELECT c.id,c.title,m.text,t.provider_id FROM messages m JOIN chats c ON m.chat_id=c.id JOIN turns t ON t.id=m.turn_id WHERE m.id=? AND c.deleted=0 AND t.status NOT IN ('running','waiting_for_input')",[source],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)))?;
            if chat==target{return Err(Error::invalid("Choose another chat"))}
            let info=crate::entities::chat(c,target)?;
            if info["archived"]==true{return Err(Error::new("archived","Restore the destination chat first"))}
            if c.prepare("SELECT 1 FROM turns WHERE chat_id=? AND status IN ('running','waiting_for_input')")?.exists([target])?{
                return Err(Error::new("chat_busy","Destination is busy"));
            }
            let key=id();
            let report=json!({"origin":{"chatId":chat,"title":title,"messageId":source,"taskId":key}});
            c.execute("INSERT INTO turns(id,chat_id,execution_node_id,provider_id,status,initiator,operation_id,input,report)
                         SELECT ?,?,node_id,?,'completed',?,?,?,? FROM identity",params![key,target,provider,initiator,operation,text,report.to_string()])?;
            message(c,target,&key,"user",&text)?;
            let delivered=turn(c,&key)?;
            emit(c,"turn.completed",&delivered)?;
            Ok(delivered)
        })
    }

    pub(crate) fn dequeue(&self, p: &Value) -> Result<Value> {
        let chat = field(p, "chatId")?;
        let key = field(p, "id")?;
        self.0.db.write(|c| {
            if c.execute(
                "DELETE FROM pending_turns WHERE id=? AND chat_id=?",
                params![key, chat],
            )? == 0
            {
                return Err(Error::new("not_queued", "Message no longer queued"));
            }
            emit(c, "turn.dequeued", json!({"id":key,"chatId":chat}))?;
            Ok(json!({"id":key}))
        })
    }

    pub(crate) fn retry(
        &self,
        p: &Value,
        initiator: &str,
        tool_owner: Option<&str>,
    ) -> Result<Value> {
        let key = field(p, "turnId")?;
        let (chat,provider,input,options):(String,String,String,String)=self.0.db.read()?.query_row(
            "SELECT chat_id,provider_id,input,options FROM turns WHERE id=? AND status IN ('failed','interrupted','cancelled') AND initiator=? AND json_extract(report,'$.origin') IS NULL",
            params![key,initiator],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)))?;
        let mut args: Value = serde_json::from_str(&options)?;
        args["permission"] = json!("read-only");
        args["chatId"] = json!(chat);
        args["providerId"] = json!(provider);
        args["text"] = json!(input);
        args["operationId"] = json!(field(p, "operationId")?);
        self.submit(
            &args,
            initiator,
            false,
            Some(key),
            args["toolOwner"].as_str().or(tool_owner),
        )
    }

    pub(crate) fn start(
        &self,
        p: &Value,
        initiator: &str,
        queue: bool,
        tool_owner: Option<&str>,
    ) -> Result<Value> {
        self.submit(p, initiator, queue, None, tool_owner)
    }

    fn submit(
        &self,
        p: &Value,
        initiator: &str,
        queue: bool,
        retry_of: Option<&str>,
        tool_owner: Option<&str>,
    ) -> Result<Value> {
        let chat = field(p, "chatId")?;
        let text = field(p, "text")?;
        let provider = field(p, "providerId")?;
        let operation = field(p, "operationId")?;
        let options = crate::chat::options(p, retry_of, tool_owner)?;
        let (current,fresh)=self.0.db.write(|c|{
            // Generation pins are created by Core after deduplication. Retrying
            // an operation must never rebind it to a newer plugin.
            let previous=c.query_row("SELECT id, (chat_id=?1 AND input=?2 AND provider_id=?3 AND json_remove(options,'$.skillBindings')=?4 AND json_extract(report,'$.origin') IS NULL),0 FROM turns WHERE initiator=?5 AND operation_id=?6
            UNION ALL SELECT id,(chat_id=?1 AND input=?2 AND provider_id=?3 AND json_remove(options,'$.skillBindings')=?4),1 FROM pending_turns WHERE initiator=?5 AND operation_id=?6",
                params![chat,text,provider,options,initiator,operation],|r|Ok((r.get::<_,String>(0)?,r.get::<_,bool>(1)?,r.get::<_,bool>(2)?))).optional()?;
            if let Some((key,same,pending))=previous {
                if !same{return Err(Error::new("operation_conflict","Operation ID reused for different input"))}
                return Ok((if pending{json!({"id":key,"status":"queued"})}else{turn(c,&key)?},false));
            }
            self.require_provider(c,provider)?;
            let info=crate::entities::chat(c,chat)?;
            crate::chat::check_position(c,chat,p)?;
            if let Some(revision)=p.get("expectedChatRevision") && info["revision"]!=*revision {
                return Err(Error::new("revision_conflict","Chat has changed"));
            }
            if info["archived"]==true{return Err(Error::new("archived","Restore this chat before sending"))}
            let options = self.bind_skills(c,text,tool_owner,options)?;
            let key=id();
            if c.prepare("SELECT 1 FROM turns WHERE chat_id=? AND status IN ('running','waiting_for_input')")?.exists([chat])?{
                if !queue{return Err(Error::new("chat_busy","A turn is already active"));}
                let count:i64=c.query_row("SELECT count(*) FROM pending_turns WHERE chat_id=?",[chat],|r|r.get(0))?;
                if count>=12{return Err(Error::new("queue_full","Chat queue is full"))}
                c.execute("INSERT INTO pending_turns(id,chat_id,provider_id,initiator,operation_id,input,options) VALUES(?,?,?,?,?,?,?)",params![key,chat,provider,initiator,operation,text,options])?;
                emit(c,"turn.queued",json!({"id":key,"chatId":chat}))?;
                return Ok((json!({"id":key,"status":"queued"}),false));
            }
            let request=Submission{chat,provider,operation,initiator,text,options:&options};
            Ok((request.insert(c,&key)?,true))
        })?;
        // Never hold a transaction across process startup or a callback.
        if fresh {
            self.launch(field(&current, "id")?, "provider.run")?
        }
        Ok(current)
    }

    pub(crate) fn respond(&self, p: &Value) -> Result<Value> {
        let key = field(p, "turnId")?;
        let interaction = field(p, "interactionId")?;
        let answer = field(p, "answer")?;
        let (current,live) = self.0.db.write(|c| {
            let previous=turn(c,key)?;
            if previous["interactionId"]!=interaction{return Err(Error::new("stale_interaction","Interaction no longer open"))}
            if let Some(choices)=previous["choices"].as_array() && !choices.is_empty() && !choices.iter().any(|v|v==answer){
                return Err(Error::invalid("Select a listed option"));
            }
            let display=if let Some(form)=previous["questions"].as_array(){crate::interactions::form_summary(form,answer)?}else{answer.to_owned()};
            let live:bool=c.query_row("SELECT live_question FROM turns WHERE id=?",[key],|r|r.get(0))?;
            let changed = c.execute(
                "UPDATE turns SET answer=?, status='running', question=NULL, interaction_id=NULL,live_question=0,report=json_remove(report,'$.choices','$.questions')
                WHERE id=? AND status='waiting_for_input' AND interaction_id=?",
                params![answer, key, interaction],
            )?;
            if changed == 0 {
                return Err(Error::new(
                    "stale_interaction",
                    "Interaction no longer open",
                ));
            }
            let current = turn(c, key)?;
            message(c, field(&current, "chatId")?, key, "user", &display)?;
            emit(c, "turn.resumed", &current)?;
            Ok((current,live))
        })?;
        if !live {
            self.launch(key, "provider.respond")?;
        }
        Ok(current)
    }

    pub(crate) fn cancel(&self, p: &Value) -> Result<Value> {
        let key = field(p, "turnId")?;
        self.0.db.write(|c| {
            let n = c.execute(
                "UPDATE turns SET status='cancelled',question=NULL,interaction_id=NULL,live_question=0,report=json_remove(report,'$.choices','$.questions','$.canSteer')
                WHERE id=? AND status IN ('running','waiting_for_input')",
                [key],
            )?;
            let current = turn(c, key)?;
            if n == 1 {
                emit(c, "turn.cancelled", &current)?
            }
            Ok(current)
        })
    }

    pub(crate) fn delta(&self, key: &str, p: &Value) -> Result<Value> {
        let text = p["text"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 256 * 1024)
            .ok_or_else(|| Error::invalid("Invalid delta"))?;
        self.0.db.write(|c|{
            let chat=c.query_row("SELECT chat_id FROM turns WHERE id=? AND status='running'",[key],|r|r.get::<_,String>(0))
                .optional()?.ok_or_else(||Error::new("turn_closed","Turn is no longer running"))?;
            // Only append to a response after the last user message. A new
            // interaction may have added another user message for the same turn.
            let previous=c.query_row("SELECT id,role,length(CAST(text AS BLOB)) FROM messages WHERE turn_id=? ORDER BY rowid DESC LIMIT 1",[key],
                |r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,i64>(2)?)))?;
            if previous.1=="assistant"{
                if previous.2+text.len() as i64>1024*1024 {return Err(Error::new("output_limit","Message exceeds 1 MiB"))}
                c.execute("UPDATE messages SET text=text||? WHERE id=?",params![text,previous.0])?;
                emit(c,"message.delta",json!({"id":previous.0,"turnId":key,"text":text}))?;
            } else {message(c,&chat,key,"assistant",text)?;}
            Ok(Value::Null)
        })
    }

    fn launch(&self, key: &str, method: &'static str) -> Result<()> {
        let core = self.clone();
        let turn_id = key.to_owned();
        if let Err(e) = std::thread::Builder::new()
            .name("provider".into())
            .spawn(move || {
                let result = core.run_provider(&turn_id, method);
                if let Err(e) = core.finish(&turn_id, result) {
                    eprintln!("Cannot persist turn outcome: {e}")
                }
            })
        {
            self.finish(key, Err(e.into()))?;
        }
        Ok(())
    }

    fn run_provider(&self, key: &str, method: &str) -> Result<Outcome> {
        let (provider,mut args,options) = self.0.db.read()?.query_row(
            "SELECT chat_id,provider_id,input,answer,options FROM turns WHERE id=? AND status='running'",
            [key],
            |r| {
                let provider: String = r.get(1)?;
                let args = json!({"turnId":key,"chatId":r.get::<_,String>(0)?,"providerId":provider,
                "text":r.get::<_,String>(2)?,"answer":r.get::<_,Option<String>>(3)?});
                Ok((provider, args,r.get::<_,String>(4)?))
            },
        )?;
        let settings: Value = serde_json::from_str(&options)?;
        for (k, v) in settings
            .as_object()
            .ok_or_else(|| Error::invalid("Invalid stored options"))?
        {
            if !matches!(k.as_str(), "toolOwner" | "skillBindings") {
                args[k] = v.clone();
            }
        }
        if let Some(files) = args["attachments"].as_array_mut() {
            use base64::{Engine, engine::general_purpose::STANDARD};
            for file in files.iter_mut().filter(|f| f["mime"] == "text/plain") {
                let bytes = STANDARD
                    .decode(file["data"].take().as_str().unwrap_or_default())
                    .map_err(|_| Error::invalid("Invalid stored attachment"))?;
                file["content"] = Value::String(
                    String::from_utf8(bytes).map_err(|_| Error::invalid("Invalid stored text"))?,
                );
            }
        }
        // Branches inherit a bounded transcript, never a live agent session or its authorizations.
        let history:String=self.0.db.read()?.query_row("SELECT json_group_array(json_object('role',role,'text',text)) FROM (SELECT m.role,m.text FROM messages m JOIN turns t ON t.id=m.turn_id WHERE m.chat_id=? AND t.initiator='fork' AND t.status='completed' ORDER BY m.rowid)",[field(&args,"chatId")?],|r|r.get(0))?;
        if history != "[]" {
            if let Some(key)=self.0.db.read()?.query_row("SELECT f.turn_id FROM chat_forks f JOIN turns t ON t.id=f.turn_id WHERE f.chat_id=? AND t.provider_id=?",params![field(&args,"chatId")?,provider],|r|r.get::<_,String>(0)).optional()?{
                args["forkFrom"]=json!(key);
            }
            let mut messages: Vec<Value> = serde_json::from_str(&history)?;
            let mut remaining = 96000;
            let mut start = messages.len();
            for entry in messages.iter().rev() {
                let size = entry["text"].as_str().map_or(0, str::len);
                if size > remaining {
                    break;
                }
                remaining -= size;
                start -= 1;
            }
            args["history"] = Value::Array(messages.split_off(start));
        }
        let result = self.provider_call(&provider, key, method, args)?;
        let outcome: Outcome = serde_json::from_value(result)?;
        if let Outcome::WaitingForInput { ref question } = outcome
            && (question.trim().is_empty() || question.len() > 256 * 1024)
        {
            return Err(Error::invalid("Missing or oversized provider question"));
        }
        Ok(outcome)
    }

    fn finish(&self, key: &str, result: Result<Outcome>) -> Result<()> {
        let (status, interaction, question, error) = match result {
            Ok(Outcome::Running) => return Ok(()),
            Ok(Outcome::Completed) => ("completed", None, None, None),
            Ok(Outcome::WaitingForInput { question }) => {
                ("waiting_for_input", Some(id()), Some(question), None)
            }
            Err(e) => ("failed", None, None, Some(e.to_string())),
        };
        let next=self.0.db.write(|c| {
            let n = c.execute(
                "UPDATE turns SET status=?,interaction_id=?,question=?,error=?,live_question=0,report=json_remove(report,'$.choices','$.questions','$.canSteer')
                WHERE id=? AND (status='running' OR (status='waiting_for_input' AND live_question))",
                params![status, interaction, question, error, key],
            )?;
            if n == 1 {
                emit(c, &format!("turn.{status}"), turn(c, key)?)?;
                if status=="completed" {return advance(c,key)}
            }
            Ok(None)
        })?;
        if let Some(id) = next {
            self.launch(&id, "provider.run")?
        }
        Ok(())
    }
}
