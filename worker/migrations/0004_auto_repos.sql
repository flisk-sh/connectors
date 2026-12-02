-- Repos where automatic GitHub App reviews are on (ADR 0102, migrated from chat's auto_repos). A row means on;
-- "auto off" deletes the row. login is the admin or maintainer who turned it on.
CREATE TABLE IF NOT EXISTS auto_repos (
  repo TEXT PRIMARY KEY,
  login TEXT NOT NULL,
  updated TEXT NOT NULL
);
