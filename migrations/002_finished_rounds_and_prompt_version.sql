-- Run once against an existing database:
--   psql -d whoisthebot -f migrations/002_finished_rounds_and_prompt_version.sql
--
-- 1. Rounds need a fourth status. Without it a round that has finished
--    revealing stays 'revealing' forever, and the server tick would create
--    a new round every single second.
ALTER TABLE rounds DROP CONSTRAINT rounds_status_check;
ALTER TABLE rounds ADD CONSTRAINT rounds_status_check
  CHECK (status IN ('chatting', 'voting', 'revealing', 'finished'));

-- 2. The deception rate is measured per prompt version, so every game
--    records which version of the bot prompt it was played with.
--    Until Phase 5 exists there is no bot prompt, hence 'none'.
ALTER TABLE games ADD COLUMN prompt_version TEXT NOT NULL DEFAULT 'none';
