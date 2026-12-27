CREATE TABLE IF NOT EXISTS memories (
    rowid INTEGER PRIMARY KEY,
    record TEXT NOT NULL,
    id TEXT AS (json_extract(record, '$.id')) UNIQUE NOT NULL,
    project_id TEXT AS (json_extract(record, '$.projectId')),
    name TEXT AS (json_extract(record, '$.name')) NOT NULL,
    pinned INTEGER AS (json_extract(record, '$.pinned')) NOT NULL,
    importance INTEGER AS (json_extract(record, '$.importance')) NOT NULL,
    updated INTEGER AS (json_extract(record, '$.updatedAt')) NOT NULL,
    last_read INTEGER,
    forgotten INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS memory_names
    ON memories(coalesce(project_id, ''), name) WHERE forgotten = 0;
CREATE INDEX IF NOT EXISTS memory_catalog
    ON memories(project_id, pinned DESC, importance DESC, last_read DESC, updated DESC)
    WHERE forgotten = 0;

CREATE TABLE IF NOT EXISTS memory_history (
    memory_id TEXT NOT NULL, version INTEGER NOT NULL,
    action TEXT NOT NULL, record TEXT NOT NULL,
    PRIMARY KEY (memory_id, version)
);

CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(name, summary, details, tags);
CREATE TRIGGER IF NOT EXISTS memory_created AFTER INSERT ON memories BEGIN
    INSERT INTO memory_fts(rowid, name, summary, details, tags)
    VALUES (new.rowid, new.name, json_extract(new.record, '$.summary'),
        json_extract(new.record, '$.details'), json_extract(new.record, '$.tags'));
END;
CREATE TRIGGER IF NOT EXISTS memory_changed AFTER UPDATE OF record, forgotten ON memories BEGIN
    DELETE FROM memory_fts WHERE rowid = old.rowid;
    INSERT INTO memory_fts(rowid, name, summary, details, tags)
    SELECT new.rowid, new.name, json_extract(new.record, '$.summary'),
        json_extract(new.record, '$.details'), json_extract(new.record, '$.tags')
    WHERE new.forgotten = 0;
END;
