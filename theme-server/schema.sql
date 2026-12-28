-- The D1 database behind sameko.dev/api/themes (theme-server/api.mjs). Safe to run again.

-- A theme somebody sent in. Its pictures are in KV under <id>/<kind> until the theme is published or decided.
CREATE TABLE IF NOT EXISTS sent (
    id       TEXT PRIMARY KEY,
    theme_id TEXT NOT NULL,             -- the id it gets in the list
    sender   TEXT NOT NULL,             -- sha256 of the sender's key
    state    TEXT NOT NULL,             -- uploading, waiting, published, refused, replaced
    at       INTEGER NOT NULL,          -- when it reached that state, in milliseconds
    theme    TEXT NOT NULL,
    files    TEXT NOT NULL,             -- {kind: {sha256, bytes, here}}
    bytes    INTEGER NOT NULL,
    source   TEXT NOT NULL DEFAULT '',  -- where the picture is from, in the sender's words
    note     TEXT NOT NULL DEFAULT ''   -- why it was refused
);
CREATE INDEX IF NOT EXISTS sent_state ON sent (state, at);
CREATE INDEX IF NOT EXISTS sent_theme ON sent (theme_id, sender);

-- The published themes, as every app reads them. Their pictures are in KV under files/<sha256>.<ending>.
CREATE TABLE IF NOT EXISTS themes (
    id     TEXT PRIMARY KEY,
    sender TEXT,                        -- only the same key may send a new version; NULL for the maintainer's own
    rev    TEXT NOT NULL,               -- changes with anything a person would see
    added  TEXT NOT NULL,               -- the day of its first version
    changed INTEGER NOT NULL,           -- when its last version came, in milliseconds
    theme  TEXT NOT NULL,
    images TEXT NOT NULL,               -- {kind: {sha256, bytes}}
    bytes  INTEGER NOT NULL,
    source TEXT NOT NULL DEFAULT ''
);

-- Senders who had a theme refused or taken down: their next ones wait for the reviewer.
CREATE TABLE IF NOT EXISTS watched (
    sender TEXT PRIMARY KEY
);

-- How many themes came in today, from one network and in all. `who` changes every day and names nobody.
CREATE TABLE IF NOT EXISTS counts (
    day TEXT NOT NULL,
    who TEXT NOT NULL,
    n   INTEGER NOT NULL,
    PRIMARY KEY (day, who)
);
