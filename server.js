const express = require("express"); //brings code from elsewhere
const path = require("path"); //for file paths
const pool = require("./db"); // look for db in files not node modules
const bcrypt = require("bcrypt");
const crypto = require("crypto");
const cookieParser = require("cookie-parser");
const { WebSocketServer } = require("ws");

const app = express(); //building the server through the express function
const PORT = process.env.PORT || 3000; //a second copy can run on another port for testing

app.use(express.static(path.join(__dirname, "public"))); //use is for any request
app.use(express.json()); //turns every request into objects and puts it in req.body
app.use(cookieParser());

// ============ 1. CONSTANTS ============

const TOPICS = [
  //server uses all of it, browser knows one at a time
  "Is pineapple on pizza acceptable?",
  "What is the most overrated movie ever made?",
  "Should tipping be abolished?",
  "Is it ever okay to lie to a friend?",
  "What is the worst advice you have ever been given?",
];

const NICKNAMES = ["Nova", "Pixel", "Drift", "Echo", "Juno"];

const MAX_PLAYERS = 5;
const MAX_HUMAN_PLAYERS = 4;

// Phase durations. Short values while testing; the real game is 180 / 60.
const CHATTING_SECONDS = 30;
const VOTING_SECONDS = 20;
const REVEALING_SECONDS = 10;

// Each round votes one player out. The game ends when the bot is caught,
// or when so few players are left that the humans have run out of chances.
// With 4 humans + 1 bot that means at most three eliminations: 5 -> 4 -> 3 -> 2.
const MIN_PLAYERS_TO_CONTINUE = 3;

// A tie eliminates nobody, so in theory a game could go on forever.
// This is the stop.
const MAX_ROUNDS = 8;

// Which bot prompt a game was played with. Phase 5 will set this to "bot-v1"
// and read the text from prompts/bot-v1.md. The deception rate is reported
// per version, so the column has to exist from now on.
const PROMPT_VERSION = "none";

// ============ 2. SMALL HELPERS ============

function pickRandom(array) {
  return array[Math.floor(Math.random() * array.length)];
}

// "session=abc; theme=dark" -> { session: "abc", theme: "dark" }
// cookie-parser does this for HTTP requests, but a WebSocket handshake
// never passes through Express middleware, so we need our own.
function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) {
    return cookies;
  }
  cookieHeader.split(";").forEach((part) => {
    const separator = part.indexOf("=");
    if (separator === -1) {
      return;
    }
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    cookies[name] = decodeURIComponent(value);
  });
  return cookies;
}

// Takes { Nova: 3, Drift: 1 } and returns the key with strictly the most
// votes. Returns null when nobody voted, or when the top is a tie: in both
// cases there is no majority, so the humans have not found the bot.
function findLeader(counts) {
  let leader = null;
  let best = 0;
  let tied = false;

  Object.keys(counts).forEach((key) => {
    const value = counts[key];
    if (value > best) {
      leader = key;
      best = value;
      tied = false;
    } else if (value === best) {
      tied = true;
    }
  });

  if (leader === null || tied) {
    return null;
  }
  return leader;
}

function countVotes(votes) {
  const counts = {};
  votes.forEach((vote) => {
    counts[vote.voted_for] = (counts[vote.voted_for] || 0) + 1;
  });
  return counts;
}

// ============ 3. AUTHENTICATION MIDDLEWARE ============

async function loadUser(req, res, next) {
  req.user = null;
  const sessionId = req.cookies.session;

  if (sessionId) {
    const result = await pool.query(
      "SELECT users.id, users.username FROM sessions " +
        "JOIN users ON users.id = sessions.user_id " +
        "WHERE sessions.id = $1 AND sessions.expires_at > NOW()",
      [sessionId]
    );
    req.user = result.rows[0] || null;
  }
  next();
}
app.use(loadUser);

// ============ 4. SHARED QUERIES ============

