-- A failed or cancelled turn pauses only its own follow-ups. Other
-- conversations can take the released slot immediately.
ALTER TABLE pending_turns ADD COLUMN paused INTEGER NOT NULL DEFAULT 0 CHECK(paused IN (0,1));

-- Dequeuing must forget payloads but must not make an operation executable again.
CREATE TABLE cancelled_queue (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats(id),
    provider_id TEXT NOT NULL,
    initiator TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    fingerprint BLOB NOT NULL,
    UNIQUE (initiator, operation_id)
) STRICT;
