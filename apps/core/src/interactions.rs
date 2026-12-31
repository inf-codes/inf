//! Provider-neutral interactive controls. Never redeliver a request that crossed
//! the boundary to a live provider, even if its acknowledgement was lost.
use crate::{
    Core, Error, Result,
    database::{emit, id},
    entities::field,
};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    time::{Duration, Instant},
};

pub(crate) fn validate_questions(value: &Value) -> Result<()> {
    let bad = || Error::invalid("Invalid questionnaire");
    let rows = value
        .as_array()
        .filter(|a| (1..=10).contains(&a.len()))
        .ok_or_else(bad)?;
    if value.to_string().len() > 32768 {
        return Err(bad());
    }
    let mut ids = BTreeSet::new();
    for q in rows {
        let key = field(q, "id")?;
        field(q, "prompt")?;
        if !ids.insert(key)
            || key.len() > 256
            || matches!(key, "__proto__" | "constructor" | "prototype")
            || ["required", "multiSelect", "allowFreeText"]
                .iter()
                .any(|k| !q[k].is_boolean())
            || q.get("shortLabel").is_some_and(|s| !s.is_string())
        {
            return Err(bad());
        }
        let options = q["options"]
            .as_array()
            .filter(|a| a.len() <= 4 && (!a.is_empty() || q["allowFreeText"] == true))
            .ok_or_else(bad)?;
        let mut values = BTreeSet::new();
        for choice in options {
            field(choice, "label")?;
            if !values.insert(field(choice, "value")?)
                || ["description", "preview"]
                    .iter()
                    .any(|k| choice.get(k).is_some_and(|s| !s.is_string()))
            {
                return Err(bad());
            }
        }
    }
    Ok(())
}

pub(crate) fn form_summary(questions: &[Value], answer: &str) -> Result<String> {
    let bad = || Error::invalid("Invalid questionnaire response");
    let answers: serde_json::Map<String, Value> =
        serde_json::from_str(answer).map_err(|_| bad())?;
    if answers
        .keys()
        .any(|k| !questions.iter().any(|q| q["id"] == *k))
    {
        return Err(bad());
    }
    let mut lines = Vec::new();
    for q in questions {
        let selected = match answers.get(field(q, "id")?) {
            Some(v) => v.as_array().ok_or_else(bad)?.as_slice(),
            None => &[],
        };
        if (q["required"] == true && selected.is_empty())
            || (q["multiSelect"] != true && selected.len() > 1)
        {
            return Err(bad());
        }
        let mut seen = BTreeSet::new();
        let mut labels = Vec::new();
        let mut free = false;
        for v in selected {
            let text = v
                .as_str()
                .filter(|s| !s.trim().is_empty() && s.len() <= 4096)
                .ok_or_else(bad)?;
            if !seen.insert(text) {
                return Err(bad());
            }
            if let Some(choice) = q["options"]
                .as_array()
                .ok_or_else(bad)?
                .iter()
                .find(|row| row["value"] == text)
            {
                labels.push(field(choice, "label")?);
            } else if !free && q["allowFreeText"] == true {
                labels.push(text);
                free = true
            } else {
                return Err(bad());
            }
        }
        if !labels.is_empty() {
            lines.push(format!("{} — {}", field(q, "prompt")?, labels.join(", ")))
        }
    }
    Ok(if lines.is_empty() {
        "Skipped".into()
    } else {
        lines.join("\n")
    })
}

impl Core {
    pub(crate) fn steer(&self, p: &Value, initiator: &str) -> Result<Value> {
        let turn = field(p, "turnId")?;
        let op = field(p, "operationId")?;
        let text = field(p, "text")?;
        if text.len() > 16384 {
            return Err(Error::invalid("Steering input too long"));
        }
        let key=self.0.db.write(|c|{
            if let Some((id,same))=c.query_row("SELECT id,turn_id=? AND text=? FROM turn_steers WHERE initiator=? AND operation_id=?",params![turn,text,initiator,op],|r|Ok((r.get::<_,String>(0)?,r.get::<_,bool>(1)?))).optional()?{
                if !same{return Err(Error::new("operation_conflict","Steering input changed"))}
                return Ok(id)
            }
            let key=id();
            let changed=c.execute("INSERT INTO turn_steers(id,turn_id,initiator,operation_id,text,status)
            SELECT ?,id,?,?,?,'pending' FROM turns WHERE id=? AND status='running' AND json_extract(report,'$.canSteer')=1
            AND (SELECT count(*) FROM turn_steers WHERE turn_id=turns.id)<32",params![key,initiator,op,text,turn])?;
            if changed==0{return Err(Error::new("cannot_steer","This turn is not accepting additional input"))}
            Ok(key)
        })?;
        let start = Instant::now();
        loop {
            let (status,active):(String,bool)=self.0.db.read()?.query_row("SELECT s.status,t.status='running' FROM turn_steers s JOIN turns t ON t.id=s.turn_id WHERE s.id=?",[&key],|r|Ok((r.get(0)?,r.get(1)?)))?;
            match status.as_str() {
                "accepted" => return Ok(json!({"id":key,"accepted":true})),
                "rejected" => {
                    return Err(Error::new(
                        "steer_rejected",
                        "Provider declined the extra input",
                    ));
                }
                _ if !active || start.elapsed() > Duration::from_secs(3) => {
                    if status == "pending" {
                        self.0.db.write(|c|Ok(c.execute("UPDATE turn_steers SET status='rejected' WHERE id=? AND status='pending'",[&key])?))?;
                        continue;
                    }
                    return Err(Error::new(
                        "outcome_unknown",
                        "Delivery could not be confirmed. Check the conversation before sending again.",
                    ));
                }
                _ => std::thread::sleep(Duration::from_millis(35)),
            }
        }
    }

    pub(crate) fn claim_steer(&self, turn: &str) -> Result<Option<Value>> {
        let c = self.0.db.read()?;
        let mut query=c.prepare_cached("UPDATE turn_steers SET status='submitted' WHERE rowid=(SELECT rowid FROM turn_steers WHERE turn_id=? AND status='pending' ORDER BY rowid LIMIT 1) AND EXISTS(SELECT 1 FROM turns WHERE id=? AND status='running') RETURNING id,text")?;
        Ok(query
            .query_row([turn, turn], |r| {
                Ok(json!({"id":r.get::<_,String>(0)?,"text":r.get::<_,String>(1)?}))
            })
            .optional()?)
    }

    pub(crate) fn steered(&self, turn: &str, p: &Value) -> Result<Value> {
        let key = field(p, "id")?;
        let accepted = p["accepted"]
            .as_bool()
            .ok_or_else(|| Error::invalid("Missing acknowledgement"))?;
        self.0.db.write(|c|{
            let text:String=c.query_row("UPDATE turn_steers SET status=? WHERE id=? AND turn_id=? AND status='submitted' RETURNING text",params![if accepted{"accepted"}else{"rejected"},key,turn],|r|r.get(0))?;
            if accepted{
                c.execute("UPDATE turns SET report=json_set(report,'$.steers',json_insert(coalesce(report->'steers','[]'),'$[#]',?)) WHERE id=?",params![text,turn])?;
                emit(c,"turn.steered",json!({"turnId":turn,"id":key}))?;
            }
            Ok(Value::Null)
        })
    }
}
