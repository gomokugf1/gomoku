// server/db.js
// PostgreSQL connection. Only used when DATABASE_URL is set in .env.
// The password is in DATABASE_URL, never in the code.
//
// Tables of the app. The server creates ALL of them at start (see schema.sql for
// the complete list):
//   users          accounts                                       server/auth.js
//   ratings        one row per player (Elo, wins, losses, draws)  server/ratings.js
//   ranked_games   one row per finished ranked game                        server/ratings.js
//   leaderboard    VIEW with the finished ranking (SELECT * FROM leaderboard)
//   profiles       profile picture id per player                           server/profiles.js
//   friend_names   username spelling                                      server/friends.js
//   friendships    one row per friendship pair (a < b)                     server/friends.js
//   friend_requests pending friend requests                                server/friends.js
//   moderation     mutes and bans                                         server/moderation.js
//   anticheat_state checked games + reports (one JSON row)                server/anticheat.js
//   user_sessions  logins (made by connect-pg-simple)                     server/server.js

'use strict';

let pool = null;

function getPool() {
  if (!pool) {
    const { Pool } = require('pg'); // loaded only when needed
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    pool.on('error', (err) => console.error('PostgreSQL error:', err.message));
  }
  return pool;
}

module.exports = { getPool };
