// server/matches.js
// Matchmaking, rooms and running matches. The match state lives in memory
// (a server restart ends all running matches). The rules are in rules.js.

'use strict';

const crypto = require('crypto');
const express = require('express');
const rules = require('./rules');
const { requireAuth } = require('./auth');

const matches = new Map(); // matchId -> match
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I, easier to read out loud
const MAX_AGE_MS = 2 * 60 * 60 * 1000;                  // matches nobody touched for 2 hours are removed
const TIME_CHOICES = [2, 5, 10, 15, 30];                // minutes per player (same as the local game)
const STARTER_CHOICES = ['host', 'guest', 'random'];    // who starts (and so plays Black)
const DEFAULT_SETTINGS = { minutes: 10, starter: 'host' };

// ---------- HELPERS ----------

function newCode() {
  let code;
  do {
    code = '';
    for (let i = 0; i < 5; i++) code += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
  } while (findByCode(code));
  return code;
}

function findByCode(code) {
  for (const m of matches.values()) if (m.code === code) return m;
  return null;
}

// Room settings from the browser, checked here (anything odd falls back to the default).
function cleanSettings(body) {
  const b = body || {};
  const minutes = TIME_CHOICES.includes(Number(b.minutes)) ? Number(b.minutes) : DEFAULT_SETTINGS.minutes;
  const starter = STARTER_CHOICES.includes(b.starter) ? b.starter : DEFAULT_SETTINGS.starter;
  return { minutes, starter };
}

// Two kinds of match:
//   quick match (room = false): the creator is Black, the game starts as soon as somebody joins.
//   room        (room = true):  the lobby is the front page (start.html?mode=room). Host and guest
//                               wait there, the host picks the settings and presses Start. Only then
//                               are the colours handed out (who starts = Black).
function createMatch(username, settings, isRoom) {
  settings = settings || { ...DEFAULT_SETTINGS };
  const totalMs = settings.minutes * 60 * 1000;
  const m = {
    id: crypto.randomBytes(6).toString('hex'),
    code: newCode(),
    room: Boolean(isRoom),
    status: 'waiting',                         // waiting (lobby) | playing | finished
    host: username,                            // the player who made the room (may change the settings)
    guest: null,                               // the player who joined
    settings,                                  // { minutes, starter } (rooms: changed live by the host)
    startedWithRandom: false,                  // the colours came from a random pick
    players: isRoom ? { black: null, white: null } : { black: username, white: null },
    totalMs,
    clock: { black: totalMs, white: totalMs }, // milliseconds left (chess clock)
    turnStartedAt: null,                       // when the running clock was last charged
    left: new Set(),                           // usernames that left this match
    board: rules.createBoard(),
    turn: 'black',
    moves: 0,
    winner: null,                              // 'black' | 'white' | null
    endReason: null,                           // 'five' | 'draw' | 'left' | 'time'
    winningLine: null,
    lastMove: null,
    restart: new Set(),                        // usernames that pressed Restart
    updated: Date.now(),
  };
  matches.set(m.id, m);
  return m;
}

// Is this user in this match (host or guest, and has not left)?
function isMember(m, username) {
  if (m.left.has(username)) return false;
  return username === m.host || username === m.guest ||
    m.players.black === username || m.players.white === username;
}

// Which colour is this user in this match? (null = not in it, already left, or the room has not started)
function colorOf(m, username) {
  if (m.left.has(username)) return null;
  if (m.players.black === username) return 'black';
  if (m.players.white === username) return 'white';
  return null;
}

function other(color) { return color === 'black' ? 'white' : 'black'; }
function touch(m) { m.updated = Date.now(); }

// ---------- THE CLOCK ----------
// Only the player whose turn it is loses time. The server keeps the time, the browser only shows it.

// Takes the time since the last charge from the player whose turn it is.
// If that player is out of time the match ends and the other player wins.
function chargeClock(m) {
  if (m.status !== 'playing' || !m.turnStartedAt) return;
  const now = Date.now();
  m.clock[m.turn] -= now - m.turnStartedAt;
  m.turnStartedAt = now;
  if (m.clock[m.turn] <= 0) {
    m.clock[m.turn] = 0;
    m.status = 'finished';
    m.winner = other(m.turn);
    m.endReason = 'time';
    m.winningLine = null;
    m.turnStartedAt = null;
    touch(m);
  }
}

function startClock(m) {
  m.clock = { black: m.totalMs, white: m.totalMs };
  m.turnStartedAt = Date.now();
}

