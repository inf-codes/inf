CREATE TABLE network_cache (
    network TEXT NOT NULL, peer TEXT NOT NULL, fingerprint TEXT NOT NULL,
    snapshot TEXT NOT NULL, updated INTEGER NOT NULL,
    PRIMARY KEY (network, peer, fingerprint)
) STRICT;

CREATE TABLE secret_sources (
    network TEXT NOT NULL, peer TEXT NOT NULL, fingerprint TEXT NOT NULL,
    plugin TEXT NOT NULL, stack TEXT NOT NULL, key TEXT NOT NULL,
    PRIMARY KEY (network, plugin, stack, key)
) STRICT;
