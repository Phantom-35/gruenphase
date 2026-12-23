CREATE TABLE waiting (      -- Pull Requests, die der Server mergt, sobald sie grün sind
  id TEXT PRIMARY KEY,
  login TEXT NOT NULL,
  oid TEXT NOT NULL,        -- nur genau dieser Commit und dieses Ziel werden gemergt
  base TEXT NOT NULL,
  cleanup INTEGER NOT NULL, -- 1: Branch danach löschen
  tries INTEGER NOT NULL DEFAULT 0,
  created TEXT NOT NULL
);
ALTER TABLE device ADD COLUMN muted TEXT NOT NULL DEFAULT '[]'; -- auf diesem Gerät ausgeblendete Repos (JSON)