// What the browser gets. No session data, only what is needed to draw the page.
function view(m, username) {
  const me = colorOf(m, username);
  const opp = me ? m.players[other(me)] : null;
  const seat = (name) => (name ? { username: name } : null);
  return {
    id: m.id,
    code: m.code,
    status: m.status,
    board: m.board,
    turn: m.status === 'playing' ? m.turn : null,
    moves: m.moves,
    winner: m.winner,
    endReason: m.endReason,               // 'five' | 'draw' | 'left' | 'time'
    clock: { black: m.clock.black, white: m.clock.white }, // ms left, right now
    minutes: m.settings.minutes,
    starter: m.settings.starter,          // what the host picked: host / guest / random
    startedWithRandom: m.startedWithRandom,
    room: m.room,
    host: m.host,
    guest: m.guest,
    isHost: username === m.host,
    winningLine: m.winningLine,
    lastMove: m.lastMove,
    players: { black: seat(m.players.black), white: seat(m.players.white) },
    myColor: me,
    opponentLeft: Boolean(opp && m.left.has(opp)),
    myRestartAccepted: m.restart.has(username),
    otherRestartAccepted: Boolean(opp && m.restart.has(opp)),
  };
}

// Quick match: the second player sits down and the game starts at once.
function joinMatch(m, username) {
  const seat = m.players.black ? 'white' : 'black';
  m.players[seat] = username;
  m.guest = username;
  m.status = 'playing';
  m.restart.clear();
  startClock(m);
  touch(m);
}

// Room: the host pressed Start. Hand out the colours (who starts plays Black) and start the clock.
function startRoom(m) {
  let hostStarts = m.settings.starter !== 'guest';
  if (m.settings.starter === 'random') hostStarts = crypto.randomInt(2) === 0;
  m.startedWithRandom = m.settings.starter === 'random';
  m.players = hostStarts ? { black: m.host, white: m.guest } : { black: m.guest, white: m.host };
  m.totalMs = m.settings.minutes * 60 * 1000;
  resetMatch(m);
}

// Somebody leaves a lobby (or starts something else): the host closes the room, a guest just walks out.
function leaveLobby(m, username) {
  if (username === m.host) matches.delete(m.id);
  else if (username === m.guest) { m.guest = null; touch(m); }
}

// A player who waits in a lobby leaves it when they start something else.
function dropWaiting(username, exceptId) {
  for (const m of [...matches.values()]) {
    if (m.status === 'waiting' && m.id !== exceptId && isMember(m, username)) leaveLobby(m, username);
  }
}

function resetMatch(m) {
  m.board = rules.createBoard();
  m.moves = 0;
  m.turn = 'black'; // Black starts again
  m.winner = null;
  m.endReason = null;
  m.winningLine = null;
  m.lastMove = null;
  m.restart.clear();
  m.status = 'playing';
  startClock(m);
}

setInterval(() => {
  const now = Date.now();
  for (const [id, m] of matches) if (now - m.updated > MAX_AGE_MS) matches.delete(id);
}, 5 * 60 * 1000).unref();

// ---------- ROUTES ----------

const router = express.Router();
router.use(['/api/match', '/api/matchmaking'], requireAuth);

// Quick match: join the next free player, or wait for one.
router.post('/api/matchmaking/find', (req, res) => {
  const user = req.session.user.username;

  // Already waiting in a quick match? Then just go back to it.
  for (const m of matches.values()) {
    if (m.status === 'waiting' && m.quick && isMember(m, user)) return res.json({ matchId: m.id, status: m.status });
  }
  dropWaiting(user);

  for (const m of matches.values()) {
    if (m.status === 'waiting' && m.quick && !isMember(m, user)) {
      joinMatch(m, user);
      return res.json({ matchId: m.id, status: m.status });
    }
  }
  const m = createMatch(user);
  m.quick = true;
  res.json({ matchId: m.id, status: m.status });
});

// Create a room with a code you can tell a friend. The room is made at once; the browser goes
// to its lobby (start.html?mode=room&match=<id>), where the host can still change the settings.
// May send { minutes, starter } (the host's last settings) as a starting point.
router.post('/api/match', (req, res) => {
  const user = req.session.user.username;
  dropWaiting(user);
  const m = createMatch(user, cleanSettings(req.body), true);
  res.json({ matchId: m.id, code: m.code });
});

