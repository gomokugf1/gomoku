// Tests the Elo maths of server/ratings.js and the matchmaking rules of server/ranked.js
// (the pure parts: Elo windows and pairing). Run with:  npm test
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gomoku-ratings-'));
const ratings = require('../server/ratings');

// ranked.js needs express, auth and matches: tiny fakes are enough for the pure functions
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'express') return { Router: () => ({ use() {}, get() {}, post() {} }) };
  if (request === './auth') return { requireAuth: (q, s, n) => n() };
  if (request === './matches') return {};
  return origLoad.call(this, request, ...rest);
};
const ranked = require('../server/ranked');
Module._load = origLoad;

// ---------- Elo maths ----------

test('elo: equal players, the winner gains 16 and the loser loses 16', () => {
  assert.deepStrictEqual(ratings.eloChange(1000, 1000, 1), { a: 1016, b: 984 });
  assert.deepStrictEqual(ratings.eloChange(1000, 1000, 0), { a: 984, b: 1016 });
});

test('elo: beating a stronger player is worth more than beating a weaker one', () => {
  const upset = ratings.eloChange(1000, 1400, 1).a - 1000;
  const expected = ratings.eloChange(1400, 1000, 1).a - 1400;
  assert.ok(upset > 16 && expected < 16 && upset > expected);
});

test('elo: the points are zero-sum and a draw between equals changes nothing', () => {
  const r = ratings.eloChange(1234, 1111, 1);
  assert.strictEqual(r.a + r.b, 1234 + 1111);
  assert.deepStrictEqual(ratings.eloChange(1000, 1000, 0.5), { a: 1000, b: 1000 });
});

test('elo: a rating never drops below 100', () => {
  assert.strictEqual(ratings.eloChange(110, 110, 0).a, 100);   // 110 - 16 would be 94
});

test('elo: a win always gives at least 1, a loss always costs at least 1', () => {
  assert.strictEqual(ratings.eloDelta(2500, 300, 1, 16), 1);    // expected win: still +1
  assert.strictEqual(ratings.eloDelta(300, 2500, 0, 48), -1);    // expected loss: still -1
});

test('elo: new players move fast, experienced players are steady', () => {
  assert.strictEqual(ratings.kFactor(0, 300), 48);
  assert.strictEqual(ratings.kFactor(9, 300), 48);
  assert.strictEqual(ratings.kFactor(10, 300), 32);
  assert.strictEqual(ratings.kFactor(30, 800), 24);
  assert.strictEqual(ratings.kFactor(100, 2100), 16);
});

test('elo: the same two players again and again within a day count less', () => {
  assert.strictEqual(ratings.repeatFactor(0), 1);
  assert.strictEqual(ratings.repeatFactor(3), 0.5);
  assert.strictEqual(ratings.repeatFactor(5), 0.25);
  const deltas = [];
  for (let i = 0; i < 7; i++) {
    const out = ratings.record('farmA', 'farmB', 1);
    deltas.push(out.farmA.after - out.farmA.before);
  }
  assert.ok(deltas[0] > deltas[4] && deltas[4] > deltas[6], 'gains shrink: ' + deltas.join(','));
});

test('ratings: new players start at 300, record() saves wins, losses and draws', () => {
  assert.deepStrictEqual(ratings.get('Nobody'), { elo: 300, wins: 0, losses: 0, draws: 0, games: 0 });
  const out = ratings.record('Alice', 'Bob', 1);
  assert.deepStrictEqual(out.Alice, { before: 300, after: 324 });
  assert.deepStrictEqual(out.Bob, { before: 300, after: 276 });
  ratings.record('alice', 'Bob', 0.5);  // names are not case sensitive
  const a = ratings.get('ALICE');
  assert.strictEqual(a.wins, 1);
  assert.strictEqual(a.draws, 1);
  assert.strictEqual(ratings.get('Bob').losses, 1);
  const file = JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, 'ratings.json'), 'utf8'));
  assert.ok(file.players.alice && file.players.bob);
  assert.strictEqual(file.season, ratings.RATING_SEASON);
});

