// server/matches.js
// Matchmaking, rooms, lobby settings and running matches. The match state lives
// in memory (a server restart ends all running matches). The rules are in rules.js,
// the host settings are checked in settings.js.
//
// A match goes through these states:
//   waiting   one player (the host) is in the room
//   ready     two players are in the lobby, the host can change settings and press Start
//   playing   the game runs (quick matches skip "ready" and start right away)
//   finished  somebody won, it is a draw, a player left, or a player's clock ran out
//
// CLOCK: each player has CLOCK_MS (5 min) for the whole game. The clock of the player whose turn it is
// runs, the other one is stopped. The server keeps the time (m.clock = ms left when the turn began,
// m.turnStartedAt = when it began); the browser only counts down what the server tells it.
// Whoever hits 0 loses (endReason 'time').
//
// A room is 'public' (shown in the lobby list, can be watched) or 'private' (code only, no spectators).

'use strict';

const crypto = require('crypto');
const express = require('express');
const rules = require('./rules');
const bot = require('./bot');
const settingsLib = require('./settings');
const ratings = require('./ratings');
const profiles = require('./profiles');
const { requireAuth } = require('./auth');

const matches = new Map(); // matchId -> match
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I, easier to read out loud
const MAX_AGE_MS = 2 * 60 * 60 * 1000;                  // matches nobody touched for 2 hours are removed
const FLIP_MS = 4000;                                    // the coin flip animation: no moves and no timer until it is over
const ROUND_BREAK_MS = 6000;                             // pause between rounds so the result card can be read
const VISIBILITIES = ['public', 'private'];              // public rooms are listed and can be watched, private ones need the code
const WATCH_TTL_MS = 5000;                               // a spectator counts as "watching" for 5 s after their last request
const LIST_LIMIT = 50;
const RANKED_FORFEIT_MS = 60 * 1000;                     // a ranked player who is gone this long (tab closed, no connection) loses
const CASUAL_FORFEIT_MS = Number(process.env.CASUAL_FORFEIT_MS) || 30 * 1000; // the same for casual games (configurable for testing)
const CLOCK_MS = 5 * 60 * 1000;                          // every player has 5 minutes per game; only the clock of the player to move runs
const MOVE_TIME_MS = 5 * 60 * 1000;                      // ranked + tournament: each move must be played within 5 minutes
const RANKED_WATCHABLE = false;                          // ranked games are private: not listed, nobody can watch
const BOT_NAME = 'Computer';                             // the old single bot (kept for reports and older links)
const BOT_DELAY_MS = 700;                                // the bot "thinks" a moment before it moves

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

function createMatch(username, visibility) {
  const m = {
    id: crypto.randomBytes(6).toString('hex'),
    code: newCode(),
    status: 'waiting',
    host: username,                            // the creator is the host: only the host changes settings
    visibility: visibility === 'public' ? 'public' : 'private', // 'public' = listed in the lobby list + spectators allowed
    createdAt: Date.now(),
    spectators: new Map(),                     // username -> time of the last watch request
    guest: null,
    settings: { ...settingsLib.DEFAULTS },
    players: { black: null, white: null },     // filled in when the game starts
    left: new Set(),                           // usernames that left this match
    board: rules.createBoard(),
    turn: 'black',
    moves: 0,
    winner: null,                              // 'black' | 'white' | null
    endReason: null,                           // 'five' | 'draw' | 'left' | 'time'
    winningLine: null,
    lastMove: null,
    restart: new Set(),                        // usernames that pressed Restart
    coin: null,                                // { winner: username, n } when "random" was used for this game
    gameNo: 0,                                 // counts the games of this match (a new coin flip each game)
    seriesWins: {},                            // username -> games won in this match
    nextRoundAt: null,                         // when the next round starts by itself (null = no timer)
    nextRoundTimer: null,
    startedAt: null,                           // when the timer starts (after the coin flip)
    clock: { black: CLOCK_MS, white: CLOCK_MS }, // time left for each colour, as it was when the current turn began
    turnStartedAt: null,                       // when the current turn began (the running clock counts from here)
    moveStartedAt: null,                       // ranked + tournament: when the current move's 5 minutes began
    endedAt: null,
    history: [],                               // every move of the current game: [row, col, 'b'|'w', thinking ms] (anti-cheat)
    away: {},                                  // username -> { events, ms, turns: [move numbers], since } (anti-cheat)
    updated: Date.now(),
  };
  matches.set(m.id, m);
  return m;
}

// Is this user in the room / match (and has not left)?
function inMatch(m, username) {
  if (m.status === 'waiting' || m.status === 'ready') return m.host === username || m.guest === username;
  return colorOf(m, username) !== null;
}

// Which colour is this user in this match? (null = not in it, not started yet, or already left)
function colorOf(m, username) {
  if (m.left.has(username)) return null;
  if (m.players.black === username) return 'black';
  if (m.players.white === username) return 'white';
  return null;
}

// How many different people watched in the last few seconds (old entries are dropped).
function countWatchers(m) {
  const now = Date.now();
  for (const [name, t] of m.spectators) if (now - t > WATCH_TTL_MS) m.spectators.delete(name);
  return m.spectators.size;
}

