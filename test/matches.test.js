// Tests the lobby / settings / start / timer logic of server/matches.js.
// Express and auth are replaced by tiny fakes, so this runs without npm install.
// Run with:  npm test
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');

// ---------- fakes ----------
const routes = [];
let paramFn = null;
const fakeExpress = { Router() {
  const r = { use() {}, param(name, fn) { paramFn = fn; } };
  for (const method of ['get', 'post']) r[method] = (path, fn) => routes.push({ method: method.toUpperCase(), path, fn });
  return r;
} };
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'express') return fakeExpress;
  if (request === './auth') return { requireAuth: (q, s, n) => n() };
  return origLoad.call(this, request, ...rest);
};
require('../server/matches');
Module._load = origLoad;

// call('POST', '/api/match/abc/move', 'alice', { row, col }) -> { status, body }
function call(method, url, user, body) {
  const parts = url.split('/');
  for (const r of routes) {
    if (r.method !== method) continue;
    const rp = r.path.split('/');
    if (rp.length !== parts.length) continue;
    const params = {};
    if (!rp.every((seg, i) => (seg.startsWith(':') ? ((params[seg.slice(1)] = parts[i]), true) : seg === parts[i]))) continue;
    const req = { session: { user: { username: user } }, body: body || {}, params };
    let out = { status: 200, body: null };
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

function newRoom(host, guest) {
  const id = call('POST', '/api/match', host).body.matchId;
  const code = call('GET', '/api/match/' + id + '/state', host).body.match.code;
  if (guest) call('POST', '/api/match/join', guest, { code });
  return id;
}
const state = (id, user) => call('GET', '/api/match/' + id + '/state', user).body.match;

// ---------- tests ----------
test('room: second player joins into the lobby, game does not start by itself', () => {
  const id = newRoom('h1', 'g1');
  const m = state(id, 'h1');
  assert.strictEqual(m.status, 'ready');
  assert.strictEqual(m.host, 'h1');
  assert.strictEqual(m.guest, 'g1');
  assert.strictEqual(m.isHost, true);
  assert.strictEqual(state(id, 'g1').isHost, false);
  assert.ok(call('POST', '/api/match/' + id + '/move', 'h1', { row: 9, col: 9 }).body.error);
});

test('only the host can change settings or start', () => {
  const id = newRoom('h2', 'g2');
  const bad = call('POST', '/api/match/' + id + '/settings', 'g2', { starter: 'guest' });
  assert.strictEqual(bad.status, 403);
  assert.strictEqual(state(id, 'h2').settings.starter, 'host');
  assert.strictEqual(call('POST', '/api/match/' + id + '/start', 'g2').status, 403);
  assert.strictEqual(state(id, 'g2').status, 'ready');

  const ok = call('POST', '/api/match/' + id + '/settings', 'h2', { starter: 'guest', starterColor: 'white' });
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(state(id, 'g2').settings.starter, 'guest'); // the guest sees it
  assert.strictEqual(call('POST', '/api/match/' + id + '/settings', 'h2', { starter: 'x' }).status, 400);
});

test('guest starts as White: guest moves first, colours follow the settings', () => {
  const id = newRoom('h3', 'g3');
  call('POST', '/api/match/' + id + '/settings', 'h3', { starter: 'guest', starterColor: 'white' });
  assert.strictEqual(call('POST', '/api/match/' + id + '/start', 'h3').status, 200);
  const m = state(id, 'g3');
  assert.strictEqual(m.status, 'playing');
  assert.strictEqual(m.myColor, 'white');
  assert.strictEqual(m.turn, 'white');
  assert.strictEqual(state(id, 'h3').myColor, 'black');
  assert.ok(call('POST', '/api/match/' + id + '/move', 'h3', { row: 1, col: 1 }).body.error, 'host must wait');
  assert.strictEqual(call('POST', '/api/match/' + id + '/move', 'g3', { row: 1, col: 1 }).status, 200);
  assert.strictEqual(state(id, 'h3').turn, 'black');
});

test('settings are locked once the game runs', () => {
  const id = newRoom('h4', 'g4');
  call('POST', '/api/match/' + id + '/start', 'h4');
  assert.strictEqual(call('POST', '/api/match/' + id + '/settings', 'h4', { showTimer: false }).status, 400);
  assert.strictEqual(call('POST', '/api/match/' + id + '/start', 'h4').status, 400);
});

test('random starter: coin flip picks one of the two, no moves before the flip is over', () => {
  const seen = new Set();
  for (let i = 0; i < 40; i++) {
    const id = newRoom('rh' + i, 'rg' + i);
    call('POST', '/api/match/' + id + '/settings', 'rh' + i, { starter: 'random' });
    call('POST', '/api/match/' + id + '/start', 'rh' + i);
    const m = state(id, 'rh' + i);
    assert.ok(m.coin && (m.coin.winner === 'rh' + i || m.coin.winner === 'rg' + i));
    assert.ok(m.timer.startsInMs > 0 && m.timer.running === false);
    assert.strictEqual(m.players.black.username, m.coin.winner); // starter plays Black (default)
    assert.ok(call('POST', '/api/match/' + id + '/move', m.coin.winner, { row: 0, col: 0 }).body.error);
    seen.add(m.coin.winner === 'rh' + i ? 'host' : 'guest');
  }
  assert.strictEqual(seen.size, 2, 'both outcomes should happen in 40 flips');
});

test('timer counts up while playing and stops when the game ends', async () => {
  const id = newRoom('h5', 'g5');
  call('POST', '/api/match/' + id + '/start', 'h5');
  await new Promise((r) => setTimeout(r, 60));
  const a = state(id, 'h5').timer;
  assert.ok(a.running && a.elapsedMs >= 50);
  call('POST', '/api/match/' + id + '/leave', 'g5'); // game over: h5 wins
  const b = state(id, 'h5');
  assert.strictEqual(b.status, 'finished');
  assert.strictEqual(b.timer.running, false);
  await new Promise((r) => setTimeout(r, 60));
  assert.strictEqual(state(id, 'h5').timer.elapsedMs, b.timer.elapsedMs, 'frozen after the end');
});

test('guest leaves the lobby: room goes back to waiting; host leaves: guest becomes host', () => {
  const id = newRoom('h6', 'g6');
  call('POST', '/api/match/' + id + '/leave', 'g6');
  assert.strictEqual(state(id, 'h6').status, 'waiting');
  assert.strictEqual(call('GET', '/api/match/' + id + '/state', 'g6').status, 403);

  const id2 = newRoom('h7', 'g7');
  call('POST', '/api/match/' + id2 + '/settings', 'h7', { starter: 'guest' });
  call('POST', '/api/match/' + id2 + '/leave', 'h7');
  const m = state(id2, 'g7');
  assert.strictEqual(m.status, 'waiting');
  assert.strictEqual(m.host, 'g7');
  assert.strictEqual(m.isHost, true);
});

test('quick matches start right away with the default settings', () => {
  const a = call('POST', '/api/matchmaking/find', 'q1').body.matchId;
  const b = call('POST', '/api/matchmaking/find', 'q2').body.matchId;
  assert.strictEqual(a, b);
  const m = state(a, 'q2');
  assert.strictEqual(m.status, 'playing');
  assert.strictEqual(m.settings.starter, 'host');
  assert.strictEqual(state(a, 'q1').myColor, 'black');
});

test('restart uses the same settings (needs both players)', () => {
  const id = newRoom('h8', 'g8');
  call('POST', '/api/match/' + id + '/settings', 'h8', { starter: 'guest', starterColor: 'white' });
  call('POST', '/api/match/' + id + '/start', 'h8');
  call('POST', '/api/match/' + id + '/move', 'g8', { row: 3, col: 3 });
  call('POST', '/api/match/' + id + '/restart', 'h8');
  assert.strictEqual(state(id, 'g8').moves, 1, 'one player is not enough');
  call('POST', '/api/match/' + id + '/restart', 'g8');
  const m = state(id, 'g8');
  assert.strictEqual(m.moves, 0);
  assert.strictEqual(m.turn, 'white');
  assert.strictEqual(m.myColor, 'white');
});

test('rounds: the match stops after the host\'s round count', () => {
  const id = newRoom('rr-h', 'rr-g');
  assert.strictEqual(call('POST', '/api/match/' + id + '/settings', 'rr-h', { rounds: 2 }).status, 200);
  assert.strictEqual(call('POST', '/api/match/' + id + '/start', 'rr-h').status, 200);

  // Host is Black and starts; win the first round with a straight five on row 0.
  const win = [
    ['rr-h', 0, 0], ['rr-g', 1, 0], ['rr-h', 0, 1], ['rr-g', 1, 1],
    ['rr-h', 0, 2], ['rr-g', 1, 2], ['rr-h', 0, 3], ['rr-g', 1, 3],
    ['rr-h', 0, 4],
  ];
  for (const [who, row, col] of win) {
    assert.strictEqual(call('POST', '/api/match/' + id + '/move', who, { row, col }).status, 200);
  }

  const first = state(id, 'rr-h');
  assert.strictEqual(first.status, 'finished');
  assert.strictEqual(first.gameNo, 1);
  assert.strictEqual(first.series.rounds, 2);
  assert.strictEqual(first.series.over, false);
  assert.ok(first.nextRoundInMs > 0, 'the next round is scheduled');
  assert.strictEqual(first.series.wins['rr-h'], 1);

  // Both pressing Next round starts it at once (instead of waiting).
  call('POST', '/api/match/' + id + '/restart', 'rr-h');
  call('POST', '/api/match/' + id + '/restart', 'rr-g');
  const second = state(id, 'rr-h');
  assert.strictEqual(second.status, 'playing');
  assert.strictEqual(second.gameNo, 2);
  assert.strictEqual(second.nextRoundInMs, 0);

  for (const [who, row, col] of win) {
    assert.strictEqual(call('POST', '/api/match/' + id + '/move', who, { row, col }).status, 200);
  }

  const last = state(id, 'rr-h');
  assert.strictEqual(last.status, 'finished');
  assert.strictEqual(last.gameNo, 2);
  assert.strictEqual(last.series.over, true);
  assert.strictEqual(last.nextRoundInMs, 0);
  assert.strictEqual(last.series.wins['rr-h'], 2);
  assert.strictEqual(call('POST', '/api/match/' + id + '/restart', 'rr-h').status, 400);
});

// ---------- public / private rooms, lobby list, spectating ----------
const lobbies = (user) => call('GET', '/api/lobbies', user).body.lobbies;
const live = (user) => call('GET', '/api/live', user).body.live;
const watch = (id, user) => call('GET', '/api/watch/' + id, user);

test('rooms are private by default and only public ones are listed (without codes)', () => {
  const priv = call('POST', '/api/match', 'vp1').body;
  assert.strictEqual(priv.visibility, 'private');
  const pub = call('POST', '/api/match', 'vp2', { visibility: 'public' }).body;
  assert.strictEqual(pub.visibility, 'public');
  const list = lobbies('someone');
  assert.ok(list.some((l) => l.id === pub.matchId && l.host === 'vp2'));
  assert.ok(!list.some((l) => l.id === priv.matchId), 'private rooms are not listed');
  assert.ok(list.every((l) => l.code === undefined), 'the list never shows room codes');
  assert.strictEqual(list.find((l) => l.id === pub.matchId).mine, false);
  assert.strictEqual(lobbies('vp2').find((l) => l.id === pub.matchId).mine, true);
  assert.strictEqual(call('POST', '/api/match', 'vp3', { visibility: 'secret' }).status, 400);
});

test('join a public room from the list by id; private rooms cannot be joined by id', () => {
  const pub = call('POST', '/api/match', 'jh1', { visibility: 'public' }).body.matchId;
  const priv = call('POST', '/api/match', 'jh2', { visibility: 'private' }).body.matchId;
  assert.strictEqual(call('POST', '/api/match/join', 'jg2', { matchId: priv }).status, 404);
  assert.strictEqual(call('POST', '/api/match/join', 'jg1', { matchId: pub }).status, 200);
  assert.strictEqual(state(pub, 'jh1').guest, 'jg1');
  assert.ok(!lobbies('x').some((l) => l.id === pub), 'a full room leaves the list');
  assert.strictEqual(call('POST', '/api/match/join', 'jg3', { matchId: pub }).status, 400);
  assert.strictEqual(call('POST', '/api/match/join', 'jg4', { matchId: 'nope' }).status, 404);
  // the code still works for a private room
  const code = state(priv, 'jh2').code;
  assert.strictEqual(call('POST', '/api/match/join', 'jg2', { code }).status, 200);
});

test('the host can switch a room between public and private in the lobby', () => {
  const id = call('POST', '/api/match', 'sw1', { visibility: 'public' }).body.matchId;
  assert.strictEqual(call('POST', '/api/match/join', 'sw2', { code: state(id, 'sw1').code }).status, 200);
  assert.strictEqual(call('POST', '/api/match/' + id + '/settings', 'sw2', { visibility: 'private' }).status, 403);
  const r = call('POST', '/api/match/' + id + '/settings', 'sw1', { visibility: 'private', showTimer: false });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.match.visibility, 'private');
  assert.strictEqual(r.body.match.settings.showTimer, false);
  assert.strictEqual(call('POST', '/api/match/' + id + '/settings', 'sw1', { visibility: 'x' }).status, 400);
  assert.strictEqual(state(id, 'sw1').visibility, 'private');
});

test('spectators: can watch a running public match but never move', () => {
  const id = newRoom('wh1', 'wg1');
  call('POST', '/api/match/' + id + '/settings', 'wh1', { visibility: 'public' });
  assert.strictEqual(watch(id, 'fan').status, 400, 'not started yet');
  call('POST', '/api/match/' + id + '/start', 'wh1');
  assert.ok(live('fan').some((g) => g.id === id && g.black === 'wh1' && g.white === 'wg1'));

  const w = watch(id, 'fan');
  assert.strictEqual(w.status, 200);
  assert.strictEqual(w.body.match.spectating, true);
  assert.strictEqual(w.body.match.myColor, null);
  assert.strictEqual(w.body.match.code, null, 'spectators do not get the room code');
  assert.strictEqual(w.body.match.isHost, false);
  watch(id, 'fan2');
  assert.strictEqual(state(id, 'wh1').watching, 2, 'the players see how many are watching');

  // spectators cannot use the player routes
  assert.strictEqual(call('GET', '/api/match/' + id + '/state', 'fan').status, 403);
  assert.strictEqual(call('POST', '/api/match/' + id + '/move', 'fan', { row: 0, col: 0 }).status, 403);

  // they see the moves as they happen
  call('POST', '/api/match/' + id + '/move', 'wh1', { row: 4, col: 4 });
  assert.strictEqual(watch(id, 'fan').body.match.board[4][4], 'black');

  // a finished game is still watchable, but no longer "live"
  call('POST', '/api/match/' + id + '/leave', 'wg1');
  assert.ok(!live('fan').some((g) => g.id === id));
  const end = watch(id, 'fan').body.match;
  assert.strictEqual(end.status, 'finished');
  assert.strictEqual(end.winner, 'black');
});

test('private matches cannot be watched or listed; players are not counted as spectators', () => {
  const id = newRoom('ph1', 'pg1'); // private by default
  call('POST', '/api/match/' + id + '/start', 'ph1');
  assert.strictEqual(watch(id, 'nosy').status, 404);
  assert.ok(!live('nosy').some((g) => g.id === id));
  assert.strictEqual(watch('nope', 'nosy').status, 404);
  // a player opening the watch route is not a spectator (and sees their own colour, so the page can send them to the game)
  const own = watch(id, 'ph1');
  assert.strictEqual(own.status, 200);
  assert.strictEqual(own.body.match.myColor, 'black');
  assert.strictEqual(state(id, 'ph1').watching, 0);
});

test('quick matches are public: watchable, but not in the lobby list', () => {
  const id = call('POST', '/api/matchmaking/find', 'qa').body.matchId;
  assert.ok(!lobbies('z').some((l) => l.id === id), 'waiting quick matches are not lobbies');
  assert.strictEqual(call('POST', '/api/match/join', 'zz', { matchId: id }).status, 404);
  call('POST', '/api/matchmaking/find', 'qb');
  assert.ok(live('z').some((g) => g.id === id));
  assert.strictEqual(watch(id, 'z').status, 200);
  assert.strictEqual(call('POST', '/api/match/' + id + '/settings', 'qa', { visibility: 'private' }).status, 400);
});

// ---------- chess clock: 5 minutes each, only the player to move is running ----------
test('clock: 5 minutes each, runs for the player to move, stops for the other, time out loses', () => {
  const realNow = Date.now;
  let offset = 0;
  Date.now = () => realNow() + offset;
  try {
    const id = newRoom('clockA', 'clockB');
    call('POST', '/api/match/' + id + '/start', 'clockA');
    let m = state(id, 'clockA');
    assert.strictEqual(m.clock.totalMs, 300000);
    assert.strictEqual(m.clock.running, 'black');
    assert.ok(m.clock.black <= 300000 && m.clock.black > 299000);
    assert.strictEqual(m.clock.white, 300000);

    offset += 20000;                                   // black thinks for 20 s, then moves
    assert.strictEqual(call('POST', '/api/match/' + id + '/move', 'clockA', { row: 9, col: 9 }).status, 200);
    m = state(id, 'clockB');
    assert.strictEqual(m.clock.running, 'white');
    assert.ok(Math.abs(m.clock.black - 280000) < 1500, 'black paid for its 20 s: ' + m.clock.black);
    assert.ok(m.clock.white > 299000, 'white has not started yet');

    offset += 100000;                                  // black's clock must stand still while white thinks
    m = state(id, 'clockA');
    assert.ok(Math.abs(m.clock.black - 280000) < 1500, 'black stopped: ' + m.clock.black);
    assert.ok(Math.abs(m.clock.white - 200000) < 1500, 'white runs: ' + m.clock.white);
    assert.strictEqual(call('POST', '/api/match/' + id + '/move', 'clockB', { row: 9, col: 10 }).status, 200);

    offset += 290000;                                  // black (280 s left) takes 290 s: out of time
    m = state(id, 'clockB');
    assert.strictEqual(m.status, 'finished');
    assert.strictEqual(m.endReason, 'time');
    assert.strictEqual(m.winner, 'white');
    assert.strictEqual(m.clock.black, 0);
    assert.strictEqual(m.clock.running, null);
    const late = call('POST', '/api/match/' + id + '/move', 'clockA', { row: 0, col: 0 });
    assert.strictEqual(late.status, 400);
  } finally {
    Date.now = realNow;
  }
});

test('clock: a move on time keeps the game going; the clock does not run during the coin flip', () => {
  const realNow = Date.now;
  let offset = 0;
  Date.now = () => realNow() + offset;
  try {
    const id = newRoom('clockC', 'clockD');
    call('POST', '/api/match/' + id + '/settings', 'clockC', { starter: 'random' });
    call('POST', '/api/match/' + id + '/start', 'clockC');
    let m = state(id, 'clockC');
    assert.strictEqual(m.clock.running, null);         // coin in the air
    assert.strictEqual(m.clock[m.turn], 300000);
    offset += 5000;                                    // flip over (4 s)
    m = state(id, 'clockC');
    assert.strictEqual(m.clock.running, m.turn);
    assert.ok(m.clock[m.turn] > 298000, 'only the time after the flip counts: ' + m.clock[m.turn]);
  } finally {
    Date.now = realNow;
  }
});
