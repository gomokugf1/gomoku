// server/feedback.js
// Ideas, bugs and "please add/remove this" notes from players.
//
//   POST /api/feedback            { kind, text }   (logged in)
//   GET  /api/feedback            -> { items, admin }
//   POST /api/feedback/:id/status { status }        (admins: open | done | hidden)
//
// Everybody sees the list, but WITHOUT names. Only admins get the username of who
// wrote an entry (and can mark it done or hide it). Stored in data/feedback.json,
// or in PostgreSQL when DATABASE_URL is set.

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const auth = require('./auth');
const moderation = require('./moderation');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'feedback.json');
const KINDS = ['bug', 'add', 'remove', 'other'];
const STATUSES = ['open', 'done', 'hidden'];
const MAX_TEXT = 500;
const MAX_ITEMS = 500;
const RATE_MS = 10 * 1000;          // one entry per player per 10 s

const pool = process.env.DATABASE_URL ? require('./db').getPool() : null;
let dbQueue = Promise.resolve();
function queueWrite(task) {
  dbQueue = dbQueue.then(task).catch((e) => console.error('feedback: database write failed:', e.message));
}

const state = { version: 1, items: [] }; // newest first: { id, username, kind, text, status, at }
const lastSent = new Map();              // username -> time (rate limit)

function load() {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e; // a broken file must not silently become empty
    return;
  }
  if (!data || !Array.isArray(data.items)) return;
  state.items = data.items.filter((i) => i && typeof i.text === 'string' && KINDS.includes(i.kind))
    .map((i) => ({
      id: String(i.id || crypto.randomUUID()),
      username: String(i.username || '?'),
      kind: i.kind,
      text: i.text.slice(0, MAX_TEXT),
      status: STATUSES.includes(i.status) ? i.status : 'open',
      at: Number(i.at) || Date.now(),
    })).slice(0, MAX_ITEMS);
}

function save() {
  if (pool) return; // the database path writes each change itself
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
}

load();

// Called before the server listens.
async function init() {
  if (!pool) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS feedback (
    id           TEXT PRIMARY KEY,
    username_key TEXT NOT NULL,
    username     TEXT NOT NULL,
    kind         TEXT NOT NULL,
    text         TEXT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'open',
    created_at   BIGINT NOT NULL,
    updated_at   BIGINT NOT NULL)`);
  const { rows } = await pool.query('SELECT * FROM feedback ORDER BY created_at DESC LIMIT $1', [MAX_ITEMS]);
  state.items = rows.map((r) => ({
    id: r.id, username: r.username, kind: r.kind, text: r.text,
    status: r.status, at: Number(r.created_at),
  }));
}

// ---------- ACTIONS ----------

function cleanText(text) {
  return String(text === undefined || text === null ? '' : text)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, MAX_TEXT);
}

// Returns { item } or { error }.
function add(username, kind, rawText) {
  const text = cleanText(rawText);
  if (!KINDS.includes(kind)) return { error: 'Choose what kind of feedback it is.' };
  if (!text) return { error: 'Write something first.' };
  const key = String(username).toLowerCase();
  const now = Date.now();
  if (now - (lastSent.get(key) || 0) < RATE_MS) return { error: 'Wait a moment before sending more feedback.' };
  lastSent.set(key, now);

  const item = { id: crypto.randomUUID(), username, kind, text, status: 'open', at: now };
  state.items.unshift(item);
  const dropped = state.items.splice(MAX_ITEMS);
  save();
  if (pool) {
    queueWrite(() => pool.query(
      'INSERT INTO feedback (id, username_key, username, kind, text, status, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [item.id, key, username, kind, text, 'open', now, now]));
    for (const old of dropped) {
      queueWrite(() => pool.query('DELETE FROM feedback WHERE id = $1', [old.id]));
    }
  }
  return { item };
}

// Returns { item } or { error }.
function setStatus(id, status) {
  if (!STATUSES.includes(status)) return { error: 'Unknown status.' };
  const item = state.items.find((i) => i.id === id);
  if (!item) return { error: 'That feedback no longer exists.' };
  item.status = status;
  save();
  if (pool) {
    queueWrite(() => pool.query('UPDATE feedback SET status = $2, updated_at = $3 WHERE id = $1', [id, status, Date.now()]));
  }
  return { item };
}

function publicItem(item) {
  return { id: item.id, kind: item.kind, text: item.text, status: item.status, at: item.at };
}

function adminItem(item) {
  return { ...publicItem(item), username: item.username };
}

// Hidden entries disappear for everybody except admins.
function list(forAdmin) {
  return state.items
    .filter((i) => forAdmin || i.status !== 'hidden')
    .map((i) => (forAdmin ? adminItem(i) : publicItem(i)));
}

// ---------- ROUTES ----------

const router = express.Router();
router.use('/api/feedback', auth.requireAuth);

router.get('/api/feedback', (req, res) => {
  const admin = moderation.isAdmin(req.session.user.username);
  res.json({ items: list(admin), admin });
});

router.post('/api/feedback', (req, res) => {
  const body = req.body || {};
  const result = add(req.session.user.username, body.kind, body.text);
  if (result.error) return res.status(400).json({ error: result.error });
  res.json({ item: publicItem(result.item) });
});

router.post('/api/feedback/:id/status', (req, res) => {
  if (!moderation.isAdmin(req.session.user.username)) return res.status(403).json({ error: 'Admins only.' });
  const result = setStatus(req.params.id, (req.body || {}).status);
  if (result.error) return res.status(400).json({ error: result.error });
  res.json({ item: adminItem(result.item) });
});

module.exports = { router, init, add, setStatus, list, KINDS, STATUSES, dump };

// Everything with names, for the admin page.
function dump() { return state.items.map(adminItem); }
