CREATE TABLE market_revisions (
    publisher TEXT PRIMARY KEY, revision INTEGER NOT NULL, digest TEXT NOT NULL
) STRICT;
CREATE TABLE market_packages (
    id TEXT PRIMARY KEY,
    active TEXT,
    pending TEXT,
    enabled INTEGER NOT NULL DEFAULT 1
) STRICT;
