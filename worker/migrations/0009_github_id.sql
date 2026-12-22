-- The person's numeric GitHub id next to the login (ADR 0136): a login can pass to someone else, the id cannot. NULL = not known.
-- agent_connections has had it since 0007.
ALTER TABLE grants ADD COLUMN github_id INTEGER;
ALTER TABLE pending ADD COLUMN github_id INTEGER;
ALTER TABLE fleet_pods ADD COLUMN github_id INTEGER;
ALTER TABLE auto_repos ADD COLUMN github_id INTEGER;
-- Logins the Worker asked GitHub about (src/github-id.js). done = 1: not asked again, until a row is written without an id.
CREATE TABLE IF NOT EXISTS github_id_checked (
  login TEXT PRIMARY KEY,
  tried INTEGER NOT NULL,
  done INTEGER NOT NULL
);
