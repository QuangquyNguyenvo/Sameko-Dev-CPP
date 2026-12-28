-- The D1 database behind sameko.dev/api/themes (theme-server/api.mjs). Safe to run again.

-- A theme somebody sent in. Its pictures are in KV under <id>/<kind> until the theme is decided.
CREATE TABLE IF NOT EXISTS sent (
    id       TEXT PRIMARY KEY,
    theme_id TEXT NOT NULL,             -- the folder name it gets in the themes repository
    sender   TEXT NOT NULL,             -- sha256 of the sender's key
    state    TEXT NOT NULL,             -- uploading, waiting, publishing, published, refused, replaced
    at       INTEGER NOT NULL,          -- when it reached that state, in milliseconds
    theme    TEXT NOT NULL,
    files    TEXT NOT NULL,             -- {kind: {sha256, bytes, here}}
    bytes    INTEGER NOT NULL,
    source   TEXT NOT NULL DEFAULT '',  -- where the picture is from, in the sender's words
    note     TEXT NOT NULL DEFAULT ''   -- why it was refused
);
CREATE INDEX IF NOT EXISTS sent_state ON sent (state, at);
CREATE INDEX IF NOT EXISTS sent_theme ON sent (theme_id, sender);

-- Whose a published theme is: only the same key may send a new version.
CREATE TABLE IF NOT EXISTS owners (
    theme_id TEXT PRIMARY KEY,
    sender   TEXT NOT NULL
);

-- How many themes came in today, from one network and in all. `who` changes every day and names nobody.
CREATE TABLE IF NOT EXISTS counts (
    day TEXT NOT NULL,
    who TEXT NOT NULL,
    n   INTEGER NOT NULL,
    PRIMARY KEY (day, who)
);
