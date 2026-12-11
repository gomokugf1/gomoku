// server/anticheat.js
// Looks for signs that a player gets help from an engine. It never bans anybody by
// itself: it only FLAGS games and players, and an admin looks at them (admin.html)
// and decides. No website can prove that somebody uses an engine, so every flag is
// a reason to look closer, not proof.
//
// What is checked (ranked and tournament games between two people, never the computer):
//   steady-timing    the player used almost the same time on every move. People answer
//                    easy moves fast and think long about hard ones; somebody who copies
//                    moves from an engine often has a very even rhythm.
//   no-fast-forced   when the opponent made a four (there is only ONE move that does not
//                    lose), people block at once. Somebody who first asks an engine takes
//                    as long for those as for every other move.
//   left-tab         the player left the game tab/window during their own turn again and
//                    again (to look something up?). The browser reports it, so a clever
//                    cheater can hide it, but it catches the simple cases.
//   elo-jump         the player gained a lot of Elo in a short time.
//   upset-streak     several wins in a row against players rated far above them.
//   reports          opponents pressed "Report" after a game.
//
// Every player gets a suspicion SCORE from the last 30 days, so the admin page can show
// the most suspicious players first, with the reasons and a replay of every game.
//
// Kept in data/anticheat.json, or in PostgreSQL (table anticheat_state) with DATABASE_URL.
//
// Routes:
//   POST /api/match/:id/away            { away: true|false }  (a player's own browser)
//   POST /api/match/:id/report          { reason, text? }     (a player reports the opponent)
//   GET  /api/anticheat/overview        admins: suspicious players + reports
//   GET  /api/anticheat/player/:name    admins: one player's games, flags and reports
//   GET  /api/anticheat/game/:id        admins: one game with every move (for the replay)
//   POST /api/anticheat/reports/:id/handled   admins: a report has been looked at

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const auth = require('./auth');
const rules = require('./rules');
const ratings = require('./ratings');
const matches = require('./matches');
const moderation = require('./moderation');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'anticheat.json');
const pool = process.env.DATABASE_URL ? require('./db').getPool() : null;

const KEEP_GAMES = 2000;                  // oldest games are dropped after this many
const KEEP_REPORTS = 1000;
const WINDOW_MS = 30 * 24 * 60 * 60 * 1000; // the score looks at the last 30 days
const DAY_MS = 24 * 60 * 60 * 1000;

// ---------- THE LIMITS (one place, easy to tune) ----------

const LIMITS = {
  skipOpeningMoves: 2,      // the first moves of a player are fast for everybody
  minMovesForTiming: 10,    // fewer own moves than this: too little to say anything
  steadyMaxCv: 0.3,         // spread of the thinking times (std / mean) below this is "very even"
  steadyMinMeanMs: 1500,    // ... but only when the player really thinks (instant blitz is normal)
  steadyMaxMeanMs: 45000,
  forcedMinCount: 3,        // at least this many forced moves to judge them
  forcedMinNormalMs: 2000,  // the player's normal moves must take at least this long
  forcedRatio: 0.75,        // forced moves take >= 75 % of a normal move: no speed-up at all
  awayMinTurns: 3,          // left the tab in at least 3 of their turns ...
  awayMinShare: 0.2,        // ... and in at least 20 % of their moves
  eloJumpPoints: 200,       // gained this much Elo ... (new players move 48 a game, so 150 came too easily)
  eloJumpWindowMs: DAY_MS,  // ... within 24 hours
  upsetGap: 150,            // an "upset" = a win against somebody rated this much higher
  upsetStreak: 3,           // this many upsets in a row
};

// How much each sign adds to the score (and the most one kind can add).
const WEIGHTS = {
  'steady-timing': { each: 2, max: 6 },
  'no-fast-forced': { each: 2, max: 6 },
  'left-tab': { each: 1, max: 4 },
  'elo-jump': { each: 3, max: 3 },
  'upset-streak': { each: 3, max: 3 },
  reports: { each: 1, max: 5 },           // one per different reporter
};

const FLAG_TEXT = {
  'steady-timing': 'Almost the same thinking time on every move',
  'no-fast-forced': 'Not faster on forced moves (blocking a four)',
  'left-tab': 'Left the game tab during own turn many times',
  'elo-jump': 'Big Elo gain in 24 hours',
  'upset-streak': 'Win streak against much stronger players',
  reports: 'Reported by opponents',
};

