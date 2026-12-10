// Tests the anti-cheat checks (server/anticheat.js) and the admin / ban rules
// (server/moderation.js). Pure functions, no running server.
// Run with:  npm test
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gomoku-anticheat-'));
process.env.ADMIN_USERS = ' Lauge , sophey ';
delete process.env.DATABASE_URL;

const anticheat = require('../server/anticheat');
const moderation = require('../server/moderation');

// A game where Black plays `n` moves on the bottom rows and White plays far away.
// times(i) gives Black's thinking time for its i-th move; White always takes 3 s.
function quietGame(n, times) {
  const moves = [];
  for (let i = 0; i < n; i++) {
    moves.push([17 - (i % 2) * 2, (i * 2) % 19, 'b', times(i)]);
    moves.push([1 + (i % 3) * 3, (i * 3) % 19, 'w', 3000]);
  }
  return moves;
}

// Black has to block a white four three times (rows 0, 2, 4). Between the fours
// Black plays quiet moves. forcedMs = Black's time for the blocks.
function forcedGame(normalMs, forcedMs) {
  const moves = [];
  let quiet = 0;
  const blackQuiet = () => [17 - (quiet % 2) * 2, (quiet++ * 2) % 19, 'b', normalMs + (quiet % 3) * 400];
  for (const row of [0, 2, 4]) {
    for (let col = 0; col < 4; col++) {
      moves.push(blackQuiet());
      moves.push([row, col, 'w', 2500]);
    }
    moves.push([row, 4, 'b', forcedMs]);   // the only move that does not lose
    moves.push([row + 10, 10, 'w', 2500]);
  }
  return moves;
}

test('very even thinking times are flagged, normal human times are not', () => {
  const steady = anticheat.analyzePlayer(quietGame(16, (i) => 5000 + (i % 3) * 200), 'b', null);
  assert.ok(steady.flags.includes('steady-timing'), JSON.stringify(steady));

  const human = [800, 12000, 2500, 30000, 1500, 6000, 900, 18000, 4000, 2200, 45000, 1200, 7000, 3000, 9000, 600];
  const normal = anticheat.analyzePlayer(quietGame(16, (i) => human[i]), 'b', null);
  assert.ok(!normal.flags.includes('steady-timing'), JSON.stringify(normal));
});

test('fast blitz and short games are never flagged for timing', () => {
  const blitz = anticheat.analyzePlayer(quietGame(16, () => 500), 'b', null);
  assert.deepStrictEqual(blitz.flags, []);
  const short = anticheat.analyzePlayer(quietGame(5, () => 5000), 'b', null);
  assert.deepStrictEqual(short.flags, []);
});

test('forced moves are found, and no speed-up on them is flagged', () => {
  const slow = anticheat.analyzePlayer(forcedGame(6000, 6500), 'b', null);
  assert.strictEqual(slow.forcedMoves, 3);
  assert.ok(slow.flags.includes('no-fast-forced'), JSON.stringify(slow));

  const quick = anticheat.analyzePlayer(forcedGame(6000, 900), 'b', null);
  assert.strictEqual(quick.forcedMoves, 3);
  assert.ok(!quick.flags.includes('no-fast-forced'), JSON.stringify(quick));
});

test('leaving the tab in many own turns is flagged', () => {
  const moves = quietGame(12, () => 4000);
  const often = anticheat.analyzePlayer(moves, 'b', { events: 5, ms: 40000, turns: [2, 4, 6, 8, 10] });
  assert.ok(often.flags.includes('left-tab'));
  const once = anticheat.analyzePlayer(moves, 'b', { events: 1, ms: 3000, turns: [4] });
  assert.ok(!once.flags.includes('left-tab'));
});

test('Elo jumps and win streaks against much stronger players are flagged', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  const hour = 60 * 60 * 1000;
  const games = [];
  let elo = 1000;
  for (let i = 0; i < 4; i++) {
    games.push({
      at: new Date(now - (4 - i) * hour).toISOString(), black: 'newbie', white: 'pro' + i, score: 1,
      blackBefore: elo, blackAfter: elo + 40, whiteBefore: 1400, whiteAfter: 1360,
    });
    elo += 40;
  }
  const r = anticheat.analyzeResults('newbie', games, now);
  assert.strictEqual(r.eloGain24h, 160);
  assert.ok(r.flags.includes('elo-jump'));
  assert.ok(r.flags.includes('upset-streak'));

  const calm = anticheat.analyzeResults('newbie', games.slice(0, 2), now);
  assert.deepStrictEqual(calm.flags, []);
});

test('the score adds the signs up, each kind capped', () => {
  assert.strictEqual(anticheat.scoreOf({}), 0);
  assert.strictEqual(anticheat.scoreOf({ 'steady-timing': 1 }), 2);
  assert.strictEqual(anticheat.scoreOf({ 'steady-timing': 10 }), 6);
  assert.strictEqual(anticheat.scoreOf({ 'steady-timing': 1, reports: 2, 'elo-jump': 1 }), 7);
  assert.strictEqual(anticheat.levelOf(0), 'none');
  assert.strictEqual(anticheat.levelOf(2), 'low');
  assert.strictEqual(anticheat.levelOf(4), 'medium');
  assert.strictEqual(anticheat.levelOf(7), 'high');
});

test('only ranked and tournament games between people are recorded, once', () => {
  const base = {
    id: 'abc', gameNo: 1, players: { black: 'alice', white: 'bob' }, winner: 'black', endReason: 'five',
    history: quietGame(12, () => 5000), away: {}, endedAt: Date.now(),
  };
  assert.strictEqual(anticheat.recordGame({ ...base }), null, 'casual game');
  assert.strictEqual(anticheat.recordGame({ ...base, ranked: true, bot: true }), null, 'bot game');
  const g = anticheat.recordGame({ ...base, ranked: true, eloAfter: { alice: { before: 1000, after: 1016 }, bob: { before: 1000, after: 984 } } });
  assert.ok(g && g.id);
  assert.ok(g.analysis.black.flags.includes('steady-timing'));
  assert.strictEqual(anticheat.recordGame({ ...base, ranked: true }), null, 'same game twice');
  assert.strictEqual(anticheat.recordGame({ ...base, gameNo: 2, tournamentId: 't1' }).tournament, true);

  const s = anticheat.playerSummary('alice');
  assert.strictEqual(s.games, 2);
  assert.ok(s.counts['steady-timing'] >= 1);
  assert.ok(s.score > 0);
});

test('admins come from ADMIN_USERS, case does not matter', () => {
  assert.strictEqual(moderation.isAdmin('lauge'), true);
  assert.strictEqual(moderation.isAdmin('SOPHEY'), true);
  assert.strictEqual(moderation.isAdmin('andii'), false);
  assert.strictEqual(moderation.isAdmin(''), false);
});

test('a ban blocks the account, calls the ban hook, and can be undone', () => {
  const kicked = [];
  moderation.setBanHook((name) => kicked.push(name));
  assert.strictEqual(moderation.banMessage('cheater1'), null);
  moderation.ban('cheater1', 'lauge', 'engine use');
  assert.strictEqual(moderation.isBanned('Cheater1'), true);
  assert.strictEqual(moderation.banMessage('cheater1'), 'This account is banned: engine use');
  assert.deepStrictEqual(kicked, ['cheater1']);
  assert.strictEqual(moderation.summary('cheater1').ban.reason, 'engine use');
  moderation.unban('cheater1');
  assert.strictEqual(moderation.isBanned('cheater1'), false);
  assert.strictEqual(moderation.banMessage('cheater1'), null);
});