// cookie -> participation -> current round.
// This chain was written four times by hand; now it lives in one place.
// Returns null when the player is not in any active game.
async function findCurrentRound(userId) {
  const roomResult = await pool.query(
    "SELECT participations.id, participations.nickname, participations.game_id, " +
      "participations.eliminated_in_round, " +
      "games.status AS game_status, games.winner FROM participations " +
      "JOIN games ON participations.game_id = games.id " +
      "WHERE participations.user_id = $1 AND games.status <> 'completed' LIMIT 1",
    [userId]
  );
  const room = roomResult.rows[0];
  if (!room) {
    return null;
  }

  const roundResult = await pool.query(
    "SELECT id, topic, status, round_number, " +
      "EXTRACT(EPOCH FROM (phase_ends_at - NOW())) AS seconds_left " +
      "FROM rounds WHERE game_id = $1 ORDER BY round_number DESC LIMIT 1",
    [room.game_id]
  );

  return { room: room, round: roundResult.rows[0] || null };
}

// A topic may only be used once per game.
async function pickUnusedTopic(gameId) {
  const usedResult = await pool.query(
    "SELECT topic FROM rounds WHERE game_id = $1",
    [gameId]
  );
  const used = usedResult.rows.map((row) => row.topic);
  const unused = TOPICS.filter((topic) => !used.includes(topic));
  // If a game somehow outlasts the topic list, repeating beats crashing.
  return pickRandom(unused.length ? unused : TOPICS);
}

// Counts the round's votes and throws one player out. Runs once, at the
// moment the round turns from voting to revealing - not when revealing
// ends - so that by the time anybody looks at the reveal screen the
// database already knows who left.
async function applyElimination(round) {
  const votesResult = await pool.query(
    "SELECT target.nickname AS voted_for FROM votes " +
      "JOIN participations AS target ON votes.voted_for_participation_id = target.id " +
      "WHERE votes.round_id = $1",
    [round.id]
  );

  // null means nobody had strictly the most votes: a tie, or no votes at
  // all. Then nobody goes out and the game moves on to a new topic.
  const leader = findLeader(countVotes(votesResult.rows));

  let eliminatedRole = null;
  if (leader !== null) {
    // AND eliminated_in_round IS NULL describes what has not happened yet,
    // so running this twice cannot move somebody's elimination to a later
    // round.
    const eliminatedResult = await pool.query(
      "UPDATE participations SET eliminated_in_round = $1 " +
        "WHERE game_id = $2 AND nickname = $3 AND eliminated_in_round IS NULL " +
        "RETURNING role",
      [round.id, round.game_id, leader]
    );
    eliminatedRole = eliminatedResult.rows[0] ? eliminatedResult.rows[0].role : null;
  }

  const aliveResult = await pool.query(
    "SELECT COUNT(*)::int AS alive FROM participations " +
      "WHERE game_id = $1 AND eliminated_in_round IS NULL",
    [round.game_id]
  );
  const alive = aliveResult.rows[0].alive;

  let winner = null;
  if (eliminatedRole === "bot") {
    winner = "humans";
  } else if (alive < MIN_PLAYERS_TO_CONTINUE) {
    winner = "bot";
  } else if (round.round_number >= MAX_ROUNDS) {
    winner = "bot";
  }

  // The game is decided here but stays in_progress for one more phase, so
  // everybody gets to watch the final reveal before being sent back to the
  // lobby.
  if (winner !== null) {
    await pool.query("UPDATE games SET winner = $1 WHERE id = $2", [
      winner,
      round.game_id,
    ]);
  }
}

