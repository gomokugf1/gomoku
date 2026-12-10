// server/chat.js
// Small in-memory chats:
//   * one public menu chat (the matchmaking page)
//   * one chat per match (players, and watchers of a public match)
//
// Messages are kept in memory (a restart clears them), like matches. Polling with
// ?after=<id> only returns what is new, so an idle chat costs almost nothing.
//
// Routes (all need a login):
//   GET  /api/chat/menu?after=<id>          { messages, lastId }
//   POST /api/chat/menu                     { text } -> { message }
//   GET  /api/match/:id/chat?after=<id>     { messages, lastId }
//   POST /api/match/:id/chat                { text } -> { message }

'use strict';

const express = require('express');
const auth = require('./auth');
const matches = require('./matches');
const profiles = require('./profiles');
const ratings = require('./ratings');

const MENU_ROOM = 'menu';
const MAX_TEXT = 300;
const KEEP_PER_ROOM = 120;
const FIRST_LOAD = 60;                 // when opening a chat, show this many recent messages
const MENU_TTL_MS = 6 * 60 * 60 * 1000; // menu messages disappear after 6 hours
const ROOM_TTL_MS = 3 * 60 * 60 * 1000; // a match chat with no traffic for 3 hours is dropped
const RATE_MS = 650;                    // one message per player per room per 0.65 s
const FLOOD_WINDOW_MS = 10 * 1000;
const FLOOD_MAX = 8;                    // max 8 messages in 10 seconds

const rooms = new Map();                // roomId -> { messages: [], touchedAt }
const lastSent = new Map();             // roomId|user -> { at, times: [] }
let nextId = 1;

function room(id) {
  let r = rooms.get(id);
  if (!r) {
    r = { messages: [], touchedAt: Date.now() };
    rooms.set(id, r);
  }
  return r;
}

function cleanText(text) {
  if (typeof text !== 'string') return '';
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/\s+/g, ' ').trim();
}

// Returns { message } or { error, status }.
function add(roomId, username, rawText) {
  const text = cleanText(rawText);
  if (!text) return { error: 'Type a message first.', status: 400 };
  if (text.length > MAX_TEXT) return { error: 'Messages can be at most ' + MAX_TEXT + ' characters.', status: 400 };

  const key = roomId + '|' + String(username).toLowerCase();
  const now = Date.now();
  const last = lastSent.get(key);
  if (last && now - last.at < RATE_MS) {
    return { error: 'You are sending messages too fast. Wait a moment.', status: 429 };
  }
  const times = (last ? last.times : []).filter((t) => now - t < FLOOD_WINDOW_MS);
  if (times.length >= FLOOD_MAX) {
    return { error: 'Slow down a little — too many messages at once.', status: 429 };
  }
  times.push(now);
  lastSent.set(key, { at: now, times });

  const r = room(roomId);
  r.touchedAt = now;
  const message = {
    id: nextId++,
    username,
    avatar: profiles.getAvatar(username),
    elo: ratings.get(username).elo,   // shown next to the name (everybody has a rating, 1000 to start)
    text,
    at: now,
  };
  r.messages.push(message);
  if (r.messages.length > KEEP_PER_ROOM) r.messages.splice(0, r.messages.length - KEEP_PER_ROOM);
  return { message };
}

// New messages after `after` (0 = the latest FIRST_LOAD messages, for opening a chat).
function list(roomId, after) {
  const r = rooms.get(roomId);
  if (!r || !r.messages.length) return { messages: [], lastId: Number(after) || 0 };
  const lastId = r.messages[r.messages.length - 1].id;
  const afterId = Number(after) > 0 ? Math.floor(Number(after)) : 0;
  let messages;
  if (!afterId) messages = r.messages.slice(-FIRST_LOAD);           // opening the chat
  else if (afterId < lastId) messages = r.messages.filter((m) => m.id > afterId);
  else if (afterId > lastId) messages = r.messages.slice(-FIRST_LOAD); // server restarted: ids start again
  else messages = [];                                               // already up to date
  // Chats show an Elo next to every name: use the CURRENT rating, not the one from when the
  // message was sent (a player may have won or lost a ranked game since then).
  messages = messages.map((m) => ({ ...m, elo: ratings.get(m.username).elo }));
  return { messages, lastId };
}

function prune() {
  const now = Date.now();
  for (const [id, r] of rooms) {
    if (id === MENU_ROOM) {
      r.messages = r.messages.filter((m) => now - m.at < MENU_TTL_MS);
      continue;
    }
    if (now - r.touchedAt > ROOM_TTL_MS) rooms.delete(id);
  }
  for (const [key, entry] of lastSent) {
    entry.times = entry.times.filter((t) => now - t < FLOOD_WINDOW_MS);
    if (!entry.times.length && now - entry.at > FLOOD_WINDOW_MS) lastSent.delete(key);
  }
}
setInterval(prune, 5 * 60 * 1000).unref();

// ---------- ROUTES ----------

const router = express.Router();

function afterFrom(req) {
  const n = Number(req.query && req.query.after);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

router.get('/api/chat/menu', auth.requireAuth, (req, res) => {
  res.json(list(MENU_ROOM, afterFrom(req)));
});

router.post('/api/chat/menu', auth.requireAuth, (req, res) => {
  const result = add(MENU_ROOM, req.session.user.username, req.body && req.body.text);
  if (result.error) return res.status(result.status).json({ error: result.error });
  res.json({ message: result.message });
});

router.get('/api/match/:id/chat', auth.requireAuth, (req, res) => {
  const access = matches.chatAccess(req.params.id, req.session.user.username);
  if (!access.ok) return res.status(access.status).json({ error: access.error });
  res.json(list('match:' + req.params.id, afterFrom(req)));
});

router.post('/api/match/:id/chat', auth.requireAuth, (req, res) => {
  const access = matches.chatAccess(req.params.id, req.session.user.username);
  if (!access.ok) return res.status(access.status).json({ error: access.error });
  const result = add('match:' + req.params.id, req.session.user.username, req.body && req.body.text);
  if (result.error) return res.status(result.status).json({ error: result.error });
  res.json({ message: result.message });
});

// Forget every chat room (used by the restart in maintenance mode).
function reset() {
  rooms.clear();
  lastSent.clear();
}

module.exports = { router, add, list, MENU_ROOM, MAX_TEXT, reset };
