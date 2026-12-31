ALTER TABLE market_packages ADD COLUMN previous TEXT;

-- Store verified releases, not paths into a mutable catalog. A user can
-- replace the catalog or move the profile without changing installed code.
CREATE TABLE view_packages (
    id TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
    active TEXT,
    previous TEXT
) STRICT;
CREATE INDEX view_changes ON events(seq) WHERE kind = 'view.changed';