// What the players are allowed to learn once a round is over.
// Only ever called inside `status === 'revealing'`.
async function buildReveal(gameId, roundId) {
  // participations is joined twice: once as the voter, once as the target.
  // Without the aliases the database cannot tell which nickname we mean.
  const votesResult = await pool.query(
    "SELECT voter.nickname AS voter, target.nickname AS voted_for FROM votes " +
      "JOIN participations AS voter ON votes.voter_participation_id = voter.id " +
      "JOIN participations AS target ON votes.voted_for_participation_id = target.id " +
      "WHERE votes.round_id = $1 ORDER BY voter.nickname",
    [roundId]
  );

  const eliminatedResult = await pool.query(
    "SELECT nickname, role FROM participations WHERE eliminated_in_round = $1",
    [roundId]
  );

  const gameResult = await pool.query("SELECT winner FROM games WHERE id = $1", [
    gameId,
  ]);
  const winner = gameResult.rows[0].winner;

  const reveal = {
    votes: votesResult.rows,
    // { nickname, role } - the role of the person who left is the whole
    // point of the round. null when a tie saved everybody.
    eliminated: eliminatedResult.rows[0] || null,
    winner: winner,
  };

  // The one place in the whole server where the bot's name can leave the
  // machine, and only once the game is already decided. If this were sent
  // after every round, the first reveal would end the game.
  if (winner !== null) {
    const botResult = await pool.query(
      "SELECT nickname FROM participations WHERE game_id = $1 AND role = 'bot'",
      [gameId]
    );
    reveal.botNickname = botResult.rows[0] ? botResult.rows[0].nickname : null;
  }

  return reveal;
}

// ============ 5. ACCOUNTS ============

app.post("/api/register", async (req, res) => {
  //post -> take this and do something
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: "Username and password are required" });
  }
  const passwordHash = await bcrypt.hash(password, 10);
  try {
    const result = await pool.query(
      "INSERT INTO users (username, password_hash) VALUES ($1, $2) RETURNING id, username",
      [username, passwordHash]
    );
    res.status(201).json({ user: result.rows[0] });
  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({ error: "Username already taken" }); //4xx is browser's error
    }
    console.error(error);
    res.status(500).json({ error: "Something went wrong" }); //5xx is error of the server
  }
});

app.post("/api/login", async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: "Username and password are required" });
  }
  const result = await pool.query(
    "SELECT id, username, password_hash FROM users WHERE username = $1",
    [username]
  );
  const user = result.rows[0];
  if (!user) {
    return res.status(401).json({ error: "Invalid username or password" });
  }
  const match = await bcrypt.compare(password, user.password_hash);
  if (!match) {
    return res.status(401).json({ error: "Invalid username or password" });
  }

  const sessionId = crypto.randomBytes(32).toString("hex"); //256 bits for security
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  await pool.query(
    "INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, $3)",
    [sessionId, user.id, expiresAt]
  );
  res.cookie("session", sessionId, {
    httpOnly: true, //js does not see the cookie
    sameSite: "lax",
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
  res.json({ user: { id: user.id, username: user.username } });
});

app.get("/api/me", (req, res) => {
  res.json({ user: req.user });
});

app.post("/api/logout", async (req, res) => {
  const sessionId = req.cookies.session;

  await pool.query("DELETE FROM sessions WHERE sessions.id = $1", [sessionId]);
  res.clearCookie("session");
  res.json({ ok: true });
});

// ============ 6. JOINING A GAME ============

