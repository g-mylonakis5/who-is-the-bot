const express = require("express"); //brings code from elsewhere 
const path = require("path"); //for file paths
const pool = require("./db");

const app = express(); //building the server through the express function
const PORT = 3000;
app.use(express.static(path.join(__dirname,"public")));//use is for any request


const TOPICS= [//server uses all of it , browser knows one at a time 
  "Is pineapple on pizza acceptable?",
  "What is the most overrated movie ever made?",
  "Should tipping be abolished?",
  "Is it ever okay to lie to a friend?",
  "What is the worst advice you have ever been given?",
];

app.get("/api/topic",(req,res)=>{
  const topic = TOPICS[Math.floor(Math.random()* TOPICS.length)];
  res.json({ topic: topic});

});
app.listen(PORT,()=>{
  console.log("Server running on http://localhost:" + PORT);
  
});

//serializing is object to text
//parsing is text to object

async function testDatabase(){
  const result = await pool.query("SELECT NOW()");
  console.log("Database time:", result.rows[0].now);
}

testDatabase();