// Join a room (or a waiting quick match) by its code.
router.post('/api/match/join', (req, res) => {
  const user = req.session.user.username;
  const code = typeof req.body.code === 'string' ? req.body.code.trim().toUpperCase() : '';
  if (!code) return res.status(400).json({ error: 'Please enter a room code.' });
  const m = findByCode(code);
  if (!m) return res.status(404).json({ error: 'There is no room with that code.' });
  if (isMember(m, user)) return res.json({ matchId: m.id, room: m.room }); // you are already in it
  if (m.status !== 'waiting' || m.guest) return res.status(400).json({ error: 'That room is already full.' });
  dropWaiting(user, m.id);
  if (m.room) { m.guest = user; touch(m); } // wait in the lobby until the host starts
  else joinMatch(m, user);
  res.json({ matchId: m.id, room: m.room });
});

// Every route with :id only works for the two players of that match.
router.param('id', (req, res, next, id) => {
  const m = matches.get(id);
  if (!m) return res.status(404).json({ error: 'That match no longer exists.' });
  if (!isMember(m, req.session.user.username)) return res.status(403).json({ error: 'You are not in this match.' });
  const color = colorOf(m, req.session.user.username); // null in a room lobby (no colours yet)
  chargeClock(m); // a player whose time ran out loses, even if nobody clicked
  req.match = m;
  req.color = color;
  next();
});

router.get('/api/match/:id/state', (req, res) => {
  res.json({ match: view(req.match, req.session.user.username) });
});

// Room lobby: only the host may change the settings, and only before the game starts.
router.post('/api/match/:id/settings', (req, res) => {
  const m = req.match, user = req.session.user.username;
  if (!m.room) return res.status(400).json({ error: 'This match has no settings.' });
  if (user !== m.host) return res.status(403).json({ error: 'Only the host can change the settings.' });
  if (m.status !== 'waiting') return res.status(400).json({ error: 'The game has already started.' });
  m.settings = cleanSettings({ ...m.settings, ...(req.body || {}) });
  touch(m);
  res.json({ match: view(m, user) });
});

// Room lobby: the host starts the game when the guest is there.
router.post('/api/match/:id/start', (req, res) => {
  const m = req.match, user = req.session.user.username;
  if (!m.room) return res.status(400).json({ error: 'This match starts by itself.' });
  if (user !== m.host) return res.status(403).json({ error: 'Only the host can start the game.' });
  if (m.status !== 'waiting') return res.status(400).json({ error: 'The game has already started.' });
  if (!m.guest) return res.status(400).json({ error: 'Wait for a second player to join.' });
  startRoom(m);
  touch(m);
  res.json({ match: view(m, user) });
});

router.post('/api/match/:id/move', (req, res) => {
  const m = req.match, user = req.session.user.username;
  const { row, col } = req.body || {};
  const error = rules.legalMoveError(m, req.color, row, col);
  if (error) return res.status(400).json({ error });
  // (the clock was charged just before, in router.param: a move after the time ran out is refused above)

  m.board[row][col] = req.color;
  m.moves++;
  m.lastMove = { row, col };
  const line = rules.findFive(m.board, row, col, req.color);
  if (line) {
    m.status = 'finished';
    m.winner = req.color;
    m.endReason = 'five';
    m.winningLine = line;
    m.turnStartedAt = null;
  } else if (rules.isBoardFull(m.moves)) {
    m.status = 'finished'; // full board and nobody won = draw
    m.winner = null;
    m.endReason = 'draw';
    m.turnStartedAt = null;
  } else {
    m.turn = other(req.color); // the other clock starts running now
  }
  touch(m);
  res.json({ match: view(m, user) });
});

// Restart only happens when BOTH players have pressed it.
router.post('/api/match/:id/restart', (req, res) => {
  const m = req.match, user = req.session.user.username;
  if (m.status === 'waiting') return res.status(400).json({ error: 'Waiting for a second player.' });
  if (m.left.has(m.players[other(req.color)])) {
    return res.status(400).json({ error: 'Your opponent has left the match.' });
  }
  m.restart.add(user);
  if (m.restart.has(m.players.black) && m.restart.has(m.players.white)) resetMatch(m);
  touch(m);
  res.json({ match: view(m, user) });
});

// Leaving during a game gives the win to the other player.
router.post('/api/match/:id/leave', (req, res) => {
  const m = req.match, user = req.session.user.username;
  if (m.status === 'waiting') {
    leaveLobby(m, user); // host closes the room, a guest just walks out
    return res.json({ ok: true });
  }
  if (m.status === 'playing') {
    m.status = 'finished';
    m.winner = other(req.color);
    m.endReason = 'left';
    m.winningLine = null;
    m.turnStartedAt = null;
  }
  m.restart.clear();
  m.left.add(user);
  touch(m);
  if (m.left.has(m.players.black) && m.left.has(m.players.white)) matches.delete(m.id);
  res.json({ ok: true });
});

module.exports = router;
