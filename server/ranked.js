// server/ranked.js
// Competitive matchmaking. A player presses one button and waits in a queue; the server
// pairs two queued players whose Elo is close enough. The longer somebody waits, the wider
// the allowed Elo gap becomes:
//
//    waited          max Elo difference
//    0 - 10 s        50
//    10 - 20 s       100
//    20 - 35 s       175
//    35 - 50 s       250
//    50 - 70 s       350
//    70 s and more   no limit (the closest available player)
//
// Two players can be paired when their Elo difference fits the wider window of the two
// (so somebody who has waited a long time is not held up by a newcomer's strict window).
// Every second the server looks at ALL queued players, lists every pair that fits, and
// pairs the closest ones first, so the best matches are made before the loose ones.
//
// There are no invites, room codes or lobbies in ranked: the matchmaker is the only way in.

'use strict';

const crypto = require('crypto');
const express = require('express');
const ratings = require('./ratings');
const matches = require('./matches');
const { requireAuth } = require('./auth');

// [waited less than this many ms, max Elo difference]. Anything after the last row is unlimited.
const STAGES = [
  [10000, 50],
  [20000, 100],
  [35000, 175],
  [50000, 250],
  [70000, 350],
];
const TICK_MS = 1000;           // how often the queue is checked
const STALE_MS = 20 * 1000;     // a queued player who stopped asking for their status (tab closed) is removed
const ACCEPT_MS = 10 * 1000;    // both players must accept a found match within this time

const queue = new Map();        // username -> { username, elo, joinedAt, seen }
const proposals = new Map();   // username -> proposal (a found match waiting for both Accepts)

// ---------- THE MATCHING RULES (pure functions, easy to test) ----------

// The biggest Elo gap allowed after waiting this long (Infinity = no limit).
function maxDiffFor(waitedMs) {
  for (const [until, maxDiff] of STAGES) if (waitedMs < until) return maxDiff;
  return Infinity;
}

// When the window grows next (ms from now), or null when it is already unlimited.
function nextWidenIn(waitedMs) {
  for (const [until] of STAGES) if (waitedMs < until) return until - waitedMs;
  return null;
}

// entries: [{ username, elo, joinedAt }]. Returns [[a, b], ...]: the pairs to start right now.
// The player who waited longer is first in each pair.
function findPairs(entries, now) {
  const candidates = [];
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const a = entries[i], b = entries[j];
      const diff = Math.abs(a.elo - b.elo);
      const allowed = Math.max(maxDiffFor(now - a.joinedAt), maxDiffFor(now - b.joinedAt));
      if (diff <= allowed) candidates.push({ a, b, diff, waited: (now - a.joinedAt) + (now - b.joinedAt) });
    }
  }
  // closest first; among equally close pairs the ones that waited longest go first
  candidates.sort((x, y) => x.diff - y.diff || y.waited - x.waited);

  const used = new Set();
  const pairs = [];
  for (const c of candidates) {
    if (used.has(c.a.username) || used.has(c.b.username)) continue;
    used.add(c.a.username);
    used.add(c.b.username);
    pairs.push(c.a.joinedAt <= c.b.joinedAt ? [c.a, c.b] : [c.b, c.a]);
  }
  return pairs;
}

// ---------- THE QUEUE ----------

function isQueued(username) { return queue.has(username); }

// Is this player busy with ranked (queued, answering a found match, or in a running ranked game)?
function busyReason(username) {
  if (proposals.has(username)) return 'Answer the found match first (Accept or Decline).';
  if (queue.has(username)) return 'Cancel ranked matchmaking first.';
  if (matches.rankedMatchFor(username)) return 'Finish your ranked game first.';
  return null;
}

// ---------- A FOUND MATCH WAITS FOR BOTH "ACCEPT"s ----------

// Two players were paired: ask them both. The game only starts when both accept
// within ACCEPT_MS; otherwise it is canceled.
function propose(a, b) {
  const proposal = {
    id: crypto.randomBytes(5).toString('hex'),
    a,
    b,
    accepted: new Set(),
    deadline: Date.now() + ACCEPT_MS,
    timer: null,
  };
  proposals.set(a.username, proposal);
  proposals.set(b.username, proposal);
  proposal.timer = setTimeout(() => {
    if (proposals.get(a.username) === proposal) cancelProposal(proposal, 'timeout');
  }, ACCEPT_MS + 50);
  if (proposal.timer.unref) proposal.timer.unref();
  return proposal;
}

// The match is off. Whoever had already accepted keeps waiting in the queue (their
// place is not lost); the other one goes back to the menu. `byUser` declined it.
function cancelProposal(proposal, reason, byUser) {
  clearTimeout(proposal.timer);
  for (const entry of [proposal.a, proposal.b]) {
    if (proposals.get(entry.username) === proposal) proposals.delete(entry.username);
  }
  const now = Date.now();
  for (const entry of [proposal.a, proposal.b]) {
    if (!proposal.accepted.has(entry.username)) continue;
    if (byUser && entry.username === byUser) continue;
    entry.seen = now;
    queue.set(entry.username, entry);
  }
}