function other(color) { return color === 'black' ? 'white' : 'black'; }
function touch(m) { m.updated = Date.now(); }

// ---------- CLOCK ----------

// Milliseconds the colour has left right now (the clock of the player to move is running).
function timeLeft(m, color) {
  let left = m.clock[color];
  if (m.status === 'playing' && m.turn === color && m.turnStartedAt) left -= Math.max(0, Date.now() - m.turnStartedAt);
  return Math.max(0, left);
}

// Books the time of the turn that is ending onto the player who had it. Safe to call twice.
function settleClock(m) {
  if (m.status !== 'playing' || !m.turnStartedAt) return;
  const now = Date.now();
  if (now > m.turnStartedAt) {
    m.clock[m.turn] = Math.max(0, m.clock[m.turn] - (now - m.turnStartedAt));
    m.turnStartedAt = now;
  }
}

// Somebody's time is up: they lose. Called before every answer and once a second.
function checkClock(m) {
  if (m.status !== 'playing' || !m.turnStartedAt || Date.now() < m.turnStartedAt) return;
  if (timeLeft(m, m.turn) > 0) return;
  m.clock[m.turn] = 0;
  m.turnStartedAt = null;
  m.moveStartedAt = null;
  finish(m, other(m.turn), 'time');
  touch(m);
}

// Ranked + tournament games: the player to move must play within MOVE_TIME_MS.
function checkMoveClock(m) {
  if (!(m.ranked || m.tournamentId)) return;
  if (m.status !== 'playing' || !m.moveStartedAt || !m.turnStartedAt || Date.now() < m.turnStartedAt) return;
  if (Date.now() - m.moveStartedAt < MOVE_TIME_MS) return;
  m.moveStartedAt = null;
  m.turnStartedAt = null;
  finish(m, other(m.turn), 'move_time');
  touch(m);
}

function moveTimerLeft(m) {
  if (!(m.ranked || m.tournamentId) || m.status !== 'playing' || !m.moveStartedAt || !m.turnStartedAt || Date.now() < m.turnStartedAt) return 0;
  return Math.max(0, MOVE_TIME_MS - (Date.now() - m.moveStartedAt));
}

// ---------- RANKED (Elo) ----------

// The rating a player had when the ranked game began.
function eloBefore(m, name) {
  return m.eloBefore && m.eloBefore[name] !== undefined ? m.eloBefore[name] : ratings.START_ELO;
}

// { [username]: { before, after, delta } } - after and delta stay null until the game is rated.
function eloView(m) {
  const out = {};
  for (const name of [m.players.black, m.players.white]) {
    if (!name) continue;
    const done = m.eloAfter && m.eloAfter[name];
    out[name] = {
      before: done ? done.before : eloBefore(m, name),
      after: done ? done.after : null,
      delta: done ? done.after - done.before : null,
    };
  }
  return out;
}

// Pays out the Elo for a finished ranked game (once). winner: 'black' | 'white' | null (draw).
function rateRanked(m, winner) {
  if (!m.ranked || m.rated) return;
  m.rated = true;
  const black = m.players.black, white = m.players.white;
  if (!black || !white) return;
  const scoreForBlack = winner === 'black' ? 1 : winner === 'white' ? 0 : 0.5;
  m.eloAfter = ratings.record(black, white, scoreForBlack);
}

// What the browser gets. No session data, only what is needed to draw the page.
function view(m, username) {
  const me = colorOf(m, username);
  const opp = me ? m.players[other(me)] : null;
  const seat = (name) => {
    if (!name) return null;
    const entry = { username: name, avatar: profiles.getAvatar(name) };
    if (m.ranked) entry.elo = eloBefore(m, name);
    if (m.bot && name === m.botName) {
      const L = bot.level(m.botLevel);
      entry.bot = m.botLevel;
      entry.elo = L && L.elo !== null ? L.elo : '\u221e';
      entry.avatar = 'bot:' + m.botLevel;
    }
    return entry;
  };
  const now = Date.now();
  const startsInMs = m.startedAt ? Math.max(0, m.startedAt - now) : 0;
  let elapsedMs = 0;
  if (m.startedAt) elapsedMs = Math.max(0, (m.endedAt || now) - m.startedAt);
  return {
    id: m.id,
    code: m.code,
    gameNo: m.gameNo,
    status: m.status,
    host: m.host,
    hostAvatar: profiles.getAvatar(m.host),
    guest: m.guest,
    guestAvatar: m.guest ? profiles.getAvatar(m.guest) : null,
    isHost: m.host === username,
    visibility: m.visibility,
    ranked: Boolean(m.ranked),
    bot: Boolean(m.bot),
    botLevel: m.bot ? m.botLevel : null,
    elo: m.ranked ? eloView(m) : null,
    watching: countWatchers(m),
    settings: { ...m.settings },
    board: m.board,
    turn: m.status === 'playing' ? m.turn : null,
    moves: m.moves,
    winner: m.winner,
    endReason: m.endReason,
    winningLine: m.winningLine,
    lastMove: m.lastMove,
    players: { black: seat(m.players.black), white: seat(m.players.white) },
    myColor: me,
    opponentLeft: Boolean(opp && m.left.has(opp)),
    myRestartAccepted: m.restart.has(username),
    otherRestartAccepted: Boolean(opp && m.restart.has(opp)),
    coin: m.coin ? { winner: m.coin.winner, n: m.coin.n, flipMs: FLIP_MS } : null,
    series: {
      rounds: m.settings.rounds,
      played: m.gameNo,
      over: !m.bot && m.status === 'finished' && m.gameNo >= m.settings.rounds,
      wins: { ...m.seriesWins },
    },
    nextRoundInMs: m.nextRoundAt ? Math.max(0, m.nextRoundAt - now) : 0,
    nextRoundAt: m.nextRoundAt,
    clock: {
      totalMs: CLOCK_MS,
      black: timeLeft(m, 'black'),
      white: timeLeft(m, 'white'),
      running: m.status === 'playing' && startsInMs === 0 ? m.turn : null, // whose clock is ticking right now
    },
    timer: {
      enabled: m.settings.showTimer,
      elapsedMs,
      running: m.status === 'playing' && startsInMs === 0,
      startsInMs,
    },
  };
}

