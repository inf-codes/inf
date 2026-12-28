//! A read-only view of the owner's delivery journal. A task is the public
//! address of a chain. Turn IDs, tickets and provider transcripts stay local.
use super::{
    ActionError, Connection, Grant, Host, LIFETIME, Outcome, Runtime, Value, failed, json, now,
};
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;

#[cfg(all(test, unix))]
#[path = "graph_profile.rs"]
mod profile;

const CHAINS: u32 = 24;
const WORKERS: u32 = 8;
const MESSAGES: usize = 12;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Request {
    node_id: String,
    scope: String,
    installation: (u64, String),
    epoch: u64,
    query: Query,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Query {
    Overview {
        current: Option<String>,
        task_id: Option<String>,
        chain_page: u32,
        worker_page: Option<u32>,
    },
    Messages {
        task_id: String,
        worker: Option<String>,
        before: Option<i64>,
        after: Option<i64>,
    },
}

fn task(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|c| c.is_ascii_hexdigit())
}

impl Runtime {
    pub(super) fn graph(&self, host: &Host, req: Request) -> Outcome {
        let grant = Grant::read(host)?;
        if req.node_id != grant.node
            || req.scope != grant.scope
            || req.installation != grant.installation
            || req.epoch != grant.epoch
        {
            return Err(ActionError::Forbidden);
        }
        let data = self
            .store
            .with_connection(|db| match req.query {
                Query::Overview {
                    current,
                    task_id,
                    chain_page,
                    worker_page,
                } if task_id.as_deref().is_none_or(task)
                    && current.as_deref().is_none_or(|id| super::valid(id, 128)) =>
                {
                    overview(
                        db,
                        &grant,
                        current.as_deref(),
                        task_id.as_deref(),
                        chain_page,
                        worker_page,
                    )
                }
                Query::Messages {
                    task_id,
                    worker,
                    before,
                    after,
                } if task(&task_id)
                    && worker.as_deref().is_none_or(|id| super::valid(id, 128))
                    && before.zip(after).is_none()
                    && before.is_none_or(|n| n > 0)
                    && after.is_none_or(|n| n >= 0) =>
                {
                    messages(db, &grant, &task_id, worker.as_deref(), before, after)
                }
                _ => Ok(Err(ActionError::InvalidPayload)),
            })
            .map_err(failed)??;
        grant.check(host)?;
        Ok(json!({
            "nodeId":grant.node, "scope":grant.scope, "installation":grant.installation,
            "epoch":grant.epoch, "data":data
        }))
    }
}

enum Summary {
    Chains,
    Workers,
}

// A long dialogue has many messages but only a few combinations of task,
// sender and delivery state. Seek to each distinct key in the covering index,
// then look up its last position. The JSON array in the index is a single,
// unambiguous sort key, so SQLite can skip a whole run of matching entries.
fn summary_sql(summary: Summary) -> String {
    let scope = "status<>'removed' AND json_extract(data,'$.task.grant.node')=?1
                    AND json_extract(data,'$.task.grant.scope')=?2";
    let (query, roots) = match summary {
        Summary::Workers => (WORKERS_SQL, "VALUES (?3)".to_owned()),
        Summary::Chains => (
            CHAINS_SQL,
            format!(
                "SELECT min(root) FROM inf_control_mail WHERE {scope}
          UNION ALL
          SELECT (SELECT min(root) FROM inf_control_mail WHERE {scope} AND root>r.root)
          FROM roots r WHERE r.root IS NOT NULL"
            ),
        ),
    };
    let entries = format!(
        "FROM inf_control_mail INDEXED BY inf_control_graph_headers
                           WHERE {scope} AND root=r.root"
    );
    format!("WITH RECURSIVE roots(root) AS ({roots}), ranges(root,k) AS (
        SELECT r.root, (SELECT min(json_array(task,source,status)) {entries})
        FROM roots r WHERE r.root IS NOT NULL
        UNION ALL
        SELECT r.root, (SELECT min(json_array(task,source,status)) {entries}
                        AND json_array(task,source,status)>r.k)
        FROM ranges r WHERE r.k IS NOT NULL
    ), deliveries AS MATERIALIZED (
        SELECT r.root, json_extract(r.k,'$[0]') AS task, json_extract(r.k,'$[1]') AS source,
            json_extract(r.k,'$[2]') AS status,m.seq,m.destination,
            json_extract(m.data,'$.task.began') AS began,
            json_extract(m.data,'$.task.grant.epoch') AS epoch,
            json_extract(m.data,'$.task.grant.installation[0]') AS version,
            json_extract(m.data,'$.task.grant.installation[1]') AS writer,
            json_extract(m.data,'$.task.grant.limit') AS allowance,
            (SELECT max(seq) {entries} AND json_array(task,source,status)=r.k) AS last_seq
        FROM ranges r CROSS JOIN inf_control_mail m INDEXED BY inf_control_graph_headers
        WHERE r.k IS NOT NULL AND m.status<>'removed' AND json_extract(m.data,'$.task.grant.node')=?1
          AND json_extract(m.data,'$.task.grant.scope')=?2
          AND m.root=r.root AND json_array(m.task,m.source,m.status)=r.k
          AND m.seq=(SELECT min(seq) {entries} AND json_array(task,source,status)=r.k)
    ), {query}")
}

