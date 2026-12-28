//! Exercise the real read statements against one synthetic SQLite journal.
//! Compare SQLite VM work instead of using a flaky wall-clock threshold.
use super::*;
use rusqlite::{StatementStatus, params_from_iter, types::Null};
use std::time::Instant;

fn key(id: u32) -> String {
    format!("{id:032x}")
}

fn seed(db: &Connection, grant: &Grant, root: u32, worker: u32, count: u32) {
    let owner = key(0);
    let id = key(worker);
    let task = key(root * 100 + worker);
    let title = "📚".repeat(240);
    let endpoint = |chat: &str| json!({"id":chat,"title":title,"agent":{"provider":"codex","model":"test"},"anchor":0});
    let message = if worker == 1 && root == 1 {
        "🌍".repeat(4096)
    } else {
        "history".repeat(16)
    };
    let data = json!({
        "task":{"id":task,"root":key(root),"began":now(),"grant":grant,
            "owner":endpoint(&owner),"worker":endpoint(&id)},
        "text":message
    });
    db.execute(
        "WITH RECURSIVE series(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM series WHERE i<?1)
         INSERT INTO inf_control_mail(id,root,task,source,destination,status,data)
         SELECT ?2 || '-' || ?1 || '-' || i,?3,?2,CASE WHEN i%2 THEN ?4 ELSE ?5 END,
                CASE WHEN i%2 THEN ?5 ELSE ?4 END,'completed',?6 FROM series",
        params![count, task, key(root), owner, id, data.to_string()],
    )
    .unwrap();
}

