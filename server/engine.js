// server/engine.js
// The Gomoku engine behind the computer opponents (Potato ... Stockhawk).
//
// How it thinks
//   * The board is split into every possible line of five squares ("windows",
//     1020 of them on 19x19). A window that only holds stones of one colour is
//     worth something for that colour: the more stones, the more it is worth.
//     The sum of all windows is the evaluation. It is updated incrementally, so
//     placing or removing a stone only touches the 20 windows through that square.
//   * Tactics first: win now, block a five, find a forced win by continuous fours
//     (VCF), and (strong levels) make sure the opponent has no forced win after
//     our move.
//   * Then an alpha-beta search (negamax with a transposition table, iterative
//     deepening and a time limit) over the most promising squares.
//
// How the weak bots are weak
//   Every level has a "personality" in LEVELS: how often it overlooks its own
//   five, a four or an open three of the opponent, how often it plays a random
//   move nearby, and how much noise it adds to its judgement. Low levels only
//   look one move ahead; the strong ones search deeper and make no such mistakes.
//
// This file does not know about matches or the server. bot.js calls it (through a
// worker thread for the levels that think for a while, so the server never freezes).

'use strict';

const N = 19;
const CELLS = N * N;
const EMPTY = 0;
const BLACK = 1;
const WHITE = 2;

// ---------- WINDOWS ----------

const WIN_CELLS = [];          // window -> its 5 cells
const CELL_WINS = [];          // cell -> windows that contain it
for (let i = 0; i < CELLS; i++) CELL_WINS.push([]);
for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const er = r + dr * 4;
      const ec = c + dc * 4;
      if (er < 0 || er >= N || ec < 0 || ec >= N) continue;
      const cells = [];
      for (let k = 0; k < 5; k++) cells.push((r + dr * k) * N + (c + dc * k));
      const id = WIN_CELLS.length;
      WIN_CELLS.push(cells);
      for (const cell of cells) CELL_WINS[cell].push(id);
    }
  }
}
const WINS = WIN_CELLS.length;

// The value of a window with n stones of one colour (and none of the other).
const V = [0, 4, 60, 900, 20000, 0];
const WIN_SCORE = 10000000;

// Cells within 2 squares (the squares worth looking at around a stone).
const NEAR = [];
for (let i = 0; i < CELLS; i++) {
  const r = Math.floor(i / N);
  const c = i % N;
  const list = [];
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      if (!dr && !dc) continue;
      const rr = r + dr;
      const cc = c + dc;
      if (rr >= 0 && rr < N && cc >= 0 && cc < N) list.push(rr * N + cc);
    }
  }
  NEAR.push(list);
}

// Zobrist keys for the transposition table (two 26-bit halves -> one safe integer).
let seed = 0x2545f491;
function rnd26() {
  seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
  return (seed >>> 0) & 0x3ffffff;
}
const ZA = [[], [], []];
const ZB = [[], [], []];
for (const color of [BLACK, WHITE]) {
  for (let i = 0; i < CELLS; i++) { ZA[color].push(rnd26()); ZB[color].push(rnd26()); }
}

// ---------- POSITION ----------

class Position {
  constructor() {
    this.board = new Int8Array(CELLS);
    this.cnt = [null, new Uint8Array(WINS), new Uint8Array(WINS)];
    this.near = new Uint8Array(CELLS);      // how many stones are within 2 squares
    this.score = 0;                         // evaluation from Black's point of view
    this.fours = [0, 0, 0];                 // windows with 4 stones of one colour and none of the other
    this.stones = 0;
    this.ha = 0;
    this.hb = 0;
  }

