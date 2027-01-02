-- Keep large input outside turn JSON. A pending turn keeps its ID on admission.
CREATE TABLE turn_uploads (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats(id),
    initiator TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    slot INTEGER NOT NULL CHECK (slot BETWEEN 0 AND 15),
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL CHECK (size BETWEEN 1 AND 36700160),
    received INTEGER NOT NULL DEFAULT 0 CHECK (received BETWEEN 0 AND size),
    utf8_tail BLOB NOT NULL DEFAULT x'',
    touched INTEGER NOT NULL DEFAULT (unixepoch()),
    turn_id TEXT,
    UNIQUE (initiator, operation_id, slot)
) STRICT;

CREATE INDEX turn_uploads_pending ON turn_uploads(touched) WHERE turn_id IS NULL;
CREATE INDEX turn_uploads_turn ON turn_uploads(turn_id) WHERE turn_id IS NOT NULL;

CREATE TABLE turn_upload_parts (
    upload_id TEXT NOT NULL REFERENCES turn_uploads(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    data BLOB NOT NULL,
    PRIMARY KEY (upload_id, position)
) STRICT, WITHOUT ROWID;