const CHAINS_SQL: &str = "
    grouped AS (
        SELECT root, min(seq) AS first, max(last_seq) AS latest,
            min(seq) FILTER (WHERE status IN ('pending','admitted')) AS running,
            min(seq) FILTER (WHERE ?3 IN (source,destination)) AS relevant,
            min(seq) FILTER (WHERE task=?4) AS focus, min(began) AS began,
            max(epoch IS NOT ?6 OR version IS NOT ?7 OR writer IS NOT ?8
                OR allowance IS NOT json_extract(?9,'$')) AS revoked
        FROM deliveries GROUP BY root
    ), headers AS (
        SELECT g.*, m.task, m.source,
               (s.root IS NOT NULL OR g.began<=?5 OR g.revoked) AS closed
        FROM grouped g JOIN inf_control_mail m ON m.seq=g.first
        LEFT JOIN inf_control_stopped s ON s.root=g.root
    ), ranked AS (
        SELECT *, row_number() OVER (PARTITION BY source, began/60000 ORDER BY first) AS occurrence,
            row_number() OVER (ORDER BY (running IS NOT NULL AND NOT closed) DESC,
                (relevant IS NOT NULL) DESC, latest DESC) AS position FROM headers
    )
    SELECT r.root, r.task, r.source, CASE WHEN f.source=r.source THEN f.destination ELSE f.source END,
           r.began, r.running IS NOT NULL AND NOT r.closed, r.closed, r.position,
           r.focus IS NOT NULL, r.occurrence
    FROM ranked r JOIN inf_control_mail f ON f.seq=coalesce(
        r.focus, CASE WHEN NOT r.closed THEN r.running END, r.relevant, r.first)
    WHERE r.position BETWEEN ?10+1 AND ?10+?11+1 OR r.focus IS NOT NULL
    ORDER BY r.position";

fn overview(
    db: &Connection,
    grant: &Grant,
    current: Option<&str>,
    task_id: Option<&str>,
    chain_page: u32,
    worker_page: Option<u32>,
) -> rusqlite::Result<Outcome> {
    // A chain can contain multiple assignments to the same worker. Keep the
    // first surviving task as a stable handle even when a new reply arrives.
    // Include a selected task outside this page without walking earlier pages.
    let mut statement = db.prepare_cached(&summary_sql(Summary::Chains))?;
    let start = i64::from(chain_page) * i64::from(CHAINS);
    let mut rows = statement.query(params![
        grant.node,
        grant.scope,
        current,
        task_id,
        now().saturating_sub(LIFETIME) as i64,
        grant.epoch as i64,
        grant.installation.0 as i64,
        grant.installation.1,
        json!(grant.limit).to_string(),
        start,
        CHAINS
    ])?;
    let mut items = Vec::new();
    let mut selected = None;
    let mut more = false;
    while let Some(row) = rows.next()? {
        let owner: String = row.get(2)?;
        let worker: String = row.get(3)?;
        let focused: bool = row.get(8)?;
        let position: i64 = row.get(7)?;
        let chain = json!({
            "taskId":row.get::<_, String>(1)?, "owner":owner, "occurrence":row.get::<_,u32>(9)?,
            "began":row.get::<_, i64>(4)?, "active":row.get::<_, bool>(5)?,
            "closed":row.get::<_, bool>(6)?
        });
        if focused || (task_id.is_none() && selected.is_none()) {
            selected = Some((row.get::<_, String>(0)?, owner, worker, chain.clone()));
        }
        if position > start + i64::from(CHAINS) {
            more = true;
        } else if position > start {
            items.push(chain);
        }
    }
    let mut data = json!({"kind":"overview", "items":items, "more":more, "selected":null});
    if let Some((root, owner, focus, chain)) = selected {
        let Some(mut edges) = workers(db, grant, &root, &owner, &focus, worker_page)? else {
            return Ok(Err(ActionError::Unavailable));
        };
        edges["chain"] = chain;
        edges["focus"] = json!(focus);
        data["selected"] = edges;
    } else if task_id.is_some() {
        return Ok(Err(ActionError::Unavailable));
    }
    Ok(Ok(data))
}