  static from(board2d) {
    const p = new Position();
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        const v = board2d[r][c];
        if (v === 'black') p.play(r * N + c, BLACK);
        else if (v === 'white') p.play(r * N + c, WHITE);
      }
    }
    return p;
  }

  play(cell, color) {
    const opp = 3 - color;
    const mine = this.cnt[color];
    const theirs = this.cnt[opp];
    let delta = 0;
    for (const w of CELL_WINS[cell]) {
      const m = mine[w];
      const t = theirs[w];
      if (t === 0) {
        delta += V[m + 1] - V[m];
        if (m === 3) this.fours[color]++;
      } else if (m === 0) {
        delta += V[t];                       // that window is dead for the opponent now
        if (t === 4) this.fours[opp]--;
      }
      mine[w] = m + 1;
    }
    this.score += color === BLACK ? delta : -delta;
    this.board[cell] = color;
    for (const n of NEAR[cell]) this.near[n]++;
    this.stones++;
    this.ha ^= ZA[color][cell];
    this.hb ^= ZB[color][cell];
  }

  undo(cell) {
    const color = this.board[cell];
    const opp = 3 - color;
    const mine = this.cnt[color];
    const theirs = this.cnt[opp];
    let delta = 0;
    for (const w of CELL_WINS[cell]) {
      const m = mine[w] - 1;
      mine[w] = m;
      const t = theirs[w];
      if (t === 0) {
        delta += V[m + 1] - V[m];
        if (m === 3) this.fours[color]--;
      } else if (m === 0) {
        delta += V[t];
        if (t === 4) this.fours[opp]++;
      }
    }
    this.score -= color === BLACK ? delta : -delta;
    this.board[cell] = EMPTY;
    for (const n of NEAR[cell]) this.near[n]--;
    this.stones--;
    this.ha ^= ZA[color][cell];
    this.hb ^= ZB[color][cell];
  }

  key() { return this.ha * 67108864 + this.hb; }

  // Squares where `color` makes five right now (deduplicated).
  fiveCells(color) {
    const out = [];
    if (!this.fours[color]) return out;
    const mine = this.cnt[color];
    const theirs = this.cnt[3 - color];
    for (let w = 0; w < WINS; w++) {
      if (mine[w] !== 4 || theirs[w] !== 0) continue;
      for (const cell of WIN_CELLS[w]) {
        if (this.board[cell] === EMPTY && !out.includes(cell)) out.push(cell);
      }
    }
    return out;
  }

  // Would `color` get five by playing `cell`?
  makesFive(cell, color) {
    const mine = this.cnt[color];
    const theirs = this.cnt[3 - color];
    for (const w of CELL_WINS[cell]) if (mine[w] === 4 && theirs[w] === 0) return true;
    return false;
  }

  // How many different five-squares `color` would have after playing `cell`
  // (0: no four, 1: a four, 2+: an open four or double four = unstoppable).
  foursAfter(cell, color) {
    const mine = this.cnt[color];
    const theirs = this.cnt[3 - color];
    const spots = [];
    for (const w of CELL_WINS[cell]) {
      if (mine[w] !== 3 || theirs[w] !== 0) continue;
      for (const other of WIN_CELLS[w]) {
        if (other !== cell && this.board[other] === EMPTY && !spots.includes(other)) spots.push(other);
      }
    }
    return spots.length;
  }

  // How good `cell` is for `color`: what it builds plus what it takes from the opponent.
  moveValue(cell, color, defenseWeight) {
    const mine = this.cnt[color];
    const theirs = this.cnt[3 - color];
    let attack = 0;
    let defense = 0;
    for (const w of CELL_WINS[cell]) {
      const m = mine[w];
      const t = theirs[w];
      if (t === 0) attack += V[m + 1] - V[m];
      else if (m === 0) defense += V[t + 1] - V[t];
    }
    return attack + defense * (defenseWeight === undefined ? 0.9 : defenseWeight);
  }

  // Empty squares near a stone, best first: [{ cell, value }].
  candidates(color, defenseWeight) {
    const list = [];
    if (!this.stones) return [{ cell: 9 * N + 9, value: 0 }];
    for (let cell = 0; cell < CELLS; cell++) {
      if (this.board[cell] !== EMPTY || !this.near[cell]) continue;
      list.push({ cell, value: this.moveValue(cell, color, defenseWeight) });
    }
    list.sort((a, b) => b.value - a.value);
    return list;
  }

  // The evaluation for the side to move.
  evaluate(color) {
    return color === BLACK ? this.score : -this.score;
  }
}

// ---------- VCF: a forced win with fours only ----------
// `color` keeps making fours; the opponent must block each one. Returns the first
// move of a winning line or -1. `budget` limits the work ({ nodes }).

