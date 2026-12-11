const express = require("express"); //brings code from elsewhere 
const path = require("path"); //for file paths
const pool = require("./db");// look for db in files not node modules
const bcrypt = require("bcrypt");
const crypto = require("crypto");
const cookieParser = require("cookie-parser");
const app = express(); //building the server through the express function
const PORT = 3000;
app.use(express.static(path.join(__dirname,"public")));//use is for any request
app.use(express.json()); //turns every request into objects and puts it in req.body
app.use(cookieParser());



async function loadUser(req,res,next){
  req.user = null;
  const sessionId = req.cookies.session;

  if(sessionId){
    const result = await pool.query(
      "SELECT users.id,users.username FROM sessions " + 
      "JOIN users ON users.id = sessions.user_id " +
      "WHERE sessions.id = $1 AND sessions.expires_at > NOW()",
      [sessionId]
    );
    req.user = result.rows[0] || null;
  }
  next();
}
app.use(loadUser);

function pickRandom(array){
  return array[Math.floor(Math.random() * array.length)];
}

const TOPICS= [//server uses all of it , browser knows one at a time 
  "Is pineapple on pizza acceptable?",
  "What is the most overrated movie ever made?",
  "Should tipping be abolished?",
  "Is it ever okay to lie to a friend?",
  "What is the worst advice you have ever been given?",
];

const NICKNAMES= [
  "Nova",
  "Pixel",
  "Drift",
  "Echo",
  "Juno",
];
const MAX_PLAYERS = 5;
const MAX_HUMAN_PLAYERS = 4;

app.get("/api/topic",(req,res)=>{
  const topic = pickRandom(TOPICS);
  res.json({ topic: topic});

});

app.post("/api/register", async(req,res)=>{ //post-> take this and do something 
  const {username,password} = req.body;
  if (!username || !password){
    return res.status(400).json({error:"Username and password are required"});
  }
  const passwordHash = await bcrypt.hash(password,10);
  try{

  const result = await pool.query(
    "INSERT INTO users (username, password_hash) VALUES ($1, $2) RETURNING id, username",
    [username, passwordHash]
  );

  res.status(201).json({ user: result.rows[0] });
}
  catch(error){
    if(error.code === "23505"){
      return res.status(409).json({error: "Username already taken"}); //4xx is browser's error
    }
    console.error(error);
    res.status(500).json({error:"Something went wrong"}); //5xx is error of the server

  }
});

app.post("/api/login", async (req,res)=>{
  const {username,password} = req.body;
  if(!username ||!password){
    return res.status(400).json({error:"Username and password are required"});
  }
  const result = await pool.query(
    "SELECT id, username, password_hash FROM users WHERE username = $1",
    [username]
  );
  const user = result.rows[0];
  if (!user){
    return res.status(401).json({error:"Invalid username or password"});
  }
  const match = await bcrypt.compare(password,user.password_hash);
  if(!match){
    return res.status(401).json({error: "Invalid username or password"});
  }

  const sessionId = crypto.randomBytes(32).toString("hex");//256 bits for security
  const expiresAt = new Date(Date.now() + 7*24*60*60*1000);
  await pool.query(
    "INSERT INTO sessions(id,user_id,expires_at) VALUES ($1,$2,$3)",
    [sessionId,user.id,expiresAt]
  );
  res.cookie("session",sessionId,{
    httpOnly:true, //js does not see the cookie
    sameSite:"lax",
    maxAge: 7*24*60*60*1000,
  });
  res.json({ user: { id: user.id, username: user.username } });

})
app.listen(PORT,()=>{
  console.log("Server running on http://localhost:" + PORT);
  
});

//serializing is object to text
//parsing is text to object

app.get("/api/me", (req, res) => {
  res.json({ user: req.user });
});

app.post("/api/logout", async (req,res) =>{
  const sessionId = req.cookies.session;
  
  await pool.query(
    "DELETE FROM sessions WHERE sessions.id = $1",
    [sessionId]

  );
  res.clearCookie("session");
  res.json({ok:true });
})