const WORKERS_SQL: &str = "
    grouped AS (
        SELECT CASE WHEN source=?4 THEN destination ELSE source END AS worker, min(seq) AS first,
            count(DISTINCT task) AS tasks,
            coalesce(max(last_seq) FILTER (WHERE source=?4 AND status='admitted'),
                     max(last_seq) FILTER (WHERE source=?4 AND status='pending'),
                     max(last_seq) FILTER (WHERE source=?4)) AS sent,
            max(last_seq) FILTER (WHERE destination=?4 AND status='admitted') AS admitted,
            max(last_seq) FILTER (WHERE destination=?4 AND status='pending') AS pending,
            max(last_seq) FILTER (WHERE destination=?4) AS last
        FROM deliveries WHERE ?4 IN (source,destination) GROUP BY worker
    ), edges AS (
        SELECT *, coalesce(admitted,pending,last) AS reply,
            coalesce(max(admitted) OVER (),max(pending) OVER (),max(last) OVER ()) AS received,
            (row_number() OVER (ORDER BY first)-1)/?5 AS page, count(*) OVER () AS total
        FROM grouped
    )
    SELECT e.worker, e.tasks, a.status, b.status, e.page, e.total, c.status
    FROM edges e JOIN inf_control_mail a ON a.seq=e.sent
    LEFT JOIN inf_control_mail b ON b.seq=e.reply
    LEFT JOIN inf_control_mail c ON c.seq=e.received
    WHERE e.page=coalesce(?6,(SELECT page FROM edges WHERE worker=?7))
    ORDER BY e.first";

fn workers(
    db: &Connection,
    grant: &Grant,
    root: &str,
    owner: &str,
    focus: &str,
    page: Option<u32>,
) -> rusqlite::Result<Option<Value>> {
    // Each direction shows an in-flight delivery first, then the latest
    // delivery to that endpoint. A processed message is not a finished task.
    let mut statement = db.prepare_cached(&summary_sql(Summary::Workers))?;
    let mut rows = statement.query(params![
        grant.node,
        grant.scope,
        root,
        owner,
        WORKERS,
        page,
        focus
    ])?;
    let mut items = Vec::new();
    let mut total = 0u32;
    let mut index = 0u32;
    let mut received = None;
    while let Some(row) = rows.next()? {
        items.push(json!({
            "worker":row.get::<_, String>(0)?, "tasks":row.get::<_, u32>(1)?,
            "sent":row.get::<_, String>(2)?, "reply":row.get::<_, Option<String>>(3)?
        }));
        index = row.get(4)?;
        total = row.get(5)?;
        received = row.get::<_, Option<String>>(6)?;
    }
    Ok((!items.is_empty()).then(|| {
        json!({
            "edges":items, "page":index, "pages":total.div_ceil(WORKERS), "received":received
        })
    }))
}

// The index also authorizes an individual position. Even resolving the
// first assignment of each task must not deserialize its original ticket.
const OWNED: &str = "t.status<>'removed' AND EXISTS (
    SELECT 1 FROM inf_control_mail g INDEXED BY inf_control_graph_headers
    WHERE g.status<>'removed' AND json_extract(g.data,'$.task.grant.node')=?2
      AND json_extract(g.data,'$.task.grant.scope')=?3 AND g.root=t.root
      AND json_array(g.task,g.source,g.status)=json_array(t.task,t.source,t.status)
      AND g.seq=t.seq)";