// What a spectator gets: the same picture as the players, but no room code and no player-only fields.
function spectatorView(m, username) {
  const v = view(m, username);
  v.spectating = true;
  v.code = null;
  v.isHost = false;
  v.myRestartAccepted = false;
  v.otherRestartAccepted = false;
  v.opponentLeft = false;
  return v; // myColor stays set only when the viewer is really a player: the page then goes to the game
}

// A short fingerprint of everything a browser would redraw. The clocks are left out on
// purpose: the page counts those down itself. While nothing happens, polls can send
// ?since=<sig> and get a tiny { unchanged: true } instead of the whole 19x19 board.
function stateSignature(m) {
  const now = Date.now();
  // "flip" -> "live" happens by the clock alone (no request changes anything),
  // so it must be part of the fingerprint: the page needs one full answer then,
  // to learn whose clock started running.
  const phase = !m.startedAt ? 'idle' : (now < m.startedAt ? 'flip' : 'live');
  const parts = [
    m.status, m.moves, m.turn, m.winner, m.endReason, m.gameNo, phase,
    m.visibility, JSON.stringify(m.settings), m.nextRoundAt,
    [...m.restart].sort().join(','), [...m.left].sort().join(','),
    m.coin ? m.coin.n : 0, countWatchers(m), m.updated,
    m.ranked ? (m.rated ? 'rated' : 'unrated') : 'casual',
  ].join('|');
  return crypto.createHash('sha1').update(parts).digest('hex').slice(0, 16);
}

// The answer to GET /api/match/:id/state and /api/watch/:id.
function stateAnswer(req, m, username, spectator) {
  const sig = stateSignature(m);
  if (req.query && req.query.since && req.query.since === sig) return { unchanged: true, sig };
  return { match: spectator ? spectatorView(m, username) : view(m, username), sig };
}

// Cancel a scheduled next round (a player left, the host started it by hand, ...).
function clearNextRound(m) {
  if (m.nextRoundTimer) {
    clearTimeout(m.nextRoundTimer);
    m.nextRoundTimer = null;
  }
  m.nextRoundAt = null;
}

// After a finished game, start the next round by itself until the host's round
// count is reached. Both players pressing Restart starts it sooner.
function scheduleNextRound(m, reason) {
  clearNextRound(m);
  if (reason === 'left' || m.left.size > 0) return;
  if (m.gameNo >= m.settings.rounds) return;

  m.nextRoundAt = Date.now() + ROUND_BREAK_MS;
  m.nextRoundTimer = setTimeout(() => {
    m.nextRoundTimer = null;
    m.nextRoundAt = null;
    if (m.status === 'finished' && m.gameNo < m.settings.rounds && m.left.size === 0) beginGame(m);
  }, ROUND_BREAK_MS);
  if (m.nextRoundTimer.unref) m.nextRoundTimer.unref();
}

// Starts a game (or a new game after Restart) with the host's settings.
function beginGame(m) {
  clearNextRound(m);
  const s = m.settings;
  let starter;
  if (s.starter === 'random') starter = crypto.randomInt(2) === 0 ? m.host : m.guest; // the coin flip
  else starter = s.starter === 'host' ? m.host : m.guest;
  const second = starter === m.host ? m.guest : m.host;

  m.players = s.starterColor === 'black'
    ? { black: starter, white: second }
    : { black: second, white: starter };
  // Who is still connected: a player who stops polling loses after a while.
  m.seen = { [m.players.black]: Date.now(), [m.players.white]: Date.now() };

  m.gameNo++;
  m.coin = s.starter === 'random' ? { winner: starter, n: m.gameNo } : null;
  m.board = rules.createBoard();
  m.moves = 0;
  m.turn = s.starterColor;       // the starter makes the first move
  m.winner = null;
  m.endReason = null;
  m.winningLine = null;
  m.lastMove = null;
  m.restart.clear();
  m.status = 'playing';
  m.startedAt = Date.now() + (m.coin ? FLIP_MS : 0);
  m.clock = { black: CLOCK_MS, white: CLOCK_MS };
  m.turnStartedAt = m.startedAt;   // the starter's clock begins when the coin has landed
  m.moveStartedAt = m.startedAt;   // the move timer starts with the first move
  m.endedAt = null;
  m.history = [];
  m.away = {};
  touch(m);
  if (m.bot) maybeBotMove(m);
}

