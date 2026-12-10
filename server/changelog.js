// server/changelog.js
// The "What's new" notes the OWNER publishes. Everybody can read them; the name of
// the owner is never stored or returned - only the title, the text and the date.
//
//   GET  /api/changelog              -> { items: [{ id, title, text, at }], canPublish }
//   POST /api/changelog              { title, text }        (owner only)
//   POST /api/changelog/:id/delete                           (owner only)
//
// The owner is a username in OWNER_USERS (.env). Owners have every admin power too.
// Stored in data/changelog.json, or in PostgreSQL when DATABASE_URL is set.

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const moderation = require('./moderation');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'changelog.json');
const MAX_TITLE = 80;
const MAX_TEXT = 2000;
const MAX_ITEMS = 100;

const pool = process.env.DATABASE_URL ? require('./db').getPool() : null;
let dbQueue = Promise.resolve();
function queueWrite(task) {
  dbQueue = dbQueue.then(task).catch((e) => console.error('changelog: database write failed:', e.message));
}

const state = { version: 1, items: [] }; // newest first: { id, title, text, at }

function load() {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e; // a broken file must not silently become empty
    return;
  }
  if (!data || !Array.isArray(data.items)) return;
  state.items = data.items
    .filter((i) => i && typeof i.title === 'string' && typeof i.text === 'string')
    .map((i) => ({
      id: String(i.id || crypto.randomUUID()),
      title: i.title.slice(0, MAX_TITLE),
      text: i.text.slice(0, MAX_TEXT),
      at: Number(i.at) || Date.now(),
    }))
    .slice(0, MAX_ITEMS);
}

function save() {
  if (pool) return; // the database path writes every change itself
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
}

load();

// Called before the server listens.
async function init() {
  if (!pool) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS changelog (
    id         TEXT PRIMARY KEY,
    title      TEXT NOT NULL,
    text       TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL)`);
  const { rows } = await pool.query('SELECT * FROM changelog ORDER BY created_at DESC LIMIT $1', [MAX_ITEMS]);
  state.items = rows.map((r) => ({ id: r.id, title: r.title, text: r.text, at: Number(r.created_at) }));
}

// ---------- ACTIONS ----------

function clean(value, max) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .trim()
    .slice(0, max);
}

// Returns { item } or { error }.
function publish(rawTitle, rawText) {
  const title = clean(rawTitle, MAX_TITLE);
  const text = clean(rawText, MAX_TEXT);
  if (!title) return { error: 'Write a title first.' };
  if (!text) return { error: 'Write what changed.' };
  const item = { id: crypto.randomUUID(), title, text, at: Date.now() };
  state.items.unshift(item);
  state.items.splice(MAX_ITEMS);
  save();
  if (pool) {
    queueWrite(() => pool.query(
      'INSERT INTO changelog (id, title, text, created_at, updated_at) VALUES ($1, $2, $3, $4, $4)',
      [item.id, title, text, item.at]));
  }
  return { item };
}

function remove(id) {
  const index = state.items.findIndex((i) => i.id === id);
  if (index === -1) return { error: 'That note no longer exists.' };
  state.items.splice(index, 1);
  save();
  if (pool) queueWrite(() => pool.query('DELETE FROM changelog WHERE id = $1', [id]));
  return { ok: true };
}

// ---------- ROUTES ----------

const router = express.Router();

function ownerOnly(req, res, next) {
  const username = req.session && req.session.user && req.session.user.username;
  if (!username || !moderation.isOwner(username)) {
    return res.status(403).json({ error: 'Only the owner can publish changes.' });
  }
  next();
}

router.get('/api/changelog', (req, res) => {
  const username = req.session && req.session.user && req.session.user.username;
  res.json({
    items: state.items.map((i) => ({ id: i.id, title: i.title, text: i.text, at: i.at })),
    canPublish: Boolean(username) && moderation.isOwner(username),
  });
});

router.post('/api/changelog', ownerOnly, (req, res) => {
  const body = req.body || {};
  const result = publish(body.title, body.text);
  if (result.error) return res.status(400).json({ error: result.error });
  res.json({ item: { id: result.item.id, title: result.item.title, text: result.item.text, at: result.item.at } });
});

router.post('/api/changelog/:id/delete', ownerOnly, (req, res) => {
  const result = remove(req.params.id);
  if (result.error) return res.status(400).json({ error: result.error });
  res.json({ ok: true });
});

module.exports = { router, init, publish, remove, MAX_TITLE, MAX_TEXT, dump };

// All notes, for the admin page.
function dump() { return state.items.map((i) => ({ id: i.id, title: i.title, text: i.text, at: i.at })); }
