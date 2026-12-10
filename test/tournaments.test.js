// Tests the tournament logic of server/tournaments.js: even sizes with the exact
// number of players, join codes, drag seeding, kicking, closing the entry, deleting,
// host-started rounds and advancement after a game.
// Express, auth, matches, profiles and ratings are replaced by tiny fakes, so this
// runs without npm install.  Run with:  npm test
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');

// ---------- fakes ----------
const fakeExpress = { Router() { return { use() {}, get() {}, post() {} }; } };
let nextMatch = 1;
const started = [];   // matches created by the fake createTournamentMatch
const fakeMatches = {
  currentMatchFor: () => null,
  createTournamentMatch(a, b, tournamentId, spectate) {
    const m = {
      id: 'tm' + (nextMatch++),
      tournamentId,
      players: { black: a, white: b },
      winner: null,
      visibility: spectate === false ? 'private' : 'public',
    };
    started.push(m);
    return m;
  },
};

const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'express') return fakeExpress;
  if (request === './auth') return { requireAuth: (q, s, n) => n() };
  if (request === './matches') return fakeMatches;
  if (request === './profiles') return { getAvatar: () => null };
  if (request === './ratings') return { get: () => ({ elo: 1000 }) };
  return origLoad.call(this, request, ...rest);
};
const tournaments = require('../server/tournaments');
Module._load = origLoad;

// ---------- helpers ----------
let n = 0;
function names(size) {
  return Array.from({ length: size }, () => 'p' + (++n));
}

// Creates a full tournament (one host + `size` players) and starts it.
// Returns { t, host, players }.
function running(size, options) {
  const all = names(size + 1);
  const host = all[0];
  const players = all.slice(1);
  const t = tournaments.create(host, 'Test ' + n, size, options).tournament;
  for (const p of players) assert.ok(!tournaments.join(t.id, p).error);
  assert.ok(!tournaments.start(t.id, host).error);
  return { t, host, players };
}

// Both players press Ready; returns the match id.
function readyMatch(t, a, b) {
  const first = tournaments.ready(t.id, a);
  assert.strictEqual(first.matchId, null);
  const second = tournaments.ready(t.id, b);
  assert.ok(second.matchId, second.error);
  return second.matchId;
}

// The game is over: `winner` is the username that won.
function finish(t, matchId, a, b, winner) {
  const m = started.find((x) => x.id === matchId);
  m.winner = winner === a ? 'black' : 'white';
  tournaments.matchFinished(m);
}

// Plays every open match of the active round; the first player wins unless choose says otherwise.
function playRound(t, host, choose) {
  for (const slot of t.rounds[t.activeRound]) {
    if (slot.winner) continue;                        // bye
    const matchId = readyMatch(t, slot.a, slot.b);
    finish(t, matchId, slot.a, slot.b, choose ? choose(slot) : slot.a);
  }
  if (t.status === 'running') assert.ok(!tournaments.nextRound(t.id, host).error);
}

// ---------- tests ----------

test('tournament: clean sizes (powers of two) - everybody plays, no byes', () => {
  assert.deepStrictEqual(tournaments.SIZES, [2, 4, 8, 16, 32]);
  assert.ok(tournaments.create('someone', 'Six', 6).error);
  assert.ok(tournaments.create('someone', 'Huge', 64).error);

  const all = names(9);
  const host = all[0];
  const players = all.slice(1);                       // 8 players
  const t = tournaments.create(host, 'Eight', 8).tournament;
  assert.strictEqual(t.players.length, 0);            // the host does not join
  for (const p of players) tournaments.join(t.id, p);
  tournaments.start(t.id, host);

  assert.strictEqual(t.rounds.length, 3);
  assert.strictEqual(t.rounds[0].length, 4);
  assert.deepStrictEqual(t.rounds[0].map((s) => [s.a, s.b]), [
    [players[0], players[1]],
    [players[2], players[3]],
    [players[4], players[5]],
    [players[6], players[7]],
  ]);
  assert.ok(t.rounds.every((round) => round.every((s) => !s.bye)));
  assert.strictEqual(t.rounds[1].length, 2);
  assert.strictEqual(t.rounds[2].length, 1);          // the final
});

test('tournament: the smallest tournament (2 players) is one final', () => {
  const { t, players } = running(2);
  assert.strictEqual(t.rounds.length, 1);
  assert.strictEqual(t.rounds[0].length, 1);
  finish(t, readyMatch(t, players[0], players[1]), players[0], players[1], players[1]);
  assert.strictEqual(t.status, 'done');
  assert.strictEqual(t.champion, players[1]);
});

test('tournament: a player count that is not 2, 4, 8, 16 or 32 is refused', () => {
  const all = names(7);
  const host = all[0];
  const t = tournaments.create(host, 'Six', 8).tournament;
  for (const p of all.slice(1)) tournaments.join(t.id, p);   // 6 players
  assert.ok(tournaments.start(t.id, host).error);            // no byes allowed
});

