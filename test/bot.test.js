// Tests the Gomoku bot: it wins when it can, blocks a five, and never plays
// on an occupied square.  Run with:  npm test
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const bot = require('../server/bot');
const rules = require('../server/rules');

function boardWith(stones) {
  const board = rules.createBoard();
  for (const [r, c, color] of stones) board[r][c] = color;
  return board;
}

test('bot: the first move is the center', () => {
  assert.deepStrictEqual(bot.chooseMove(rules.createBoard(), 'black', 'white'), { row: 9, col: 9 });
});

test('bot: it completes its own five', () => {
  const board = boardWith([[9, 5, 'black'], [9, 6, 'black'], [9, 7, 'black'], [9, 8, 'black'], [5, 5, 'white']]);
  const move = bot.chooseMove(board, 'black', 'white');
  assert.strictEqual(move.row, 9);
  assert.ok(move.col === 4 || move.col === 9, 'expected one of the two winning ends, got ' + JSON.stringify(move));
});

test('bot: it blocks the opponent four', () => {
  const board = boardWith([[9, 5, 'white'], [9, 6, 'white'], [9, 7, 'white'], [9, 8, 'white'], [3, 3, 'black']]);
  const move = bot.chooseMove(board, 'black', 'white');
  assert.strictEqual(move.row, 9);
  assert.ok(move.col === 4 || move.col === 9, 'expected a block, got ' + JSON.stringify(move));
});

test('bot: it never returns an occupied square', () => {
  const board = boardWith([[9, 9, 'black'], [9, 10, 'white'], [8, 8, 'black']]);
  const move = bot.chooseMove(board, 'white', 'black');
  assert.strictEqual(board[move.row][move.col], '');
});