// ---------- THE COMPUTER OPPONENT ----------
// Only casual games get a bot: ranked games and tournaments never do.

function botColor(m) {
  const name = m.botName || BOT_NAME;
  if (m.players.black === name) return 'black';
  if (m.players.white === name) return 'white';
  return null;
}

// Plays the bot's move a moment after it is the bot's turn.
function maybeBotMove(m) {
  if (!m.bot || m.status !== 'playing') return;
  const color = botColor(m);
  if (!color || m.turn !== color) return;
  clearTimeout(m.botTimer);
  const wait = Math.max(BOT_DELAY_MS, (m.startedAt || 0) - Date.now() + 350);
  const gameNo = m.gameNo;
  const stillOurTurn = () => matches.has(m.id) && m.status === 'playing' && m.turn === color && m.gameNo === gameNo;
  m.botTimer = setTimeout(() => {
    m.botTimer = null;
    if (!stillOurTurn()) return;
    const asked = Date.now();
    const board = m.board.map((row) => row.slice());   // the worker gets its own copy
    bot.think(board, color, m.botLevel).then((move) => {
      if (!move || !stillOurTurn() || m.board[move.row][move.col] !== '') return;
      // the weak bots answer at once: let them "think" a little, like a person would
      const pause = Math.max(0, botPause(m.botLevel) - (Date.now() - asked));
      setTimeout(() => { if (stillOurTurn()) applyMove(m, color, move.row, move.col); }, pause);
    }).catch((e) => console.error('[bot] move failed:', e && e.message));
  }, wait);
  if (m.botTimer.unref) m.botTimer.unref();
}

// Extra thinking time for the quick bots (milliseconds), so a move is not instant.
function botPause(levelId) {
  const L = bot.level(levelId);
  if (!L || L.depth) return 0;
  return 300 + Math.floor(Math.random() * 900);
}

// One stone is placed: used by the move route and by the bot.
function applyMove(m, color, row, col) {
  // How long the player thought about this move (kept for the anti-cheat checks).
  const thinkMs = m.turnStartedAt ? Math.max(0, Date.now() - m.turnStartedAt) : 0;
  if (Array.isArray(m.history)) m.history.push([row, col, color === 'black' ? 'b' : 'w', thinkMs]);
  closeAway(m, m.players[color]);
  settleClock(m);                  // the time of this turn is taken from the player who moves
  m.board[row][col] = color;
  m.moves++;
  m.lastMove = { row, col };
  const line = rules.findFive(m.board, row, col, color);
  if (line) {
    finish(m, color, 'five', line);
  } else if (rules.isBoardFull(m.moves)) {
    finish(m, null, 'draw'); // full board and nobody won = draw
  } else {
    m.turn = other(color);
    m.turnStartedAt = Date.now();  // now the other clock runs
    m.moveStartedAt = Date.now();  // a fresh 5 minutes for the next move
  }
  touch(m);
  if (m.status === 'playing') maybeBotMove(m);
}

function finish(m, winner, reason, line) {
  settleClock(m);                  // stop the running clock
  m.status = 'finished';
  m.winner = winner;
  m.endReason = reason;
  m.moveStartedAt = null;
  m.winningLine = line || null;
  m.endedAt = Date.now();
  if (winner && m.players[winner]) {
    const name = m.players[winner];
    m.seriesWins[name] = (m.seriesWins[name] || 0) + 1;
  }
  rateRanked(m, winner);
  for (const name of Object.keys(m.away || {})) closeAway(m, name);
  try { onFinish(m); } catch (e) { console.error('Could not save the game for the anti-cheat checks:', e.message); }
  scheduleNextRound(m, reason);
  if (m.tournamentId) {
    // server/tournaments.js requires this file, so it is loaded only when it is really needed.
    try { require('./tournaments').matchFinished(m); } catch (e) { console.error('Could not update the tournament:', e.message); }
  }
}

// ---------- ANTI-CHEAT HELPERS ----------
// The browser tells the server when a player leaves the game tab or window during their
// own turn (and when they come back). Only the server's clock is trusted for the times.

const MAX_AWAY_EVENTS = 300;            // per player per game, so a broken page cannot flood
let onFinish = () => {};                // server.js -> anticheat.recordGame
function setFinishHook(fn) { onFinish = typeof fn === 'function' ? fn : () => {}; }

function closeAway(m, username) {
  const a = m.away && username ? m.away[username] : null;
  if (!a || !a.since) return;
  a.ms += Math.max(0, Date.now() - a.since);
  a.since = null;
}

// Returns null when it was recorded, or an error text.
function recordAway(id, username, away) {
  const m = matches.get(id);
  if (!m || !inMatch(m, username)) return 'You are not in this match.';
  const color = colorOf(m, username);
  if (!color || m.status !== 'playing' || m.bot) return null;   // nothing to record
  if (!m.away) m.away = {};
  const a = m.away[username] || (m.away[username] = { events: 0, ms: 0, turns: [], since: null });
  if (away) {
    if (a.since || a.events >= MAX_AWAY_EVENTS) return null;
    if (m.turn !== color || Date.now() < (m.startedAt || 0)) return null; // only the player's own turn counts
    a.since = Date.now();
    a.events++;
    if (!a.turns.includes(m.moves)) a.turns.push(m.moves);
  } else {
    closeAway(m, username);
  }
  return null;
}