function vcf(pos, color, depth, budget, firstOnly) {
  const opp = 3 - color;
  const mine = pos.fiveCells(color);
  if (mine.length) return mine[0];
  if (depth <= 0 || budget.nodes <= 0) return -1;
  const theirs = pos.fiveCells(opp);
  let moves;
  if (theirs.length >= 2) return -1;
  if (theirs.length === 1) {
    if (!pos.foursAfter(theirs[0], color)) return -1;    // the forced block is not a four: the chain breaks
    moves = theirs;
  } else {
    moves = [];
    const cnt = pos.cnt[color];
    const other = pos.cnt[opp];
    for (let w = 0; w < WINS; w++) {
      if (cnt[w] !== 3 || other[w] !== 0) continue;
      for (const cell of WIN_CELLS[w]) {
        if (pos.board[cell] === EMPTY && !moves.includes(cell)) moves.push(cell);
      }
    }
    moves.sort((a, b) => pos.foursAfter(b, color) - pos.foursAfter(a, color));
  }
  for (const move of moves) {
    if (--budget.nodes <= 0) return -1;
    pos.play(move, color);
    const spots = pos.fiveCells(color);
    let win = false;
    if (spots.length >= 2) {
      win = true;
    } else if (spots.length === 1) {
      const block = spots[0];
      if (!pos.makesFive(block, opp)) {            // (the opponent cannot just win instead)
        pos.play(block, opp);
        // (if the block gave the opponent a five-threat, the next call only answers it with a four)
        win = vcf(pos, color, depth - 1, budget) !== -1;
        pos.undo(block);
      }
    }
    pos.undo(move);
    if (win) return move;
    if (firstOnly) break;
  }
  return -1;
}

// ---------- ALPHA-BETA ----------

class Searcher {
  constructor(pos, opts) {
    this.pos = pos;
    this.width = opts.width || 12;
    this.deadline = opts.deadline || Infinity;
    this.tt = new Map();
    this.nodes = 0;
    this.stopped = false;
  }

  timeUp() {
    if ((++this.nodes & 1023) === 0 && Date.now() > this.deadline) this.stopped = true;
    return this.stopped;
  }

  // Moves worth searching at this node: forced blocks if the opponent threatens five.
  moves(color) {
    const pos = this.pos;
    const opp = 3 - color;
    const block = pos.fiveCells(opp);
    if (block.length) return block.slice(0, 1).map((cell) => ({ cell }));
    const list = pos.candidates(color);
    // when the opponent can make an open four, only moves that answer it (or a four of our own) are sane
    return list.slice(0, this.width);
  }

  negamax(color, depth, alpha, beta, ply) {
    const pos = this.pos;
    const opp = 3 - color;
    if (pos.fiveCells(color).length) return WIN_SCORE - ply;
    const threats = pos.fiveCells(opp);
    if (threats.length >= 2) return -WIN_SCORE + ply + 1;
    if (pos.stones >= CELLS) return 0;
    if (depth <= 0 && !threats.length) return pos.evaluate(color);
    if (this.timeUp()) return 0;

    const key = pos.key() * 2 + (color === BLACK ? 0 : 1);
    const hit = this.tt.get(key);
    let bestFirst = -1;
    if (hit) {
      if (hit.depth >= depth) {
        if (hit.flag === 0) return hit.value;
        if (hit.flag === 1 && hit.value >= beta) return hit.value;
        if (hit.flag === -1 && hit.value <= alpha) return hit.value;
      }
      bestFirst = hit.move;
    }

    let list = this.moves(color);
    if (bestFirst >= 0) {
      const i = list.findIndex((m) => m.cell === bestFirst);
      if (i > 0) { const [m] = list.splice(i, 1); list.unshift(m); }
    }
    const nextDepth = threats.length ? depth : depth - 1;   // a forced block does not cost depth
    const startAlpha = alpha;
    let best = -Infinity;
    let bestMove = list.length ? list[0].cell : -1;
    for (const { cell } of list) {
      pos.play(cell, color);
      const value = -this.negamax(opp, nextDepth, -beta, -alpha, ply + 1);
      pos.undo(cell);
      if (this.stopped) return 0;
      if (value > best) { best = value; bestMove = cell; }
      if (value > alpha) alpha = value;
      if (alpha >= beta) break;
    }
    if (best === -Infinity) best = pos.evaluate(color);
    const flag = best <= startAlpha ? -1 : best >= beta ? 1 : 0;
    if (this.tt.size > 400000) this.tt.clear();
    this.tt.set(key, { depth, value: best, flag, move: bestMove });
    return best;
  }

