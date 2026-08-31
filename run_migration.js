const { Client } = require('pg');
const fs = require('fs');
async function run() {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  const sql = fs.readFileSync('db/migrations/045_security_followup.sql', 'utf8');
  await client.query(sql);
  console.log('Migration successful');
  await client.end();
}
run().catch(console.error);