app.post("/api/join",async (req,res)=>{
  if(!req.user){
    return res.status(401).json({error:"You must be logged in to join the game"});
  }
  const userId = req.user.id;
  const result = await pool.query(
    "SELECT id FROM games WHERE status = 'waiting' LIMIT 1"

  )
  let gameId = result.rows[0]?.id;
  if(!gameId){
    const insertResult = await pool.query(
      "INSERT INTO games (status) VALUES ('waiting') RETURNING id"
    );
    gameId = insertResult.rows[0].id;
  }

  const userInsideResult = await pool.query(
    "SELECT id,nickname FROM participations WHERE game_id =$1 AND user_id = $2",
    [gameId,userId]
  )
  const existing = userInsideResult.rows[0];
  if(existing){
    return res.json({ participationId: existing.id, nickname: existing.nickname,gameId: gameId});
  }
  const nicknameResult = await pool.query(
    "SELECT nickname FROM participations WHERE game_id = $1",
    [gameId]
  )
  const takenNicknames = nicknameResult.rows.map(row => row.nickname);
  if(takenNicknames.length >= MAX_PLAYERS){
    return res.status(409).json({error:"Game is full"});
  }
  const availableNicknames= NICKNAMES.filter(nickname => !takenNicknames.includes(nickname));
  
  if(!availableNicknames.length){
    return res.status(409).json({error:"No available nicknames"});
  } 
  const randomNickname = pickRandom(availableNicknames);
  const participationResult = await pool.query(
    "INSERT INTO participations (game_id,user_id,nickname,role) VALUES ($1,$2,$3,$4) RETURNING id",
    [gameId,userId,randomNickname,'human']
  )
  const playerCount = takenNicknames.length + 1;
  if (playerCount === MAX_HUMAN_PLAYERS){
    await pool.query(
      "UPDATE games SET status = 'in_progress' WHERE id = $1",
      [gameId]
    )
    await pool.query(
      "INSERT INTO rounds (game_id,round_number,topic,phase_ends_at) VALUES ($1,$2,$3,NOW() + INTERVAL '30 seconds')",
      [gameId, 1, pickRandom(TOPICS)]

    )
    takenNicknames.push(randomNickname);
    const botNickname = NICKNAMES.find(nickname => !takenNicknames.includes(nickname));
    await pool.query(
      "INSERT INTO participations (game_id,user_id,nickname,role) VALUES ($1,$2,$3,$4)",
      [gameId, null, botNickname, 'bot']
    );
  }
  const participant = participationResult.rows[0];
  res.json({ participationId: participant.id, nickname: randomNickname, gameId: gameId });

})

app.get("/api/room", async (req,res) =>{
  if(!req.user){
    return res.status(401).json({error:"You must be logged in!"});
  }
  const userId = req.user.id;
  const roomResult = await pool.query(
    "SELECT participations.id, participations.nickname,participations.game_id,games.status FROM participations " +
    "JOIN games ON participations.game_id = games.id WHERE user_id = $1 AND games.status <> 'completed' LIMIT 1 ",
    [userId]
    //now we see participations
  )
  const room = roomResult.rows[0];
  if(!room){
    return res.json({game: null});
  }

  const playerListResult =  await pool.query(
    "SELECT nickname, id FROM participations WHERE game_id = $1 ORDER BY nickname",
    [room.game_id]

  )
  
  if(room.status === 'in_progress'){
    const roundResult = await pool.query(
     "SELECT id, topic, status, round_number, " +
      "EXTRACT(EPOCH FROM (phase_ends_at - NOW())) AS seconds_left " +
      "FROM rounds WHERE game_id = $1 ORDER BY round_number DESC LIMIT 1",
      [room.game_id]
    );
    const round = roundResult.rows[0] || null;
    if(round== null){
      return res.status(500).json({error:"No round found for the game"});
    }

    const myVoteResult = await pool.query(
    "SELECT voted_for_participation_id from votes WHERE round_id = $1 AND voter_participation_id =$2 ",
    [round.id,room.id] 
    )
    const myVote = myVoteResult.rows[0];
    const secondsLeft = Math.max(0, Math.round(Number(round.seconds_left)));
    res.json({game: { id: room.game_id, participationId: room.id, nickname: room.nickname,status: room.status, players: playerListResult.rows,  round:{topic: round.topic, status: round.status, roundNumber: round.round_number, secondsLeft: secondsLeft, myVote: myVote ? myVote.voted_for_participation_id : null} }});
  }
  else{
    
    res.json({game: { id: room.game_id, participationId: room.id, nickname: room.nickname, status: room.status, playerCount: playerListResult.rows.length }});
  }
})


