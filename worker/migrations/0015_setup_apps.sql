-- GitHub Apps the owner is making now (ADR 0167). A row belongs to one run of the job in flisk-sh/secrets and is deleted by the
-- next run. `code` is GitHub's one-time code, encrypted with that run's public key: this service cannot read it back.
CREATE TABLE setup_apps (
  state TEXT PRIMARY KEY,
  run TEXT NOT NULL,
  app TEXT NOT NULL,
  manifest TEXT NOT NULL,
  public_key TEXT NOT NULL,
  buttons_until INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  seen INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  code TEXT
);
