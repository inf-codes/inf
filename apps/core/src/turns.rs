use crate::{
    Core, Error, Result,
    database::{emit, id},
    entities::{field, turn},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
mod queue;
pub(crate) use queue::{interrupt_queue, receipt};

#[derive(Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
enum Outcome {
    Completed,
    WaitingForInput { question: String },
    Running,
}

const HISTORY_BYTES: usize = 96_000;

fn history_excerpt(text: &mut String, limit: usize) {
    if text.len() <= limit {
        return;
    }
    const GAP: &str = "\n[… middle of quoted message omitted …]\n";
    let half = (limit - GAP.len()) / 2;
    let start = text.floor_char_boundary(half);
    let end = text.ceil_char_boundary(text.len() - half);
    text.replace_range(start..end, GAP);
}

fn branch_history(c: &Connection, provider: &str, args: &mut Value) -> Result<()> {
    let chat = field(args, "chatId")?;
    let Some((source, original)) = c
        .prepare_cached(
            "SELECT f.turn_id,t.provider_id FROM chat_forks f JOIN turns t ON t.id=f.turn_id
             WHERE f.chat_id=?",
        )?
        .query_row([chat], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })
        .optional()?
    else {
        return Ok(());
    };
    let mut query = c.prepare_cached(
        "SELECT m.role,m.text FROM messages m JOIN turns t ON t.id=m.turn_id
         WHERE m.chat_id=? AND t.initiator='fork' AND t.status='completed' ORDER BY m.rowid DESC",
    )?;
    let history = bounded_history(query.query([chat])?)?;
    if original == provider {
        args["forkFrom"] = json!(source);
    }
    args["history"] = history;
    Ok(())
}