function tick() {
  const now = Date.now();
  for (const [name, e] of queue) if (now - e.seen > STALE_MS) queue.delete(name);

  for (const [a, b] of findPairs([...queue.values()], now)) {
    queue.delete(a.username);
    queue.delete(b.username);
    propose(a, b);
  }
}

setInterval(tick, TICK_MS).unref();

// What the browser needs to draw the competitive card.
function statusFor(username) {
  const rating = ratings.get(username);
  const now = Date.now();
  const proposal = proposals.get(username);
  if (proposal) {
    const me = proposal.a.username === username ? proposal.a : proposal.b;
    const opponent = me === proposal.a ? proposal.b : proposal.a;
    return {
      status: 'found',
      rating,
      proposalId: proposal.id,
      opponent: { username: opponent.username, elo: opponent.elo },
      accepted: proposal.accepted.has(username),
      opponentAccepted: proposal.accepted.has(opponent.username),
      acceptInMs: Math.max(0, proposal.deadline - now),
    };
  }
  const e = queue.get(username);
  if (e) {
    const waited = now - e.joinedAt;
    const maxDiff = maxDiffFor(waited);
    return {
      status: 'searching',
      rating,
      waitedMs: waited,
      maxDiff: Number.isFinite(maxDiff) ? maxDiff : null,   // null = anybody
      nextWidenInMs: nextWidenIn(waited),
      queueSize: queue.size,
    };
  }
  const m = matches.rankedMatchFor(username);
  if (m) return { status: 'matched', rating, matchId: m.id };
  return { status: 'idle', rating, queueSize: queue.size };
}

// ---------- ROUTES ----------

const router = express.Router();
router.use('/api/ranked', requireAuth);

// Start matchmaking (or pick up where you were).
router.post('/api/ranked/queue', (req, res) => {
  const user = req.session.user.username;
  if (!queue.has(user) && !matches.rankedMatchFor(user)) {
    matches.dropWaiting(user); // a room you were waiting in is closed
    const now = Date.now();
    queue.set(user, { username: user, elo: ratings.get(user).elo, joinedAt: now, seen: now });
    tick();                    // maybe somebody fitting is already waiting: no need to wait for the next second
  }
  res.json(statusFor(user));
});

// The page asks this every second while searching. It also tells the server "I am still here".
router.get('/api/ranked/status', (req, res) => {
  const user = req.session.user.username;
  const e = queue.get(user);
  if (e) e.seen = Date.now();
  res.json(statusFor(user));
});

// Stop searching. If a match was found a moment before the click, it is canceled
// (or, if both had accepted, you get its id).
router.post('/api/ranked/cancel', (req, res) => {
  const user = req.session.user.username;
  const proposal = proposals.get(user);
  if (proposal) {
    cancelProposal(proposal, 'canceled', user);
    return res.json(statusFor(user));
  }
  const wasQueued = queue.delete(user);
  if (!wasQueued) {
    const m = matches.rankedMatchFor(user);
    if (m) return res.json({ status: 'matched', matchId: m.id, cancelled: false });
  }
  res.json({ status: 'idle', cancelled: wasQueued });
});

// Accept the found match. When both players accepted, the game is created.
router.post('/api/ranked/accept', (req, res) => {
  const user = req.session.user.username;
  const proposal = proposals.get(user);
  if (!proposal) return res.json(statusFor(user));   // too late: canceled or already started
  proposal.accepted.add(user);
  if (proposal.accepted.size >= 2) {
    clearTimeout(proposal.timer);
    proposals.delete(proposal.a.username);
    proposals.delete(proposal.b.username);
    try {
      matches.createRankedMatch(proposal.a.username, proposal.b.username);
    } catch (err) {
      console.error('Could not start a ranked match:', err);
      queue.set(proposal.a.username, proposal.a);      // back to the queue, waiting time kept
      queue.set(proposal.b.username, proposal.b);
    }
  }
  res.json(statusFor(user));
});

// No thanks.
router.post('/api/ranked/decline', (req, res) => {
  const user = req.session.user.username;
  const proposal = proposals.get(user);
  if (proposal) cancelProposal(proposal, 'declined', user);
  res.json(statusFor(user));
});

// A banned player: out of the queue, and a found match they had not started is canceled
// (the other player keeps their place in the queue if they had accepted).
function removePlayer(username) {
  queue.delete(username);
  const proposal = proposals.get(username);
  if (proposal) {
    proposal.accepted.delete(username);
    cancelProposal(proposal, 'banned', username);
  }
}

// Empty the queue and drop found matches (used by the restart in maintenance mode).
function reset() {
  queue.clear();
  for (const proposal of new Set(proposals.values())) clearTimeout(proposal.timer);
  proposals.clear();
}

module.exports = router;
module.exports.isQueued = isQueued;
module.exports.busyReason = busyReason;
module.exports.reset = reset;
module.exports.removePlayer = removePlayer;
module.exports.ACCEPT_MS = ACCEPT_MS;
module.exports.STAGES = STAGES;
module.exports.maxDiffFor = maxDiffFor;
module.exports.nextWidenIn = nextWidenIn;
module.exports.findPairs = findPairs;
