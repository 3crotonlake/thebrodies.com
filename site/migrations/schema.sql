-- The site creates these tables by itself on first use; this file is here for reference and for importing data.
CREATE TABLE IF NOT EXISTS trips (id TEXT PRIMARY KEY, sort INTEGER NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, json TEXT NOT NULL);
