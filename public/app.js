// ============ 1. CONSTANTS ============

const CURRENT_PLAYER = "You";
const BOT_NAME = "Nova"; // temporary: in Phase 3 this comes from the server
const ROUND_SECONDS = 180;
const VOTING_SECONDS = 60;

// ============ 2. ELEMENT HANDLES ============
// id is the handle for the code, class is the handle for the CSS

const timerEl = document.querySelector("#timer");
const messagesEl = document.querySelector("#messages");
const composerEl = document.querySelector("#composer");
const inputEl = document.querySelector("#message-input");
const sendButtonEl = document.querySelector(".composer-send");
const overlayEl = document.querySelector("#vote-overlay");
const voteTimerEl = document.querySelector("#vote-timer");
const voteResultEl = document.querySelector("#vote-result");
const voteOptionEls = document.querySelectorAll(".vote-option"); // a list, not one element
const topicEl = document.querySelector("#topic");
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
// ============ 3. STATE ============

let secondsLeft = ROUND_SECONDS;
let selectedPlayer = null; // null = has not voted yet

// ============ 4. FUNCTIONS ============

function formatTime(totalSeconds) {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return (
    String(minutes).padStart(2, "0") + ":" + String(seconds).padStart(2, "0")
  );
}

function revealBot() {
  voteOptionEls.forEach((option) => (option.disabled = true));

  let outcome;
  if (selectedPlayer === null) {
    outcome = "You did not vote.";
  } else if (selectedPlayer === BOT_NAME) {
    outcome = "You found it!";
  } else {
    outcome = "Wrong guess.";
  }

  voteResultEl.textContent = "The bot was " + BOT_NAME + ". " + outcome;
  voteTimerEl.classList.add("hidden");
}

function startVoting() {
  let votingSecondsLeft = VOTING_SECONDS;

  overlayEl.classList.remove("hidden");
  inputEl.disabled = true;
  sendButtonEl.disabled = true;

  voteTimerEl.textContent = formatTime(votingSecondsLeft); // show it once before the first tick

  const voteIntervalId = setInterval(() => {
    votingSecondsLeft = votingSecondsLeft - 1;
    voteTimerEl.textContent = formatTime(votingSecondsLeft);

    if (votingSecondsLeft === 0) {
      clearInterval(voteIntervalId);
      revealBot();
    }
  }, 1000);
}

async function loadTopic() {
  const response = await fetch("/api/topic"); //await goes with async
  const data = await response.json();
  topicEl.textContent = "Topic: " + data.topic;
}

async function checkAuth() {
  const response = await fetch("/api/me");
  const logged = await response.json();
  if (logged.user) {
    showAuth(true);
  } else {
    showAuth(false);
  }
}

function showAuth(isLoggedIn) {
  if (isLoggedIn) {
    formEl.classList.add("hidden");
    logOutButtonEl.classList.remove("hidden");
  } else {
    formEl.classList.remove("hidden");
    logOutButtonEl.classList.add("hidden");
  }
}

async function loadMessages(){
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
function showRoom(game) {
  playerListEl.textContent = "";
  roomStatusEl.textContent = "";
  topicEl.textContent = "";
  if (!game) {
    joinGameButtonEl.classList.remove("hidden");
    return;
  } 
  joinGameButtonEl.classList.add("hidden");
  if(game.status === 'waiting'){
    
      roomStatusEl.textContent = "Waiting for players to join... (" + game.playerCount + "/4)" ;
    }
   else {
      secondsLeft = game.round.secondsLeft;
      topicEl.textContent = "Topic: " + game.round.topic;
      game.players.forEach((player) => {
      const li = document.createElement("li");
      li.textContent = player.nickname;
      playerListEl.append(li);
    });
    
  }
}

async function login(username, password) {
  const response = await fetch("/api/login", {
    headers: {
      "Content-Type": "application/json",
    },
    method: "POST",
    body: JSON.stringify({ username: username, password: password }),
  });
  const output = await response.json();
  if (response.ok) {
    showAuth(true);
  } else {
    logerrorEl.textContent = output.error;
  }
}

async function loadRoom() {
  const response = await fetch("/api/room");
  const data = await response.json();
  if (!response.ok) {
    showAuth(false);
    return;
  }
  showRoom(data.game);
}

// ============ 5. LISTENERS AND STARTUP ============

composerEl.addEventListener("submit", async (event) => {
 
  event.preventDefault(); // without this the page reloads

  const text = inputEl.value.trim();
  if (text === "") {
    return;
  }
  const response = await fetch("/api/messages", {
    headers: {
      "Content-Type": "application/json",
    },
    method: "POST",
    body: JSON.stringify({content:text}),
  });
  const output = await response.json();
  if(response.ok){
   await loadMessages();

  }
  else{
    console.log("Error");
  }
  inputEl.value = "";
  
});

logButtonEl.addEventListener("click", async () => {
  const username = usernameEl.value.trim();
  const password = passwordEl.value.trim();
  await login(username, password);
});

signButtonEl.addEventListener("click", async () => {
  const username = usernameEl.value.trim();
  const password = passwordEl.value.trim();
  const response = await fetch("/api/register", {
    headers: {
      "Content-Type": "application/json",
    },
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
});

joinGameButtonEl.addEventListener("click", async () => {
  joinErrorEl.textContent = ""; //in case there was an error before
  const response = await fetch("/api/join", {method: "POST"});
  const output = await response.json();
  if (response.ok){
     await loadRoom();
  }
  else{
    joinErrorEl.textContent = output.error;
  }

});

voteOptionEls.forEach((button) => {
  button.addEventListener("click", () => {
    voteOptionEls.forEach((other) => other.classList.remove("selected"));
    button.classList.add("selected");
    selectedPlayer = button.textContent;
  });
});

timerEl.textContent = formatTime(secondsLeft);


const intervalId = setInterval(() => {
  secondsLeft = secondsLeft - 1;
  timerEl.textContent = formatTime(secondsLeft);

  if (secondsLeft === 0) {
    clearInterval(intervalId);
    startVoting();
  }
}, 1000);


checkAuth();
loadRoom();
loadMessages();

setInterval(() => { loadRoom(); }, 3000);
setInterval(() => { loadMessages(); }, 2000);