-- Why an approved change failed, in one line, so the agent that asked for it can be told (ADR 0154). Never an answer or args.
ALTER TABLE pending ADD COLUMN error TEXT;
