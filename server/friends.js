// server/friends.js
// Friend list, friend requests and game invitations.
//
// The friend graph is kept in data/friends.json (when DATABASE_URL is used for
// accounts, friendships still live here; the file is small and only usernames
// are stored). Invitations and "who is online" are in memory: a server restart
// clears them, exactly like running matches.
//
// Routes (all need a login):
//   GET  /api/friends                     friends + requests + invitations
//   POST /api/friends/request             { username }  ask somebody to be friends
//   POST /api/friends/accept              { username }  accept an incoming request
//   POST /api/friends/decline             { username }  decline / cancel a request
//   POST /api/friends/remove              { username }  remove a friend
//   POST /api/friends/invite              { username, matchId? }  invite a friend to a room
//   POST /api/friends/invites/:id/join    join the room of an invitation
//   POST /api/friends/invites/:id/dismiss forget an invitation

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const auth = require('./auth');
const profiles = require('./profiles');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'friends.json');

// With DATABASE_URL the friend data lives in PostgreSQL (loaded at start, written
// in the background). Without it the small JSON file is used, like before.
const pool = process.env.DATABASE_URL ? require('./db').getPool() : null;
let dbQueue = Promise.resolve();
function queueWrite(task) {
  dbQueue = dbQueue.then(task).catch((e) => console.error('friends: database write failed:', e.message));
}

const MAX_FRIENDS = 200;
const INVITE_TTL_MS = 10 * 60 * 1000;   // invitations expire after 10 minutes
const ONLINE_MS = 75 * 1000;            // seen in the last 75 seconds = online

// ---------- THE FRIEND FILE ----------

const state = { version: 1, friends: {}, names: {}, requests: [] };

function key(name) { return String(name || '').toLowerCase(); }
function isUsernameKey(k) { return /^[a-z0-9_]{3,20}$/.test(k); }

function load() {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e; // a broken file must not silently become empty
    return;
  }
  if (!data || typeof data !== 'object') return;

  // Only accept clean username -> [username] pairs (defends against hand-edited files).
  for (const [k, list] of Object.entries(data.friends || {})) {
    if (!isUsernameKey(k) || !Array.isArray(list)) continue;
    const clean = [...new Set(list.map(key).filter((x) => isUsernameKey(x) && x !== k))];
    if (clean.length) state.friends[k] = clean;
  }
  for (const [k, name] of Object.entries(data.names || {})) {
    if (isUsernameKey(k) && typeof name === 'string' && name) state.names[k] = name;
  }
  if (Array.isArray(data.requests)) {
    state.requests = data.requests.filter((r) => r && isUsernameKey(key(r.from)) &&
      isUsernameKey(key(r.to)) && key(r.from) !== key(r.to)).map((r) => ({
      from: key(r.from), to: key(r.to), at: Number(r.at) || Date.now(),
    }));
  }
}

function save() {
  if (pool) {
    // The whole (small) friend state is written as a snapshot, one write at a time.
    const snapshot = JSON.parse(JSON.stringify(state));
    queueWrite(() => syncDatabase(snapshot));
    return;
  }
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, FILE); // write-then-rename, so a crash cannot corrupt it
}

async function syncDatabase(snapshot) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM friendships');
    await client.query('DELETE FROM friend_requests');
    await client.query('DELETE FROM friend_names');
    for (const [a, list] of Object.entries(snapshot.friends || {})) {
      for (const b of list) {
        if (a < b) await client.query('INSERT INTO friendships (a, b) VALUES ($1, $2) ON CONFLICT DO NOTHING', [a, b]);
      }
    }
    for (const [k, name] of Object.entries(snapshot.names || {})) {
      await client.query('INSERT INTO friend_names (username_key, username) VALUES ($1, $2)', [k, name]);
    }
    for (const r of snapshot.requests || []) {
      await client.query('INSERT INTO friend_requests (from_key, to_key, at) VALUES ($1, $2, $3)', [r.from, r.to, Number(r.at) || Date.now()]);
    }
    await client.query('COMMIT');
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (e2) { /* connection gone */ }
    throw e;
  } finally {
    client.release();
  }
}

