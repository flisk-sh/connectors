-- Login-brokered connect states that have been used (login-connect.js). A pending state is single-use: the first successful
-- done inserts its state here, and a repeat finds the row and is refused. expires is the pending state's own expiry, so a
-- prune can drop rows that could no longer be used anyway.
CREATE TABLE IF NOT EXISTS connect_states (
  state TEXT PRIMARY KEY,
  expires INTEGER NOT NULL
);
