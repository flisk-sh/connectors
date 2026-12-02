-- The approval line a person reads before approving a write or spend (ADR 0110). Null for connectors without an adapter summary.
ALTER TABLE pending ADD COLUMN summary TEXT;
