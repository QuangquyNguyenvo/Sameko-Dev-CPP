-- The D1 database behind sameko.dev/api/themes (theme-server/api.mjs). Safe to run again.

-- A theme somebody sent in. Its pictures are in KV under <id>/<kind> until the theme is published or decided.
CREATE TABLE IF NOT EXISTS sent (
    id       TEXT PRIMARY KEY,
    theme_id TEXT NOT NULL,             -- the id it gets in the list
    sender   TEXT NOT NULL,             -- sha256 of the sender's key
    state    TEXT NOT NULL,             -- uploading, waiting, published, refused, replaced, taken-down, removed (by its sender)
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

-- What the present name of a theme gives as its id (idOf() in api.mjs): another one than it has once it was
-- renamed. A theme without a row here still has its first name. Only the rows of listed themes count.
CREATE TABLE IF NOT EXISTS names (
    theme_id TEXT PRIMARY KEY,
    name_id  TEXT NOT NULL
);

-- Themes the reviewer took down, as they were, to put one back that was taken down by mistake. Their pictures
-- are in KV under <id>/<kind>, for the reviewer only. Both go after 30 days.
CREATE TABLE IF NOT EXISTS taken (
    id       TEXT PRIMARY KEY,
    at       INTEGER NOT NULL,          -- when it was taken down; its rows in `sent` have the same time
    note     TEXT NOT NULL,             -- why
    theme_id TEXT NOT NULL,             -- the rest is its row in `themes`
    sender   TEXT,
    rev      TEXT NOT NULL,
    added    TEXT NOT NULL,
    changed  INTEGER NOT NULL,
    theme    TEXT NOT NULL,
    images   TEXT NOT NULL,
    bytes    INTEGER NOT NULL,
    source   TEXT NOT NULL
);

-- Senders who had a theme refused or taken down: their next ones wait for the reviewer.
CREATE TABLE IF NOT EXISTS watched (
    sender TEXT PRIMARY KEY
);

-- Public pictures to delete: a removed theme had them, or one being published is about to have them.
-- api.mjs deletes a picture when its time has come and no theme and no later row wants it.
CREATE TABLE IF NOT EXISTS dropped (
    name  TEXT NOT NULL,                -- <sha256>.<ending>
    hold  TEXT NOT NULL,                -- '' for a removed theme, otherwise the publishing that needs it
    until INTEGER NOT NULL,             -- not before this time, in milliseconds
    going INTEGER NOT NULL DEFAULT 0,   -- 1 while it is being deleted
    PRIMARY KEY (name, hold)
);

-- How many themes came in today, from one network and in all. `who` changes every day and names nobody.
CREATE TABLE IF NOT EXISTS counts (
    day TEXT NOT NULL,
    who TEXT NOT NULL,
    n   INTEGER NOT NULL,
    PRIMARY KEY (day, who)
);
