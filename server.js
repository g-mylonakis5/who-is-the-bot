const express = require("express"); //brings code from elsewhere 
const path = require("path"); //for file paths
const pool = require("./db");// look for db in files not node modules
const bcrypt = require("bcrypt");

const app = express(); //building the server through the express function
const PORT = 3000;
app.use(express.static(path.join(__dirname,"public")));//use is for any request
app.use(express.json()); //turns every request into objects and puts it in req.body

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
app.listen(PORT,()=>{
  console.log("Server running on http://localhost:" + PORT);
  
});

//serializing is object to text
//parsing is text to object

