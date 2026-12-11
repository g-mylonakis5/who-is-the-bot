// ============ 1. ELEMENT HANDLES ============
// id is the handle for the code, class is the handle for the CSS

const timerEl = document.querySelector("#timer");
const topicEl = document.querySelector("#topic");
const roundInfoEl = document.querySelector("#round-info");
const messagesEl = document.querySelector("#messages");
const composerEl = document.querySelector("#composer");
const inputEl = document.querySelector("#message-input");
const sendButtonEl = document.querySelector(".composer-send");
const overlayEl = document.querySelector("#vote-overlay");
const voteTitleEl = document.querySelector("#vote-title");
const voteTimerEl = document.querySelector("#vote-timer");
const voteListEl = document.querySelector("#vote-options");
const revealVotesEl = document.querySelector("#reveal-votes");
const voteResultEl = document.querySelector("#vote-result");
const formEl = document.querySelector("#form-overlay");
const logerrorEl = document.querySelector("#logerror");
const logButtonEl = document.querySelector("#log-button");
const signButtonEl = document.querySelector("#sign-button");
const usernameEl = document.querySelector("#username");
const passwordEl = document.querySelector("#password");
const logOutButtonEl = document.querySelector("#logout-button");
const joinGameButtonEl = document.querySelector("#join-button");
const playerListEl = document.querySelector("#player-list");
const joinErrorEl = document.querySelector("#join-error");
const roomStatusEl = document.querySelector("#room-status");

// ============ 2. STATE ============
// Only two things live here, and neither is game truth. secondsLeft is a
// local guess between two answers from the server; isLoggedIn decides
// whether we should hold a live connection open.

let secondsLeft = 0;
let isLoggedIn = false;
let socket = null;

// ============ 3. DRAWING ============

function formatTime(totalSeconds) {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return (
    String(minutes).padStart(2, "0") + ":" + String(seconds).padStart(2, "0")
  );
}

// One place writes the clock. Several places ask for it to be redrawn.
function showTimer() {
  const text = formatTime(secondsLeft);
  timerEl.textContent = text;
  voteTimerEl.textContent = text;
}

function showAuth(loggedIn) {
  isLoggedIn = loggedIn;
  if (loggedIn) {
    formEl.classList.add("hidden");
    logOutButtonEl.classList.remove("hidden");
  } else {
    formEl.classList.remove("hidden");
    logOutButtonEl.classList.add("hidden");
  }
}

// One button per other player. The buttons are built from scratch on every
// redraw, so a listener attached once up front would be attached to elements
// that no longer exist - it goes on each button as it is born.
function showVoting(game) {
  voteTitleEl.textContent = "Who is the bot?";
  overlayEl.classList.remove("hidden");

  // Players who have been voted out watch the rest of the game but take no
  // part in it. The server refuses their vote anyway; this is so they are
  // never offered one.
  if (game.eliminated) {
    voteResultEl.textContent = "You are out. Watch the others decide.";
    return;
  }

  game.players.forEach((player) => {
    if (player.nickname === game.nickname || player.eliminated) {
      return; // no button for yourself, and none for people already out
    }

    const button = document.createElement("button");
    button.type = "button";
    button.className = "vote-option";
    button.textContent = player.nickname;

    // These two read the server's answer, not this click. After a vote the
    // next /api/room says myVote: "Drift", and that is what paints the
    // button - which is why it survives a refresh and a second tab.
    if (game.round.myVote !== null) {
      button.disabled = true;
    }
    if (game.round.myVote === player.nickname) {
      button.classList.add("selected");
    }

    button.addEventListener("click", async () => {
      const response = await fetch("/api/votes", {
        headers: { "Content-Type": "application/json" },
        method: "POST",
        body: JSON.stringify({ votedForNickname: player.nickname }),
      });
      const output = await response.json();
      if (response.ok) {
        await loadRoom(); // the listener causes the change, it does not draw it
      } else {
        joinErrorEl.textContent = output.error;
      }
    });

    const li = document.createElement("li");
    li.append(button);
    voteListEl.append(li);
  });
}

