CREATE TABLE users (
  id SERIAL PRIMARY KEY, 
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE sessions(
  id TEXT PRIMARY KEY, --security measure 
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE games(
  id SERIAL PRIMARY KEY,
  status TEXT CHECK (status IN ('waiting', 'in_progress', 'completed')) NOT NULL DEFAULT 'waiting',
  prompt_version TEXT NOT NULL DEFAULT 'none', --which bot prompt this game was played with
  winner TEXT CHECK (winner IN ('humans', 'bot')), --NULL while the game is still being played
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE participations(
  id SERIAL PRIMARY KEY,
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  nickname TEXT NOT NULL,
  role TEXT CHECK (role IN ('human', 'bot')) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (game_id, user_id),
  UNIQUE (game_id, nickname)
);

CREATE TABLE rounds(
  id SERIAL PRIMARY KEY,
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status TEXT CHECK (status IN ('chatting', 'voting', 'revealing', 'finished')) NOT NULL DEFAULT 'chatting',
  round_number INTEGER NOT NULL ,
  topic TEXT NOT NULL,
  phase_ends_at TIMESTAMPTZ NOT NULL,
  UNIQUE (game_id, round_number)
);

CREATE TABLE messages(
  id SERIAL PRIMARY KEY, 
  round_id INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  participation_id INTEGER NOT NULL REFERENCES participations(id) ON DELETE CASCADE,
  content TEXT NOT NULL CHECK (char_length(content) BETWEEN 1 AND 200),
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE votes(
  id SERIAL PRIMARY KEY,
  round_id INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  voter_participation_id INTEGER NOT NULL REFERENCES participations(id) ON DELETE CASCADE,
  voted_for_participation_id INTEGER NOT NULL REFERENCES participations(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (round_id, voter_participation_id),
  CHECK (voter_participation_id != voted_for_participation_id)

);

--Added last because participations is created before rounds exists.
--NULL means the player is still in the game; otherwise it points at the
--round that voted them out.
ALTER TABLE participations
  ADD COLUMN eliminated_in_round INTEGER REFERENCES rounds(id) ON DELETE SET NULL;