// Who can be reported from this match: the opponent of a player (never the computer).
function reportTarget(id, username) {
  const m = matches.get(id);
  if (!m) return { error: 'That match no longer exists.', status: 404 };
  const color = colorOf(m, username) || (m.players.black === username ? 'black' : m.players.white === username ? 'white' : null);
  if (!color) return { error: 'Only the players of a game can report.', status: 403 };
  const target = m.players[other(color)];
  if (!target) return { error: 'There is nobody to report yet.', status: 400 };
  if (m.bot || target === BOT_NAME || bot.isBotName(target)) return { error: 'The computer cannot be reported.', status: 400 };
  return { target, ranked: Boolean(m.ranked), tournament: Boolean(m.tournamentId), matchId: m.id, gameNo: m.gameNo };
}

// A banned player is taken out of everything at once: a running game is lost
// (the opponent wins, ranked Elo is paid as usual) and lobbies go on without them.
function kickPlayer(username) {
  for (const m of [...matches.values()]) {
    if (m.status === 'playing') {
      const color = colorOf(m, username);
      if (!color) continue;
      m.left.add(username);
      finish(m, other(color), 'left');
      touch(m);
    } else if ((m.status === 'waiting' || m.status === 'ready') && inMatch(m, username)) {
      leaveLobby(m, username);
    } else if (m.status === 'finished' && inMatch(m, username)) {
      m.left.add(username);
      clearNextRound(m);
      touch(m);
    }
  }
}

function joinMatch(m, username) {
  m.guest = username;
  m.restart.clear();
  if (m.quick) beginGame(m);   // quick matches use the default settings and start right away
  else m.status = 'ready';     // rooms wait in the lobby until the host presses Start
  touch(m);
}

// Somebody leaves while the game has not started: the room goes on without them.
function leaveLobby(m, username) {
  clearNextRound(m);
  if (m.status === 'waiting') { matches.delete(m.id); return; } // nobody else is in the lobby
  if (username === m.host) m.host = m.guest;                   // the other player becomes the host
  m.guest = null;
  m.status = 'waiting';
  m.restart.clear();
  touch(m);
}

// A player who waits in a lobby disappears from it when they start something else.
function dropWaiting(username, exceptId) {
  for (const m of [...matches.values()]) {
    if ((m.status === 'waiting' || m.status === 'ready') && m.id !== exceptId && inMatch(m, username)) {
      leaveLobby(m, username);
    }
  }
}

// ---------- RANKED MATCHES ----------
// server/ranked.js (the matchmaker) calls createRankedMatch when it has paired two players.
// A ranked game starts at once, cannot be joined, invited to, restarted or watched (unless
// RANKED_WATCHABLE), has exactly one round, and a coin flip decides who starts as Black.

// A game inside a tournament: casual (no Elo change), public so it can be watched// (unless the tournament turned spectators off), unlisted like a quick match, one
// round, and it starts right away.
function createTournamentMatch(playerA, playerB, tournamentId, spectate) {
  dropWaiting(playerA);
  dropWaiting(playerB);
  const m = createMatch(playerA, spectate === false ? 'private' : 'public');
  m.quick = true;                 // not listed as a lobby, not joinable by code once started
  m.tournamentId = tournamentId || null;
  m.guest = playerB;
  m.settings = { ...settingsLib.DEFAULTS, starter: 'random', starterColor: 'black', showTimer: true, rounds: 1 };
  beginGame(m);
  return m;
}

// A casual game against one of the computer opponents (bot.js). Private (nobody
// watches), quick (starts at once), and "Play again" works as often as you like.
// The player starts as Black, except against Stockhawk: it always moves first.
function createBotMatch(username, levelId) {
  const L = bot.level(levelId) || bot.level('menace');
  dropWaiting(username);
  const m = createMatch(username, 'private');
  m.quick = true;
  m.bot = true;
  m.botLevel = L.id;
  m.botName = L.name;
  m.guest = L.name;
  m.settings = { ...settingsLib.DEFAULTS, starter: L.first ? 'guest' : 'host', starterColor: 'black', showTimer: true, rounds: 1 };
  beginGame(m);
  return m;
}

// The game this user is playing right now, if any (tournaments use it so two
// games never run for the same player).
function currentMatchFor(username) {
  for (const m of matches.values()) {
    if (m.status === 'playing' && inMatch(m, username)) return m;
  }
  return null;
}

function createRankedMatch(playerA, playerB) {
  dropWaiting(playerA);
  dropWaiting(playerB);
  const m = createMatch(playerA, RANKED_WATCHABLE ? 'public' : 'private'); // playerA waited longest and is the "host"
  m.ranked = true;
  m.rated = false;
  m.guest = playerB;
  m.settings = { ...settingsLib.DEFAULTS, starter: 'random', starterColor: 'black', showTimer: true, rounds: 1 };
  m.eloBefore = { [playerA]: ratings.get(playerA).elo, [playerB]: ratings.get(playerB).elo };
  m.eloAfter = null;
  m.seen = { [playerA]: Date.now(), [playerB]: Date.now() };
  beginGame(m);
  return m;
}

