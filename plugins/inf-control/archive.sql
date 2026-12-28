-- This connection owns the live dispatchers. Only a new start can enroll a
-- worker, in the same transaction that creates its chat and first delivery.
-- Reopening the database never picks up work from an old session.
CREATE TEMP TABLE IF NOT EXISTS inf_control_workers (
    chat TEXT PRIMARY KEY,
    task TEXT NOT NULL UNIQUE,
    root TEXT NOT NULL,
    title TEXT NOT NULL,
    started_by TEXT NOT NULL,
    expires INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS temp.inf_control_worker_roots ON inf_control_workers(root);

-- Revoke eligibility on the original edit, even if a second device restores
-- the chat, unpins it or changes the title back before the report arrives.
-- A successful automatic archive consumes the same temporary entry.
CREATE TEMP TRIGGER IF NOT EXISTS inf_control_worker_edits
AFTER UPDATE OF value ON main.state
WHEN NEW.plugin='chats' AND EXISTS (SELECT 1 FROM inf_control_workers)
BEGIN
    DELETE FROM inf_control_workers
    WHERE expires <= unixepoch() * 1000 OR chat IN (
        SELECT w.chat FROM json_each(NEW.value) c
        JOIN inf_control_workers w ON w.chat=json_extract(c.value,'$.id')
        WHERE json_extract(c.value,'$.pinned') OR json_extract(c.value,'$.archived')
           OR json_extract(c.value,'$.title') IS NOT w.title
    );
END;
