//! Only queued, one-off plugin jobs are portable. The receiver cannot claim
//! staged rows. The sender permanently releases execution before activation.
//! A retry only resumes the same handoff to the same pinned identity.
use crate::{Core, Error, Result, database::emit, entities::field, jobs};
use inf_transport::Peer;
use rusqlite::{Connection, params};
use serde_json::{Value, json};

fn conflict() -> Error {
    Error::new(
        "transfer_conflict",
        "Transfer identity, assignment or plugin version changed",
    )
}

fn matches_receipt(c: &Connection, body: &Value, peer: &Peer, direction: &str) -> Result<bool> {
    Ok(c.query_row("SELECT EXISTS(SELECT 1 FROM job_transfers WHERE transfer_id=? AND run_id=? AND peer=? AND fingerprint=? AND direction=? AND generation=? AND version=?)",
       params![field(body,"transferId")?,field(body,"id")?,peer.device_id,peer.fingerprint,direction,body["generation"].as_i64(),field(body,"version")?],|r|r.get(0))?)
}

impl Core {
    pub(crate) fn transfer(&self, params: Value) -> Result<Value> {
        let id = field(&params, "id")?;
        let transfer = field(&params, "transferId")?;
        let peer = self.execution_peer(field(&params, "peer")?)?;
        if transfer.len() > 128 || !peer.online {
            return Err(if !peer.online {
                inf_transport::Error::Offline.into()
            } else {
                Error::invalid("Invalid transfer ID")
            });
        }
        // Preflight before reserving a queued run. A missing plugin, incompatible
        // version or already-used operation must not leave the sender in limbo.
        let record = jobs::run(&*self.0.db.read()?, id)?;
        // Keep the worker generation stable between preflight and staging.
        let plugin = field(&record, "plugin")?;
        self.require_job(plugin, field(&record, "job")?)?;
        let package = self.0.plugins.get(plugin).ok_or_else(conflict)?;
        if record["status"] == "queued" && record["kind"] == "once" {
            let reply = self.remote(
                &peer.device_id,
                "internal.jobs.ready",
                json!({
                    "id":id,"transferId":transfer,"plugin":plugin,"job":record["job"],
                    "operationId":record["operationId"],"version":package.version()
                }),
            )?;
            if reply["transferId"] != transfer
                || reply["id"] != id
                || self.execution_peer(&peer.device_id)?.fingerprint != peer.fingerprint
            {
                return Err(conflict());
            }
        }
        let (body,ack)=self.0.db.write(|db|{
            let record=jobs::run(db,id)?;
            let version=package.version();
            let generation:i64=db.query_row("SELECT COALESCE(MAX(generation),0)+1 FROM job_transfers WHERE run_id=? AND direction='in'",[id],|row|row.get(0))?;
            let receipt=json!({"id":id,"transferId":transfer,"generation":generation,"version":version,"plugin":plugin,
                "job":record["job"],"operationId":record["operationId"],"dueAt":record["dueAt"],"params":record["params"]});
            if matches_receipt(db,&receipt,&peer,"out")? {
                let ack=db.query_row("SELECT acknowledged FROM job_transfers WHERE transfer_id=?",[transfer],|r|r.get::<_,bool>(0))?;
                return Ok((receipt,ack));
            }
            if db.execute("UPDATE job_runs SET status='transferring' WHERE id=? AND status='queued' AND kind='once'",[id])?!=1{
                return Err(conflict());
            }
            db.execute("INSERT INTO job_transfers (transfer_id,run_id,direction,peer,fingerprint,version,generation) VALUES(?,?,'out',?,?,?,?)",
                params![transfer,id,peer.device_id,peer.fingerprint,version,generation]).map_err(|_|conflict())?;
            emit(db,"job.transferring",json!({"id":id,"transferId":transfer,"peer":peer.device_id}))?;
            Ok((receipt,false))
        })?;
        let result = json!({"id":id,"transferId":transfer,"peer":peer.device_id,"generation":body["generation"],"status":"transferred"});
        if ack {
            return Ok(result);
        }
        for phase in ["internal.jobs.stage", "internal.jobs.activate"] {
            if self.execution_peer(&peer.device_id)?.fingerprint != peer.fingerprint {
                return Err(conflict());
            }
            let reply = self.remote(&peer.device_id, phase, body.clone())?;
            if reply["transferId"] != transfer || reply["id"] != id {
                return Err(conflict());
            }
            self.0.db.write(|db|{
                if !matches_receipt(db,&body,&peer,"out")? {return Err(conflict());}
                if phase=="internal.jobs.stage"{
                    if db.execute("UPDATE job_runs SET status='transferred' WHERE id=? AND status='transferring'",[id])?==1{
                        emit(db,"job.transferred",&result)?;
                    }
                } else {
                    db.execute("UPDATE job_transfers SET acknowledged=1 WHERE transfer_id=?",[transfer])?;
                }
                Ok(())
            })?;
        }
        Ok(result)
    }

