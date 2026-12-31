-- A grant to a single plugin cannot authorize writing a shared secret.
CREATE TABLE shared_secret_sources (
    network TEXT NOT NULL, peer TEXT NOT NULL, fingerprint TEXT NOT NULL,
    stack TEXT NOT NULL, key TEXT NOT NULL,
    PRIMARY KEY (network, stack, key)
) STRICT;
