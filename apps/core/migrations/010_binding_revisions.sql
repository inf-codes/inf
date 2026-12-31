-- One generation for all binaries of a plugin. It survives detaching the
-- last binary. Bindings from earlier versions start at revision zero.
CREATE TABLE native_binding_revisions (
    plugin TEXT PRIMARY KEY,
    revision INTEGER NOT NULL
) STRICT;
