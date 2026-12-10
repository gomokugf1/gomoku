// server/moderation.js
// Bans (and the old mutes) for the people running this server, plus the admin routes.
//
//   * ADMINS are the usernames in ADMIN_USERS in .env, e.g. ADMIN_USERS=lauge,sophey
//     (not case sensitive). Nobody else can see or use the admin routes.
//   * The terminal on the server can use the same routes with the header
//     x-admin-token: <ADMIN_TOKEN> (see server/admin-cli.js: npm run ban -- name).
//   * A BAN stops the whole account: logging in is refused, an open session is dropped on
//     its next request (server.js), and the player is taken out of the ranked queue and
//     every game they are in (the opponent wins). The ban hook is set by server.js.
//   * Banned players are hidden from the leaderboard (ratings.setHiddenCheck in server.js).
//   * Mutes are legacy data: the server does not enforce them.
//   * Everything is kept in data/moderation.json, or in PostgreSQL with DATABASE_URL.
//
// Routes (admins only, except /me):
//   GET  /api/moderation/me       -> { admin }   (any logged-in player: is this an admin?)
//   GET  /api/moderation/users    -> { users: [{ username, online, admin, banned, ban, elo, ... }] }
//   POST /api/moderation/ban      { username, reason? }
//   POST /api/moderation/unban    { username }
//   POST /api/moderation/mute     { username, minutes?, reason? }   (legacy)
//   POST /api/moderation/unmute   { username }                      (legacy)

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const auth = require('./auth');
const friends = require('./friends');
const ratings = require('./ratings');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'moderation.json');

// With DATABASE_URL the mutes and bans live in PostgreSQL (loaded at start, written
// in the background). Without it the small JSON file is used.
const pool = process.env.DATABASE_URL ? require('./db').getPool() : null;
let dbQueue = Promise.resolve();
function queueWrite(task) {
  dbQueue = dbQueue.then(task).catch((e) => console.error('moderation: database write failed:', e.message));
}
const MAX_MUTE_MINUTES = 7 * 24 * 60;

const state = { version: 1, muted: {}, banned: {} }; // lowercase name -> { by, at, until?, reason? }

function key(name) { return String(name || '').toLowerCase(); }

function load() {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e; // a broken file must not silently become empty
    return;
  }
  if (!data || typeof data !== 'object') return;
  for (const part of ['muted', 'banned']) {
    for (const [k, entry] of Object.entries(data[part] || {})) {
      if (!entry || typeof entry !== 'object') continue;
      state[part][k] = {
        by: typeof entry.by === 'string' ? entry.by : '',
        at: Number(entry.at) || Date.now(),
        until: part === 'muted' ? (Number(entry.until) || null) : undefined,
        reason: typeof entry.reason === 'string' ? entry.reason.slice(0, 200) : '',
      };
    }
  }
}

