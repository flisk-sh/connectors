-- The id of the Flisk Inference key made for this connection (ADR 0156), so that ending the connection can revoke it. Only the
-- id: the key itself goes to the app and is never stored here. Set back to NULL once Inference has revoked the key.
ALTER TABLE agent_connections ADD COLUMN ai_key_id TEXT;
