// Tests the competitive flow end to end: queue -> match -> play -> Elo, plus the locks
// (no restart, no joining, no casual rooms while queued) and the forfeit when a player vanishes.
// Express and auth are replaced by tiny fakes and the clock is mocked, so this runs fast
// without a real server. Needs Node 20+ (node:test mock timers); on older Node it is skipped.
// Run with:  npm test
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');
const fs = require('fs');
const os = require('os');
const path = require('path');

const canMock = Boolean(test.mock && test.mock.timers && test.mock.timers.enable);
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gomoku-ranked-'));
if (canMock) test.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1700000000000 });

// ---------- fakes (same idea as matches.test.js) ----------
const routes = [];
let paramFn = null;
const fakeExpress = { Router() {
  const r = { use() {}, param(name, fn) { paramFn = fn; } };
  for (const method of ['get', 'post']) r[method] = (p, fn) => routes.push({ method: method.toUpperCase(), path: p, fn });
  return r;
} };
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'express') return fakeExpress;
  if (request === './auth') return { requireAuth: (q, s, n) => n() };
  return origLoad.call(this, request, ...rest);
};
const rankedRouter = canMock ? require('../server/ranked') : null;
const ratings = canMock ? require('../server/ratings') : null;
Module._load = origLoad;

function call(method, url, user, body) {
  const parts = url.split('/');
  for (const r of routes) {
    if (r.method !== method) continue;
    const rp = r.path.split('/');
    if (rp.length !== parts.length) continue;
    const params = {};
    if (!rp.every((seg, i) => (seg.startsWith(':') ? ((params[seg.slice(1)] = parts[i]), true) : seg === parts[i]))) continue;
    const req = { session: { user: { username: user } }, body: body || {}, params };
    const out = { status: 200, body: null };
    const res = { status(c) { out.status = c; return this; }, json(b) { out.body = b; return this; } };
    if (params.id) {
      let blocked = false;
      const rres = { status(c) { out.status = c; return this; }, json(b) { blocked = true; out.body = b; return this; } };
      paramFn(req, rres, () => {}, params.id);
      if (blocked) return out;
    }
    r.fn(req, res);
    return out;
  }
  throw new Error('no route ' + method + ' ' + url);
}
const opts = { skip: canMock ? false : 'needs Node 20+ (mock timers)' };
const queue = (u) => call('POST', '/api/ranked/queue', u).body;
const status = (u) => call('GET', '/api/ranked/status', u).body;
const matchOf = (id, u) => call('GET', '/api/match/' + id + '/state', u).body.match;
const advance = (ms) => test.mock.timers.tick(ms);

test('ranked: two players with the same Elo are matched, both accept, the game starts', opts, () => {
  assert.strictEqual(queue('ann').status, 'searching');
  assert.strictEqual(status('ann').maxDiff, 50);
  const second = queue('ben');
  assert.strictEqual(second.status, 'found');
  assert.strictEqual(status('ann').status, 'found');
  assert.strictEqual(second.opponent.username, 'ann');    // ann waited longer and is listed first

  assert.strictEqual(call('POST', '/api/ranked/accept', 'ann').body.status, 'found'); // one is not enough
  assert.strictEqual(status('ben').opponentAccepted, true);
  const after = call('POST', '/api/ranked/accept', 'ben').body;
  assert.strictEqual(after.status, 'matched');
  assert.strictEqual(status('ann').status, 'matched');
  assert.strictEqual(status('ann').matchId, after.matchId);

  const m = matchOf(after.matchId, 'ann');
  assert.strictEqual(m.ranked, true);
  assert.strictEqual(m.status, 'playing');
  assert.strictEqual(m.settings.rounds, 1);
  assert.strictEqual(m.settings.starter, 'random');
  assert.strictEqual(m.visibility, 'private');
  assert.deepStrictEqual(m.elo.ann, { before: 300, after: null, delta: null });
});

test('ranked: a found match must be accepted by both, or it is canceled', opts, () => {
  queue('d1');
  queue('d2');
  assert.strictEqual(status('d1').status, 'found');
  call('POST', '/api/ranked/accept', 'd1');
  const declined = call('POST', '/api/ranked/decline', 'd2').body;
  assert.strictEqual(declined.status, 'idle');            // the one who declined is out
  assert.strictEqual(status('d1').status, 'searching');   // the one who accepted keeps waiting
  call('POST', '/api/ranked/cancel', 'd1');
});

