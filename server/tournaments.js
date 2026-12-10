// server/tournaments.js
// In-memory knockout tournaments for 2-50 players (even numbers), shown in the
// Tournament tab of the matchmaking page.
//
// HOW IT WORKS
//   * Anybody can create a tournament; others join until it is full. The host can
//     require a join code, in which case the tournament is not listed publicly.
//   * While it is open the host can drag the players into a seeding order (the page
//     sends the whole order), rename it, change its size, code or spectators.
//   * The host starts it when it is full. Only sizes that make a clean bracket are
//     allowed (2, 4, 8, 16 or 32 players): nobody ever gets a bye.
//   * A round only starts when the host starts it. Every match of the round needs
//     BOTH players to press Ready (createTournamentMatch in matches.js), so nobody's
//     clock runs while the other player is doing something else. These games are
//     casual: no Elo.
//   * When every match of a round is over, the winners are filled into the next
//     round by themselves (the host sees who is next), and the host presses
//     "Start next round" to let them play.
//   * When a tournament game is over, matches.js calls matchFinished() here. A draw
//     (or both players gone) is simply replayed.
//
// Tournaments live in memory, like matches: a server restart clears them.
//
// Routes (all need a login):
//   GET  /api/tournaments                    -> { tournaments: [...], you: {...} }
//   POST /api/tournaments                    { name, size, code?, spectate? }
//   POST /api/tournaments/join-by-code       { code }
//   POST /api/tournaments/:id/join           { code? } (code only for coded tournaments)
//   POST /api/tournaments/:id/leave
//   POST /api/tournaments/:id/settings       { name?, size?, code?, spectate? } (host)
//   POST /api/tournaments/:id/seed           { players: [names in the wanted order] } (host)
//   POST /api/tournaments/:id/start          (host)
//   POST /api/tournaments/:id/next-round     (host)
//   POST /api/tournaments/:id/ready          -> { matchId } once both players are ready

'use strict';

const crypto = require('crypto');
const express = require('express');
const auth = require('./auth');
const matches = require('./matches');
const profiles = require('./profiles');
const ratings = require('./ratings');

// Only sizes that make a clean bracket: 2, 4, 8, 16 or 32 players. A knockout with
// any other number would have to give somebody a bye (skip a round), and nobody
// should get that.
const SIZES = [2, 4, 8, 16, 32];

const NAME_MAX = 30;
const CODE_MAX = 12;
const MAX_OPEN = 20;                              // open tournaments at once (the list stays short)
const TTL_MS = 6 * 60 * 60 * 1000;                // a tournament nobody touched for 6 hours is dropped
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I

const tournaments = new Map(); // id -> tournament

const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
const now = () => Date.now();

// ---------- SMALL HELPERS ----------

function isPowerOfTwo(n) {
  return Number.isInteger(n) && n >= 2 && (n & (n - 1)) === 0;
}

