ALTER TABLE chats ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chats ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chats ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chats ADD COLUMN created_at INTEGER;
ALTER TABLE chats ADD COLUMN updated_at INTEGER;
ALTER TABLE turns ADD COLUMN created_at INTEGER;
ALTER TABLE turns ADD COLUMN options TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(options));
ALTER TABLE turns ADD COLUMN report TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(report));
ALTER TABLE turns ADD COLUMN images TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(images));
ALTER TABLE turns ADD COLUMN live_question INTEGER NOT NULL DEFAULT 0;
CREATE TRIGGER timestamp_chat AFTER INSERT ON chats
BEGIN
    UPDATE chats SET created_at=CAST(unixepoch('subsec')*1000 AS INTEGER),updated_at=CAST(unixepoch('subsec')*1000 AS INTEGER) WHERE id=NEW.id;
END;
CREATE TRIGGER timestamp_turn AFTER INSERT ON turns
BEGIN
    UPDATE turns SET created_at=coalesce(NEW.created_at,CAST(unixepoch('subsec')*1000 AS INTEGER)) WHERE id=NEW.id;
    UPDATE chats SET updated_at=CAST(unixepoch('subsec')*1000 AS INTEGER) WHERE id=NEW.chat_id;
END;
CREATE TRIGGER timestamp_status AFTER UPDATE OF status ON turns
BEGIN
    UPDATE chats SET updated_at=CAST(unixepoch('subsec')*1000 AS INTEGER) WHERE id=NEW.chat_id;
END;
CREATE TABLE chat_forks (
    initiator TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    turn_id TEXT NOT NULL REFERENCES turns(id),
    chat_id TEXT NOT NULL UNIQUE REFERENCES chats(id),
    PRIMARY KEY (initiator,operation_id)
) STRICT;
CREATE TABLE pending_turns (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats(id),
    provider_id TEXT NOT NULL,
    initiator TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    input TEXT NOT NULL,
    options TEXT NOT NULL CHECK(json_valid(options)),
    UNIQUE (initiator,operation_id)
) STRICT;
CREATE INDEX pending_by_chat ON pending_turns(chat_id);
CREATE INDEX turns_by_chat ON turns(chat_id);
CREATE INDEX messages_by_turn ON messages(turn_id);