// The cached statement retains the counters of the production read. EXPLAIN
// also reveals any reads of the raw ticket column from the journal table.
fn stats(db: &Connection, sql: &str) -> (i32, i32, usize) {
    let cached = db.prepare_cached(sql).unwrap();
    assert!(cached.readonly());
    let runs = cached.reset_status(StatementStatus::Run);
    let steps = cached.reset_status(StatementStatus::VmStep);
    let table: i64 = db
        .query_row(
            "SELECT rootpage FROM sqlite_master WHERE name='inf_control_mail'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let ticket: i64 = db
        .query_row(
            "SELECT cid FROM pragma_table_info('inf_control_mail') WHERE name='data'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let mut opcodes = db.prepare(&format!("EXPLAIN {sql}")).unwrap();
    if std::env::var_os("INF_GRAPH_PROFILE_PLAN").is_some() {
        let mut plan = db.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).unwrap();
        let params = std::iter::repeat_n(Null, plan.parameter_count());
        let mut lines = plan.query(params_from_iter(params)).unwrap();
        while let Some(row) = lines.next().unwrap() {
            eprintln!("{}", row.get::<_, String>(3).unwrap());
        }
    }
    let nulls = std::iter::repeat_n(Null, opcodes.parameter_count());
    let mut rows = opcodes.query(params_from_iter(nulls)).unwrap();
    let mut cursors = Vec::new();
    let mut reads = 0;
    while let Some(row) = rows.next().unwrap() {
        let op: String = row.get(1).unwrap();
        let cursor: i64 = row.get(2).unwrap();
        let arg: i64 = row.get(3).unwrap();
        if op == "OpenRead" && arg == table {
            cursors.push(cursor);
        }
        if op == "Column" && cursors.contains(&cursor) && arg == ticket {
            reads += 1;
        }
    }
    (runs, steps, reads)
}

fn measure(
    db: &Connection,
    grant: &Grant,
    phase: &str,
    chain_page: u32,
    worker_page: u32,
    after: Option<i64>,
) -> (i32, i32) {
    let id = key(101);
    let worker = key(1);
    let bytes = |data: &Value| {
        json!({"nodeId":grant.node,"scope":grant.scope,
        "installation":grant.installation,"epoch":grant.epoch,"data":data})
        .to_string()
        .len()
    };
    let start = Instant::now();
    let graph = overview(db, grant, None, Some(&id), chain_page, Some(worker_page))
        .unwrap()
        .unwrap();
    let elapsed = start.elapsed();
    let headers = stats(db, &summary_sql(Summary::Chains));
    let edges = stats(db, &summary_sql(Summary::Workers));
    eprintln!(
        "{phase} graph={} bytes, {elapsed:?}, (queries, steps, ticket read sites) headers={headers:?} workers={edges:?}",
        bytes(&graph)
    );
    assert_eq!(headers.0 + edges.0, 2);
    assert_eq!(headers.2 + edges.2, 0, "an overview touched ticket data");
    assert!(!graph.to_string().contains("📚"));
    assert!(!graph.to_string().contains("🌍"));
    assert!(bytes(&graph) < 8192);
    let start = Instant::now();
    let page = messages(db, grant, &id, Some(&worker), None, after)
        .unwrap()
        .unwrap();
    let elapsed = start.elapsed();
    let lookup = stats(db, &lookup_sql());
    let history = stats(db, &history_sql(after.is_some(), true));
    eprintln!(
        "{phase} history={} bytes, {elapsed:?}, lookup={lookup:?} rows={history:?}",
        bytes(&page)
    );
    assert_eq!(lookup.0 + history.0, 2);
    assert_eq!(lookup.2, 0);
    // Both projections are on the final 12 positions only. The second runs
    // only for replies to the coordinator and never leaves the owner.
    assert_eq!(history.2, 2, "only message text and the report marker");
    assert_eq!(page["items"].as_array().unwrap().len(), MESSAGES);
    assert!(bytes(&page) < 200 * 1024);
    (headers.1 + edges.1, lookup.1 + history.1)
}

#[test]
fn graph_cost_of_a_sparse_connection_and_long_unrelated_history() {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(include_str!("schema.sql")).unwrap();
    let grant: Grant = serde_json::from_value(json!({
        "node":"studio","scope":"a".repeat(64),"installation":[1,"studio"],"limit":"unlimited","epoch":1
    }))
    .unwrap();
    seed(&db, &grant, 1, 1, 36);
    let baseline = measure(&db, &grant, "baseline", 0, 0, None);
    seed(&db, &grant, 1, 2, 2);
    let short = measure(&db, &grant, "short sibling", 0, 0, None);
    seed(&db, &grant, 1, 2, 8192);
    let siblings = measure(&db, &grant, "sibling", 0, 0, None);
    assert!(siblings.0 < short.0 + 100);
    assert_eq!(siblings.1, short.1);
    seed(&db, &grant, 2, 1, 2);
    let another = measure(&db, &grant, "short other", 0, 0, None);
    seed(&db, &grant, 2, 1, 8192);
    let long = measure(&db, &grant, "long other", 0, 0, None);
    assert!(long.0 < another.0 + 100);
    assert_eq!(long.1, another.1);
    for root in 3..=52 {
        seed(&db, &grant, root, 1, 1);
    }
    for worker in 3..=20 {
        seed(&db, &grant, 1, worker, 1);
    }
    let others = measure(&db, &grant, "foreign chain", 0, 0, None);
    let next = measure(&db, &grant, "another page", 1, 1, Some(12));
    assert!(others.1 < baseline.1 + 100);
    assert!(next.1 < baseline.1 + 100);
    eprintln!("total graph/history steps {baseline:?} {siblings:?} {others:?} {next:?}");

    // Ranking distinct chains costs more than skipping a long exchange.
    // Keep the larger comparison opt-in alongside the full query plans.
    if std::env::var_os("INF_GRAPH_PROFILE_PLAN").is_some() {
        for root in 53..=8192 {
            seed(&db, &grant, root, 1, 1);
        }
        let many = measure(&db, &grant, "8192 chains", 0, 0, None);
        let deep = measure(&db, &grant, "deep page", 340, 1, Some(12));
        assert_eq!(many.1, others.1);
        assert_eq!(deep.1, next.1);
    }
}
