CREATE TABLE grants (
  login TEXT NOT NULL,
  connector TEXT NOT NULL,
  grant_enc TEXT,
  key_version INTEGER NOT NULL DEFAULT 1,
  access_expires_at INTEGER,
  refresh_version INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ok',
  last_error TEXT,
  updated TEXT NOT NULL,
  revoked_at TEXT,
  PRIMARY KEY (login, connector)
);

CREATE TABLE pending (
  id TEXT PRIMARY KEY,
  login TEXT NOT NULL,
  app TEXT NOT NULL,
  connector TEXT NOT NULL,
  action TEXT NOT NULL,
  args_json TEXT NOT NULL,
  args_hash TEXT NOT NULL,
  created INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting'
);
