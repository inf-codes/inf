-- Requests are scoped to one private owner database. A spent ID must not
-- become valid again after the target, a provider receipt or a chat disappears.
CREATE TABLE IF NOT EXISTS inf_control_receipts (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    target TEXT NOT NULL,
    status TEXT NOT NULL,
    task TEXT
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS inf_control_mail (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    root TEXT NOT NULL,
    task TEXT NOT NULL,
    source TEXT NOT NULL,
    destination TEXT NOT NULL,
    turn_id TEXT UNIQUE,
    status TEXT NOT NULL,
    data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS inf_control_addresses ON inf_control_mail(destination, status, seq);
CREATE INDEX IF NOT EXISTS inf_control_senders ON inf_control_mail(source, seq);
CREATE INDEX IF NOT EXISTS inf_control_threads ON inf_control_mail(task, seq);
CREATE INDEX IF NOT EXISTS inf_control_chains ON inf_control_mail(root);
CREATE INDEX IF NOT EXISTS inf_control_active_roots ON inf_control_mail(root)
    WHERE status IN ('pending', 'admitted');
-- Page each direction by sequence and count visible deliveries without
-- decoding private message bodies on every refresh of a long exchange.
CREATE INDEX IF NOT EXISTS inf_control_history_source ON inf_control_mail(
    source, json_extract(data,'$.task.grant.node'), json_extract(data,'$.task.grant.scope'),
    seq, json_type(data,'$.task.grant.limit'), task, root
) WHERE status<>'removed';
CREATE INDEX IF NOT EXISTS inf_control_history_destination ON inf_control_mail(
    destination, json_extract(data,'$.task.grant.node'), json_extract(data,'$.task.grant.scope'),
    seq, json_type(data,'$.task.grant.limit'), task, root
) WHERE status<>'removed';
-- Seek to the first and last delivery of each task, sender and state.
CREATE INDEX IF NOT EXISTS inf_control_graph_headers ON inf_control_mail(
    json_extract(data, '$.task.grant.node'), json_extract(data, '$.task.grant.scope'),
    root, json_array(task, source, status), seq, destination,
    json_extract(data, '$.task.began'), json_extract(data, '$.task.grant.epoch'),
    json_extract(data, '$.task.grant.installation[0]'),
    json_extract(data, '$.task.grant.installation[1]'), json_extract(data, '$.task.grant.limit')
) WHERE status<>'removed';
-- A worker may have several tasks. Seek by journal position across them.
CREATE INDEX IF NOT EXISTS inf_control_graph_branch ON inf_control_mail(
    root, json_extract(data, '$.task.worker.id'), seq
) WHERE status<>'removed';
CREATE TABLE IF NOT EXISTS inf_control_stopped (root TEXT PRIMARY KEY) WITHOUT ROWID;

-- A process restart is a boundary. Never guess whether a provider saw
-- a request or replay a pending model call on its own.
UPDATE inf_control_mail SET status='interrupted' WHERE status IN ('pending', 'admitted');
