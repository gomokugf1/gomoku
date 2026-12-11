// Tests the leaderboard, the ranked game log and the backups (server/ratings.js, server/backup.js).
// No database needed: the PostgreSQL part only runs when DATABASE_URL is set.  Run with:  npm test
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gomoku-lb-'));
delete process.env.DATABASE_URL;
const ratings = require('../server/ratings');

// backup.js needs express for its admin routes: a tiny fake is enough here
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'express') return { Router: () => ({ use() {}, get() {}, post() {} }) };
  return origLoad.call(this, request, ...rest);
};
const backup = require('../server/backup');
Module._load = origLoad;

test('leaderboard: empty at the start, nobody ranked', () => {
  const lb = ratings.leaderboard(100, 'ann');
  assert.deepStrictEqual(lb.top, []);
  assert.strictEqual(lb.me, null);
  assert.strictEqual(lb.totalPlayers, 0);
});

test('leaderboard: sorted by Elo, names keep their spelling, ties share a rank', () => {
  ratings.record('Ann', 'Ben', 1);   // Ann 1016, Ben 984
  ratings.record('Cy', 'Di', 1);     // Cy 1016, Di 984 (same as Ann: tie)
  ratings.record('Ann', 'Eve', 1);   // Ann up again
  const lb = ratings.leaderboard(100, 'ben');
  assert.strictEqual(lb.top[0].username, 'Ann');
  assert.strictEqual(lb.top[0].rank, 1);
  assert.strictEqual(lb.top[1].username, 'Cy');
  assert.strictEqual(lb.top[1].rank, 2);
  assert.ok(lb.top.every((r, i) => i === 0 || lb.top[i - 1].elo >= r.elo));
  assert.strictEqual(lb.me.username, 'Ben');            // found case-insensitively
  assert.strictEqual(lb.totalPlayers, 5);
  assert.strictEqual(lb.totalGames, 3);
});

test('leaderboard: equal players share a rank, the next rank is skipped (1, 2, 2, 4)', () => {
  ratings.record('T1', 'T2', 0.5);   // two draws between four fresh players:
  ratings.record('T3', 'T4', 0.5);   // all four have the start Elo, 0 wins, 0 losses
  const lb = ratings.leaderboard(100);
  const tied = lb.top.filter((r) => /^T[1-4]$/.test(r.username));
  assert.strictEqual(tied.length, 4);
  assert.ok(tied.every((r) => r.rank === tied[0].rank));
  const below = lb.top.filter((r) => r.elo < ratings.START_ELO);
  assert.ok(below.every((r) => r.rank >= tied[0].rank + 4));
});

test('leaderboard: limit, win percent and the latest games (newest first)', () => {
  assert.strictEqual(ratings.leaderboard(2).top.length, 2);
  const ann = ratings.leaderboard(100).top.find((r) => r.username === 'Ann');
  assert.strictEqual(ann.wins, 2);
  assert.strictEqual(ann.winPercent, 100);
  const recent = ratings.leaderboard(100).recent;
  assert.strictEqual(recent.length, 5);
  assert.strictEqual(recent[0].black, 'T3');   // newest first
  assert.strictEqual(recent[0].result, 'draw');
  const annEve = recent.find((g) => g.white === 'Eve');
  assert.strictEqual(annEve.result, 'black');
  assert.ok(annEve.blackDelta > 0 && annEve.whiteDelta < 0);
});

test('game log is saved in data/ratings.json', () => {
  const file = JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, 'ratings.json'), 'utf8'));
  assert.strictEqual(file.version, 2);
  assert.strictEqual(file.games.length, 5);
  assert.ok(file.games[0].id && file.games[0].at);
});

test('backup: writes a file, restore brings the old data back, a broken backup is refused', async () => {
  const name = await backup.create();
  assert.ok(/^ratings-\d{8}-\d{6}\.json$/.test(name));
  assert.strictEqual(backup.list()[0].file, name);
  const before = JSON.stringify(ratings.leaderboard(100).top);

  ratings.record('Zed', 'Ann', 1);                       // data changes after the backup
  assert.notStrictEqual(JSON.stringify(ratings.leaderboard(100).top), before);

  await ratings.restore(backup.read(name));
  assert.strictEqual(JSON.stringify(ratings.leaderboard(100).top), before);
  assert.strictEqual(ratings.leaderboard(100).totalGames, 5);
  assert.strictEqual(ratings.get('Zed').games, 0);

  await assert.rejects(() => ratings.restore({ players: { x: { username: 'x' } }, games: [] }), /broken player/);
  await assert.rejects(() => ratings.restore(null), /Not a ratings backup/);
  assert.strictEqual(ratings.leaderboard(100).totalGames, 5); // refused restore changed nothing
});

test('backup: odd file names are refused', async () => {
  assert.throws(() => backup.read('../ratings.json'), /Not a backup file name/);
  assert.throws(() => backup.read('ratings-1.json'), /Not a backup file name/);
});