// Read newest first without materializing the full transcript. Keep whole
// messages except for an oversized last pair, then return chronological order.
fn bounded_history(mut rows: rusqlite::Rows<'_>) -> Result<Value> {
    let mut messages = Vec::new();
    let mut remaining = HISTORY_BYTES;
    while let Some(row) = rows.next()? {
        let text: String = row.get(1)?;
        if text.len() > remaining && messages.len() >= 2 {
            break;
        }
        remaining = remaining.saturating_sub(text.len());
        messages.push((row.get::<_, String>(0)?, text));
        if remaining == 0 && messages.len() >= 2 {
            break;
        }
    }
    // Keep the latest request alongside a large response, sharing the budget
    // only if necessary.
    match messages.as_mut_slice() {
        [(_, last)] => history_excerpt(last, HISTORY_BYTES),
        [(_, last), (_, previous)] => {
            history_excerpt(last, HISTORY_BYTES - previous.len().min(HISTORY_BYTES / 2));
            history_excerpt(previous, HISTORY_BYTES - last.len());
        }
        _ => {}
    }
    Ok(messages
        .into_iter()
        .rev()
        .map(|(role, text)| json!({ "role": role, "text": text }))
        .collect())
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

impl Core {
    /// Recover visible text for a fresh provider session. Fork context arrives
    /// separately and forwarded notes never ran through the provider.
    pub(crate) fn provider_history(&self, turn: &str, provider: &str) -> Result<Value> {
        let c = self.0.db.read()?;
        let (chat, before): (String, i64) = c
            .query_row(
                "SELECT chat_id,rowid FROM turns WHERE id=? AND provider_id=? AND status='running'",
                [turn, provider],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .ok_or_else(|| Error::new("turn_closed", "No active provider turn"))?;
        let mut query = c.prepare_cached(
            "SELECT m.role,m.text FROM messages m JOIN turns t ON t.id=m.turn_id
             WHERE m.chat_id=? AND t.chat_id=m.chat_id AND t.provider_id=? AND t.rowid<?
             AND t.status='completed' AND t.initiator!='fork' AND json_extract(t.report,'$.origin') IS NULL
             ORDER BY m.rowid DESC",
        )?;
        bounded_history(query.query(params![chat, provider, before])?)
    }

    /// Snapshot a settled message into a separate conversation. The sender
    /// provides a reference, never a self-asserted origin or message body.
    pub(crate) fn forward(&self, p: &Value, initiator: &str) -> Result<Value> {
        let target = field(p, "chatId")?;
        let source = field(p, "messageId")?;
        let operation = field(p, "operationId")?;
        let _gate = self.admission_lock()?;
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
            if c.prepare("SELECT 1 FROM pending_turns WHERE initiator=?1 AND operation_id=?2
                UNION ALL SELECT 1 FROM cancelled_queue WHERE initiator=?1 AND operation_id=?2")?.exists(params![initiator,operation])? {
                return Err(Error::new("operation_conflict","Operation ID reused for different input"))
            }
            if queue::busy(c,target)? {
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
        let gate = self.admission_lock()?;
        let result = self.0.db.write(|c| {
            if !queue::withdraw(c, key, Some(chat))? {
                return Err(Error::new("not_queued", "Message no longer queued"));
            }
            Ok(json!({"id":key}))
        })?;
        drop(gate);
        self.wake_turns();
        Ok(result)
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
        let gate = self.admission_lock()?;
        let request = Submission {
            chat,
            provider,
            operation,
            initiator,
            text,
            options: &options,
        };
        {
            let db = self.0.db.read()?;
            if let Some(previous) = request.previous(&db)? {
                return Ok(previous);
            }
        }
        let enqueue = self.should_enqueue(&gate, chat, queue)?;
        let (current,fresh)=self.0.db.write(|c|{
            self.require_provider(c,provider)?;
            if let Some(reference) = p.get("contextRef") {
                self.check_context_ref(c, reference, tool_owner)?;
            }
            let info=crate::entities::chat(c,chat)?;
            crate::chat::check_position(c,chat,p)?;
            if let Some(revision)=p.get("expectedChatRevision") && info["revision"]!=*revision {
                return Err(Error::new("revision_conflict","Chat has changed"));
            }
            if info["archived"]==true{return Err(Error::new("archived","Restore this chat before sending"))}
            let options = self.bind_skills(c,text,tool_owner,options)?;
            let key=id();
            if retry_of.is_none() {
                crate::chat::uploads::claim(c,p,initiator,&key)?;
            }
            if enqueue {
                c.execute("INSERT INTO pending_turns(id,chat_id,provider_id,initiator,operation_id,input,options) VALUES(?,?,?,?,?,?,?)",params![key,chat,provider,initiator,operation,text,options])?;
                emit(c,"turn.queued",json!({"id":key,"chatId":chat}))?;
                return Ok((receipt(c,&key)?,false));
            }
            let request=Submission{chat,provider,operation,initiator,text,options:&options};
            Ok((request.insert(c,&key)?,true))
        })?;
        // Never hold a transaction across process startup or a callback.
        drop(gate);
        if fresh {
            self.launch(field(&current, "id")?, "provider.run")?
        } else {
            self.wake_turns();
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
        let gate = self.admission_lock()?;
        let decision = self.settlement(&gate, key, "cancelled")?;
        let (current, released) = self.0.db.write(|c| {
            if queue::withdraw(c,key,None)? {
                return Ok((receipt(c,key)?,true));
            }
            let n = c.execute(
                "UPDATE turns SET status='cancelled',question=NULL,interaction_id=NULL,live_question=0,report=json_remove(report,'$.choices','$.questions','$.canSteer')
                WHERE id=? AND status IN ('running','waiting_for_input')",
                [key],
            )?;
            let current = receipt(c, key)?;
            if n == 1 {
                decision.apply(c,key)?;
                emit(c, "turn.cancelled", &current)?
            }
            Ok((current,n == 1))
        })?;
        drop(gate);
        if released {
            self.0.resources.idle.discard_turn(key);
            self.wake_turns();
        }
        Ok(current)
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
            for (index, file) in files.iter_mut().enumerate() {
                if let Some(fields) = file.as_object_mut()
                    && let Some(Value::String(upload)) = fields.remove("uploadId")
                {
                    let size: u32 = self.0.db.read()?.query_row(
                        "SELECT size FROM turn_uploads WHERE id=? AND turn_id IS NOT NULL",
                        [upload],
                        |row| row.get(0),
                    )?;
                    fields.insert("attachmentIndex".into(), json!(index));
                    fields.insert("size".into(), json!(size));
                    continue;
                }
                if file["mime"] != "text/plain" {
                    continue;
                }
                let bytes = STANDARD
                    .decode(file["data"].take().as_str().unwrap_or_default())
                    .map_err(|_| Error::invalid("Invalid stored attachment"))?;
                file["content"] = Value::String(
                    String::from_utf8(bytes).map_err(|_| Error::invalid("Invalid stored text"))?,
                );
            }
        }
        // Ordinary chats need no transcript lookup, regardless of length.
        // Branches inherit a bounded transcript, never a live agent session or its authorizations.
        branch_history(&*self.0.db.read()?, &provider, &mut args)?;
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
        let gate = self.admission_lock()?;
        let decision = if status == "waiting_for_input" {
            None
        } else {
            Some(self.settlement(&gate, key, status)?)
        };
        let released=self.0.db.write(|c| {
            let n = c.execute(
                "UPDATE turns SET status=?,interaction_id=?,question=?,error=?,live_question=0,report=json_remove(report,'$.choices','$.questions','$.canSteer')
                WHERE id=? AND (status='running' OR (status='waiting_for_input' AND live_question))",
                params![status, interaction, question, error, key],
            )?;
            if n == 1 {
                if let Some(decision) = decision {
                    decision.apply(c,key)?;
                }
                emit(c, &format!("turn.{status}"), turn(c, key)?)?;
            }
            Ok(n==1 && status!="waiting_for_input")
        })?;
        drop(gate);
        if !released || status != "completed" {
            self.0.resources.idle.discard_turn(key);
        }
        if released {
            self.wake_turns();
        }
        Ok(())
    }
}
