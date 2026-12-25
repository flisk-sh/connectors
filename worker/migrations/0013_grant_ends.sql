-- When a connection ends by itself, in seconds (ADR 0160: GitHub, 30 days after the person connected). NULL: it does not.
ALTER TABLE grants ADD COLUMN ends_at INTEGER;
