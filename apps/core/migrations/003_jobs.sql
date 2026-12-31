CREATE TABLE job_schedules (
    plugin TEXT NOT NULL,
    job TEXT NOT NULL,
    schedule TEXT NOT NULL CHECK(json_valid(schedule)),
    paused INTEGER NOT NULL DEFAULT 0 CHECK(paused IN (0,1)),
    active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
    next_at INTEGER,
    PRIMARY KEY(plugin, job)
) STRICT;

CREATE TABLE job_runs (
    id TEXT PRIMARY KEY,
    plugin TEXT NOT NULL,
    job TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('once','manual','scheduled')),
    due_at INTEGER NOT NULL,
    params TEXT NOT NULL CHECK(json_valid(params) AND json_type(params)='object'),
    status TEXT NOT NULL CHECK(status IN (
      'queued','running','completed','failed','interrupted','cancelled',
      'transferring','transferred','staged'
    )),
    started_at INTEGER,
    finished_at INTEGER,
    result TEXT CHECK(result IS NULL OR json_valid(result)),
    error TEXT,
    UNIQUE(plugin, operation_id)
) STRICT;
CREATE INDEX jobs_due ON job_runs(due_at) WHERE status='queued';
CREATE UNIQUE INDEX one_worker_per_job ON job_runs(plugin,job) WHERE status='running';