function showReveal(game) {
  const reveal = game.round.reveal;
  overlayEl.classList.remove("hidden");

  // Each round only ever reveals the role of the player who was voted out.
  // Who the bot is stays secret until the game itself is over - otherwise
  // the very first reveal would end it.
  if (reveal.eliminated === null) {
    voteTitleEl.textContent = "The vote was tied. Nobody is out.";
  } else if (reveal.eliminated.role === "bot") {
    voteTitleEl.textContent = reveal.eliminated.nickname + " is out - the bot!";
  } else {
    voteTitleEl.textContent = reveal.eliminated.nickname + " is out - a human.";
  }

  reveal.votes.forEach((vote) => {
    const li = document.createElement("li");
    li.className = "reveal-vote";
    li.textContent = vote.voter + " voted " + vote.voted_for;
    revealVotesEl.append(li);
  });

  if (reveal.winner === "humans") {
    voteResultEl.textContent = "The humans found the bot. They win.";
  } else if (reveal.winner === "bot") {
    voteResultEl.textContent =
      "The bot was " + reveal.botNickname + ". It got away.";
  } else if (reveal.votes.length === 0) {
    voteResultEl.textContent = "Nobody voted. The game goes on.";
  } else {
    voteResultEl.textContent = "The game goes on.";
  }
}

// The single writer to the screen. Everything else changes state and then
// asks for this to run again.
function showRoom(game) {
  // Clear first, draw what is true second. Any branch that forgets a field
  // would otherwise leave behind whatever the previous state put there.
  playerListEl.textContent = "";
  roomStatusEl.textContent = "";
  topicEl.textContent = "";
  roundInfoEl.textContent = "";
  voteListEl.textContent = "";
  revealVotesEl.textContent = "";
  voteResultEl.textContent = "";
  overlayEl.classList.add("hidden");
  inputEl.disabled = false;
  sendButtonEl.disabled = false;

  if (!game) {
    joinGameButtonEl.classList.remove("hidden");
    secondsLeft = 0;
    showTimer();
    return;
  }
  joinGameButtonEl.classList.add("hidden");

  if (game.status === "waiting") {
    roomStatusEl.textContent =
      "Waiting for players to join... (" + game.playerCount + "/4)";
    secondsLeft = 0;
    showTimer();
    return;
  }

  // The server is the truth; the local countdown only fills the gaps
  // between two of its answers.
  secondsLeft = game.round.secondsLeft;
  showTimer();

  topicEl.textContent = "Topic: " + game.round.topic;
  roundInfoEl.textContent =
    "Round " + game.round.roundNumber + " - " + game.playersAlive + " still in";

  game.players.forEach((player) => {
    const li = document.createElement("li");
    li.textContent = player.nickname;
    if (player.eliminated) {
      li.className = "eliminated";
    }
    playerListEl.append(li);
  });

  // Out of the game means watching only, in every phase.
  if (game.eliminated) {
    inputEl.disabled = true;
    sendButtonEl.disabled = true;
    roomStatusEl.textContent = "You are out";
  }

  if (game.round.status === "voting") {
    inputEl.disabled = true;
    sendButtonEl.disabled = true;
    showVoting(game);
  } else if (game.round.status === "revealing") {
    inputEl.disabled = true;
    sendButtonEl.disabled = true;
    showReveal(game);
  }
}

// ============ 4. TALKING TO THE SERVER ============

async function checkAuth() {
  const response = await fetch("/api/me");
  const data = await response.json();
  showAuth(Boolean(data.user));
  if (data.user) {
    openSocket();
  }
}

async function login(username, password) {
  const response = await fetch("/api/login", {
    headers: { "Content-Type": "application/json" },
    method: "POST",
    body: JSON.stringify({ username: username, password: password }),
  });
  const output = await response.json();
  if (response.ok) {
    showAuth(true);
    openSocket();
    await loadRoom();
    await loadMessages();
  } else {
    logerrorEl.textContent = output.error;
  }
}