app.post("/api/messages", async (req,res)=>{
  if(!req.user){
    return res.status(401).json({error:"You must be logged in!"});
  }
  const userId = req.user.id;
  const {content} = req.body;
  
  if (!content){
    return res.status(400).json({error:"Message cannot be empty"});
  }
  const cleanMessage = content.trim();
  if(cleanMessage.length === 0){
    return res.status(400).json({error:"Message cannot be empty"});
  }
  const roomResult = await pool.query(
    "SELECT participations.id,participations.game_id FROM participations " +
    "JOIN games ON participations.game_id = games.id WHERE user_id = $1 AND games.status <> 'completed' LIMIT 1 ",
    [userId]
  )
  const inGame = roomResult.rows[0];
  if(!inGame){
    return res.status(403).json({error:"You are not in a game!"});
  }
  const activeRoundResult = await pool.query(
    "SELECT id, status FROM rounds WHERE game_id = $1 ORDER BY round_number DESC LIMIT 1",
    [inGame.game_id]
  )
  const activeRound = activeRoundResult.rows[0];
  if(!activeRound || activeRound.status !== 'chatting'){
    return res.status(403).json({error:"You cannot send messages at this time!"});
  }
   await pool.query(
    "INSERT INTO messages (round_id,participation_id, content) VALUES ($1,$2,$3) ",
    [activeRound.id, inGame.id, cleanMessage]
  )
  
  res.json({ok:true}
  )
})

app.get("/api/messages", async (req,res)=>{
  if(!req.user){
    return res.status(401).json({error:"You must be logged in!"});
  }
  const userId = req.user.id;
  const roomResult = await pool.query(
    "SELECT participations.game_id FROM participations " +
    "JOIN games ON participations.game_id = games.id WHERE user_id = $1 AND games.status <> 'completed' LIMIT 1 ",
    [userId]
  )
  const inGame = roomResult.rows[0];
  if(!inGame){
    return res.json({messages:[]});
  }
  const activeRoundResult = await pool.query(
    "SELECT id FROM rounds WHERE game_id = $1 ORDER BY round_number DESC LIMIT 1",
    [inGame.game_id]
  )
  const activeRound = activeRoundResult.rows[0];
  if(!activeRound){
    return res.json({messages:[]});
  }
  const messagesResult = await pool.query(
    "SELECT content, sent_at, participations.nickname FROM messages" +
    " JOIN participations ON messages.participation_id = participations.id" +
    " WHERE round_id = $1 ORDER BY sent_at",
    [activeRound.id]
  )
  res.json({messages: messagesResult.rows});
})

app.post("/api/votes", async (req,res)=>{
  if(!req.user){
    return res.status(401).json({error:"You must be logged in!"})
  }
  const userId = req.user.id;
  const {votedForId}= req.body;
  const numberVotedForId = Number(votedForId)
  if (!Number.isInteger(numberVotedForId)){
    return res.status(400).json({error:"Invalid vote"})
  }
  const roomResult = await pool.query(
    "SELECT participations.id,  participations.game_id FROM participations " +
    "JOIN games on participations.game_id = games.id WHERE user_id = $1 AND games.status <>'completed' LIMIT 1",
    [userId]
  )
  
  const inGame = roomResult.rows[0];
  if(!inGame){
    return res.status(403).json({error: "You are not in a room"})
  }

  const roundCheckResult = await pool.query(
    "SELECT rounds.id, rounds.status FROM rounds WHERE rounds.game_id =$1 ORDER BY round_number DESC LIMIT 1",
    [inGame.game_id]
  )
  const roundCheck = roundCheckResult.rows[0];
  if(!roundCheck || roundCheck.status !== 'voting'){
    return res.status(403).json({error:"You cannot vote right now"})
  }

  if(numberVotedForId === inGame.id){
    return res.status(400).json({error:"You cannot vote for yourself"})
  }

  const votedInGameResult = await pool.query(
    "SELECT id FROM participations WHERE participations.id = $1 AND participations.game_id = $2",
     [numberVotedForId,inGame.game_id]
  )
  const votedInGame = votedInGameResult.rows[0];
  if(!votedInGame){
    return res.status(400).json({error:"The person you are voting is not in the game"})
  }

  const doubleVoteResult = await pool.query(
    "SELECT id from votes WHERE round_id = $1 AND voter_participation_id =$2 ",
    [roundCheck.id,inGame.id]
  )
  const doubleVote = doubleVoteResult.rows[0];
  if(doubleVote){
    return res.status(409).json({error:"You cannot vote twice"});
  }

  await pool.query(
    "INSERT INTO votes (round_id,voter_participation_id,voted_for_participation_id) VALUES ($1,$2,$3)",
    [roundCheck.id,inGame.id,numberVotedForId]
  )
  res.json({ok:true})


})
setInterval(async () =>{
  await pool.query(
    "UPDATE rounds SET status = 'voting' WHERE status ='chatting' AND phase_ends_at <= NOW()"
  )
},1000)