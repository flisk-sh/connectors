-- Outside agents (ADR 0128). Only hashes of tokens and codes are stored, never the values.
-- agent_connections: one row per agent a person signed in.
CREATE TABLE IF NOT EXISTS agent_connections (
  id TEXT PRIMARY KEY,
  login TEXT NOT NULL,
  github_id INTEGER NOT NULL,
  client_name TEXT NOT NULL,
  connectors TEXT NOT NULL,
  created INTEGER NOT NULL,
  last_used INTEGER,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS agent_connections_login ON agent_connections (login);

-- agent_tokens: kind code (10 minutes, once), access (1 hour) or refresh (90 days, rotating).
-- data holds what a code needs (client, redirect, challenge, connectors); conn_id says which connection a token belongs to.
CREATE TABLE IF NOT EXISTS agent_tokens (
  hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  conn_id TEXT,
  expires INTEGER NOT NULL,
  used_at INTEGER,
  data TEXT
);
CREATE INDEX IF NOT EXISTS agent_tokens_conn ON agent_tokens (conn_id);