  // Iterative deepening over `rootMoves`. Returns [{ cell, value }] best first.
  root(color, rootMoves, maxDepth) {
    const opp = 3 - color;
    let ranked = rootMoves.map((m) => ({ cell: m.cell, value: 0 }));
    for (let depth = 1; depth <= maxDepth; depth++) {
      const results = [];
      let alpha = -Infinity;
      for (const m of ranked) {
        this.pos.play(m.cell, color);
        const value = -this.negamax(opp, depth - 1, -Infinity, -alpha + 1, 1);
        this.pos.undo(m.cell);
        if (this.stopped) break;
        results.push({ cell: m.cell, value });
        if (value > alpha) alpha = value;
      }
      if (this.stopped) {
        // The unfinished depth searched the old best move first, so any move that beat
        // it at this depth really is better; otherwise keep the last finished depth.
        if (results.length > 1) {
          results.sort((a, b) => b.value - a.value);
          if (results[0].cell !== ranked[0].cell) ranked = [results[0], ...ranked.filter((m) => m.cell !== results[0].cell)];
        }
        break;
      }
      results.sort((a, b) => b.value - a.value);
      ranked = results;
      if (ranked[0].value >= WIN_SCORE - 100 || ranked[0].value <= -WIN_SCORE + 100) break;  // decided
    }
    return ranked;
  }
}

// ---------- THE LEVELS ----------
// elo is what the menu shows. The rest describes how the bot plays:
//   seeFive     chance it notices its own winning move
//   blockFour   chance it blocks a five-threat
//   blockThree  chance it reacts to an open three
//   random      chance of a random move near the stones
//   noise       how unsure it is about which normal move is best
//   vcf         how many fours ahead it looks for a forced win (0 = never)
//   guard       it checks that the opponent has no forced win after its move
//   depth/time  alpha-beta search depth and time limit (0 = no search)
//   slip        chance (strong bots) of taking the 2nd best move when it looks almost as good

const LEVELS = {
  potato:     { name: 'Potato',     elo: 200,  seeFive: 0.7,  blockFour: 0.55, blockThree: 0.15, random: 0.3,  noise: 1.4,  vcf: 0,  guard: false, depth: 0,  time: 0,    width: 0,  slip: 0 },
  goober:     { name: 'Goober',     elo: 500,  seeFive: 0.9,  blockFour: 0.72, blockThree: 0.3,  random: 0.16, noise: 1.0,  vcf: 0,  guard: false, depth: 0,  time: 0,    width: 0,  slip: 0 },
  menace:     { name: 'Menace',     elo: 1000, seeFive: 1,    blockFour: 1,    blockThree: 0.85, random: 0.02, noise: 0.25, vcf: 3,  guard: false, depth: 0,  time: 0,    width: 0,  slip: 0 },
  nemisis:    { name: 'Nemisis',    elo: 2000, seeFive: 1,    blockFour: 1,    blockThree: 1,    random: 0,    noise: 0,    vcf: 10, guard: false, depth: 4,  time: 400,  width: 10, slip: 0.12 },
  omniscient: { name: 'Omniscient', elo: 4000, seeFive: 1,    blockFour: 1,    blockThree: 1,    random: 0,    noise: 0,    vcf: 20, guard: true,  depth: 8,  time: 1200, width: 12, slip: 0 },
  stockhawk:  { name: 'Stockhawk',  elo: null, seeFive: 1,    blockFour: 1,    blockThree: 1,    random: 0,    noise: 0,    vcf: 30, guard: true,  depth: 12, time: 2500, width: 14, slip: 0, first: true },
};
const LEVEL_IDS = Object.keys(LEVELS);