// The ranked game this user is playing right now (null = none). Used to put a player back into a game
// they walked away from, and to keep them out of other rooms while it runs.
function rankedMatchFor(username) {
  for (const m of matches.values()) {
    if (m.ranked && m.status === 'playing' && colorOf(m, username)) return m;
  }
  return null;
}

// A player who stops talking to the server loses by forfeit, otherwise closing the tab
// would be a free way to dodge a loss. Players poll 4 times a second, so the silence
// limit is generous. This covers ranked and casual games (the bot never polls, so bot
// games are skipped).
setInterval(() => {
  const now = Date.now();
  for (const m of matches.values()) {
    if (m.status !== 'playing' || m.bot) continue;
    const limit = m.ranked ? RANKED_FORFEIT_MS : CASUAL_FORFEIT_MS;
    const gone = ['black', 'white'].filter((color) => {
      const name = m.players[color];
      return name && now - ((m.seen && m.seen[name]) || m.createdAt) > limit;
    });
    if (gone.length === 0) continue;
    if (gone.length === 2 && m.ranked) m.rated = true; // both vanished: the game is void, nobody gains or loses Elo
    for (const color of gone) m.left.add(m.players[color]);
    finish(m, gone.length === 1 ? other(gone[0]) : null, gone.length === 1 ? 'left' : 'draw');
    if (gone.length === 2) {
      matches.delete(m.id); // nobody is left to look at it
      continue;
    }
    touch(m);
  }
}, 5000).unref();

// Nobody has to ask for a clock to run out: this ends the game within a second.
setInterval(() => {
  for (const m of matches.values()) { checkClock(m); checkMoveClock(m); }
}, 500).unref();

setInterval(() => {
  const now = Date.now();
  for (const [id, m] of matches) {
    if (now - m.updated > MAX_AGE_MS) {
      clearNextRound(m);
      matches.delete(id);
    }
  }
}, 5 * 60 * 1000).unref();

// ---------- SMALL HELPERS FOR THE FRIEND LIST ----------
// server/friends.js uses these so that inviting a friend and joining their room
// go through exactly the same rules as the normal room buttons.

// The room this user is waiting in (quick matches are not invitable rooms).
function openRoomFor(username) {
  for (const m of matches.values()) {
    if (m.status === 'waiting' && !m.quick && m.host === username) {
      return { matchId: m.id, code: m.code };
    }
  }
  return null;
}

// Make a fresh private room for this user (any older waiting room is left).
function createRoomFor(username) {
  dropWaiting(username);
  const m = createMatch(username);
  return { matchId: m.id, code: m.code };
}

// Is this room still a waiting room that the user hosts? (used before inviting)
function invitableRoomFor(id, username) {
  const m = matches.get(id);
  if (!m || m.quick || m.host !== username || m.status !== 'waiting') return null;
  return { matchId: m.id, code: m.code };
}

// Join by code, with the same checks as POST /api/match/join.
function joinRoomByCode(rawCode, username) {
  const code = typeof rawCode === 'string' ? rawCode.trim().toUpperCase() : '';
  if (!code) return { error: 'Please enter a room code.', status: 400 };
  const m = findByCode(code);
  if (!m) return { error: 'There is no room with that code.', status: 404 };
  if (inMatch(m, username)) return { matchId: m.id };
  if (m.status !== 'waiting') return { error: 'That room is already full.', status: 400 };
  dropWaiting(username, m.id);
  joinMatch(m, username);
  return { matchId: m.id };
}

// Join a PUBLIC room from the lobby list (by id). Private rooms and quick matches need the code / matchmaker.
function joinPublicRoom(id, username) {
  const m = matches.get(id);
  if (!m || m.visibility !== 'public' || m.quick) return { error: 'That room no longer exists.', status: 404 };
  if (inMatch(m, username)) return { matchId: m.id };
  if (m.status !== 'waiting') return { error: 'That room is already full.', status: 400 };
  dropWaiting(username, m.id);
  joinMatch(m, username);
  return { matchId: m.id };
}

// ---------- THE LISTS THE MENU SHOWS ----------

// Public rooms waiting for a second player. No room codes in here.
function lobbiesFor(username) {
  return [...matches.values()]
    .filter((m) => m.visibility === 'public' && !m.quick && m.status === 'waiting')
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, LIST_LIMIT)
    .map((m) => ({
      id: m.id,
      host: m.host,
      hostAvatar: profiles.getAvatar(m.host),
      createdAt: m.createdAt,
      mine: m.host === username,
    }));
}

// The public games that are being played right now (these can be watched).
function liveList() {
  const now = Date.now();
  return [...matches.values()]
    .filter((m) => m.visibility === 'public' && m.status === 'playing')
    .sort((a, b) => b.updated - a.updated)
    .slice(0, LIST_LIMIT)
    .map((m) => ({
      id: m.id,
      black: m.players.black,
      white: m.players.white,
      blackAvatar: profiles.getAvatar(m.players.black),
      whiteAvatar: profiles.getAvatar(m.players.white),
      moves: m.moves,
      startedAt: m.startedAt,
      elapsedMs: m.startedAt ? Math.max(0, now - m.startedAt) : 0,
      watching: countWatchers(m),
    }));
}