app.post("/api/join", async (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: "You must be logged in to join the game" });
  }
  const userId = req.user.id;

  // Everything below happens inside one transaction. Two reasons:
  //   - FOR UPDATE locks the waiting game, so two players pressing Join at
  //     the same moment cannot both think they are the fourth human.
  //   - Filling the room writes to three tables. A crash in the middle used
  //     to leave a game marked in_progress with no round and no bot.
  const client = await pool.connect();
  let joinedGameId = null;

  try {
    await client.query("BEGIN");

    const waitingResult = await client.query(
      "SELECT id FROM games WHERE status = 'waiting' ORDER BY id LIMIT 1 FOR UPDATE"
    );
    let gameId = waitingResult.rows[0]?.id;
    if (!gameId) {
      const insertResult = await client.query(
        "INSERT INTO games (status, prompt_version) VALUES ('waiting', $1) RETURNING id",
        [PROMPT_VERSION]
      );
      gameId = insertResult.rows[0].id;
    }

    const userInsideResult = await client.query(
      "SELECT id, nickname FROM participations WHERE game_id = $1 AND user_id = $2",
      [gameId, userId]
    );
    const existing = userInsideResult.rows[0];
    if (existing) {
      await client.query("COMMIT");
      return res.json({ nickname: existing.nickname });
    }

    const nicknameResult = await client.query(
      "SELECT nickname FROM participations WHERE game_id = $1",
      [gameId]
    );
    const takenNicknames = nicknameResult.rows.map((row) => row.nickname);
    if (takenNicknames.length >= MAX_PLAYERS) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Game is full" });
    }

    const availableNicknames = NICKNAMES.filter(
      (nickname) => !takenNicknames.includes(nickname)
    );
    if (!availableNicknames.length) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "No available nicknames" });
    }

    const randomNickname = pickRandom(availableNicknames);
    await client.query(
      "INSERT INTO participations (game_id, user_id, nickname, role) VALUES ($1, $2, $3, $4)",
      [gameId, userId, randomNickname, "human"]
    );

    const playerCount = takenNicknames.length + 1;
    if (playerCount === MAX_HUMAN_PLAYERS) {
      await client.query("UPDATE games SET status = 'in_progress' WHERE id = $1", [
        gameId,
      ]);
      await client.query(
        "INSERT INTO rounds (game_id, round_number, topic, phase_ends_at) " +
          "VALUES ($1, $2, $3, NOW() + make_interval(secs => $4))",
        [gameId, 1, pickRandom(TOPICS), CHATTING_SECONDS]
      );

      takenNicknames.push(randomNickname);
      const botNickname = NICKNAMES.find(
        (nickname) => !takenNicknames.includes(nickname)
      );
      await client.query(
        "INSERT INTO participations (game_id, user_id, nickname, role) VALUES ($1, $2, $3, $4)",
        [gameId, null, botNickname, "bot"]
      );
    }

    await client.query("COMMIT");
    joinedGameId = gameId;
    res.json({ nickname: randomNickname });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  // Tell everyone already in the room that the player list changed.
  if (joinedGameId !== null) {
    broadcastToGame(joinedGameId);
  }
});

// ============ 7. ROOM STATE ============

app.get("/api/room", async (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: "You must be logged in!" });
  }

  const current = await findCurrentRound(req.user.id);
  if (!current) {
    return res.json({ game: null });
  }
  const room = current.room;
  const round = current.round;

  // Who is in the room and who has been voted out. Sorted by nickname so
  // the order never hints at who joined last - which used to be the bot.
  const playerListResult = await pool.query(
    "SELECT nickname, (eliminated_in_round IS NOT NULL) AS eliminated " +
      "FROM participations WHERE game_id = $1 ORDER BY nickname",
    [room.game_id]
  );

  // Still filling up: send a count, never the names. If the names appeared
  // one by one, the bot would be the one that shows up together with the
  // fourth human, and the timing alone would give it away.
  if (room.game_status !== "in_progress") {
    return res.json({
      game: {
        id: room.game_id,
        nickname: room.nickname,
        status: room.game_status,
        playerCount: playerListResult.rows.length,
      },
    });
  }

  if (round === null) {
    return res.status(500).json({ error: "No round found for the game" });
  }

  const myVoteResult = await pool.query(
    "SELECT participations.nickname FROM votes " +
      "JOIN participations ON votes.voted_for_participation_id = participations.id " +
      "WHERE votes.round_id = $1 AND votes.voter_participation_id = $2",
    [round.id, room.id]
  );
  const myVote = myVoteResult.rows[0];

  const roundPayload = {
    topic: round.topic,
    status: round.status,
    roundNumber: round.round_number,
    // EXTRACT returns a string like "28.436353"; convert at the border.
    secondsLeft: Math.max(0, Math.round(Number(round.seconds_left))),
    myVote: myVote ? myVote.nickname : null,
  };

  // The only place in the whole server where the bot's identity leaves the
  // machine. Everything about the reveal is computed inside this if, so in
  // any other phase the queries do not even run.
  if (round.status === "revealing") {
    roundPayload.reveal = await buildReveal(room.game_id, round.id);
  }

  res.json({
    game: {
      id: room.game_id,
      nickname: room.nickname,
      status: room.game_status,
      // Your own state, so the browser can grey out the composer and the
      // vote buttons. Everyone else's elimination is public anyway.
      eliminated: room.eliminated_in_round !== null,
      players: playerListResult.rows,
      playersAlive: playerListResult.rows.filter((player) => !player.eliminated).length,
      round: roundPayload,
    },
  });
});