test('tournament: closing the entry does not make an odd count playable', () => {
  const all = names(4);
  const host = all[0];
  const players = all.slice(1);                               // 3 players
  const t = tournaments.create(host, 'Three', 4).tournament;
  for (const p of players) tournaments.join(t.id, p);
  assert.ok(tournaments.setClosed(t.id, host, true).tournament);
  assert.ok(tournaments.start(t.id, host).error);             // still no byes
  assert.ok(tournaments.kick(t.id, host, players[2]).tournament); // down to 2
  assert.ok(!tournaments.start(t.id, host).error);
  assert.strictEqual(t.rounds.length, 1);                     // one final
});

test('tournament: a join code makes it private, and the host does not play', () => {
  const all = names(4);
  const host = all[0];
  const a = all[1];
  const b = all[2];
  const t = tournaments.create(host, 'Secret', 4, { code: 'auto' }).tournament;
  assert.ok(t.code && t.code.length === 6);

  assert.ok(tournaments.join(t.id, host, t.code).error);  // the host cannot play in their own tournament
  assert.ok(tournaments.join(t.id, a).error);             // no code
  assert.ok(tournaments.join(t.id, a, 'WRONG').error);    // wrong code
  assert.ok(tournaments.join(t.id, a, t.code).tournament);

  assert.strictEqual(tournaments.list(b).find((x) => x.id === t.id), undefined); // hidden
  assert.ok(tournaments.list(a).find((x) => x.id === t.id));                     // visible to members
  assert.ok(tournaments.list(host).find((x) => x.id === t.id));                  // and to the host

  assert.ok(tournaments.joinByCode('NOPE', b).error);
  assert.ok(tournaments.joinByCode(t.code, b).tournament);
});

test('tournament: the host drags the seeding order', () => {
  const all = names(5);
  const host = all[0];
  const players = all.slice(1);
  const t = tournaments.create(host, 'Seeding', 4).tournament;
  for (const p of players) tournaments.join(t.id, p);
  const reversed = players.slice().reverse();

  assert.ok(tournaments.seed(t.id, players[0], reversed).error);          // host only
  const saved = tournaments.seed(t.id, host, reversed).tournament;
  assert.deepStrictEqual(saved.players, reversed);
  assert.ok(tournaments.seed(t.id, host, reversed.slice(1)).error);       // wrong length
  assert.ok(tournaments.seed(t.id, host, [players[0], players[0], players[1], players[2]]).error); // duplicate

  const v = tournaments.view(saved, host);
  assert.deepStrictEqual(v.previewRounds[0].matches.map((m) => [m.a, m.b]), [
    [reversed[0], reversed[1]],
    [reversed[2], reversed[3]],
  ]);
});

test('tournament: the host kicks players, closes the entry and deletes', () => {
  const all = names(4);
  const host = all[0];
  const a = all[1];
  const b = all[2];
  const c = all[3];
  const t = tournaments.create(host, 'Admin', 4).tournament;
  tournaments.join(t.id, a);
  tournaments.join(t.id, b);

  assert.ok(tournaments.kick(t.id, a, b).error);                    // only the host
  assert.ok(tournaments.kick(t.id, host, 'nobody').error);          // not in it
  assert.deepStrictEqual(tournaments.kick(t.id, host, b).tournament.players, [a]);

  assert.ok(tournaments.setClosed(t.id, host, true).error);         // needs 2 players
  tournaments.join(t.id, b);
  const closed = tournaments.setClosed(t.id, host, true).tournament;
  assert.strictEqual(closed.closed, true);
  assert.ok(tournaments.join(t.id, c).error);                       // no more joins

  const v = tournaments.view(closed, host);
  assert.strictEqual(v.canStart, true);                             // closed with 2 players
  assert.ok(!tournaments.start(t.id, host).error);

  const t2 = tournaments.create(host, 'Delete me', 4).tournament;
  assert.ok(tournaments.remove(t2.id, a).error);                    // only the host
  assert.ok(tournaments.remove(t2.id, host).ok);
  assert.strictEqual(tournaments.list(host).find((x) => x.id === t2.id), undefined);
});

test('tournament: the host starts each round after the last one is played', () => {
  const { t, host, players } = running(4);
  const [a, b, c, d] = players;

  finish(t, readyMatch(t, a, b), a, b, a);
  assert.ok(tournaments.nextRound(t.id, host).error);               // the other semi is still open

  finish(t, readyMatch(t, c, d), c, d, c);
  assert.deepStrictEqual([t.rounds[1][0].a, t.rounds[1][0].b], [a, c]); // the final is drawn
  assert.ok(tournaments.ready(t.id, a).error);                      // but not started yet
  assert.ok(tournaments.nextRound(t.id, c).error);                  // only the host
  assert.ok(!tournaments.nextRound(t.id, host).error);              // the host starts it

  finish(t, readyMatch(t, a, c), a, c, a);
  assert.strictEqual(t.status, 'done');
  assert.strictEqual(t.champion, a);
});

test('tournament: 8 players need three host-started rounds', () => {
  const { t, host, players } = running(8);
  assert.strictEqual(t.rounds.length, 3);
  const pick = (slot) => ((slot.a === players[0] || slot.b === players[0]) ? players[0] : slot.b);
  playRound(t, host, pick);
  playRound(t, host, pick);
  playRound(t, host, pick);
  assert.strictEqual(t.status, 'done');
  assert.strictEqual(t.champion, players[0]);
});