// ---------- ROUTES ----------

const router = express.Router();
router.use(['/api/match', '/api/matchmaking', '/api/lobbies', '/api/live', '/api/watch'], requireAuth);

// Quick match: join the next free player, or wait for one.
router.post('/api/matchmaking/find', (req, res) => {
  const user = req.session.user.username;

  // Already waiting in a quick match? Then just go back to it.
  for (const m of matches.values()) {
    if (m.status === 'waiting' && m.quick && m.host === user) return res.json({ matchId: m.id, status: m.status });
  }
  dropWaiting(user);

  for (const m of matches.values()) {
    if (m.status === 'waiting' && m.quick && m.host !== user) {
      joinMatch(m, user);
      return res.json({ matchId: m.id, status: m.status });
    }
  }
  const m = createMatch(user, 'public'); // quick matches can be watched, but are never listed as a lobby
  m.quick = true;
  res.json({ matchId: m.id, status: m.status });
});

// Play the computer: a casual quick match against the server's bot.
// Body: { level: 'potato' | 'goober' | 'menace' | 'nemisis' | 'omniscient' | 'stockhawk' }
router.post('/api/match/bot', (req, res) => {
  const body = req.body || {};
  if (body.level !== undefined && !bot.level(body.level)) return res.status(400).json({ error: 'That computer opponent does not exist.' });
  const m = createBotMatch(req.session.user.username, body.level || 'menace');
  res.json({ matchId: m.id, level: m.botLevel });
});

// The computer opponents for the menu: [{ id, name, elo, first }]
router.get('/api/bots', (req, res) => {
  res.json({ bots: bot.levels() });
});

// Create a room with a code you can tell a friend. You are the host.
// Body: { visibility: 'public' | 'private' } (default private: only people with the code can join).
router.post('/api/match', (req, res) => {
  const user = req.session.user.username;
  const body = req.body || {};
  const visibility = body.visibility === undefined ? 'private' : body.visibility;
  if (!VISIBILITIES.includes(visibility)) return res.status(400).json({ error: 'A room is either public or private.' });
  dropWaiting(user);
  const m = createMatch(user, visibility);
  res.json({ matchId: m.id, code: m.code, visibility: m.visibility });
});

// Join a room by its code, or (public rooms only) by its id from the lobby list.
router.post('/api/match/join', (req, res) => {
  const user = req.session.user.username;
  const body = req.body || {};
  // a public room from the lobby list is joined by its id, everything else by its code
  const result = typeof body.matchId === 'string' && body.matchId
    ? joinPublicRoom(body.matchId, user)
    : joinRoomByCode(body.code, user);
  if (result.error) return res.status(result.status || 400).json({ error: result.error });
  res.json({ matchId: result.matchId });
});

// The rooms anybody can join: public, not started, not a quick match. Newest first. No room codes in here.
router.get('/api/lobbies', (req, res) => {
  res.json({ lobbies: lobbiesFor(req.session.user.username) });
});

// The public games that are being played right now (these can be watched).
router.get('/api/live', (req, res) => {
  res.json({ live: liveList() });
});

// Watch a public match that has started. Anybody who is logged in may watch, but not move.
// (The id is called :wid on purpose: the :id rule below is for players only.)
router.get('/api/watch/:wid', (req, res) => {
  const user = req.session.user.username;
  const m = matches.get(req.params.wid);
  if (!m || (m.visibility !== 'public' && !inMatch(m, user))) {
    return res.status(404).json({ error: 'That match does not exist or is private.' });
  }
  if (m.status === 'waiting' || m.status === 'ready') {
    return res.status(400).json({ error: 'That game has not started yet.' });
  }
  checkClock(m);
  if (!inMatch(m, user)) m.spectators.set(user, Date.now()); // players do not count as spectators
  res.json(stateAnswer(req, m, user, true));
});

// Every route with :id only works for the players of that match.
router.param('id', (req, res, next, id) => {
  const m = matches.get(id);
  if (!m) return res.status(404).json({ error: 'That match no longer exists.' });
  if (!inMatch(m, req.session.user.username)) return res.status(403).json({ error: 'You are not in this match.' });
  checkClock(m);                                       // a player whose time ran out loses before anything else is answered
  req.match = m;
  req.color = colorOf(m, req.session.user.username); // null while the game has not started
  if (req.color && m.seen) m.seen[req.session.user.username] = Date.now(); // still connected
  next();
});

router.get('/api/match/:id/state', (req, res) => {
  res.json(stateAnswer(req, req.match, req.session.user.username, false));
});

