// server/ratings.js
// Elo ratings for competitive (ranked) matches, the ranked game log and the leaderboard.
//
// HOW ELO WORKS HERE
//   * Everybody starts at 300 (START_ELO). Nobody drops below 100 (MIN_ELO).
//   * After a ranked game each player's change is  K * (result - expected), where
//     "expected" is the chance to win from the rating difference: beating a stronger
//     player gives a lot, beating a much weaker one gives little.
//   * K depends on the player, so a new player finds their level fast and an
//     experienced player's rating is steady:
//       first 10 games: 48   ·   games 11-30: 32   ·   after that: 24   ·   at 2000+: 16
//     (each player uses their own K, so a newcomer's big swing does not drag an
//     established player along).
//   * A win always gives at least +1 and a loss always costs at least -1.
//   * Farming protection: the same two players again and again within 24 hours
//     count less: games 4-5 against the same person count half, from game 6 a quarter.
//   * SEASON: when RATING_SEASON goes up, everybody's rating and record start over at
//     START_ELO once (the next time the server starts). The game log is kept.
//     An admin can also reset at any time:  npm run reset-elo
//
// STORAGE
//   * Always: data/ratings.json (players + game log). Small, gitignored with the rest of data/.
//   * With DATABASE_URL: also PostgreSQL. Tables `ratings` and `ranked_games` plus a VIEW
//     `leaderboard` that you can open in any database tool (SQL at the top of server/db.js).
//     At start the database is the truth; every finished game is written to both places.
//   * Backups of everything: see server/backup.js.
//
// The functions the game uses (get, record) stay synchronous. The database is written in the
// background, one write at a time. If the database is down, the game goes on and the write is
// retried (syncAll) with the next game or the next backup timer.

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const profiles = require('./profiles');

const START_ELO = 300;
const K_FACTOR = 32;      // the K for eloChange() when none is given (the old fixed value)
const MIN_ELO = 100;
const RATING_SEASON = 2;  // season 1 started at 1000; season 2 starts everybody at 300
const DAY_MS = 24 * 60 * 60 * 1000;

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'ratings.json');

// ---------- THE MATHS (no state, easy to test) ----------

// Chance (0..1) that a player rated `a` beats a player rated `b`.
function expectedScore(a, b) {
  return 1 / (1 + Math.pow(10, (b - a) / 400));
}

// How fast a player's rating moves: fast for new players, slower with experience.
function kFactor(gamesPlayed, elo) {
  if (gamesPlayed < 10) return 48;
  if (gamesPlayed < 30) return 32;
  if (elo >= 2000) return 16;
  return 24;
}

// Repeated games against the same opponent within 24 hours count less (no farming).
// `earlier` = ranked games these two already played in the last 24 hours.
function repeatFactor(earlier) {
  if (earlier < 3) return 1;
  if (earlier < 5) return 0.5;
  return 0.25;
}

// The change for ONE player. score: 1 win, 0 loss, 0.5 draw. k: that player's K.
function eloDelta(rating, opponent, score, k, factor) {
  const raw = k * (score - expectedScore(rating, opponent)) * (factor === undefined ? 1 : factor);
  let delta = Math.round(raw);
  if (score === 1 && delta < 1) delta = 1;       // a win is always worth something
  if (score === 0 && delta > -1) delta = -1;     // a loss always costs something
  return delta;
}

// New ratings after a game with the same K for both (kept for simple uses and tests).
// scoreA: 1 = A won, 0 = A lost, 0.5 = draw.
function eloChange(ratingA, ratingB, scoreA, k) {
  const factor = k === undefined ? K_FACTOR : k;
  const deltaA = eloDelta(ratingA, ratingB, scoreA, factor);
  const deltaB = eloDelta(ratingB, ratingA, 1 - scoreA, factor);
  return { a: Math.max(MIN_ELO, ratingA + deltaA), b: Math.max(MIN_ELO, ratingB + deltaB) };
}

// ---------- STATE (in memory, always up to date) ----------

const players = new Map(); // lowercase username -> { username, elo, wins, losses, draws, updated }
let games = [];            // finished ranked games, oldest first: { id, at, black, white, score, ... }
let changed = false;       // something changed since the last backup (see backup.js)

let season = RATING_SEASON;   // the season the stored ratings belong to

