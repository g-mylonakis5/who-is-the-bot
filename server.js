const express = require("express"); //brings code from elsewhere 
const path = require("path");

const app = express();
const PORT = 3000;
app.use(express.static(path.join(__dirname,"public")));

app.listen(PORT,()=>{
  console.log("Server running on http://localhost:" + PORT);
});