function save() {
  if (pool) {
    const snapshot = JSON.parse(JSON.stringify({ muted: state.muted, banned: state.banned }));
    queueWrite(async () => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('DELETE FROM moderation');
        const names = new Set([...Object.keys(snapshot.muted), ...Object.keys(snapshot.banned)]);
        for (const k of names) {
          const m = snapshot.muted[k] || {};
          const b = snapshot.banned[k] || {};
          await client.query(
            `INSERT INTO moderation (username_key, muted_until, muted_by, muted_at, mute_reason,
               banned, banned_by, banned_at, ban_reason, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [k, m.until || null, m.by || null, m.at || null, m.reason || null,
              Boolean(snapshot.banned[k]), b.by || null, b.at || null, b.reason || null, Date.now()]);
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

// Called before the server listens: creates the table and loads mutes and bans.
async function init() {
  if (!pool) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS moderation (
    username_key TEXT PRIMARY KEY,
    muted_until  BIGINT,
    muted_by     TEXT,
    muted_at     BIGINT,
    mute_reason  TEXT,
    banned       BOOLEAN NOT NULL DEFAULT FALSE,
    banned_by    TEXT,
    banned_at    BIGINT,
    ban_reason   TEXT,
    updated_at   BIGINT NOT NULL)`);
  const { rows } = await pool.query('SELECT * FROM moderation');
  state.muted = {};
  state.banned = {};
  for (const r of rows) {
    if (r.muted_until) {
      state.muted[r.username_key] = { by: r.muted_by || '', at: Number(r.muted_at) || 0, until: Number(r.muted_until), reason: r.mute_reason || '' };
    }
    if (r.banned) {
      state.banned[r.username_key] = { by: r.banned_by || '', at: Number(r.banned_at) || 0, reason: r.ban_reason || '' };
    }
  }
}

load();

// Admins come from ADMIN_USERS in .env (read every time, so a typo is fixed by a restart).
function adminKeys() {
  return String(process.env.ADMIN_USERS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}
function isOwner() { return false; }   // news publishing stays switched off (see changelog.js)
function isAdmin(name) { return Boolean(name) && adminKeys().includes(key(name)); }
function isBanned(name) { return Boolean(state.banned[key(name)]); }
function banInfo(name) { return state.banned[key(name)] || null; }

// server.js sets this: what happens to a player at the moment they are banned
// (taken out of games and the ranked queue).
let onBan = () => {};
function setBanHook(fn) { onBan = typeof fn === 'function' ? fn : () => {}; }

// The text a banned player sees.
function banMessage(name) {
  const b = banInfo(name);
  if (!b) return null;
  return 'This account is banned' + (b.reason ? ': ' + b.reason : '.');
}

function muteInfo(name) {
  const entry = state.muted[key(name)];
  if (!entry) return null;
  if (entry.until && entry.until <= Date.now()) {   // an old mute ends by itself
    delete state.muted[key(name)];
    save();
    return null;
  }
  return entry;
}

function isMuted(name) { return Boolean(muteInfo(name)); }

function mute(name, by, minutes, reason) {
  const k = key(name);
  const mins = Math.max(1, Math.min(MAX_MUTE_MINUTES, Number(minutes) || 60));
  state.muted[k] = {
    by, at: Date.now(), until: Date.now() + mins * 60000,
    reason: String(reason || '').slice(0, 200),
  };
  save();
  return state.muted[k];
}

function unmute(name) {
  const k = key(name);
  const had = Boolean(state.muted[k]);
  delete state.muted[k];
  if (had) save();
  return had;
}

function ban(name, by, reason) {
  const k = key(name);
  state.banned[k] = { by, at: Date.now(), reason: String(reason || '').trim().slice(0, 200) };
  delete state.muted[k];
  save();
  try { onBan(name); } catch (e) { console.error('moderation: could not remove the banned player from their games:', e.message); }
  return state.banned[k];
}

function unban(name) {
  const k = key(name);
  const had = Boolean(state.banned[k]);
  delete state.banned[k];
  if (had) save();
  return had;
}

// What the admin list shows next to a name.
function summary(name) {
  const muted = muteInfo(name);
  const b = banInfo(name);
  return {
    banned: Boolean(b),
    ban: b ? { by: b.by, at: b.at, reason: b.reason } : null,
    muted: Boolean(muted),
    mutedUntil: muted && muted.until ? muted.until : null,
  };
}

// ---------- ROUTES ----------

const router = express.Router();
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

// The terminal on the server sends ADMIN_TOKEN instead of logging in.
function tokenOk(req) {
  const token = process.env.ADMIN_TOKEN;
  const sent = req.get('x-admin-token');
  if (!token || !sent) return false;
  const a = Buffer.from(String(sent));
  const b = Buffer.from(String(token));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Lets an admin (or the terminal) through and sets req.adminName; everybody else gets 403/401.
// Exported, so the anti-cheat routes use exactly the same check.
function adminOnly(req, res, next) {
  if (tokenOk(req)) { req.adminName = 'server terminal'; return next(); }
  const me = req.session && req.session.user && req.session.user.username;
  if (!me) return res.status(401).json({ error: 'Please log in first.' });
  if (!isAdmin(me)) return res.status(403).json({ error: 'Admins only.' });
  req.adminName = me;
  next();
}

router.get('/api/moderation/me', auth.requireAuth, (req, res) => {
  res.json({ admin: isAdmin(req.session.user.username) });
});

// The real spelling of an existing account, or null.
async function targetName(value) {
  const user = await auth.lookupUser(typeof value === 'string' ? value : '');
  return user ? user.username : null;
}

router.get('/api/moderation/users', adminOnly, wrap(async (req, res) => {
  const users = await auth.listUsers();
  res.json({
    users: users.map((u) => {
      const rating = ratings.get(u.username);
      return {
        username: u.username,
        online: friends.isOnline(u.username),
        admin: isAdmin(u.username),
        elo: rating.elo,
        wins: rating.wins,
        losses: rating.losses,
        draws: rating.draws,
        ...summary(u.username),
      };
    }).sort((a, b) => (b.banned - a.banned) || (b.muted - a.muted) || (b.elo - a.elo) || a.username.localeCompare(b.username)),
  });
}));

router.post('/api/moderation/mute', adminOnly, wrap(async (req, res) => {
  const me = req.adminName;
  const target = await targetName(req.body && req.body.username);
  if (!target) return res.status(404).json({ error: 'There is no such player.' });
  if (isAdmin(target)) return res.status(400).json({ error: 'Admins cannot be muted.' });
  mute(target, me, req.body && req.body.minutes, req.body && req.body.reason);
  res.json({ user: { username: target, ...summary(target) } });
}));

router.post('/api/moderation/unmute', adminOnly, wrap(async (req, res) => {
  const target = await targetName(req.body && req.body.username);
  if (!target) return res.status(404).json({ error: 'There is no such player.' });
  unmute(target);
  res.json({ user: { username: target, ...summary(target) } });
}));

router.post('/api/moderation/ban', adminOnly, wrap(async (req, res) => {
  const me = req.adminName;
  const target = await targetName(req.body && req.body.username);
  if (!target) return res.status(404).json({ error: 'There is no such player.' });
  if (sameName(target, me)) return res.status(400).json({ error: 'You cannot ban yourself.' });
  if (isAdmin(target)) return res.status(400).json({ error: 'Admins cannot be banned. Take them out of ADMIN_USERS in .env first.' });
  ban(target, me, req.body && req.body.reason);
  res.json({ user: { username: target, ...summary(target) } });
}));

router.post('/api/moderation/unban', adminOnly, wrap(async (req, res) => {
  const target = await targetName(req.body && req.body.username);
  if (!target) return res.status(404).json({ error: 'There is no such player.' });
  unban(target);
  res.json({ user: { username: target, ...summary(target) } });
}));

function sameName(a, b) { return key(a) === key(b); }

// Everything stored about mutes and bans (for the admin page).
function dump() {
  return {
    muted: JSON.parse(JSON.stringify(state.muted)),
    banned: JSON.parse(JSON.stringify(state.banned)),
  };
}

// An account changed its name: its mute/ban moves with it.
function renameUser(oldName, newName) {
  const from = key(oldName);
  const to = key(newName);
  if (from === to) return;
  let touched = false;
  for (const part of ['muted', 'banned']) {
    if (!state[part][from]) continue;
    state[part][to] = state[part][from];
    delete state[part][from];
    touched = true;
  }
  if (touched) save();
}

module.exports = {
  router, adminOnly, isAdmin, isOwner, isBanned, banInfo, banMessage, setBanHook,
  isMuted, muteInfo, mute, unmute, ban, unban, summary, init, dump, renameUser,
};