test('ranked: no restart, nobody can join by code, no casual rooms while in a ranked game', opts, () => {
  const id = status('ann').matchId;
  assert.strictEqual(call('POST', '/api/match/' + id + '/restart', 'ann').status, 400);
  const code = matchOf(id, 'ann').code;
  assert.strictEqual(call('POST', '/api/match/join', 'cat', { code }).status, 400); // already full
  assert.strictEqual(call('GET', '/api/match/' + id + '/state', 'cat').status, 403);   // outsiders cannot even look
  assert.ok(rankedRouter.busyReason('ann'));
  assert.strictEqual(rankedRouter.busyReason('cat'), null);
});

test('ranked: leaving a game is a loss, the winner gains Elo and the loser loses the same', opts, () => {
  const id = status('ann').matchId;
  call('POST', '/api/match/' + id + '/leave', 'ann');
  const m = matchOf(id, 'ben');
  assert.strictEqual(m.status, 'finished');
  assert.strictEqual(m.endReason, 'left');
  assert.deepStrictEqual(m.elo.ben, { before: 300, after: 324, delta: 24 });   // new players: K = 48
  assert.deepStrictEqual(m.elo.ann, { before: 300, after: 276, delta: -24 });
  assert.strictEqual(ratings.get('ben').elo, 324);
  assert.strictEqual(ratings.get('ann').wins, 0);
  assert.strictEqual(status('ann').status, 'idle');   // finished game: free to queue again

  call('POST', '/api/match/' + id + '/leave', 'ben'); // the winner leaving later must not pay out again
  assert.strictEqual(ratings.get('ben').elo, 324);
  assert.strictEqual(ratings.get('ann').elo, 276);
});

test('ranked: players far apart wait, the window widens, then they are matched', opts, () => {
  for (let i = 0; i < 40; i++) {                                // push their ratings far apart
    ratings.record('hi', 'hiVictim' + i, 1);
    ratings.record('loWinner' + i, 'lo', 1);
  }
  const gap = ratings.get('hi').elo - ratings.get('lo').elo;
  assert.ok(gap > 350, 'test setup: gap is ' + gap);

  assert.strictEqual(queue('hi').status, 'searching');
  assert.strictEqual(queue('lo').status, 'searching');
  let seconds = 0;
  const wait = (s) => {                 // time passes, both players keep asking for their status
    for (let i = 0; i < s; i += 5) { advance(5000); seconds += 5; status('hi'); status('lo'); }
  };
  wait(30);
  assert.strictEqual(status('hi').status, 'searching');
  assert.strictEqual(status('hi').maxDiff, 175);
  wait(35);                             // 65 s: still a 350 window, the gap is bigger than that
  assert.strictEqual(status('hi').status, 'searching');
  assert.strictEqual(status('hi').maxDiff, 350);
  wait(10);                             // 75 s: no limit any more
  assert.strictEqual(status('hi').status, 'found');
  call('POST', '/api/ranked/accept', 'hi');
  const done = call('POST', '/api/ranked/accept', 'lo').body;
  assert.strictEqual(done.status, 'matched');
  assert.strictEqual(status('hi').matchId, done.matchId);
  call('POST', '/api/match/' + done.matchId + '/leave', 'hi');
  call('POST', '/api/match/' + done.matchId + '/leave', 'lo');
});

test('ranked: cancelling takes you out of the queue, and queued players cannot enter casual rooms', opts, () => {
  assert.strictEqual(queue('solo').status, 'searching');
  assert.ok(rankedRouter.isQueued('solo'));
  assert.ok(rankedRouter.busyReason('solo'));
  const out = call('POST', '/api/ranked/cancel', 'solo').body;
  assert.deepStrictEqual(out, { status: 'idle', cancelled: true });
  assert.strictEqual(rankedRouter.isQueued('solo'), false);
  assert.strictEqual(rankedRouter.busyReason('solo'), null);
});

test('ranked: a queued player who stops asking for their status is dropped', opts, () => {
  queue('ghost');
  advance(25000);
  assert.strictEqual(rankedRouter.isQueued('ghost'), false);
  assert.strictEqual(status('ghost').status, 'idle');
});

test('ranked: a player who disappears forfeits after a minute', opts, () => {
  queue('x1');
  queue('x2');
  call('POST', '/api/ranked/accept', 'x1');
  const id = call('POST', '/api/ranked/accept', 'x2').body.matchId;
  assert.ok(id);
  for (let i = 0; i < 20; i++) {          // x2 keeps playing (asks for the state), x1 is gone
    advance(5000);
    matchOf(id, 'x2');
  }
  const m = matchOf(id, 'x2');
  assert.strictEqual(m.status, 'finished');
  assert.strictEqual(m.endReason, 'left');
  assert.strictEqual(m.winner, m.myColor);
  assert.strictEqual(m.elo.x2.delta, 24);
});