test('tournament: a draw replays the same pairing instead of eliminating anybody', () => {
  const { t, players } = running(4);
  const [a, b] = players;
  const matchId = readyMatch(t, a, b);
  const m = started.find((x) => x.id === matchId);
  m.winner = null;                                  // full board
  tournaments.matchFinished(m);

  const slot = t.rounds[0][0];
  assert.strictEqual(slot.matchId, null);            // ready again
  assert.strictEqual(slot.winner, null);
  assert.notStrictEqual(readyMatch(t, a, b), matchId);
});

test('tournament: the host edits the settings until it starts (size, code, spectators)', () => {
  const all = names(9);
  const host = all[0];
  const players = all.slice(1);
  const t = tournaments.create(host, 'Old name', 8).tournament;
  for (let i = 0; i < 5; i++) tournaments.join(t.id, players[i]);   // 5 players

  assert.ok(tournaments.update(t.id, players[1], { name: 'Nope' }).error); // only the host
  assert.ok(tournaments.update(t.id, host, { size: 4 }).error);            // 5 players do not fit in 4
  const edited = tournaments.update(t.id, host, {
    name: 'New name', size: 8, code: 'FRIENDS', spectate: false,
  }).tournament;
  assert.strictEqual(edited.name, 'New name');
  assert.strictEqual(edited.code, 'FRIENDS');
  assert.strictEqual(edited.spectate, false);

  for (let i = 5; i < 8; i++) tournaments.join(t.id, players[i], 'FRIENDS');
  tournaments.start(t.id, host);
  assert.ok(tournaments.update(t.id, host, { name: 'Too late' }).error);
});

test('tournament: with spectators off, the games are private', () => {
  const { t, players } = running(4, { spectate: false });
  const matchId = readyMatch(t, players[0], players[1]);
  assert.strictEqual(started.find((m) => m.id === matchId).visibility, 'private');
  assert.strictEqual(tournaments.view(t, players[2]).rounds[0].matches[0].watch, false);
});

test('tournament: with spectators on, live games can be watched by others', () => {
  const { t, players } = running(4);
  const matchId = readyMatch(t, players[0], players[1]);
  assert.strictEqual(started.find((m) => m.id === matchId).visibility, 'public');
  const match = tournaments.view(t, players[2]).rounds[0].matches.find((m) => m.matchId === matchId);
  assert.strictEqual(match.watch, true);
  assert.strictEqual(match.matchId, matchId);
});

test('tournament: bot-filled demo tournaments play themselves out (and stay out of profiles)', () => {
  const host = names(1)[0];
  const t = tournaments.create(host, 'Demo', 4).tournament;
  assert.ok(tournaments.fillBots(t.id, 'not_the_host').error);    // host only
  assert.ok(!tournaments.fillBots(t.id, host).error);
  assert.strictEqual(t.players.length, 4);
  assert.ok(t.players.every((p) => p.startsWith('Bot ')));
  assert.strictEqual(t.demo, true);
  assert.deepStrictEqual(t.players.map((p) => p), t.players);      // four distinct bots

  tournaments.start(t.id, host);
  assert.ok(t.rounds[0].every((s) => s.winner));                   // every round-0 game had a bot
  assert.ok(!tournaments.nextRound(t.id, host).error);
  assert.strictEqual(t.status, 'done');
  assert.ok(t.champion && t.champion.startsWith('Bot '));
  assert.strictEqual(tournaments.historyFor(t.champion).played, 0); // a demo is not a real result
});

test('profile: tournament history shows champions, the round reached and active players', () => {
  const { t, host, players } = running(4);
  const [a, b, c, d] = players;
  finish(t, readyMatch(t, a, b), a, b, a);
  finish(t, readyMatch(t, c, d), c, d, c);
  tournaments.nextRound(t.id, host);
  finish(t, readyMatch(t, a, c), a, c, a);

  const champion = tournaments.historyFor(a);
  assert.strictEqual(champion.championships, 1);
  assert.strictEqual(champion.entries[0].result, 'champion');
  assert.strictEqual(champion.entries[0].round, 'Final');

  const semiLoser = tournaments.historyFor(b);
  assert.strictEqual(semiLoser.championships, 0);
  assert.strictEqual(semiLoser.entries[0].result, 'eliminated');
  assert.strictEqual(semiLoser.entries[0].round, 'Semifinal');

  const active = running(4);
  assert.strictEqual(tournaments.historyFor(active.players[1]).entries[0].result, 'playing');
});

test('tournament: leaving an open tournament frees the player again', () => {
  const all = names(3);
  const host = all[0];
  const a = all[1];
  const t = tournaments.create(host, 'Leave me', 4).tournament;
  tournaments.join(t.id, a);
  assert.ok(tournaments.leave(t.id, a).ok);
  assert.ok(!tournaments.tournamentOf(a));
  assert.strictEqual(t.host, host);                  // the host is not a player
  assert.ok(!tournaments.create(a, 'Now possible', 4).error);
});