// ============ 8. MESSAGES ============

app.post("/api/messages", async (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: "You must be logged in!" });
  }
  const { content } = req.body;

  if (!content) {
    return res.status(400).json({ error: "Message cannot be empty" });
  }
  const cleanMessage = content.trim();
  if (cleanMessage.length === 0) {
    return res.status(400).json({ error: "Message cannot be empty" });
  }
  if (cleanMessage.length > 200) {
    return res.status(400).json({ error: "Message is too long" });
  }

  const current = await findCurrentRound(req.user.id);
  if (!current) {
    return res.status(403).json({ error: "You are not in a game!" });
  }
  if (current.room.eliminated_in_round !== null) {
    return res.status(403).json({ error: "You are out of the game" });
  }
  if (!current.round || current.round.status !== "chatting") {
    return res.status(403).json({ error: "You cannot send messages at this time!" });
  }

  await pool.query(
    "INSERT INTO messages (round_id, participation_id, content) VALUES ($1, $2, $3)",
    [current.round.id, current.room.id, cleanMessage]
  );

  res.json({ ok: true });
  broadcastToGame(current.room.game_id);
});

app.get("/api/messages", async (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: "You must be logged in!" });
  }

  const current = await findCurrentRound(req.user.id);
  // Not in a game, or the room is still filling up: an honest empty list.
  // The shape of the answer never changes, only its contents.
  if (!current || !current.round) {
    return res.json({ messages: [] });
  }

  const messagesResult = await pool.query(
    "SELECT content, sent_at, participations.nickname FROM messages " +
      "JOIN participations ON messages.participation_id = participations.id " +
      "WHERE round_id = $1 ORDER BY sent_at",
    [current.round.id]
  );
  res.json({ messages: messagesResult.rows });
});

// ============ 9. VOTES ============

app.post("/api/votes", async (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: "You must be logged in!" });
  }
  const { votedForNickname } = req.body;

  if (!votedForNickname) {
    return res.status(400).json({ error: "Invalid vote" });
  }

  const current = await findCurrentRound(req.user.id);
  if (!current) {
    return res.status(403).json({ error: "You are not in a room" });
  }
  if (current.room.eliminated_in_round !== null) {
    return res.status(403).json({ error: "You are out of the game" });
  }
  if (!current.round || current.round.status !== "voting") {
    return res.status(403).json({ error: "You cannot vote right now" });
  }
  if (votedForNickname === current.room.nickname) {
    return res.status(400).json({ error: "You cannot vote for yourself" });
  }

  // Verifies and translates in one go: the browser speaks nicknames, the
  // database speaks ids. Three conditions, one answer: a nickname that does
  // not exist, belongs to another room, or has already been voted out all
  // come back the same, so nobody can map out the database by guessing.
  const votedInGameResult = await pool.query(
    "SELECT id FROM participations " +
      "WHERE nickname = $1 AND game_id = $2 AND eliminated_in_round IS NULL",
    [votedForNickname, current.room.game_id]
  );
  const votedInGame = votedInGameResult.rows[0];
  if (!votedInGame) {
    return res.status(400).json({ error: "That player is not in the game" });
  }

  const doubleVoteResult = await pool.query(
    "SELECT id FROM votes WHERE round_id = $1 AND voter_participation_id = $2",
    [current.round.id, current.room.id]
  );
  if (doubleVoteResult.rows[0]) {
    return res.status(409).json({ error: "You cannot vote twice" });
  }

  await pool.query(
    "INSERT INTO votes (round_id, voter_participation_id, voted_for_participation_id) " +
      "VALUES ($1, $2, $3)",
    [current.round.id, current.room.id, votedInGame.id]
  );

  res.json({ ok: true });
  broadcastToGame(current.room.game_id);
});