function cleanName(name, host) {
  const text = String(name === undefined || name === null ? '' : name)
    .replace(/[\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim();
  if (!text) return host + "'s tournament";
  return text.slice(0, NAME_MAX);
}

function cleanCode(raw) {
  const code = String(raw === undefined || raw === null ? '' : raw)
    .toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, CODE_MAX);
  return code || null;
}

function codeTaken(code, exceptId) {
  for (const t of tournaments.values()) {
    if (t.id !== exceptId && t.code === code) return true;
  }
  return false;
}

function newCode(exceptId) {
  let code;
  do {
    code = '';
    for (let i = 0; i < 6; i++) code += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
  } while (codeTaken(code, exceptId));
  return code;
}

// undefined = do not change, null/'' = make it public, 'auto'/true = random code.
function resolveCode(raw, exceptId) {
  if (raw === undefined) return { code: undefined };
  if (raw === null || raw === '') return { code: null };
  const code = raw === 'auto' || raw === true ? newCode(exceptId) : cleanCode(raw);
  if (!code || code.length < 3) return { error: 'A join code needs at least 3 letters or numbers.' };
  if (codeTaken(code, exceptId)) return { error: 'That join code is already used. Pick another one.' };
  return { code };
}

function newSlot(a, b) {
  return { a: a || null, b: b || null, matchId: null, ready: new Set(), winner: null, bye: false };
}

// The whole bracket for a player list: a clean knockout tree. The caller checks
// that the number of players is a power of two, so nobody ever gets a bye.
function buildRounds(players) {
  const p = players.length;
  const rounds = [];
  const first = [];
  for (let i = 0; i < p / 2; i++) first.push(newSlot(players[i * 2], players[i * 2 + 1]));
  rounds.push(first);
  for (let slots = p / 4; slots >= 1; slots /= 2) {
    const round = [];
    for (let i = 0; i < slots; i++) round.push(newSlot());
    rounds.push(round);
  }
  return rounds;
}

function find(id) {
  return tournaments.get(String(id || ''));
}

// The open/running tournament this player is in (a person can only be in one).
function tournamentOf(username) {
  for (const t of tournaments.values()) {
    if (t.status !== 'open' && t.status !== 'running') continue;
    if (t.players.some((p) => same(p, username))) return t;
  }
  return null;
}

// ---------- CREATING, JOINING, SETTINGS ----------

function create(host, rawName, rawSize, options) {
  const size = Number(rawSize);
  if (!SIZES.includes(size)) return { error: 'A tournament has an even number of players, from 2 to 50.', status: 400 };
  const open = [...tournaments.values()].filter((t) => t.status === 'open').length;
  if (open >= MAX_OPEN) return { error: 'Too many open tournaments. Join one or try again later.', status: 429 };

  const opts = options || {};
  const code = resolveCode(opts.code === undefined ? null : opts.code, null);
  if (code.error) return { error: code.error, status: 400 };

  const t = {
    id: crypto.randomBytes(6).toString('hex'),
    name: cleanName(rawName, host),
    host,
    size,
    code: code.code,
    spectate: !(opts.spectate === false || opts.spectate === 'false'),
    status: 'open',              // open -> running -> done
    closed: false,               // the host stopped new players from joining
    players: [],                 // the host only organizes; the players join (seeding order)
    rounds: [],                  // rounds[r] = [ { a, b, matchId, ready, winner, bye } ]
    activeRound: -1,             // the round the host has started (-1 while open)
    champion: null,
    createdAt: now(),
    updatedAt: now(),
  };
  tournaments.set(t.id, t);
  return { tournament: t };
}

function join(id, username, code) {
  const t = find(id);
  if (!t) return { error: 'That tournament no longer exists.', status: 404 };
  if (t.status !== 'open') return { error: 'That tournament has already started.', status: 400 };
  if (t.closed) return { error: 'This tournament is closed: nobody else can join.', status: 400 };
  if (same(t.host, username)) return { error: 'The host organizes the tournament and does not play in it.', status: 400 };
  if (t.players.some((p) => same(p, username))) return { error: 'You are already in this tournament.', status: 400 };
  if (t.players.length >= t.size) return { error: 'That tournament is full.', status: 400 };
  if (t.code && cleanCode(code) !== t.code) return { error: 'This tournament needs its join code.', status: 403 };
  if (tournamentOf(username)) return { error: 'You are already in another tournament. Leave it first.', status: 409 };
  t.players.push(username);
  t.updatedAt = now();
  return { tournament: t };
}

function joinByCode(rawCode, username) {
  const code = cleanCode(rawCode);
  if (!code) return { error: 'Enter a join code first.', status: 400 };
  const t = [...tournaments.values()].find((x) => x.status === 'open' && x.code === code);
  if (!t) return { error: 'No open tournament with that code.', status: 404 };
  return join(t.id, username, code);
}

function leave(id, username) {
  const t = find(id);
  if (!t) return { error: 'That tournament no longer exists.', status: 404 };
  if (t.status !== 'open') return { error: 'You cannot leave after the tournament has started.', status: 400 };
  const index = t.players.findIndex((p) => same(p, username));
  if (index === -1) return { error: 'You are not in this tournament.', status: 400 };
  t.players.splice(index, 1);
  t.updatedAt = now();
  if (t.players.length === 0 && !t.bots) tournaments.delete(t.id);
  return { ok: true };
}

// The host removes a player (a bot too) while the tournament is open.
function kick(id, username, target) {
  const t = find(id);
  if (!t) return { error: 'That tournament no longer exists.', status: 404 };
  if (!same(t.host, username)) return { error: 'Only the host can remove players.', status: 403 };
  if (t.status !== 'open') return { error: 'Players can only be removed before the tournament starts.', status: 400 };
  const index = t.players.findIndex((p) => same(p, target));
  if (index === -1) return { error: 'That player is not in this tournament.', status: 404 };
  const [removed] = t.players.splice(index, 1);
  if (t.bots) t.bots.delete(removed);
  t.updatedAt = now();
  return { tournament: t };
}

// Closing the entry stops new players from joining; the host can then start with
// whoever is there (at least 2). Reopening allows joins again.
function setClosed(id, username, closed) {
  const t = find(id);
  if (!t) return { error: 'That tournament no longer exists.', status: 404 };
  if (!same(t.host, username)) return { error: 'Only the host can close the tournament.', status: 403 };
  if (t.status !== 'open') return { error: 'That tournament has already started.', status: 400 };
  const want = Boolean(closed);
  if (want && t.players.length < 2) return { error: 'At least 2 players are needed.', status: 400 };
  t.closed = want;
  t.updatedAt = now();
  return { tournament: t };
}

function remove(id, username) {
  const t = find(id);
  if (!t) return { error: 'That tournament no longer exists.', status: 404 };
  if (!same(t.host, username)) return { error: 'Only the host can delete the tournament.', status: 403 };
  tournaments.delete(t.id);
  return { ok: true };
}

// The host can change everything that only matters before the first game.
function update(id, username, changes) {
  const t = find(id);
  if (!t) return { error: 'That tournament no longer exists.', status: 404 };
  if (!same(t.host, username)) return { error: 'Only the host can change the settings.', status: 403 };
  if (t.status !== 'open') return { error: 'The settings cannot be changed after the tournament has started.', status: 400 };
  const body = changes && typeof changes === 'object' ? changes : {};

  if (body.name !== undefined) t.name = cleanName(body.name, t.host);
  if (body.size !== undefined) {
    const size = Number(body.size);
    if (!SIZES.includes(size)) return { error: 'A tournament has an even number of players, from 2 to 50.', status: 400 };
    if (size < t.players.length) return { error: 'There are already ' + t.players.length + ' players in it.', status: 400 };
    t.size = size;
  }
  if (Object.prototype.hasOwnProperty.call(body, 'code')) {
    const code = resolveCode(body.code, t.id);
    if (code.error) return { error: code.error, status: 400 };
    t.code = code.code;
  }
  if (body.spectate !== undefined) t.spectate = !(body.spectate === false || body.spectate === 'false');

  t.updatedAt = now();
  return { tournament: t };
}

// The host drags the players into another order on the page; this saves that order.
function seed(id, username, order) {
  const t = find(id);
  if (!t) return { error: 'That tournament no longer exists.', status: 404 };
  if (!same(t.host, username)) return { error: 'Only the host can change the seeding.', status: 403 };
  if (t.status !== 'open') return { error: 'The seeding is fixed after the tournament has started.', status: 400 };
  if (!Array.isArray(order) || order.length !== t.players.length) {
    return { error: 'The player list changed. Try again.', status: 400 };
  }
  const byKey = new Map(t.players.map((p) => [p.toLowerCase(), p]));
  const next = [];
  for (const raw of order) {
    const player = byKey.get(String(raw).toLowerCase());
    if (!player || next.includes(player)) return { error: 'That is not a valid order of the players.', status: 400 };
    next.push(player);
  }
  t.players = next;
  t.updatedAt = now();
  return { tournament: t };
}

// ---------- STARTING AND PLAYING ----------

function isBot(t, username) {
  return Boolean(t.bots && t.bots.has(username));
}

// A demo helper for the host: fill the empty places with bot players so the page can
// be looked at (and clicked through) without real people. Bots never get a game:
// bot vs bot gets a random winner, a bot against a person always loses.
function fillBots(id, username) {
  const t = find(id);
  if (!t) return { error: 'That tournament no longer exists.', status: 404 };
  if (!same(t.host, username)) return { error: 'Only the host can add bots.', status: 403 };
  if (t.status !== 'open') return { error: 'Bots can only join before the tournament starts.', status: 400 };
  if (t.closed) return { error: 'The entry is closed.', status: 400 };
  if (t.players.length >= t.size) return { error: 'The tournament is already full.', status: 400 };
  t.bots = t.bots || new Set();
  t.demo = true;
  let n = t.bots.size + 1;
  while (t.players.length < t.size) {
    let name = 'Bot ' + n++;
    while (t.players.includes(name)) name = 'Bot ' + n++;
    t.players.push(name);
    t.bots.add(name);
  }
  t.updatedAt = now();
  return { tournament: t };
}

// Resolves the matches of the active round that have a bot in them.
function resolveBots(t) {
  const round = t.rounds[t.activeRound];
  if (!round) return;
  let changed = false;
  for (const s of round) {
    if (s.winner || !s.a || !s.b || s.matchId) continue;
    const aBot = isBot(t, s.a);
    const bBot = isBot(t, s.b);
    if (!aBot && !bBot) continue;
    s.winner = aBot && bBot ? (Math.random() < 0.5 ? s.a : s.b) : (aBot ? s.b : s.a);
    changed = true;
  }
  if (changed) sync(t);
}

function start(id, username) {
  const t = find(id);
  if (!t) return { error: 'That tournament no longer exists.', status: 404 };
  if (!same(t.host, username)) return { error: 'Only the host can start the tournament.', status: 403 };
  if (t.status !== 'open') return { error: 'That tournament has already started.', status: 400 };
  if (t.players.length < 2) return { error: 'At least 2 players are needed.', status: 400 };
  if (!isPowerOfTwo(t.players.length)) {
    return { error: 'A tournament needs 2, 4, 8, 16 or 32 players, so nobody gets a bye.', status: 400 };
  }
  if (!t.closed && t.players.length !== t.size) {
    return { error: 'Waiting for more players (' + t.players.length + '/' + t.size + ') \u2014 or close the entry and start.', status: 400 };
  }
  t.status = 'running';
  // Draw the WHOLE bracket now, sized to the exact number of players.
  t.rounds = buildRounds(t.players);
  t.activeRound = 0;
  t.updatedAt = now();
  resolveBots(t);              // a demo tournament with bots can move at once
  return { tournament: t };
}

// The host starts the next round once the current one is completely played.
function nextRound(id, username) {
  const t = find(id);
  if (!t) return { error: 'That tournament no longer exists.', status: 404 };
  if (!same(t.host, username)) return { error: 'Only the host can start the next round.', status: 403 };
  if (t.status !== 'running') return { error: 'That tournament is not running.', status: 400 };
  const round = t.rounds[t.activeRound];
  if (!round || !round.every((s) => s.winner)) return { error: 'The current round is not finished yet.', status: 400 };
  if (!t.rounds[t.activeRound + 1]) return { error: 'That was the final: the tournament is over.', status: 400 };
  t.activeRound++;
  t.updatedAt = now();
  resolveBots(t);
  return { tournament: t };
}

// Both players of a match in the active round must press Ready; the game is created then.
function ready(id, username) {
  const t = find(id);
  if (!t) return { error: 'That tournament no longer exists.', status: 404 };
  if (t.status !== 'running') return { error: 'That tournament is not running.', status: 400 };

  const round = t.rounds[t.activeRound];
  let slot = null;
  for (const s of round || []) {
    if (s.a && s.b && !s.winner && (same(s.a, username) || same(s.b, username))) slot = s;
  }
  if (!slot) return { error: 'You have no match in this round (you may be out, or waiting for the host).', status: 400 };
  if (slot.matchId) return { matchId: slot.matchId };

  const opponent = same(slot.a, username) ? slot.b : slot.a;
  const busyMe = matches.currentMatchFor(username);
  if (busyMe) return { error: 'You are already in a match. Finish it first.', status: 409 };
  const busyOther = matches.currentMatchFor(opponent);
  if (busyOther) return { error: opponent + ' is still in another match. Try again in a moment.', status: 409 };

  slot.ready.add(username);
  t.updatedAt = now();
  if (!slot.ready.has(slot.a) || !slot.ready.has(slot.b)) return { tournament: t, matchId: null };

  const m = matches.createTournamentMatch(slot.a, slot.b, t.id, t.spectate);
  slot.matchId = m.id;
  t.updatedAt = now();
  return { tournament: t, matchId: m.id };
}

// Fills the winners of a finished round into the next one (or ends the tournament).
// Called after every finished game; filling twice writes the same names.
function sync(t) {
  const r = t.activeRound;
  const round = t.rounds[r];
  if (!round || !round.every((s) => s.winner)) return;
  const next = t.rounds[r + 1];
  if (!next) {
    t.status = 'done';
    t.champion = round[0].winner;
    t.updatedAt = now();
    return;
  }
  round.forEach((slot, i) => {
    const target = next[Math.floor(i / 2)];
    if (i % 2 === 0) target.a = slot.winner;
    else target.b = slot.winner;
  });
}

// matches.js calls this from finish() for every finished tournament game.
function matchFinished(m) {
  const t = tournaments.get(m.tournamentId);
  if (!t || t.status !== 'running') return;
  let slot = null;
  for (const round of t.rounds) for (const s of round) if (s.matchId === m.id) slot = s;
  if (!slot || slot.winner) return;

  const winnerName = m.winner ? m.players[m.winner] : null;
  if (!winnerName) {
    // Draw (full board) or both players gone: play the same pairing again.
    slot.matchId = null;
    slot.ready.clear();
    t.updatedAt = now();
    return;
  }
  slot.winner = winnerName;
  t.updatedAt = now();
  sync(t);
}

// ---------- WHAT THE PAGE SEES ----------

// Names counted from the final backwards: the last round is the final, then the
// semifinal and so on. This is right for every size, also with byes.
const ROUND_NAMES = ['Final', 'Semifinal', 'Quarterfinal', 'Round of 16', 'Round of 32', 'Round of 64'];
function roundNameFor(roundCount, index) {
  const fromEnd = roundCount - 1 - index;
  return ROUND_NAMES[fromEnd] || 'Round of ' + Math.pow(2, fromEnd + 1);
}
function roundName(t, index) {
  return roundNameFor(t.rounds.length, index);
}

function person(name) {
  return { username: name, avatar: profiles.getAvatar(name), elo: ratings.get(name).elo };
}

function matchView(t, s, me) {
  return {
    a: s.a, b: s.b,
    aAvatar: s.a ? profiles.getAvatar(s.a) : null,
    bAvatar: s.b ? profiles.getAvatar(s.b) : null,
    aElo: s.a ? ratings.get(s.a).elo : null,
    bElo: s.b ? ratings.get(s.b).elo : null,
    winner: s.winner,
    bye: s.bye,
    aBot: s.a ? isBot(t, s.a) : false,
    bBot: s.b ? isBot(t, s.b) : false,
    live: Boolean(s.matchId) && !s.winner,
    matchId: s.matchId || null,
    watch: Boolean(s.matchId) && !s.winner && t.spectate,
    readyA: s.a ? s.ready.has(s.a) : false,
    readyB: s.b ? s.ready.has(s.b) : false,
    mine: same(s.a, me) || same(s.b, me),
  };
}

function view(t, me) {
  const inIt = t.players.some((p) => same(p, me));
  const isHost = same(t.host, me);
  const rounds = t.rounds.map((round, r) => ({
    name: roundName(t, r),
    started: r <= t.activeRound,
    active: r === t.activeRound && t.status === 'running',
    done: round.every((s) => s.winner),
    matches: round.map((s) => matchView(t, s, me)),
  }));

  // Before it starts: the chart of the configured size, with the joined players in
  // seeding order and open places after them. The host drags names inside it.
  let previewRounds = [];
  if (t.status === 'open' && t.size >= 2) {
    const padded = t.players.slice();
    while (padded.length < t.size) padded.push(null);
    const built = buildRounds(padded);
    previewRounds = built.map((round, r) => ({
      name: roundNameFor(built.length, r),
      started: false,
      active: false,
      done: false,
      matches: round.map((s) => matchView(t, s, me)),
    }));
  }

  let lost = false;
  let mySlot = null;
  if (t.status === 'running') {
    t.rounds.forEach((round) => round.forEach((s) => {
      if ((same(s.a, me) || same(s.b, me)) && s.winner && !same(s.winner, me)) lost = true;
    }));
    const active = t.rounds[t.activeRound] || [];
    mySlot = active.find((s) => s.a && s.b && !s.winner && (same(s.a, me) || same(s.b, me))) || null;
  }
  const eliminated = inIt && t.status === 'running' && lost;

  return {
    id: t.id,
    name: t.name,
    host: t.host,
    size: t.size,
    code: inIt || isHost ? t.code : null,
    spectate: t.spectate,
    status: t.status,
    closed: Boolean(t.closed),
    playerCount: t.players.length,
    players: t.players.map((p) => ({ ...person(p), bot: isBot(t, p) })),
    demo: Boolean(t.demo),
    rounds,
    activeRound: t.status === 'open' ? -1 : t.activeRound,
    previewRounds,
    roundDone: t.status === 'running' && Boolean(t.rounds[t.activeRound]) && t.rounds[t.activeRound].every((s) => s.winner),
    champion: t.champion,
    createdAt: t.createdAt,
    you: {
      in: inIt,
      host: same(t.host, me),
      eliminated,
      waiting: inIt && t.status === 'running' && !lost && !mySlot,
      canReady: Boolean(mySlot && !mySlot.matchId),
      champion: Boolean(t.champion) && same(t.champion, me),
      opponent: mySlot ? (same(mySlot.a, me) ? mySlot.b : mySlot.a) : null,
      ready: mySlot ? mySlot.ready.has(me) : false,
      matchId: mySlot && mySlot.matchId ? mySlot.matchId : null,
    },
    canJoin: t.status === 'open' && !t.closed && t.players.length < t.size && !inIt && !isHost && !tournamentOf(me),
    canStart: isHost && t.status === 'open' && t.players.length >= 2 && (t.closed || t.players.length === t.size),
    canStartNext: same(t.host, me) && t.status === 'running' &&
      Boolean(t.rounds[t.activeRound]) && t.rounds[t.activeRound].every((s) => s.winner) &&
      Boolean(t.rounds[t.activeRound + 1]),
  };
}

// The full list for the Tournament tab: running first, then open, then finished.
// Tournaments with a join code stay hidden until you are in them.
function list(me) {
  const order = { running: 0, open: 1, done: 2 };
  return [...tournaments.values()]
    .filter((t) => !t.code || same(t.host, me) || t.players.some((p) => same(p, me)))
    .sort((a, b) => (order[a.status] - order[b.status]) || (b.updatedAt - a.updatedAt))
    .map((t) => view(t, me));
}

// What a profile card shows about this player's tournaments: how many they played,
// how many they won, and where they are (or went out) in each one.
function historyFor(username) {
  const entries = [];
  for (const t of tournaments.values()) {
    if (t.demo) continue;                            // bot-filled tournaments are only for looking at
    if (!t.players.some((p) => same(p, username))) continue;
    let reached = -1;
    let lost = false;
    let playing = false;
    t.rounds.forEach((round, r) => {
      for (const s of round) {
        if (!same(s.a, username) && !same(s.b, username)) continue;
        reached = Math.max(reached, r);
        if (s.winner) { if (!same(s.winner, username)) lost = true; }
        else if (s.a && s.b) playing = true;
      }
    });
    let result;
    if (t.status === 'open') result = 'joined';
    else if (t.status === 'done') result = same(t.champion, username) ? 'champion' : 'eliminated';
    else result = lost ? 'eliminated' : playing ? 'playing' : 'waiting';
    entries.push({
      id: t.id,
      name: t.name,
      size: t.size,
      status: t.status,
      result,
      round: reached >= 0 ? roundName(t, reached) : null,
      champion: t.status === 'done' && same(t.champion, username),
      at: t.updatedAt,
    });
  }
  entries.sort((a, b) => b.at - a.at);
  return {
    played: entries.length,
    championships: entries.filter((e) => e.champion).length,
    entries: entries.slice(0, 8),
  };
}

// ---------- CLEANUP ----------

function prune() {
  const at = now();
  for (const [id, t] of tournaments) {
    if (at - t.updatedAt > TTL_MS) tournaments.delete(id);
  }
}
setInterval(prune, 5 * 60 * 1000).unref();

// ---------- ROUTES ----------

const router = express.Router();
router.use('/api/tournaments', auth.requireAuth);

function reply(res, result, key) {
  if (result.error) return res.status(result.status || 400).json({ error: result.error });
  if (result.matchId) return res.json({ tournament: view(result.tournament, res.locals.me), matchId: result.matchId });
  if (key) return res.json({ [key]: view(result[key], res.locals.me) });
  res.json({ ok: true });
}

// A tiny wrapper so every route knows who is asking (the view differs per player).
function route(handler) {
  return (req, res) => {
    res.locals.me = req.session.user.username;
    const result = handler(req, res.locals.me, req.params || {}, req.body || {});
    if (result !== undefined) reply(res, result, result.tournament ? 'tournament' : undefined);
  };
}

router.get('/api/tournaments', (req, res) => {
  const me = req.session.user.username;
  res.json({ tournaments: list(me), you: { username: me } });
});

router.post('/api/tournaments', route((req, me, params, body) =>
  create(me, body.name, body.size === undefined ? 4 : body.size, body)));

router.post('/api/tournaments/join-by-code', route((req, me, params, body) =>
  joinByCode(body.code, me)));

router.post('/api/tournaments/:id/join', route((req, me, params, body) =>
  join(params.id, me, body.code)));

router.post('/api/tournaments/:id/kick', route((req, me, params, body) =>
  kick(params.id, me, body.username)));

router.post('/api/tournaments/:id/close', route((req, me, params, body) =>
  setClosed(params.id, me, body.closed)));

router.post('/api/tournaments/:id/delete', route((req, me, params) =>
  remove(params.id, me)));

router.post('/api/tournaments/:id/leave', route((req, me, params) =>
  leave(params.id, me)));

router.post('/api/tournaments/:id/settings', route((req, me, params, body) =>
  update(params.id, me, body)));

router.post('/api/tournaments/:id/seed', route((req, me, params, body) =>
  seed(params.id, me, body.players)));

router.post('/api/tournaments/:id/bots', route((req, me, params) =>
  fillBots(params.id, me)));

router.post('/api/tournaments/:id/start', route((req, me, params) =>
  start(params.id, me)));

router.post('/api/tournaments/:id/next-round', route((req, me, params) =>
  nextRound(params.id, me)));

router.post('/api/tournaments/:id/ready', route((req, me, params) =>
  ready(params.id, me)));

// Throw away every in-memory tournament (used by the restart in maintenance mode).
function resetAll() { tournaments.clear(); }

module.exports = {
  router, create, join, joinByCode, leave, kick, setClosed, remove, update, seed, fillBots,
  start, nextRound, ready, matchFinished, view, list, historyFor, tournamentOf, resetAll, SIZES, NAME_MAX, CODE_MAX,
};
