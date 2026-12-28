-- Serialize bounded task documents privately, including the last five runs.
-- turn_id is written atomically with provider_turns and the chat prompt.
CREATE TABLE IF NOT EXISTS automation_jobs (
    id TEXT PRIMARY KEY,
    body TEXT NOT NULL,
    turn_id TEXT UNIQUE
);

-- No prompts survive removal in this deduplication index.
CREATE TABLE IF NOT EXISTS automation_receipts (
    request_id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL UNIQUE,
    digest BLOB NOT NULL
) WITHOUT ROWID;
