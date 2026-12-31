CREATE TABLE native_bindings (
    plugin TEXT NOT NULL, binary TEXT NOT NULL, version TEXT NOT NULL,
    path TEXT NOT NULL, sha256 TEXT NOT NULL, operations TEXT NOT NULL,
    PRIMARY KEY (plugin, binary)
) STRICT;
