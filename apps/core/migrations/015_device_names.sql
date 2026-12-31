-- Labels never participate in routing or membership. A replacement device
-- with a reused ID must not inherit the previous identity's label.
CREATE TABLE device_names (
    network TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 48),
    PRIMARY KEY (network, fingerprint)
) STRICT;