// ============ 10. THE MEASUREMENT ============
//
// Deception rate = rounds where the majority did NOT vote the bot,
// divided by all finished rounds, per prompt version.
// This is the number for the README: it says whether a change to the
// prompt made the bot better or worse.

app.get("/api/stats", async (req, res) => {
  const roundsResult = await pool.query(
    "SELECT rounds.id AS round_id, games.prompt_version, " +
      "(SELECT id FROM participations WHERE game_id = games.id AND role = 'bot') AS bot_id " +
      "FROM rounds JOIN games ON rounds.game_id = games.id " +
      "WHERE rounds.status = 'finished'"
  );

  const voteRowsResult = await pool.query(
    "SELECT round_id, voted_for_participation_id AS target, COUNT(*)::int AS total " +
      "FROM votes GROUP BY round_id, voted_for_participation_id"
  );

  // round_id -> { participationId: howManyVotes }
  const countsByRound = {};
  voteRowsResult.rows.forEach((row) => {
    if (!countsByRound[row.round_id]) {
      countsByRound[row.round_id] = {};
    }
    countsByRound[row.round_id][row.target] = row.total;
  });

  // prompt version -> { rounds, deceived }
  const byVersion = {};
  roundsResult.rows.forEach((round) => {
    const version = round.prompt_version;
    if (!byVersion[version]) {
      byVersion[version] = { rounds: 0, deceived: 0 };
    }
    byVersion[version].rounds = byVersion[version].rounds + 1;

    const leader = findLeader(countsByRound[round.round_id] || {});
    // Object keys are strings, bot_id is a number.
    const caught = leader !== null && leader === String(round.bot_id);
    if (!caught) {
      byVersion[version].deceived = byVersion[version].deceived + 1;
    }
  });

  const versions = Object.keys(byVersion).map((version) => {
    const entry = byVersion[version];
    return {
      promptVersion: version,
      rounds: entry.rounds,
      deceivedRounds: entry.deceived,
      deceptionRate: entry.rounds === 0 ? null : entry.deceived / entry.rounds,
    };
  });

  res.json({ versions: versions });
});

// ============ 11. THE SERVER TICK ============
//
// Runs on its own rhythm, once a second, independent of any request.
// The browser never decides a phase: it only reports what it finds here.
//
// Every UPDATE carries its own "what has not happened yet" in the WHERE,
// so running it twice changes nothing the second time.

async function advancePhases() {
  const changedGames = new Set();

  // chatting -> voting. The deadline has to be rewritten too, otherwise the
  // next UPDATE would see an expired phase_ends_at and fire in the same second.
  const toVoting = await pool.query(
    "UPDATE rounds SET status = 'voting', phase_ends_at = NOW() + make_interval(secs => $1) " +
      "WHERE status = 'chatting' AND phase_ends_at <= NOW() RETURNING game_id",
    [VOTING_SECONDS]
  );
  toVoting.rows.forEach((row) => changedGames.add(row.game_id));

  // voting -> revealing. The votes are counted and somebody is thrown out
  // right here, so the reveal screen has something true to show from its
  // very first second.
  const toRevealing = await pool.query(
    "UPDATE rounds SET status = 'revealing', phase_ends_at = NOW() + make_interval(secs => $1) " +
      "WHERE status = 'voting' AND phase_ends_at <= NOW() " +
      "RETURNING id, game_id, round_number",
    [REVEALING_SECONDS]
  );

  for (const round of toRevealing.rows) {
    changedGames.add(round.game_id);
    await applyElimination(round);
  }

  // revealing -> finished. This one cannot be a plain UPDATE, because what
  // happens next depends on whether the game has been decided.
  // 'finished' is what stops this from running forever.
  const expiredReveals = await pool.query(
    "UPDATE rounds SET status = 'finished' " +
      "WHERE status = 'revealing' AND phase_ends_at <= NOW() " +
      "RETURNING id, game_id, round_number"
  );

  for (const round of expiredReveals.rows) {
    changedGames.add(round.game_id);

    const gameResult = await pool.query("SELECT winner FROM games WHERE id = $1", [
      round.game_id,
    ]);

    if (gameResult.rows[0].winner !== null) {
      await pool.query("UPDATE games SET status = 'completed' WHERE id = $1", [
        round.game_id,
      ]);
    } else {
      await pool.query(
        "INSERT INTO rounds (game_id, round_number, topic, phase_ends_at) " +
          "VALUES ($1, $2, $3, NOW() + make_interval(secs => $4))",
        [
          round.game_id,
          round.round_number + 1,
          await pickUnusedTopic(round.game_id),
          CHATTING_SECONDS,
        ]
      );
    }
  }

  for (const gameId of changedGames) {
    await broadcastToGame(gameId);
  }
}