function loadFromObject(data) {
  season = Number(data && data.season) || 1;   // files from before seasons existed are season 1
  players.clear();
  for (const [key, p] of Object.entries((data && data.players) || {})) players.set(key, p);
  games = Array.isArray(data && data.games) ? data.games.slice() : [];
}

try {
  loadFromObject(JSON.parse(fs.readFileSync(FILE, 'utf8')));
} catch (e) {
  if (e.code !== 'ENOENT') throw e; // a broken file must NOT silently become an empty one
  season = RATING_SEASON;            // no file yet: a fresh start is already the new season
}

function snapshot() {
  return {
    version: 2,
    season,
    createdAt: new Date().toISOString(),
    players: Object.fromEntries(players),
    games: games.slice(),
  };
}

function save() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = FILE + '.tmp';
    const snap = snapshot();
    delete snap.createdAt;
    fs.writeFileSync(tmp, JSON.stringify(snap, null, 2));
    fs.renameSync(tmp, FILE); // write-then-rename, so a crash can't corrupt the file
  } catch (e) {
    console.error('Could not save ratings:', e.message); // the game goes on, ratings stay in memory
  }
}

// ---------- POSTGRESQL (optional, background) ----------

let pool = null;            // set by init() when DATABASE_URL is set
let dbOk = false;
let queue = Promise.resolve();
const unsyncedGames = new Set(); // ids of games not yet written to the database
const removedPlayers = new Set(); // username keys whose rating row must be deleted
let dbDirty = false;             // a database write failed: syncAll() must run again

function playerRow(p) {
  return [p.username.toLowerCase(), p.username, p.elo, p.wins, p.losses, p.draws, p.updated || new Date().toISOString()];
}

const UPSERT_PLAYER = `
  INSERT INTO ratings (username_key, username, elo, wins, losses, draws, updated_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7)
  ON CONFLICT (username_key) DO UPDATE SET
    username = EXCLUDED.username, elo = EXCLUDED.elo, wins = EXCLUDED.wins,
    losses = EXCLUDED.losses, draws = EXCLUDED.draws, updated_at = EXCLUDED.updated_at`;

const INSERT_GAME = `
  INSERT INTO ranked_games (id, played_at, black, white, score_black, black_before, black_after, white_before, white_after)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
  ON CONFLICT (id) DO NOTHING`;

function gameRow(g) {
  return [g.id, g.at, g.black, g.white, g.score, g.blackBefore, g.blackAfter, g.whiteBefore, g.whiteAfter];
}

// Writes everything that is not in the database yet (all players, every unsynced game).
async function syncAll() {
  if (!pool) return;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const p of players.values()) await client.query(UPSERT_PLAYER, playerRow(p));
    for (const g of games) {
      if (unsyncedGames.has(g.id)) await client.query(INSERT_GAME, gameRow(g));
    }
    for (const key of removedPlayers) await client.query('DELETE FROM ratings WHERE username_key = $1', [key]);
    await client.query('COMMIT');
    unsyncedGames.clear();
    removedPlayers.clear();
    dbDirty = false;
    dbOk = true;
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (e2) { /* connection is gone */ }
    dbDirty = true;
    dbOk = false;
    console.error('Could not write ratings to PostgreSQL (will retry):', e.message);
  } finally {
    client.release();
  }
}

function queueDbSync() {
  if (!pool) return;
  queue = queue.then(syncAll, syncAll);
}

// Waits until all background database writes are done (used by the backup, the restore script, shutdown).
function flush() {
  return queue;
}