// Only the HOST can change the settings, and only before the game starts.
router.post('/api/match/:id/settings', (req, res) => {
  const m = req.match, user = req.session.user.username;
  if (m.host !== user) return res.status(403).json({ error: 'Only the host can change the settings.' });
  if (m.status !== 'waiting' && m.status !== 'ready') {
    return res.status(400).json({ error: 'The settings cannot be changed after the game has started.' });
  }
  // "visibility" is saved on the room itself; everything else goes to settings.js to be checked.
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? { ...req.body } : req.body;
  let visibility;
  if (body && Object.prototype.hasOwnProperty.call(body, 'visibility')) {
    visibility = body.visibility;
    delete body.visibility;
    if (!VISIBILITIES.includes(visibility)) return res.status(400).json({ error: 'A room is either public or private.' });
    if (m.quick) return res.status(400).json({ error: 'A quick match cannot be made private.' });
  }
  if (visibility === undefined || Object.keys(body).length > 0) {
    const result = settingsLib.validate(body);
    if (result.error) return res.status(400).json({ error: result.error });
    Object.assign(m.settings, result.changes);
  }
  if (visibility !== undefined) m.visibility = visibility;
  touch(m);
  res.json({ match: view(m, user) });
});

// Only the HOST can start the game, and only when both players are in the lobby.
router.post('/api/match/:id/start', (req, res) => {
  const m = req.match, user = req.session.user.username;
  if (m.host !== user) return res.status(403).json({ error: 'Only the host can start the game.' });
  if (m.status === 'waiting') return res.status(400).json({ error: 'Waiting for a second player.' });
  if (m.status !== 'ready') return res.status(400).json({ error: 'The game has already started.' });
  beginGame(m);
  res.json({ match: view(m, user) });
});

router.post('/api/match/:id/move', (req, res) => {
  const m = req.match, user = req.session.user.username;
  const { row, col } = req.body || {};
  if (m.status === 'playing' && Date.now() < m.startedAt) {
    return res.status(400).json({ error: 'The coin is still in the air…' });
  }
  const error = rules.legalMoveError(m, req.color, row, col);
  if (error) return res.status(400).json({ error });

  applyMove(m, req.color, row, col);
  res.json({ match: view(m, user) });
});

// Restart only happens when BOTH players have pressed it. It uses the same settings
// (with "random" the coin is flipped again).
router.post('/api/match/:id/restart', (req, res) => {
  const m = req.match, user = req.session.user.username;
  if (m.ranked) return res.status(400).json({ error: 'Ranked games cannot be restarted. Start matchmaking again.' });
  if (m.tournamentId) return res.status(400).json({ error: 'Tournament games cannot be restarted.' });
  if (m.status === 'waiting' || m.status === 'ready') return res.status(400).json({ error: 'The game has not started yet.' });
  if (m.left.has(m.players[other(req.color)])) {
    return res.status(400).json({ error: 'Your opponent has left the match.' });
  }
  if (!m.bot && m.status === 'finished' && m.gameNo >= m.settings.rounds) {
    return res.status(400).json({ error: 'All ' + m.settings.rounds + ' rounds have been played.' });
  }
  m.restart.add(user);
  if (m.bot) m.restart.add(m.botName);           // the computer always wants a rematch
  if (m.restart.has(m.players.black) && m.restart.has(m.players.white)) beginGame(m);
  touch(m);
  res.json({ match: view(m, user) });
});

// Leaving during a game gives the win to the other player.
router.post('/api/match/:id/leave', (req, res) => {
  const m = req.match, user = req.session.user.username;
  if (m.status === 'waiting' || m.status === 'ready') {
    leaveLobby(m, user);
    return res.json({ ok: true });
  }
  clearNextRound(m);
  if (m.status === 'playing') finish(m, other(req.color), 'left');
  m.restart.clear();
  m.left.add(user);
  touch(m);
  if (m.left.has(m.players.black) && m.left.has(m.players.white)) {
    clearNextRound(m);
    matches.delete(m.id);
  }
  res.json({ ok: true });
});

// ---------- FOR THE RESTART / MAINTENANCE ----------

// How many games are being played right now (a restart must wait for them).
function runningCount() {
  let n = 0;
  for (const m of matches.values()) if (m.status === 'playing') n++;
  return n;
}

// Throw away every in-memory match (only used when nothing is running).
function resetAll() {
  for (const m of matches.values()) clearNextRound(m);
  matches.clear();
}

module.exports = router;
// Extra helpers used by server/friends.js (a router is a function, so these
// properties do not change the normal `app.use(matchesRouter)` call).
module.exports.getOpenRoom = openRoomFor;
module.exports.createRoom = createRoomFor;
module.exports.getInvitableRoom = invitableRoomFor;
module.exports.joinRoomByCode = joinRoomByCode;
module.exports.joinPublicRoom = joinPublicRoom;
// Used by server/ranked.js (the competitive matchmaker).
module.exports.createRankedMatch = createRankedMatch;
module.exports.rankedMatchFor = rankedMatchFor;
module.exports.dropWaiting = dropWaiting;
// Used by server/tournaments.js.
module.exports.createTournamentMatch = createTournamentMatch;
module.exports.currentMatchFor = currentMatchFor;
// Used by the combined menu request.
module.exports.lobbiesFor = lobbiesFor;
module.exports.liveList = liveList;
module.exports.runningCount = runningCount;
module.exports.resetAll = resetAll;
module.exports.setFinishHook = setFinishHook;
module.exports.recordAway = recordAway;
module.exports.reportTarget = reportTarget;
module.exports.kickPlayer = kickPlayer;
module.exports.BOT_NAME = BOT_NAME;