const REPORT_REASONS = { engine: 'Engine / cheating', abuse: 'Rude or abusive', other: 'Something else' };

// ---------- STORAGE ----------

const state = { version: 1, games: [], reports: [] };

function load() {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e; // a broken file must not silently become empty
    return;
  }
  fromObject(data);
}

function fromObject(data) {
  state.games = Array.isArray(data && data.games) ? data.games : [];
  state.reports = Array.isArray(data && data.reports) ? data.reports : [];
}

let saveTimer = null;
let dbQueue = Promise.resolve();

// Writes are bundled: at most one write every 2 seconds.
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    writeNow();
  }, 2000);
  if (saveTimer.unref) saveTimer.unref();
}

function writeNow() {
  const json = JSON.stringify({ version: 1, games: state.games, reports: state.reports });
  if (pool) {
    dbQueue = dbQueue.then(() => pool.query(
      `INSERT INTO anticheat_state (id, data, updated_at) VALUES (1, $1, $2)
       ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
      [json, Date.now()],
    )).catch((e) => console.error('anticheat: database write failed:', e.message));
    return dbQueue;
  }
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, json, { mode: 0o600 });
    fs.renameSync(tmp, FILE); // write-then-rename, so a crash cannot corrupt it
  } catch (e) {
    console.error('anticheat: could not save', FILE + ':', e.message);
  }
  return Promise.resolve();
}

// Called before the server listens: creates the table and loads the data.
async function init() {
  if (!pool) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS anticheat_state (
    id         SMALLINT PRIMARY KEY,
    data       JSONB NOT NULL,
    updated_at BIGINT NOT NULL)`);
  const { rows } = await pool.query('SELECT data FROM anticheat_state WHERE id = 1');
  if (rows[0]) fromObject(rows[0].data);
}

// The server stops: write what is waiting.
function flush() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  return writeNow();
}

if (!pool) load();

// ---------- SMALL MATH ----------

function median(list) {
  if (!list.length) return 0;
  const s = [...list].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function meanOf(list) {
  return list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0;
}

function cvOf(list) {
  const mean = meanOf(list);
  if (!mean) return 0;
  const variance = meanOf(list.map((x) => (x - mean) * (x - mean)));
  return Math.sqrt(variance) / mean;
}

const DIRECTIONS = [[0, 1], [1, 0], [1, 1], [1, -1]];

// Does `color` have a square that wins at once, on a line through (row, col)?
// (Used right after the opponent's move: that is where a new four appears.)
function hasWinningSquareNear(board, row, col, color) {
  for (const [dr, dc] of DIRECTIONS) {
    for (let step = -4; step <= 4; step++) {
      if (step === 0) continue;
      const r = row + dr * step;
      const c = col + dc * step;
      if (r < 0 || c < 0 || r >= rules.SIZE || c >= rules.SIZE || board[r][c] !== '') continue;
      board[r][c] = color;
      const wins = rules.findFive(board, r, c, color);
      board[r][c] = '';
      if (wins) return true;
    }
  }
  return false;
}

// ---------- THE CHECKS (pure functions, tested in test/anticheat.test.js) ----------

// moves: [[row, col, 'b'|'w', ms], ...] in the order they were played.
// Returns, for one colour, the thinking times split into forced and normal moves.
function timesFor(moves, colorLetter) {
  const board = rules.createBoard();
  const normal = [];
  const forced = [];
  let own = 0;
  let last = null;
  for (const [row, col, letter, ms] of moves) {
    const color = letter === 'b' ? 'black' : 'white';
    if (letter === colorLetter) {
      own++;
      // Forced: the opponent's last stone made a four, so there is exactly one move to play.
      const isForced = Boolean(last) && hasWinningSquareNear(board, last.row, last.col, last.color);
      if (own > LIMITS.skipOpeningMoves) (isForced ? forced : normal).push(Number(ms) || 0);
    }
    board[row][col] = color;
    last = { row, col, color };
  }
  return { own, normal, forced };
}

// Flags for one player in one game. away: { events, ms, turns } from the browser (or null).
function analyzePlayer(moves, colorLetter, away) {
  const t = timesFor(moves, colorLetter);
  const all = t.normal.concat(t.forced);
  const result = {
    moves: t.own,
    medianMs: Math.round(median(all)),
    cv: Math.round(cvOf(all) * 100) / 100,
    forcedMoves: t.forced.length,
    forcedMedianMs: Math.round(median(t.forced)),
    normalMedianMs: Math.round(median(t.normal)),
    awayTurns: away && Array.isArray(away.turns) ? away.turns.length : 0,
    awayMs: away ? Math.round(Number(away.ms) || 0) : 0,
    flags: [],
  };

  if (all.length >= LIMITS.minMovesForTiming) {
    const mean = meanOf(all);
    if (mean >= LIMITS.steadyMinMeanMs && mean <= LIMITS.steadyMaxMeanMs && cvOf(all) < LIMITS.steadyMaxCv) {
      result.flags.push('steady-timing');
    }
  }

  if (t.forced.length >= LIMITS.forcedMinCount && t.normal.length >= 5) {
    const normalMed = median(t.normal);
    if (normalMed >= LIMITS.forcedMinNormalMs && median(t.forced) >= LIMITS.forcedRatio * normalMed) {
      result.flags.push('no-fast-forced');
    }
  }

  if (result.awayTurns >= LIMITS.awayMinTurns && t.own > 0 && result.awayTurns / t.own >= LIMITS.awayMinShare) {
    result.flags.push('left-tab');
  }
  return result;
}

// Player-level signs from the rated games (oldest first, as ratings.gamesFor gives them).
function analyzeResults(username, games, now) {
  const key = String(username).toLowerCase();
  const flags = [];
  const at = Number(now) || Date.now();
  let jump = 0;
  let streak = 0;
  let bestStreak = 0;
  for (const g of games) {
    const isBlack = g.black.toLowerCase() === key;
    const before = isBlack ? g.blackBefore : g.whiteBefore;
    const after = isBlack ? g.blackAfter : g.whiteAfter;
    const oppBefore = isBlack ? g.whiteBefore : g.blackBefore;
    const won = isBlack ? g.score === 1 : g.score === 0;
    if (at - Date.parse(g.at) <= LIMITS.eloJumpWindowMs) jump += after - before;
    if (won && oppBefore - before >= LIMITS.upsetGap) {
      streak++;
      bestStreak = Math.max(bestStreak, streak);
    } else {
      streak = 0;
    }
  }
  if (jump >= LIMITS.eloJumpPoints) flags.push('elo-jump');
  if (bestStreak >= LIMITS.upsetStreak) flags.push('upset-streak');
  return { eloGain24h: jump, upsetStreak: bestStreak, flags };
}

// The score from all signs. counts: { 'steady-timing': 2, reports: 1, ... }
function scoreOf(counts) {
  let score = 0;
  for (const [name, w] of Object.entries(WEIGHTS)) {
    score += Math.min(w.max, (counts[name] || 0) * w.each);
  }
  return score;
}

function levelOf(score) {
  if (score >= 6) return 'high';
  if (score >= 3) return 'medium';
  if (score > 0) return 'low';
  return 'none';
}

// ---------- RECORDING ----------

// Called by matches.js every time a game ends.
function recordGame(m) {
  if (!m || m.bot || (!m.ranked && !m.tournamentId)) return null;   // casual games are not checked
  const black = m.players && m.players.black;
  const white = m.players && m.players.white;
  if (!black || !white || !Array.isArray(m.history) || m.history.length === 0) return null;
  const matchKey = m.id + ':' + m.gameNo;
  if (state.games.some((g) => g.matchKey === matchKey)) return null;  // finish() can run twice

  const moves = m.history.map((mv) => [mv[0], mv[1], mv[2], Math.round(mv[3])]);
  const away = m.away || {};
  const game = {
    id: crypto.randomBytes(6).toString('hex'),
    matchKey,
    at: new Date(m.endedAt || Date.now()).toISOString(),
    ranked: Boolean(m.ranked),
    tournament: Boolean(m.tournamentId),
    black,
    white,
    winner: m.winner || null,
    endReason: m.endReason || null,
    elo: m.ranked && m.eloAfter ? {
      [black]: m.eloAfter[black] || null,
      [white]: m.eloAfter[white] || null,
    } : null,
    moves,
    analysis: {
      black: analyzePlayer(moves, 'b', away[black]),
      white: analyzePlayer(moves, 'w', away[white]),
    },
  };
  state.games.push(game);
  if (state.games.length > KEEP_GAMES) state.games.splice(0, state.games.length - KEEP_GAMES);
  save();
  return game;
}

function addReport(reporter, info, reason, text) {
  const report = {
    id: crypto.randomBytes(6).toString('hex'),
    at: new Date().toISOString(),
    reporter,
    target: info.target,
    reason: REPORT_REASONS[reason] ? reason : 'other',
    text: String(text || '').replace(/\s+/g, ' ').trim().slice(0, 500),
    matchId: info.matchId,
    gameNo: info.gameNo,
    ranked: info.ranked,
    handled: false,
    handledBy: null,
    handledAt: null,
  };
  state.reports.push(report);
  if (state.reports.length > KEEP_REPORTS) state.reports.splice(0, state.reports.length - KEEP_REPORTS);
  save();
  return report;
}

// ---------- SUMMARIES FOR THE ADMIN PAGE ----------

function sameName(a, b) { return String(a).toLowerCase() === String(b).toLowerCase(); }

function colorIn(game, username) {
  if (sameName(game.black, username)) return 'black';
  if (sameName(game.white, username)) return 'white';
  return null;
}

// Everything about one player in the last 30 days.
function playerSummary(username, now) {
  const at = Number(now) || Date.now();
  const since = at - WINDOW_MS;
  const counts = {};
  let games = 0;
  let lastFlagAt = null;
  for (const g of state.games) {
    if (Date.parse(g.at) < since) continue;
    const color = colorIn(g, username);
    if (!color) continue;
    games++;
    const a = g.analysis && g.analysis[color];
    for (const f of (a && a.flags) || []) {
      counts[f] = (counts[f] || 0) + 1;
      if (!lastFlagAt || g.at > lastFlagAt) lastFlagAt = g.at;
    }
  }
  const results = analyzeResults(username, ratings.gamesFor(username, since), at);
  for (const f of results.flags) counts[f] = (counts[f] || 0) + 1;

  const reports = state.reports.filter((r) => sameName(r.target, username) && Date.parse(r.at) >= since);
  const openReports = reports.filter((r) => !r.handled);
  counts.reports = new Set(openReports.map((r) => r.reporter.toLowerCase())).size;

  const score = scoreOf(counts);
  return {
    username,
    games,
    counts,
    score,
    level: levelOf(score),
    eloGain24h: results.eloGain24h,
    upsetStreak: results.upsetStreak,
    reports: reports.length,
    openReports: openReports.length,
    lastFlagAt,
  };
}

// Every player that shows up in a checked game or a report.
function knownPlayers() {
  const names = new Map();
  const add = (n) => { if (n && !names.has(n.toLowerCase())) names.set(n.toLowerCase(), n); };
  for (const g of state.games) { add(g.black); add(g.white); }
  for (const r of state.reports) add(r.target);
  return [...names.values()];
}

function gameSummary(g, username) {
  const color = username ? colorIn(g, username) : null;
  const opp = color === 'black' ? g.white : color === 'white' ? g.black : null;
  const result = !g.winner ? 'draw' : (color ? (g.winner === color ? 'win' : 'loss') : g.winner);
  return {
    id: g.id,
    at: g.at,
    ranked: g.ranked,
    tournament: g.tournament,
    black: g.black,
    white: g.white,
    color,
    opponent: opp,
    result,
    endReason: g.endReason,
    moves: g.moves.length,
    flags: color ? ((g.analysis && g.analysis[color] && g.analysis[color].flags) || []) : [],
    opponentFlags: color ? ((g.analysis && g.analysis[color === 'black' ? 'white' : 'black'].flags) || []) : [],
  };
}

function reportView(r) {
  return { ...r, reasonText: REPORT_REASONS[r.reason] || r.reason };
}

// ---------- ROUTES ----------

const router = express.Router();

// A player's browser: "I left the game tab" / "I am back". Only the player's own
// turn counts, and the server's clock decides how long they were away.
router.post('/api/match/:id/away', auth.requireAuth, (req, res) => {
  const error = matches.recordAway(req.params.id, req.session.user.username, Boolean(req.body && req.body.away));
  if (error) return res.status(403).json({ error });
  res.json({ ok: true });
});

const reportTimes = new Map(); // reporter -> [times]

router.post('/api/match/:id/report', auth.requireAuth, (req, res) => {
  const me = req.session.user.username;
  const info = matches.reportTarget(req.params.id, me);
  if (info.error) return res.status(info.status).json({ error: info.error });

  const now = Date.now();
  const recent = (reportTimes.get(me) || []).filter((t) => now - t < DAY_MS);
  if (recent.length >= 10) return res.status(429).json({ error: 'You have sent a lot of reports today. Please try again tomorrow.' });
  const twice = state.reports.some((r) => sameName(r.reporter, me) && sameName(r.target, info.target) &&
    r.matchId === info.matchId && r.gameNo === info.gameNo);
  if (twice) return res.status(409).json({ error: 'You have already reported ' + info.target + ' for this game. Thank you!' });

  const reason = req.body && typeof req.body.reason === 'string' ? req.body.reason : 'other';
  addReport(me, info, reason, req.body && req.body.text);
  recent.push(now);
  reportTimes.set(me, recent);
  res.json({ ok: true, message: 'Thank you. The admins will look at ' + info.target + '.' });
});

const admin = express.Router();
admin.use('/api/anticheat', moderation.adminOnly);

admin.get('/api/anticheat/overview', (req, res) => {
  const now = Date.now();
  const players = knownPlayers().map((name) => {
    const s = playerSummary(name, now);
    return { ...s, elo: ratings.get(name).elo, banned: moderation.isBanned(name), admin: moderation.isAdmin(name) };
  }).filter((p) => p.score > 0 || p.openReports > 0)
    .sort((a, b) => (b.score - a.score) || (b.openReports - a.openReports) || a.username.localeCompare(b.username));
  const reports = [...state.reports].reverse().slice(0, 100).map(reportView);
  res.json({
    players,
    reports,
    openReports: state.reports.filter((r) => !r.handled).length,
    checkedGames: state.games.length,
    flagText: FLAG_TEXT,
    limits: LIMITS,
  });
});

admin.get('/api/anticheat/player/:name', async (req, res, next) => {
  try {
    const user = await auth.lookupUser(String(req.params.name || ''));
    const name = user ? user.username : String(req.params.name || '');
    const games = state.games.filter((g) => colorIn(g, name)).slice(-200).reverse().map((g) => gameSummary(g, name));
    const reports = state.reports.filter((r) => sameName(r.target, name)).reverse().map(reportView);
    const rating = ratings.get(name);
    res.json({
      exists: Boolean(user),
      username: name,
      rating: { elo: rating.elo, wins: rating.wins, losses: rating.losses, draws: rating.draws },
      admin: moderation.isAdmin(name),
      ...moderation.summary(name),
      summary: playerSummary(name),
      games,
      reports,
      flagText: FLAG_TEXT,
    });
  } catch (e) {
    next(e);
  }
});

admin.get('/api/anticheat/game/:id', (req, res) => {
  const g = state.games.find((x) => x.id === req.params.id);
  if (!g) return res.status(404).json({ error: 'That game is not stored (any more).' });
  res.json({ game: g, flagText: FLAG_TEXT });
});

admin.post('/api/anticheat/reports/:id/handled', (req, res) => {
  const r = state.reports.find((x) => x.id === req.params.id);
  if (!r) return res.status(404).json({ error: 'There is no such report.' });
  const undo = Boolean(req.body && req.body.undo);
  r.handled = !undo;
  r.handledBy = undo ? null : req.adminName;
  r.handledAt = undo ? null : new Date().toISOString();
  save();
  res.json({ report: reportView(r) });
});

router.use(admin);

// A player changed their name: their games and reports follow them.
function renameUser(oldName, newName) {
  let touched = false;
  for (const g of state.games) {
    for (const side of ['black', 'white']) {
      if (sameName(g[side], oldName)) { g[side] = newName; touched = true; }
    }
    if (g.elo) {
      for (const k of Object.keys(g.elo)) {
        if (sameName(k, oldName)) { g.elo[newName] = g.elo[k]; if (k !== newName) delete g.elo[k]; touched = true; }
      }
    }
  }
  for (const r of state.reports) {
    if (sameName(r.reporter, oldName)) { r.reporter = newName; touched = true; }
    if (sameName(r.target, oldName)) { r.target = newName; touched = true; }
  }
  if (touched) save();
}

module.exports = {
  router, init, flush, recordGame, addReport, renameUser,
  // exported for the tests
  analyzePlayer, analyzeResults, timesFor, scoreOf, levelOf, playerSummary, LIMITS, WEIGHTS, _state: state,
};