async function loadRoom() {
  const response = await fetch("/api/room");
  if (!response.ok) {
    showAuth(false);
    return;
  }
  const data = await response.json();
  showRoom(data.game);
}

async function loadMessages() {
  const response = await fetch("/api/messages");
  const data = await response.json();

  messagesEl.textContent = "";
  data.messages.forEach((message) => {
    const li = document.createElement("li");
    li.className = "message";

    const authorSpan = document.createElement("span");
    authorSpan.className = "author";
    authorSpan.textContent = message.nickname;

    const textSpan = document.createElement("span");
    textSpan.className = "text";
    textSpan.textContent = message.content;

    li.append(authorSpan, textSpan);
    messagesEl.append(li);
  });
}

// ============ 5. THE LIVE CONNECTION ============
//
// An HTTP request only ever starts here, in the browser. A WebSocket stays
// open, so the server can speak first - that is how another player's message
// reaches this screen without us asking every two seconds.
//
// What arrives is only {"type":"update"}: no game data at all. We answer it
// by re-reading /api/room and /api/messages, the endpoints that already know
// what this particular player is allowed to see.

function openSocket() {
  if (socket) {
    return;
  }
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  socket = new WebSocket(protocol + "//" + location.host);

  socket.addEventListener("message", () => {
    loadRoom();
    loadMessages();
  });

  // A dropped connection must not freeze the game, so we keep trying.
  socket.addEventListener("close", () => {
    socket = null;
    setTimeout(() => {
      if (isLoggedIn) {
        openSocket();
      }
    }, 2000);
  });
}

function closeSocket() {
  if (!socket) {
    return;
  }
  const open = socket;
  socket = null;
  open.close();
}

// ============ 6. LISTENERS AND STARTUP ============

composerEl.addEventListener("submit", async (event) => {
  event.preventDefault(); // without this the page reloads

  const text = inputEl.value.trim();
  if (text === "") {
    return;
  }

  const response = await fetch("/api/messages", {
    headers: { "Content-Type": "application/json" },
    method: "POST",
    body: JSON.stringify({ content: text }),
  });
  const output = await response.json();
  if (response.ok) {
    inputEl.value = "";
    await loadMessages();
  } else {
    console.log(output.error);
  }
});

logButtonEl.addEventListener("click", async () => {
  logerrorEl.textContent = "";
  const username = usernameEl.value.trim();
  const password = passwordEl.value.trim();
  await login(username, password);
});

signButtonEl.addEventListener("click", async () => {
  logerrorEl.textContent = "";
  const username = usernameEl.value.trim();
  const password = passwordEl.value.trim();
  const response = await fetch("/api/register", {
    headers: { "Content-Type": "application/json" },
    method: "POST",
    body: JSON.stringify({ username, password }),
  });
  const output = await response.json();
  if (response.ok) {
    await login(username, password);
  } else {
    logerrorEl.textContent = output.error;
  }
});

logOutButtonEl.addEventListener("click", async () => {
  await fetch("/api/logout", { method: "POST" });
  showAuth(false);
  closeSocket();
  showRoom(null);
});

joinGameButtonEl.addEventListener("click", async () => {
  joinErrorEl.textContent = ""; //in case there was an error before
  const response = await fetch("/api/join", { method: "POST" });
  const output = await response.json();
  if (response.ok) {
    await loadRoom();
  } else {
    joinErrorEl.textContent = output.error;
  }
});

// The local clock. It never decides anything - the server moves the phases
// and this only keeps the number moving between two of its answers.
// Math.max stops it at zero instead of counting into negatives.
setInterval(() => {
  secondsLeft = Math.max(0, secondsLeft - 1);
  showTimer();
}, 1000);

// A slow safety net. With the socket open this almost never finds anything
// new; it is here so a dropped connection cannot leave the screen frozen.
setInterval(() => {
  if (isLoggedIn) {
    loadRoom();
    loadMessages();
  }
}, 10000);

checkAuth();
loadRoom();
loadMessages();
