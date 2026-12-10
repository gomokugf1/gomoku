// server/profiles.js
// Optional player profile pictures (avatars).
//
// An avatar is a small preset id ("p1" ... "p24"). Nothing is required to play:
// a player without one is drawn with the first letter of their name.
// The presets themselves (emoji + gradient) live in public/avatar.js, so a stored
// avatar costs only a few bytes and never adds image downloads to the game.
//
// Storage: data/profiles.json (like friends.json, always a file).

'use strict';

const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'profiles.json');

// With DATABASE_URL the pictures live in PostgreSQL (loaded at start, written in
// the background). Without it the small JSON file is used.
const pool = process.env.DATABASE_URL ? require('./db').getPool() : null;
let dbQueue = Promise.resolve();
function queueWrite(task) {
  dbQueue = dbQueue.then(task).catch((e) => console.error('profiles: database write failed:', e.message));
}

// Keep this list in sync with AVATAR_PRESETS in public/avatar.js.
const AVATAR_IDS = Object.freeze(Array.from({ length: 24 }, (_, i) => 'p' + (i + 1)));
const VALID_AVATARS = new Set(AVATAR_IDS);

function key(name) { return String(name || '').toLowerCase(); }
function isUsernameKey(k) { return /^[a-z0-9_]{3,20}$/.test(k); }

const state = { version: 1, avatars: {} };

function load() {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e; // a broken file must not silently become empty
    return;
  }
  if (!data || typeof data !== 'object') return;
  for (const [k, entry] of Object.entries(data.avatars || {})) {
    if (!isUsernameKey(k)) continue;
    const id = entry && typeof entry === 'object' ? entry.id : entry;
    if (typeof id === 'string' && VALID_AVATARS.has(id)) state.avatars[k] = { id, updated: Number(entry.updated) || Date.now() };
  }
}

function save() {
  if (pool) {
    const snapshot = JSON.parse(JSON.stringify(state.avatars));
    queueWrite(async () => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('DELETE FROM profiles');
        for (const [k, entry] of Object.entries(snapshot)) {
          await client.query(
            'INSERT INTO profiles (username_key, avatar_id, updated_at) VALUES ($1, $2, $3)',
            [k, entry.id, Number(entry.updated) || Date.now()]);
        }
        await client.query('COMMIT');
      } catch (e) {
        try { await client.query('ROLLBACK'); } catch (e2) { /* connection gone */ }
        throw e;
      } finally {
        client.release();
      }
    });
    return;
  }
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, FILE); // write-then-rename, so a crash cannot corrupt it
}

// Called before the server listens: creates the table and loads the pictures.
async function init() {
  if (!pool) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS profiles (
    username_key TEXT PRIMARY KEY,
    avatar_id    TEXT NOT NULL,
    updated_at   BIGINT NOT NULL)`);
  const { rows } = await pool.query('SELECT * FROM profiles');
  state.avatars = {};
  for (const r of rows) state.avatars[r.username_key] = { id: r.avatar_id, updated: Number(r.updated_at) };
}

load();

// The avatar id for a player, or null when they never chose one.
function getAvatar(username) {
  const entry = state.avatars[key(username)];
  return entry ? entry.id : null;
}

// Set (or clear with null) the avatar of a player. Returns { avatar } or { error }.
function setAvatar(username, avatar) {
  const k = key(username);
  if (!isUsernameKey(k)) return { error: 'That is not a valid player name.' };
  if (avatar === null || avatar === '') {
    delete state.avatars[k];
    save();
    return { avatar: null };
  }
  if (typeof avatar !== 'string' || !VALID_AVATARS.has(avatar)) {
    return { error: 'Choose one of the available profile pictures.' };
  }
  state.avatars[k] = { id: avatar, updated: Date.now() };
  save();
  return { avatar };
}

// Everything stored about pictures (for the admin page).
function dump() { return JSON.parse(JSON.stringify(state.avatars)); }

// An account changed its name: keep its picture.
function renameUser(oldName, newName) {
  const from = key(oldName);
  const to = key(newName);
  if (from === to || !state.avatars[from]) return;
  state.avatars[to] = state.avatars[from];
  delete state.avatars[from];
  save();
}

module.exports = { AVATAR_IDS, getAvatar, setAvatar, init, dump, renameUser };