// Called before the server listens: creates the tables and loads what is in them.
async function init() {
  if (!pool) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS friend_names (
    username_key TEXT PRIMARY KEY,
    username     TEXT NOT NULL)`);
  await pool.query(`CREATE TABLE IF NOT EXISTS friendships (
    a TEXT NOT NULL,
    b TEXT NOT NULL,
    PRIMARY KEY (a, b),
    CHECK (a < b))`);
  await pool.query(`CREATE TABLE IF NOT EXISTS friend_requests (
    from_key TEXT NOT NULL,
    to_key   TEXT NOT NULL,
    at       BIGINT NOT NULL,
    PRIMARY KEY (from_key, to_key))`);
  const [names, links, asks] = await Promise.all([
    pool.query('SELECT * FROM friend_names'),
    pool.query('SELECT * FROM friendships'),
    pool.query('SELECT * FROM friend_requests'),
  ]);
  state.friends = {};
  state.names = {};
  state.requests = [];
  for (const r of names.rows) state.names[r.username_key] = r.username;
  for (const r of links.rows) {
    (state.friends[r.a] = state.friends[r.a] || []).push(r.b);
    (state.friends[r.b] = state.friends[r.b] || []).push(r.a);
  }
  for (const r of asks.rows) state.requests.push({ from: r.from_key, to: r.to_key, at: Number(r.at) });
}

load();

function remember(username) {
  const k = key(username);
  if (username) state.names[k] = username;
  return k;
}

function display(k) { return state.names[k] || k; }
function friendsOf(k) { return state.friends[k] || []; }
function isFriend(a, b) { return friendsOf(key(a)).includes(key(b)); }

function addFriendship(a, b) {
  if (a === b) return;
  const listA = new Set(friendsOf(a));
  const listB = new Set(friendsOf(b));
  listA.add(b);
  listB.add(a);
  state.friends[a] = [...listA];
  state.friends[b] = [...listB];
}

function removeFriendship(a, b) {
  for (const [x, y] of [[a, b], [b, a]]) {
    const list = friendsOf(x).filter((name) => name !== y);
    if (list.length) state.friends[x] = list;
    else delete state.friends[x];
  }
}

function removeRequest(from, to) {
  state.requests = state.requests.filter((r) => !(r.from === from && r.to === to));
}

// An account is gone: drop it from every friend list and pending request.
function removeUser(username) {
  const k = key(username);
  for (const other of friendsOf(k)) removeFriendship(other, k);
  delete state.friends[k];
  delete state.names[k];
  state.requests = state.requests.filter((r) => r.from !== k && r.to !== k);
  save();
}

// Remove a request in either direction (decline incoming or cancel outgoing).
function removeRequestsBetween(a, b) {
  state.requests = state.requests.filter(
    (r) => !((r.from === a && r.to === b) || (r.from === b && r.to === a)));
}

// ---------- WHO IS ONLINE (in memory) ----------

const lastSeen = new Map();

function touch(username) {
  if (!username) return;
  lastSeen.set(key(username), Date.now());
}

function isOnline(username) {
  return Date.now() - (lastSeen.get(key(username)) || 0) < ONLINE_MS;
}

setInterval(() => {
  const now = Date.now();
  for (const [k, at] of lastSeen) if (now - at > 10 * 60 * 1000) lastSeen.delete(k);
  pruneInvites();
}, 60 * 1000).unref();

// ---------- INVITATIONS (in memory) ----------

const invites = new Map(); // id -> { id, from, to, matchId, code, at }

function pruneInvites() {
  const now = Date.now();
  for (const [id, inv] of invites) if (now - inv.at > INVITE_TTL_MS) invites.delete(id);
}

// The match helpers are loaded on first use. This keeps server/friends.js and
// server/matches.js independent while matches.js keeps its simple router export.
let matchesLib = null;
function matchHelpers() {
  if (!matchesLib) matchesLib = require('./matches');
  return matchesLib;
}

// ---------- ROUTES ----------

const router = express.Router();
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

router.use('/api/friends', auth.requireAuth);
router.use('/api/friends', (req, res, next) => {
  touch(req.session.user.username);
  next();
});

// Find the real account behind a typed name.
async function targetUser(value, me) {
  if (typeof value !== 'string' || !value.trim()) {
    return { error: 'Please enter a username.' };
  }
  const name = value.trim();
  const found = await auth.lookupUser(name);
  if (!found) return { error: 'There is no player called "' + name + '".' };
  if (key(found.username) === key(me)) return { error: 'You cannot add yourself.' };
  return { username: found.username, k: key(found.username) };
}

// Everything the menu and the friend card need. Also used by GET /api/menu,
// so the browser can ask for friends + rooms + live games + chat in ONE request.
function payload(me) {
  const k = remember(me);
  const lib = matchHelpers();
  const now = Date.now();

  const friends = friendsOf(k).map((friendKey) => {
    remember(display(friendKey));
    const name = display(friendKey);
    const entry = { username: name, avatar: profiles.getAvatar(name), online: isOnline(friendKey) };
    const room = lib.getOpenRoom(name);
    if (room) entry.room = { matchId: room.matchId, code: room.code };
    return entry;
  }).sort((a, b) => a.username.localeCompare(b.username));

  const incoming = state.requests
    .filter((r) => r.to === k)
    .map((r) => ({ username: display(r.from), avatar: profiles.getAvatar(display(r.from)), at: r.at }));

  const outgoing = state.requests
    .filter((r) => r.from === k)
    .map((r) => ({ username: display(r.to), avatar: profiles.getAvatar(display(r.to)), at: r.at }));

  const myInvites = [...invites.values()]
    .filter((inv) => inv.to === k && now - inv.at <= INVITE_TTL_MS)
    .map((inv) => ({
      id: inv.id,
      from: display(inv.from),
      avatar: profiles.getAvatar(display(inv.from)),
      matchId: inv.matchId,
      code: inv.code,
      at: inv.at,
      expiresInMs: INVITE_TTL_MS - (now - inv.at),
    }));

  return { friends, incoming, outgoing, invites: myInvites };
}

router.get('/api/friends', wrap(async (req, res) => {
  res.json(payload(req.session.user.username));
}));

router.post('/api/friends/request', wrap(async (req, res) => {
  const me = req.session.user.username;
  const target = await targetUser(req.body && req.body.username, me);
  if (target.error) return res.status(400).json({ error: target.error });

  const k = remember(me);
  const other = remember(target.username);

  if (isFriend(k, other)) {
    return res.status(409).json({ error: 'You are already friends with ' + target.username + '.' });
  }
  if (friendsOf(k).length >= MAX_FRIENDS) {
    return res.status(400).json({ error: 'Your friend list is full (max ' + MAX_FRIENDS + ').' });
  }

  // They already asked you? Then you just became friends.
  if (state.requests.some((r) => r.from === other && r.to === k)) {
    removeRequestsBetween(k, other);
    addFriendship(k, other);
    save();
    return res.json({ accepted: true, user: { username: target.username } });
  }

  if (state.requests.some((r) => r.from === k && r.to === other)) {
    return res.status(409).json({ error: 'You already sent a friend request to ' + target.username + '.' });
  }

  state.requests.push({ from: k, to: other, at: Date.now() });
  save();
  res.json({ ok: true, user: { username: target.username } });
}));

router.post('/api/friends/accept', wrap(async (req, res) => {
  const me = req.session.user.username;
  const target = await targetUser(req.body && req.body.username, me);
  if (target.error) return res.status(400).json({ error: target.error });

  const k = remember(me);
  const other = remember(target.username);
  if (!state.requests.some((r) => r.from === other && r.to === k)) {
    return res.status(404).json({ error: 'There is no friend request from ' + target.username + '.' });
  }
  if (friendsOf(k).length >= MAX_FRIENDS) {
    return res.status(400).json({ error: 'Your friend list is full (max ' + MAX_FRIENDS + ').' });
  }

  removeRequestsBetween(k, other);
  addFriendship(k, other);
  save();
  res.json({ ok: true, user: { username: target.username } });
}));

router.post('/api/friends/decline', wrap(async (req, res) => {
  const me = req.session.user.username;
  const target = await targetUser(req.body && req.body.username, me);
  if (target.error) return res.status(400).json({ error: target.error });

  const k = remember(me);
  const other = remember(target.username);
  removeRequestsBetween(k, other);
  save();
  res.json({ ok: true });
}));

router.post('/api/friends/remove', wrap(async (req, res) => {
  const me = req.session.user.username;
  const target = await targetUser(req.body && req.body.username, me);
  if (target.error) return res.status(400).json({ error: target.error });

  const k = remember(me);
  const other = remember(target.username);
  if (!isFriend(k, other)) {
    return res.status(404).json({ error: target.username + ' is not in your friend list.' });
  }
  removeFriendship(k, other);
  removeRequestsBetween(k, other);
  save();
  res.json({ ok: true });
}));

// Invite a friend. Without matchId a room is created (or your open room reused).
router.post('/api/friends/invite', wrap(async (req, res) => {
  const me = req.session.user.username;
  const target = await targetUser(req.body && req.body.username, me);
  if (target.error) return res.status(400).json({ error: target.error });

  const k = remember(me);
  const other = remember(target.username);
  if (!isFriend(k, other)) {
    return res.status(403).json({ error: 'You can only invite friends.' });
  }

  const lib = matchHelpers();
  let room;
  const wantedRoom = req.body && typeof req.body.matchId === 'string' ? req.body.matchId : null;
  if (wantedRoom) {
    room = lib.getInvitableRoom(wantedRoom, me);
    if (!room) return res.status(400).json({ error: 'That room is no longer open for invitations.' });
  } else {
    room = lib.getOpenRoom(me) || lib.createRoom(me);
  }

  // One live invitation per friend, so pressing Invite twice does not spam them.
  for (const [id, inv] of invites) if (inv.from === k && inv.to === other) invites.delete(id);
  pruneInvites();

  const invite = {
    id: crypto.randomBytes(6).toString('hex'),
    from: k,
    to: other,
    matchId: room.matchId,
    code: room.code,
    at: Date.now(),
  };
  invites.set(invite.id, invite);

  res.json({
    ok: true,
    matchId: room.matchId,
    code: room.code,
    invited: target.username,
    inviteId: invite.id,
  });
}));

router.post('/api/friends/invites/:id/join', wrap(async (req, res) => {
  const me = req.session.user.username;
  const k = remember(me);
  const inv = invites.get(req.params.id);
  if (!inv || inv.to !== k) {
    return res.status(404).json({ error: 'That invitation is no longer available.' });
  }
  if (Date.now() - inv.at > INVITE_TTL_MS) {
    invites.delete(inv.id);
    return res.status(410).json({ error: 'That invitation has expired.' });
  }

  const joined = matchHelpers().joinRoomByCode(inv.code, me);
  if (joined.error) return res.status(joined.status || 400).json({ error: joined.error });

  // The invitation did its job. Also clear any other invitations to this room.
  for (const [id, other] of invites) {
    if (other.to === k && other.matchId === inv.matchId) invites.delete(id);
  }
  touch(me);
  res.json({ matchId: joined.matchId });
}));

router.post('/api/friends/invites/:id/dismiss', wrap(async (req, res) => {
  const me = req.session.user.username;
  const inv = invites.get(req.params.id);
  if (inv && inv.to === key(me)) invites.delete(req.params.id);
  res.json({ ok: true });
}));

// Everything stored about friends (for the admin page).
function dump() {
  return {
    names: { ...state.names },
    friends: JSON.parse(JSON.stringify(state.friends)),
    requests: state.requests.map((r) => ({ ...r })),
  };
}

// An account changed its name: move it in the graph, the display names and the requests.
function renameUser(oldName, newName) {
  const from = key(oldName);
  const to = key(newName);
  if (from === to || !state.names[from]) return;
  state.names[to] = newName;
  delete state.names[from];
  if (state.friends[from]) {
    state.friends[to] = state.friends[from];
    delete state.friends[from];
  }
  for (const list of Object.values(state.friends)) {
    const i = list.indexOf(from);
    if (i !== -1) list[i] = to;
  }
  for (const r of state.requests) {
    if (r.from === from) r.from = to;
    if (r.to === from) r.to = to;
  }
  save();
}

module.exports = { router, touch, isOnline, payload, removeUser, renameUser, init, dump };