    pub(crate) fn receive_transfer(&self, peer: &Peer, method: &str, body: Value) -> Result<Value> {
        let plugin = field(&body, "plugin")?;
        let job = field(&body, "job")?;
        self.require_job(plugin, job)?;
        let version = field(&body, "version")?;
        let package = self.0.plugins.get(plugin).ok_or_else(conflict)?;
        if version != package.version() {
            return Err(conflict());
        }
        let id = field(&body, "id")?;
        let transfer = field(&body, "transferId")?;
        let operation = field(&body, "operationId")?;
        if method == "internal.jobs.ready" {
            let c = self.0.db.read()?;
            if c.prepare("SELECT 1 FROM job_runs WHERE id=? OR (plugin=? AND operation_id=?) UNION ALL SELECT 1 FROM job_transfers WHERE transfer_id=?")?.exists(params![id,plugin,operation,transfer])?{
                return Err(conflict());
            }
            return Ok(json!({"transferId":transfer,"id":id}));
        }
        let args = body["params"].to_string();
        let due = body["dueAt"]
            .as_i64()
            .filter(|v| (0..=9_007_199_254_740_991).contains(v))
            .ok_or_else(conflict)?;
        let generation = body["generation"]
            .as_i64()
            .filter(|v| (1..=1_000_000).contains(v))
            .ok_or_else(conflict)?;
        if uuid::Uuid::parse_str(id).is_err()
            || transfer.len() > 128
            || operation.len() > 256
            || operation.starts_with("schedule:")
            || !body["params"].is_object()
            || args.len() > 8192
        {
            return Err(conflict());
        }
        self.0.db.write(|db|{
            if !matches_receipt(db,&body,peer,"in")?{
                if method!="internal.jobs.stage" {return Err(conflict());}
                db.execute("INSERT INTO job_runs(id,plugin,job,operation_id,kind,due_at,params,status) VALUES(?,?,?,?,'once',?,?,'staged')",
                    params![id,plugin,job,operation,due,args]).map_err(|_|conflict())?;
                db.execute("INSERT INTO job_transfers (transfer_id,run_id,direction,peer,fingerprint,version,generation) VALUES(?,?,'in',?,?,?,?)",
                    params![transfer,id,peer.device_id,peer.fingerprint,version,generation]).map_err(|_|conflict())?;
                emit(db,"job.staged",json!({"id":id,"peer":peer.device_id,"transferId":transfer}))?;
            }
            let run=jobs::run(db,id)?;
            if ["plugin","job","operationId","dueAt","params"].iter().any(|key|run[*key]!=body[*key]) {return Err(conflict());}
            if method=="internal.jobs.activate" && db.execute("UPDATE job_runs SET status='queued' WHERE id=? AND status='staged'",[id])?==1{
                db.execute("UPDATE job_transfers SET acknowledged=1 WHERE transfer_id=?",[transfer])?;
                emit(db,"job.queued",json!({"id":id,"transferId":transfer}))?;
            }
            Ok(json!({"transferId":transfer,"id":id}))
        })
    }
}
