-- The time a kept row was last tried on fleet (set by src/fleet-cleanup.js). The cron orders due rows by COALESCE(retry_at, until),
-- so a row fleet keeps answering (400, 401, 403, 429, 5xx, 302, a network error) moves behind the rows not yet tried and does not
-- hold the head of the LIMIT. NULL means never tried.
ALTER TABLE fleet_pods ADD COLUMN retry_at TEXT;
