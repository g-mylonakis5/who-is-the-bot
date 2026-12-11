-- Run once against an existing database:
--   psql -d whoisthebot -f migrations/003_elimination.sql
--
-- The game is no longer a fixed number of rounds. Each round the majority
-- votes one player out, and it keeps going until the bot is caught or only
-- two players are left.

-- 1. Who is still in. NULL means still playing; otherwise it points at the
--    round that voted them out, which is also how the reveal screen knows
--    who to announce.
--    ON DELETE SET NULL, not CASCADE: deleting a round must not delete the
--    people who played in it.
ALTER TABLE participations
  ADD COLUMN eliminated_in_round INTEGER REFERENCES rounds(id) ON DELETE SET NULL;

-- 2. How the game ended. NULL while it is still being played.
--    This is set the moment the last vote is counted, but the game stays
--    in_progress for one more phase so everybody can watch the reveal.
ALTER TABLE games
  ADD COLUMN winner TEXT CHECK (winner IN ('humans', 'bot'));
