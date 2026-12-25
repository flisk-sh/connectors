-- The Flisk apps that may no longer use this connection, as a JSON list ('["chat"]'), after the person signed out there (ADR 0160).
-- NULL = open to every app that may use it. Connecting again opens it for all.
ALTER TABLE grants ADD COLUMN closed_to TEXT;
