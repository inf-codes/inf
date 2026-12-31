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

impl Core {
    pub(crate) fn start(&self, p: &Value, initiator: &str) -> Result<Value> {
        let chat = field(p, "chatId")?;
        let text = field(p, "text")?;
        let provider = field(p, "providerId")?;
        let operation = field(p, "operationId")?;
        let (current,fresh)=self.0.db.write(|c|{
            let previous=c.query_row("SELECT id,(chat_id=? AND input=? AND provider_id=?) FROM turns WHERE initiator=? AND operation_id=?",
                params![chat,text,provider,initiator,operation],|r|Ok((r.get::<_,String>(0)?,r.get::<_,bool>(1)?))).optional()?;
            if let Some((key,same))=previous {
                if !same{return Err(Error::new("operation_conflict","Operation ID reused for different input"))}
                return Ok((turn(c,&key)?,false));
            }
            self.require_provider(provider)?;
            let node:String=c.query_row("SELECT w.node_id FROM workspaces w JOIN chats c ON c.workspace_id=w.id WHERE c.id=?",[chat],|r|r.get(0))?;
            if c.prepare("SELECT 1 FROM turns WHERE chat_id=? AND status IN ('running','waiting_for_input')")?.exists([chat])?{
                return Err(Error::new("chat_busy","A turn is already active"));
            }
            let key=id();
            c.execute("INSERT INTO turns(id,chat_id,execution_node_id,provider_id,status,initiator,operation_id,input) VALUES(?,?,?,?,'running',?,?,?)",
                params![key,chat,node,provider,initiator,operation,text])?;
            message(c,chat,&key,"user",text)?;
            let current=turn(c,&key)?;
            emit(c,"turn.started",&current)?;
            Ok((current,true))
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
        let current = self.0.db.write(|c| {
            let changed = c.execute(
                "UPDATE turns SET answer=?, status='running', question=NULL, interaction_id=NULL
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
            message(c, field(&current, "chatId")?, key, "user", answer)?;
            emit(c, "turn.resumed", &current)?;
            Ok(current)
        })?;
        self.launch(key, "provider.respond")?;
        Ok(current)
    }

    pub(crate) fn cancel(&self, p: &Value) -> Result<Value> {
        let key = field(p, "turnId")?;
        self.0.db.write(|c| {
            let n = c.execute(
                "UPDATE turns SET status='cancelled',question=NULL,interaction_id=NULL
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
        let (provider, args) = self.0.db.read()?.query_row(
            "SELECT chat_id,provider_id,input,answer FROM turns WHERE id=? AND status='running'",
            [key],
            |r| {
                let provider: String = r.get(1)?;
                let args = json!({"turnId":key,"chatId":r.get::<_,String>(0)?,"providerId":provider,
                "text":r.get::<_,String>(2)?,"answer":r.get::<_,Option<String>>(3)?});
                Ok((provider, args))
            },
        )?;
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
        self.0.db.write(|c| {
            let n = c.execute(
                "UPDATE turns SET status=?,interaction_id=?,question=?,error=?
                WHERE id=? AND status='running'",
                params![status, interaction, question, error, key],
            )?;
            if n == 1 {
                emit(c, &format!("turn.{status}"), turn(c, key)?)?;
            }
            Ok(())
        })
    }
}
