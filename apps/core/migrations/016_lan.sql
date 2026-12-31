-- Keep the port across restarts and explicit off/on cycles so signed LAN
-- invitations continue to work without changing a device's private profile.
CREATE TABLE lan_listener (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    plugin TEXT NOT NULL,
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    port INTEGER NOT NULL CHECK (port BETWEEN 1024 AND 65535)
) STRICT;
