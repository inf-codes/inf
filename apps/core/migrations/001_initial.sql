CREATE TABLE identity (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    network_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    node_id TEXT NOT NULL UNIQUE
) STRICT;

CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    path TEXT NOT NULL,
    git_dir TEXT UNIQUE NOT NULL
) STRICT;

CREATE TABLE workspaces (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    node_id TEXT NOT NULL REFERENCES identity(node_id),
    path TEXT NOT NULL UNIQUE
) STRICT;

CREATE TABLE chats (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    title TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX chats_by_workspace ON chats(workspace_id);

CREATE TABLE turns (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats(id),
    execution_node_id TEXT NOT NULL REFERENCES identity(node_id),
    provider_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN
        ('running','waiting_for_input','completed','failed','cancelled','interrupted')),
    initiator TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    input TEXT NOT NULL,
    interaction_id TEXT UNIQUE,
    question TEXT,
    answer TEXT,
    error TEXT,
    UNIQUE(initiator, operation_id),
    CHECK ((status = 'waiting_for_input') = (interaction_id IS NOT NULL)),
    CHECK ((question IS NULL) = (interaction_id IS NULL))
) STRICT;
CREATE UNIQUE INDEX one_active_turn ON turns(chat_id)
    WHERE status IN ('running','waiting_for_input');

CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats(id),
    turn_id TEXT NOT NULL REFERENCES turns(id),
    role TEXT NOT NULL CHECK (role IN ('user','assistant')),
    text TEXT NOT NULL
) STRICT;
CREATE INDEX messages_by_chat ON messages(chat_id);

CREATE TABLE events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    data TEXT NOT NULL CHECK(json_valid(data))
) STRICT;