// Call once before the server starts listening. Without DATABASE_URL it does nothing.
async function init() {
  if (!process.env.DATABASE_URL) return;
  const { getPool } = require('./db');
  pool = getPool();
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ratings (
      username_key TEXT PRIMARY KEY,
      username     TEXT NOT NULL,
      elo          INTEGER NOT NULL DEFAULT 300,
      wins         INTEGER NOT NULL DEFAULT 0,
      losses       INTEGER NOT NULL DEFAULT 0,
      draws        INTEGER NOT NULL DEFAULT 0,
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ranked_games (
      id            TEXT PRIMARY KEY,
      played_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
      black         TEXT NOT NULL,
      white         TEXT NOT NULL,
      score_black   REAL NOT NULL,
      black_before  INTEGER NOT NULL,
      black_after   INTEGER NOT NULL,
      white_before  INTEGER NOT NULL,
      white_after   INTEGER NOT NULL
    )`);
  await pool.query('CREATE INDEX IF NOT EXISTS ranked_games_played_at ON ranked_games (played_at DESC)');
  await pool.query(`
    CREATE OR REPLACE VIEW leaderboard AS
      SELECT rank() OVER (ORDER BY elo DESC, wins DESC, losses ASC) AS rank,
             username, elo, wins, losses, draws,
             (wins + losses + draws) AS games,
             ROUND(100.0 * wins / NULLIF(wins + losses + draws, 0), 1) AS win_percent,
             updated_at
      FROM ratings
      WHERE (wins + losses + draws) > 0
      ORDER BY rank, username`);

  await pool.query('CREATE TABLE IF NOT EXISTS ratings_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');

  const { rows: dbPlayers } = await pool.query('SELECT * FROM ratings');
  if (dbPlayers.length > 0) {
    // The database is the truth: load it (players and the games log).
    players.clear();
    for (const r of dbPlayers) {
      players.set(r.username_key, {
        username: r.username, elo: r.elo, wins: r.wins, losses: r.losses, draws: r.draws,
        updated: new Date(r.updated_at).toISOString(),
      });
    }
    const { rows: dbGames } = await pool.query('SELECT * FROM ranked_games ORDER BY played_at ASC');
    games = dbGames.map((r) => ({
      id: r.id, at: new Date(r.played_at).toISOString(), black: r.black, white: r.white, score: r.score_black,
      blackBefore: r.black_before, blackAfter: r.black_after, whiteBefore: r.white_before, whiteAfter: r.white_after,
    }));
    save();
    dbOk = true;
    console.log('Ratings loaded from PostgreSQL: ' + players.size + ' players, ' + games.length + ' games.');
  } else {
    // First start with a database: copy what is in data/ratings.json into it.
    for (const g of games) unsyncedGames.add(g.id);
    dbDirty = true;
    await syncAll();
    if (players.size) console.log('Copied ' + players.size + ' players and ' + games.length + ' games from data/ratings.json to PostgreSQL.');
  }

  // A new season: everybody starts over once. The database remembers which season it is.
  const { rows: meta } = await pool.query("SELECT value FROM ratings_meta WHERE key = 'season'");
  const dbSeason = meta.length ? Number(meta[0].value) : (dbPlayers.length ? 1 : season);
  if (dbSeason < RATING_SEASON) {
    const n = resetAll(RATING_SEASON);
    await flush();
    console.log('New rating season ' + RATING_SEASON + ': ' + n + ' players reset to ' + START_ELO + ' Elo.');
  }
  await pool.query(
    "INSERT INTO ratings_meta (key, value) VALUES ('season', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
    [String(Math.max(dbSeason, RATING_SEASON))]);
}

// Without a database: the season check for data/ratings.json (called at the end of this file).
function checkFileSeason() {
  if (process.env.DATABASE_URL || season >= RATING_SEASON) return;
  const n = resetAll(RATING_SEASON);
  console.log('New rating season ' + RATING_SEASON + ': ' + n + ' players reset to ' + START_ELO + ' Elo.');
}

// ---------- THE API THE GAME USES ----------

function entry(username) {
  return players.get(String(username).toLowerCase());
}

// { elo, wins, losses, draws, games } (a player who never played ranked has the start rating)
function get(username) {
  const p = entry(username);
  if (!p) return { elo: START_ELO, wins: 0, losses: 0, draws: 0, games: 0 };
  return { elo: p.elo, wins: p.wins, losses: p.losses, draws: p.draws, games: p.wins + p.losses + p.draws };
}

function ensure(username) {
  const key = String(username).toLowerCase();
  let p = players.get(key);
  if (!p) {
    p = { username, elo: START_ELO, wins: 0, losses: 0, draws: 0 };
    players.set(key, p);
  }
  return p;
}

// Saves the result of one game. scoreA: 1 = A won, 0 = B won, 0.5 = draw.
// A is Black, B is White. Returns { [A]: { before, after }, [B]: { before, after } }.
function record(usernameA, usernameB, scoreA) {
  const a = ensure(usernameA);
  const b = ensure(usernameB);
  const before = { a: a.elo, b: b.elo };
  const factor = repeatFactor(gamesBetween(usernameA, usernameB, Date.now() - DAY_MS));
  const kA = kFactor(a.wins + a.losses + a.draws, a.elo);
  const kB = kFactor(b.wins + b.losses + b.draws, b.elo);
  a.elo = Math.max(MIN_ELO, a.elo + eloDelta(before.a, before.b, scoreA, kA, factor));
  b.elo = Math.max(MIN_ELO, b.elo + eloDelta(before.b, before.a, 1 - scoreA, kB, factor));
  if (scoreA === 1) { a.wins++; b.losses++; }
  else if (scoreA === 0) { b.wins++; a.losses++; }
  else { a.draws++; b.draws++; }
  const now = new Date().toISOString();
  a.updated = now;
  b.updated = now;
  const game = {
    id: crypto.randomUUID(), at: now, black: usernameA, white: usernameB, score: scoreA,
    blackBefore: before.a, blackAfter: a.elo, whiteBefore: before.b, whiteAfter: b.elo,
  };
  games.push(game);
  unsyncedGames.add(game.id);
  changed = true;
  save();
  queueDbSync();
  return {
    [usernameA]: { before: before.a, after: a.elo },
    [usernameB]: { before: before.b, after: b.elo },
  };
}

// How many ranked games these two played against each other since `sinceMs`.
function gamesBetween(nameA, nameB, sinceMs) {
  const x = String(nameA).toLowerCase();
  const y = String(nameB).toLowerCase();
  let n = 0;
  for (let i = games.length - 1; i >= 0; i--) {
    const g = games[i];
    if (Date.parse(g.at) < sinceMs) break;              // the log is oldest first
    const b = String(g.black).toLowerCase();
    const w = String(g.white).toLowerCase();
    if ((b === x && w === y) || (b === y && w === x)) n++;
  }
  return n;
}

// Everybody starts over at START_ELO with an empty record (the game log stays).
// Returns how many players were reset.
function resetAll(newSeason) {
  const now = new Date().toISOString();
  for (const p of players.values()) {
    p.elo = START_ELO;
    p.wins = 0;
    p.losses = 0;
    p.draws = 0;
    p.updated = now;
  }
  if (newSeason) season = newSeason;
  changed = true;
  save();
  queueDbSync();
  return players.size;
}

// ---------- LEADERBOARD ----------

// server.js sets this to moderation.isBanned: banned players are left out of the ranking.
let hiddenCheck = () => false;
function setHiddenCheck(fn) { hiddenCheck = typeof fn === 'function' ? fn : () => false; }

function sortedPlayed() {
  return Array.from(players.values())
    .filter((p) => p.wins + p.losses + p.draws > 0 && !hiddenCheck(p.username))
    .sort((x, y) => (y.elo - x.elo) || (y.wins - x.wins) || (x.losses - y.losses) ||
      x.username.toLowerCase().localeCompare(y.username.toLowerCase()));
}

function row(p, rank) {
  const total = p.wins + p.losses + p.draws;
  return {
    rank, username: p.username, avatar: profiles.getAvatar(p.username), elo: p.elo,
    wins: p.wins, losses: p.losses, draws: p.draws, games: total,
    winPercent: total ? Math.round((1000 * p.wins) / total) / 10 : 0,
  };
}

// Same ranking as the SQL view: players with the same Elo, wins and losses share a rank (1, 2, 2, 4).
function ranked(list) {
  const out = [];
  list.forEach((p, i) => {
    const prev = out[i - 1];
    const same = prev && prev.elo === p.elo && prev.wins === p.wins && prev.losses === p.losses;
    out.push(row(p, same ? prev.rank : i + 1));
  });
  return out;
}

// { top: [...], me: row | null (a player who has not played ranked yet), totalPlayers, recent: [...] }
function leaderboard(limit, username) {
  const all = ranked(sortedPlayed());
  const n = Math.max(1, Math.min(Number(limit) || 100, 500));
  const me = username ? all.find((r) => r.username.toLowerCase() === String(username).toLowerCase()) || null : null;
  const recent = games.slice(-10).reverse().map((g) => ({
    at: g.at, black: g.black, white: g.white,
    blackAvatar: profiles.getAvatar(g.black), whiteAvatar: profiles.getAvatar(g.white),
    result: g.score === 1 ? 'black' : g.score === 0 ? 'white' : 'draw',
    blackDelta: g.blackAfter - g.blackBefore, whiteDelta: g.whiteAfter - g.whiteBefore,
  }));
  return { top: all.slice(0, n), me, totalPlayers: all.length, totalGames: games.length, recent };
}

// ---------- PROFILE CARD ----------

// Public information about one player: Elo, rank, record and their latest games.
function profile(username) {
  const name = String(username || '');
  const key = name.toLowerCase();
  const p = players.get(key);
  const base = get(name);
  const all = ranked(sortedPlayed());
  const mine = all.find((r) => r.username.toLowerCase() === key) || null;
  const recent = games
    .filter((g) => g.black.toLowerCase() === key || g.white.toLowerCase() === key)
    .slice(-5)
    .reverse()
    .map((g) => {
      const isBlack = g.black.toLowerCase() === key;
      const result = g.score === 0.5 ? 'draw' : ((isBlack ? g.score === 1 : g.score === 0) ? 'win' : 'loss');
      const before = isBlack ? g.blackBefore : g.whiteBefore;
      const after = isBlack ? g.blackAfter : g.whiteAfter;
      return {
        at: g.at,
        opponent: isBlack ? g.white : g.black,
        color: isBlack ? 'black' : 'white',
        result,
        delta: after - before,
      };
    });
  return {
    username: p ? p.username : name,
    elo: base.elo,
    wins: base.wins,
    losses: base.losses,
    draws: base.draws,
    games: base.games,
    winPercent: base.games ? Math.round((1000 * base.wins) / base.games) / 10 : 0,
    rank: mine ? mine.rank : null,
    totalPlayers: all.length,
    recent,
  };
}

// Every rated game of one player since `sinceMs` (oldest first). Used by the anti-cheat
// checks for sudden Elo jumps and win streaks against much stronger players.
function gamesFor(username, sinceMs) {
  const key = String(username || '').toLowerCase();
  const since = Number(sinceMs) || 0;
  return games
    .filter((g) => (g.black.toLowerCase() === key || g.white.toLowerCase() === key) && Date.parse(g.at) >= since)
    .map((g) => ({ ...g }));
}

// An account is deleted: take its rating row away too (the game log stays).
function removePlayer(username) {
  const key = String(username).toLowerCase();
  if (!players.delete(key)) return;
  removedPlayers.add(key);
  changed = true;
  save();
  queueDbSync();
}

// An account changed its name: keep its rating under the new one.
function renamePlayer(oldName, newName) {
  const from = String(oldName).toLowerCase();
  const to = String(newName).toLowerCase();
  if (from === to) return;
  const p = players.get(from);
  if (!p) return;
  players.delete(from);
  p.username = newName;
  p.updated = new Date().toISOString();
  players.set(to, p);
  removedPlayers.add(from);   // the row under the old key goes away
  changed = true;
  save();
  queueDbSync();
}

// ---------- BACKUP HELPERS (used by backup.js and restore.js) ----------

function consumeChanged() { const was = changed; changed = false; return was; }function markChanged() { changed = true; }
function status() { return { players: players.size, games: games.length, database: pool ? (dbOk ? 'connected' : 'ERROR') : 'off' }; }

// Replaces ALL ratings and games with a snapshot (a backup file). Writes file and database.
async function restore(snap) {
  if (!snap || typeof snap !== 'object' || typeof snap.players !== 'object' || !Array.isArray(snap.games || [])) {
    throw new Error('Not a ratings backup.');
  }
  for (const p of Object.values(snap.players)) {
    if (!p || typeof p.username !== 'string' || !Number.isFinite(p.elo)) throw new Error('Backup has a broken player entry.');
  }
  await flush();
  loadFromObject({ players: snap.players, games: snap.games || [] });
  save();
  changed = true;
  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM ranked_games');
      await client.query('DELETE FROM ratings');
      for (const p of players.values()) await client.query(UPSERT_PLAYER, playerRow(p));
      for (const g of games) await client.query(INSERT_GAME, gameRow(g));
      await client.query('COMMIT');
      unsyncedGames.clear();
      dbDirty = false;
    } catch (e) {
      try { await client.query('ROLLBACK'); } catch (e2) { /* ignore */ }
      throw e;
    } finally {
      client.release();
    }
  }
}

// Called by the backup timer: retries database writes that failed earlier.
function retryDatabase() {
  if (pool && dbDirty) queueDbSync();
  return flush();
}

checkFileSeason();

module.exports = {
  START_ELO, MIN_ELO, K_FACTOR, RATING_SEASON, kFactor, repeatFactor, eloDelta, resetAll, gamesBetween,
  expectedScore, eloChange, get, record, profile, removePlayer, renamePlayer,
  gamesFor, setHiddenCheck,
  init, flush, leaderboard, snapshot, restore, retryDatabase, consumeChanged, markChanged, status,
  DATA_DIR,
};
