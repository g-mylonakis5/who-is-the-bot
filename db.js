const {Pool} = require("pg"); //same as const pg = require("pg") and const Pool =pg.Pool;
const pool = new Pool({ //new Pool object
  host: process.env.DATABASE_HOST,
  port: process.env.DATABASE_PORT,
  database: process.env.DATABASE_NAME,
  user: process.env.DATABASE_USER,
  password: process.env.DATABASE_PASSWORD,
});

module.exports = pool; //gives it to the server 