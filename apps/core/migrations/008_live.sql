CREATE TABLE chat_creations (
    initiator TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    chat_id TEXT NOT NULL UNIQUE REFERENCES chats(id),
    title TEXT NOT NULL,
    PRIMARY KEY (initiator, operation_id)
) STRICT;

CREATE TABLE turn_steers (
    id TEXT PRIMARY KEY,
    turn_id TEXT NOT NULL REFERENCES turns(id),
    initiator TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    text TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','submitted','accepted','rejected')),
    UNIQUE (initiator,operation_id)
) STRICT;
CREATE INDEX steers_by_turn ON turn_steers(turn_id,status);