setInterval(() => {
  advancePhases().catch((error) => console.error("tick failed:", error));
}, 1000);

// ============ 12. LIVE CONNECTIONS (WebSockets) ============
//
// An HTTP request is always started by the browser. A WebSocket stays open,
// so the server can speak first. That is the whole reason it exists here:
// without it the browser has to ask "anything new?" every two seconds.
//
// What travels through it is deliberately nothing: just {"type":"update"}.
// The browser answers that by calling /api/room and /api/messages, the same
// endpoints as before. Every rule about what a player may learn - the reveal
// only while revealing, no participation ids, your own vote only - already
// lives in those endpoints. Sending state down the socket would mean writing
// all of it a second time, and the day one copy forgot a rule, the bot would
// leak. The socket is a doorbell, not a delivery.

const server = app.listen(PORT, () => {
  console.log("Server running on http://localhost:" + PORT);
});

const wss = new WebSocketServer({ server });

// userId -> Set of open sockets. One user can have several tabs open.
// This is the one piece of state the server keeps in memory. It is allowed
// to be here because it is not game truth: if the process restarts, the
// sockets die with it and the browsers reconnect. The game itself is
// untouched, because the game lives in the database.
const socketsByUser = new Map();

wss.on("connection", async (socket, req) => {
  // The handshake is a normal HTTP request, so it carries the cookie - but
  // it never passes through Express, so loadUser has not run.
  const cookies = parseCookies(req.headers.cookie);
  const sessionId = cookies.session;
  if (!sessionId) {
    socket.close();
    return;
  }

  const result = await pool.query(
    "SELECT user_id FROM sessions WHERE id = $1 AND expires_at > NOW()",
    [sessionId]
  );
  const session = result.rows[0];
  if (!session) {
    socket.close();
    return;
  }

  const userId = session.user_id;
  if (!socketsByUser.has(userId)) {
    socketsByUser.set(userId, new Set());
  }
  socketsByUser.get(userId).add(socket);

  // Without this the map grows forever: every refresh would leave a dead
  // socket behind and the server would try to write to closed connections.
  socket.on("close", () => {
    const sockets = socketsByUser.get(userId);
    if (!sockets) {
      return;
    }
    sockets.delete(socket);
    if (sockets.size === 0) {
      socketsByUser.delete(userId);
    }
  });
});

// Who is in this game is asked fresh every time, instead of remembering it
// when the socket opened. A player can connect before joining any room, and
// the room they belong to changes during a session.
async function broadcastToGame(gameId) {
  try {
    const result = await pool.query(
      "SELECT user_id FROM participations WHERE game_id = $1 AND user_id IS NOT NULL",
      [gameId]
    );

    const payload = JSON.stringify({ type: "update" });

    result.rows.forEach((row) => {
      const sockets = socketsByUser.get(row.user_id);
      if (!sockets) {
        return;
      }
      sockets.forEach((socket) => {
        if (socket.readyState === socket.OPEN) {
          socket.send(payload);
        }
      });
    });
  } catch (error) {
    console.error("broadcast failed:", error);
  }
}

//serializing is object to text
//parsing is text to object