test('ratings: profile() gives the public card data (rank, record, latest games)', () => {
  const p = ratings.profile('ALICE');            // names are not case sensitive
  assert.strictEqual(p.username, 'Alice');       // the spelling the player used is kept
  assert.strictEqual(p.games, 2);
  assert.ok(p.elo > 0);
  assert.ok(p.rank >= 1);
  assert.ok(p.totalPlayers >= 2);
  assert.strictEqual(p.recent.length, 2);
  assert.strictEqual(p.recent[0].result, 'draw'); // newest first
  assert.strictEqual(p.recent[0].opponent, 'Bob');
  assert.strictEqual(p.recent[1].result, 'win');
  assert.ok(Number.isFinite(p.recent[1].delta));

  const nobody = ratings.profile('Nobody');
  assert.strictEqual(nobody.elo, 300);
  assert.strictEqual(nobody.rank, null);
  assert.deepStrictEqual(nobody.recent, []);
});

// ---------- matchmaking windows ----------

test('windows: the Elo gap that is allowed grows with the waiting time', () => {
  const at = (s) => ranked.maxDiffFor(s * 1000);
  assert.strictEqual(at(0), 50);
  assert.strictEqual(at(9.9), 50);
  assert.strictEqual(at(10), 100);
  assert.strictEqual(at(19.9), 100);
  assert.strictEqual(at(20), 175);
  assert.strictEqual(at(35), 250);
  assert.strictEqual(at(50), 350);
  assert.strictEqual(at(69.9), 350);
  assert.strictEqual(at(70), Infinity);
  assert.strictEqual(at(500), Infinity);
});

test('windows: nextWidenIn counts down to the next step and is null when unlimited', () => {
  assert.strictEqual(ranked.nextWidenIn(4000), 6000);
  assert.strictEqual(ranked.nextWidenIn(69000), 1000);
  assert.strictEqual(ranked.nextWidenIn(70000), null);
});

// ---------- pairing ----------

const NOW = 1000000;
const p = (username, elo, waitedS) => ({ username, elo, joinedAt: NOW - waitedS * 1000 });
const names = (pairs) => pairs.map((pair) => pair.map((e) => e.username).sort().join('+')).sort();

test('pairing: players inside the window are paired, players outside wait', () => {
  assert.deepStrictEqual(names(ranked.findPairs([p('a', 1000, 0), p('b', 1050, 0)], NOW)), ['a+b']);
  assert.deepStrictEqual(ranked.findPairs([p('a', 1000, 0), p('b', 1051, 0)], NOW), []);
});

test('pairing: after waiting 10 s the window is 100', () => {
  assert.deepStrictEqual(names(ranked.findPairs([p('a', 1000, 10), p('b', 1100, 10)], NOW)), ['a+b']);
  assert.deepStrictEqual(ranked.findPairs([p('a', 1000, 10), p('b', 1101, 10)], NOW), []);
});

test('pairing: the wider window of the two players counts', () => {
  // a has waited 40 s (max 250), b just arrived (max 50): 200 apart is fine for a
  assert.deepStrictEqual(names(ranked.findPairs([p('a', 1000, 40), p('b', 1200, 0)], NOW)), ['a+b']);
});

test('pairing: the closest players are paired first', () => {
  // a-c (10 apart) beats a-b (30 apart); b is left over
  const pairs = ranked.findPairs([p('a', 1000, 0), p('b', 1030, 0), p('c', 1010, 0)], NOW);
  assert.deepStrictEqual(names(pairs), ['a+c']);
});

test('pairing: 70 s or more takes the closest available player, however far away', () => {
  const pairs = ranked.findPairs([p('a', 1000, 75), p('far', 2500, 1), p('near', 1700, 1)], NOW);
  assert.deepStrictEqual(names(pairs), ['a+near']);
});

test('pairing: nobody is in two pairs, and the longer waiter is listed first', () => {
  const pairs = ranked.findPairs([p('a', 1000, 5), p('b', 1005, 30), p('c', 1010, 0), p('d', 1015, 0)], NOW);
  const all = pairs.flat().map((e) => e.username);
  assert.strictEqual(new Set(all).size, all.length);
  assert.strictEqual(pairs.length, 2);
  for (const [first, second] of pairs) assert.ok(first.joinedAt <= second.joinedAt);
});

test('pairing: one player alone is never paired', () => {
  assert.deepStrictEqual(ranked.findPairs([p('a', 1000, 500)], NOW), []);
});

test('ratings: resetAll() puts everybody back at the start, the game log stays', () => {
  ratings.record('resetMe', 'resetYou', 1);
  const gamesBefore = ratings.snapshot().games.length;
  ratings.resetAll();
  assert.deepStrictEqual(ratings.get('resetMe'), { elo: 300, wins: 0, losses: 0, draws: 0, games: 0 });
  assert.strictEqual(ratings.snapshot().games.length, gamesBefore);
});