function gauss() {
  let u = 0;
  let v = 0;
  while (!u) u = Math.random();
  while (!v) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function pick(list) { return list[Math.floor(Math.random() * list.length)]; }

// Squares where `color` would make an open four / double four (an open three is waiting there).
function openFourSpots(pos, color, list) {
  return list.filter((m) => pos.foursAfter(m.cell, color) >= 2);
}

// The opponent of `color` has a forced win if we "pass"?  Used to check a move.
function opponentWins(pos, opp, depth) {
  return vcf(pos, opp, depth, { nodes: 3000 }) !== -1;
}

// The heart of it: the square (0..360) the bot plays.
function think(pos, color, level) {
  const L = LEVELS[level] || LEVELS.menace;
  const opp = 3 - color;
  if (!pos.stones) return 9 * N + 9;
  const all = pos.candidates(color);
  if (!all.length) return -1;

  // 1. our own five
  const five = pos.fiveCells(color);
  if (five.length && Math.random() < L.seeFive) return five[0];

  // 2. their five
  const block = pos.fiveCells(opp);
  if (block.length && Math.random() < L.blockFour) return block[0];

  // 3. a forced win of our own (open four, or a chain of fours)
  if (L.vcf || L.depth) {
    const open = openFourSpots(pos, color, all);
    if (open.length && !block.length) return open[0].cell;
  }
  if (L.vcf && !block.length) {
    const win = vcf(pos, color, L.vcf, { nodes: L.depth ? 60000 : 2000 });
    if (win !== -1) return win;
  }

  // ---- the weak levels: one move ahead, with mistakes ----
  if (!L.depth) {
    if (Math.random() < L.random) {
      const close = all.filter((m) => {
        const r = Math.floor(m.cell / N);
        const c = m.cell % N;
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const rr = r + dr;
            const cc = c + dc;
            if ((dr || dc) && rr >= 0 && rr < N && cc >= 0 && cc < N && pos.board[rr * N + cc] !== EMPTY) return true;
          }
        }
        return false;
      });
      return pick(close.length ? close : all).cell;
    }
    let pool = all;
    // the opponent is about to make an open four: answer it (if it notices)
    const danger = openFourSpots(pos, opp, all);
    if (danger.length && Math.random() < L.blockThree) {
      const answers = all.filter((m) => danger.some((d) => d.cell === m.cell) || pos.foursAfter(m.cell, color) >= 1);
      if (answers.length) pool = answers;
    } else if (danger.length) {
      // it did not notice the danger: it just plays for itself
      pool = pos.candidates(color, 0.25);
    } else if (block.length) {
      // it missed the five-threat: plays for itself
      pool = pos.candidates(color, 0.25);
    }
    let best = null;
    for (const m of pool.slice(0, 25)) {
      const value = Math.max(1, m.value) * Math.exp(L.noise * gauss());
      if (!best || value > best.value) best = { cell: m.cell, value };
    }
    return best.cell;
  }

  // ---- the strong levels: search ----
  let rootMoves;
  if (block.length) {
    rootMoves = [{ cell: block[0] }];
  } else {
    rootMoves = all.slice(0, Math.max(L.width + 4, 16));
    // their open three: only moves that deal with it, or fours of our own
    const danger = openFourSpots(pos, opp, all);
    if (danger.length) {
      const answers = rootMoves.filter((m) => danger.some((d) => d.cell === m.cell) || pos.foursAfter(m.cell, color) >= 1);
      for (const d of danger) if (!answers.some((m) => m.cell === d.cell)) answers.push(d);
      // the squares next to the open three also stop it (the far ends of the line)
      if (answers.length) rootMoves = answers.concat(rootMoves.filter((m) => !answers.includes(m)).slice(0, 4));
    }
    if (L.guard) {
      const safe = rootMoves.filter((m) => {
        pos.play(m.cell, color);
        const lost = opponentWins(pos, opp, Math.min(L.vcf, 16));
        pos.undo(m.cell);
        return !lost;
      });
      if (safe.length) rootMoves = safe;
    }
  }
  if (rootMoves.length === 1) return rootMoves[0].cell;

  const searcher = new Searcher(pos, { width: L.width, deadline: Date.now() + L.time });
  const ranked = searcher.root(color, rootMoves, L.depth);
  if (L.slip && ranked.length > 1 && Math.random() < L.slip) {
    const gap = ranked[0].value - ranked[1].value;
    if (gap < 400 && ranked[1].value > -WIN_SCORE + 100 && ranked[0].value < WIN_SCORE - 100) return ranked[1].cell;
  }
  // equal best moves: pick one of them so games differ
  const top = ranked.filter((m) => m.value === ranked[0].value);
  return (L.first || top.length === 1) ? ranked[0].cell : pick(top).cell;
}

// board2d: the server's 19x19 array of '', 'black', 'white'.
// Returns { row, col } or null when the board is full.
function chooseMove(board2d, colorName, level) {
  const pos = Position.from(board2d);
  if (pos.stones >= CELLS) return null;
  const color = colorName === 'white' ? WHITE : BLACK;
  const cell = think(pos, color, level);
  if (cell < 0) return null;
  return { row: Math.floor(cell / N), col: cell % N };
}

module.exports = { chooseMove, LEVELS, LEVEL_IDS, Position, vcf, think, N, BLACK, WHITE };