fn lookup_sql() -> String {
    format!(
        "SELECT t.root,t.source FROM inf_control_mail t INDEXED BY inf_control_threads
             WHERE t.task=?1 AND {OWNED} ORDER BY t.seq LIMIT 1"
    )
}

fn history_sql(forward: bool, branch: bool) -> String {
    let order = if forward { "ASC" } else { "DESC" };
    // A nullable OR predicate would walk all newer messages on other
    // branches. Keep both paths ordered by seq and seek directly by cursor.
    let (index, filter) = if branch {
        (
            "inf_control_graph_branch",
            "AND json_extract(t.data,'$.task.worker.id')=?5
         AND ?5 IN (t.source,t.destination)",
        )
    } else {
        ("inf_control_chains", "")
    };
    format!(
        "WITH positions AS MATERIALIZED (
            SELECT t.seq FROM inf_control_mail t INDEXED BY {index}
            WHERE t.root=?1 AND {OWNED} AND ?4 IN (t.source,t.destination)
              {filter} AND t.seq>?6 AND t.seq<?7 ORDER BY t.seq {order} LIMIT ?8+1
         ), page AS MATERIALIZED (
            SELECT seq FROM positions ORDER BY seq {order} LIMIT ?8
         )
         SELECT m.seq,m.task,m.source,m.destination,m.status,json_extract(m.data,'$.text'),
                m.seq=(SELECT min(t.seq) FROM inf_control_mail t INDEXED BY inf_control_threads
                       WHERE t.task=m.task AND t.root=m.root AND {OWNED}),
                (SELECT count(*) FROM positions)>?8,
                CASE WHEN m.destination=?4 THEN json_extract(m.data,'$.final_for') END
         FROM page p JOIN inf_control_mail m ON m.seq=p.seq
         ORDER BY m.seq {order}"
    )
}

fn messages(
    db: &Connection,
    grant: &Grant,
    id: &str,
    worker: Option<&str>,
    before: Option<i64>,
    after: Option<i64>,
) -> rusqlite::Result<Outcome> {
    let Some((root, owner)) = db
        .prepare_cached(&lookup_sql())?
        .query_row(params![id, grant.node, grant.scope], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })
        .optional()?
    else {
        return Ok(Err(ActionError::Unavailable));
    };
    if worker == Some(&owner) {
        return Ok(Err(ActionError::InvalidPayload));
    }
    // Zero anchors the first page even when many deliveries arrive at once.
    // A positive cursor follows a real, previously visible position.
    let mut statement = db.prepare_cached(&history_sql(after.is_some(), worker.is_some()))?;
    let mut rows = statement.query(params![
        root,
        grant.node,
        grant.scope,
        owner,
        worker,
        after.unwrap_or(0),
        before.unwrap_or(i64::MAX),
        MESSAGES as i64
    ])?;
    let mut items = Vec::new();
    let mut more = false;
    while let Some(row) = rows.next()? {
        more = row.get(7)?;
        let mut item = json!({
            "seq":row.get::<_, i64>(0)?, "taskId":row.get::<_, String>(1)?,
            "from":row.get::<_, String>(2)?, "to":row.get::<_, String>(3)?,
            "status":row.get::<_, String>(4)?, "text":row.get::<_, String>(5)?,
            "assignment":row.get::<_, bool>(6)?
        });
        // Keep the worker turn ID local. A report remains a report even if
        // delivery fails or the user later restores an archived worker.
        if matches!(row.get_ref(8)?, rusqlite::types::ValueRef::Text(turn) if !turn.is_empty()) {
            item["final"] = json!(true);
        }
        items.push(item);
    }
    if after.is_none() {
        items.reverse();
    }
    Ok(Ok(json!({
        "kind":"messages", "taskId":id, "worker":worker, "items":items,
        "older":after.map_or(more, |seq| seq > 0),
        "newer":before.is_some() || (after.is_some() && more)
    })))
}
