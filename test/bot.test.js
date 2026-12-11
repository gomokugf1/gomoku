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

// ---------- the six computer opponents (engine.js) ----------
const engine = require('../server/engine');

test('bots: six levels, weakest first, Stockhawk moves first', () => {
  const list = bot.levels();
  assert.deepStrictEqual(list.map((b) => b.name), ['Potato', 'Goober', 'Menace', 'Nemisis', 'Omniscient', 'Stockhawk']);
  assert.deepStrictEqual(list.map((b) => b.elo), [200, 500, 1000, 2000, 4000, null]);
  assert.strictEqual(list[5].first, true);
  assert.ok(bot.isBotName('stockhawk') && bot.isBotName('POTATO') && !bot.isBotName('jeppe'));
});

test('bots: every level plays a legal move', () => {
  const board = boardWith([[9, 9, 'black'], [9, 10, 'white'], [8, 8, 'black'], [10, 10, 'white']]);
  for (const id of engine.LEVEL_IDS) {
    const move = engine.chooseMove(board, 'black', id);
    assert.ok(move && board[move.row][move.col] === '', id + ' played ' + JSON.stringify(move));
  }
});

test('bots: the strong levels always win and always block', () => {
  const win = boardWith([[9, 5, 'white'], [9, 6, 'white'], [9, 7, 'white'], [9, 8, 'white'], [3, 3, 'black'], [4, 4, 'black']]);
  const block = boardWith([[5, 5, 'black'], [6, 6, 'black'], [7, 7, 'black'], [8, 8, 'black'], [3, 12, 'white']]);
  for (const id of ['menace', 'nemisis', 'omniscient', 'stockhawk']) {
    const w = engine.chooseMove(win, 'white', id);
    assert.ok(w.row === 9 && (w.col === 4 || w.col === 9), id + ' did not take the five');
    const b = engine.chooseMove(block, 'white', id);
    assert.ok((b.row === 4 && b.col === 4) || (b.row === 9 && b.col === 9), id + ' did not block');
  }
});

test('bots: Stockhawk finds a forced win with fours (VCF)', () => {
  // black: a closed three down column 10 and a closed three along row 9 that meet
  // at (9,10): playing there makes two fours at once, which cannot both be blocked
  const board = boardWith([
    [6, 10, 'black'], [7, 10, 'black'], [8, 10, 'black'], [5, 10, 'white'],
    [9, 7, 'black'], [9, 8, 'black'], [9, 9, 'black'], [9, 6, 'white'],
    [3, 3, 'white'], [15, 15, 'white'],
  ]);
  assert.deepStrictEqual(engine.chooseMove(board, 'black', 'stockhawk'), { row: 9, col: 10 });
  const pos = engine.Position.from(board);
  assert.strictEqual(engine.vcf(pos, engine.BLACK, 10, { nodes: 10000 }), 9 * 19 + 10);
  assert.strictEqual(engine.vcf(pos, engine.WHITE, 10, { nodes: 10000 }), -1);
});

test('bots: a bot game played by the engine against itself ends with a legal five', () => {
  const board = rules.createBoard();
  let color = 'black';
  let winner = null;
  for (let n = 0; n < 200 && !winner; n++) {
    const move = engine.chooseMove(board, color, color === 'black' ? 'menace' : 'goober');
    assert.strictEqual(board[move.row][move.col], '');
    board[move.row][move.col] = color;
    if (rules.findFive(board, move.row, move.col, color)) winner = color;
    color = color === 'black' ? 'white' : 'black';
  }
  assert.ok(winner, 'the game should end');
});
