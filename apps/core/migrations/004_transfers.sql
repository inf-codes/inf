CREATE TABLE job_transfers (
    transfer_id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES job_runs(id),
    direction TEXT NOT NULL CHECK(direction IN ('in','out')),
    peer TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    version TEXT NOT NULL,
    generation INTEGER NOT NULL CHECK (generation>0),
    acknowledged INTEGER NOT NULL DEFAULT 0,
    UNIQUE (run_id,direction)
) STRICT;
