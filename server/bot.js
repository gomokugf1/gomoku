// server/bot.js
// A small Gomoku opponent for casual games (never ranked, never tournaments).
//
// It looks at every empty square near an existing stone and scores it twice:
//   attack  - how good the square is for its own stones
//   defense - how good it would be for the opponent
// A square that wins is played at once; a square that stops the opponent's five
// is worth a lot. Otherwise the best combined score wins, with a little
// randomness so the same game is not always played the same way.
//
// It is a heuristic, not a perfect player: it sees fours and open threes, not
// long combinations.

'use strict';

const rules = require('./rules');

const DIRECTIONS = [[0, 1], [1, 0], [1, 1], [1, -1]];

const PATTERN = {
  five: 1000000,
  openFour: 100000,
  four: 12000,        // a four with one open end: still a threat
  openThree: 6000,
  three: 600,
  openTwo: 300,
  two: 30,
  one: 2,
};

function inside(r, c) {
  return r >= 0 && r < rules.SIZE && c >= 0 && c < rules.SIZE;
}

// How the line through (row,col) looks if `color` plays there.
function line(board, row, col, dr, dc, color) {
  let count = 1;
  let open = 0;
  for (const step of [1, -1]) {
    let r = row + dr * step;
    let c = col + dc * step;
    while (inside(r, c) && board[r][c] === color) { count++; r += dr * step; c += dc * step; }
    if (inside(r, c) && board[r][c] === '') open++;
  }
  return { count, open };
}

function lineScore(info) {
  const { count, open } = info;
  if (count >= 5) return PATTERN.five;
  if (!open) return 0;
  if (count === 4) return open === 2 ? PATTERN.openFour : PATTERN.four;
  if (count === 3) return open === 2 ? PATTERN.openThree : PATTERN.three;
  if (count === 2) return open === 2 ? PATTERN.openTwo : PATTERN.two;
  return PATTERN.one;
}

// The value of playing at (row,col) for one colour.
function pointScore(board, row, col, color) {
  let total = 0;
  for (const [dr, dc] of DIRECTIONS) total += lineScore(line(board, row, col, dr, dc, color));
  return total;
}

function nearStone(board, row, col) {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      if (!dr && !dc) continue;
      const r = row + dr;
      const c = col + dc;
      if (inside(r, c) && board[r][c] !== '') return true;
    }
  }
  return false;
}

// { row, col } for `color`, or null when there is no empty square left.
function chooseMove(board, color, opponent) {
  const center = Math.floor(rules.SIZE / 2);
  let stones = 0;
  const candidates = [];
  for (let r = 0; r < rules.SIZE; r++) {
    for (let c = 0; c < rules.SIZE; c++) {
      if (board[r][c] !== '') stones++;
      else if (nearStone(board, r, c)) candidates.push([r, c]);
    }
  }
  if (!stones) return { row: center, col: center };
  if (!candidates.length) return null;

  let best = null;
  for (const [r, c] of candidates) {
    const attack = pointScore(board, r, c, color);
    const defense = pointScore(board, r, c, opponent);
    if (attack >= PATTERN.five) return { row: r, col: c };      // win right now
    let score = attack * 1.15 + defense;
    if (defense >= PATTERN.five) score += PATTERN.five;         // must block
    score += Math.random() * 5;                                 // a little variety
    if (!best || score > best.score) best = { row: r, col: c, score };
  }
  return { row: best.row, col: best.col };
}

module.exports = { chooseMove, pointScore, PATTERN };
