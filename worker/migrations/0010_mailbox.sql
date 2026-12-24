-- A mailbox for one task of one signed-in person (ADR 0147). Nothing here is used until MAILBOX_ENABLED is "1".
-- address is the random part before @mail.flisk.si. login is lower case. github_id is filled like the other tables (src/github-id.js).
CREATE TABLE IF NOT EXISTS mailboxes (
  address TEXT PRIMARY KEY,
  login TEXT NOT NULL,
  github_id INTEGER,
  task TEXT NOT NULL,
  created INTEGER NOT NULL,
  closed_at INTEGER,
  delete_after INTEGER NOT NULL,
  UNIQUE (login, task)
);
-- One row for each mail kept. note: NULL, 'too_big' (only size and time are kept), 'unreadable' (same) or 'cut' (the text was shortened).
CREATE TABLE IF NOT EXISTS mails (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  address TEXT NOT NULL,
  received INTEGER NOT NULL,
  sender TEXT,
  subject TEXT,
  body TEXT,
  size INTEGER NOT NULL,
  note TEXT
);
CREATE INDEX IF NOT EXISTS mails_address ON mails (address, id);
-- New mailboxes made in one day (UTC): who is a login, or '*' for everybody.
CREATE TABLE IF NOT EXISTS mail_quota (
  day TEXT NOT NULL,
  who TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (day, who)
);
-- The stock of ready addresses. Cloudflare needs one mail rule for each address on a subdomain, and this Worker may not make rules:
-- worker/scripts/mail-rules.mjs makes the rule first and then the row. used = 1: given to a mailbox once, never given again.
CREATE TABLE IF NOT EXISTS mail_addresses (
  address TEXT PRIMARY KEY,
  used INTEGER NOT NULL DEFAULT 0
);
