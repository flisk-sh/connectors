-- One row per call an outside agent makes (ADR 0128): when, which connection, which connector and action, and the result code.
-- Never the arguments and never the answer. Kept 30 days (src/agents.js, recordCall prunes). Shown to the person in account.
CREATE TABLE IF NOT EXISTS agent_calls (
  at INTEGER NOT NULL,
  conn_id TEXT NOT NULL,
  connector TEXT NOT NULL,
  action TEXT NOT NULL,
  code INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS agent_calls_conn_at ON agent_calls (conn_id, at);
