// server/bot.js
// The computer opponents: Potato, Goober, Menace, Nemisis, Omniscient and Stockhawk.
// engine.js does the thinking; this file decides WHERE it runs:
//   * the weak bots answer in a few milliseconds, so they run right here;
//   * the strong bots search for up to a few seconds. That would freeze the whole
//     server (every other player's game too), so they run in a worker thread
//     (bot-worker.js) and the server keeps going while they think.
//
//   bot.levels()                         -> the list the menu shows
//   bot.level(id)                        -> one level, or null
//   await bot.think(board, color, id)    -> { row, col } or null
//   bot.chooseMove(board, color)         -> the old synchronous helper (Menace strength)

'use strict';

const path = require('path');
const os = require('os');
const engine = require('./engine');

function level(id) {
  const key = String(id || '').toLowerCase();
  return Object.prototype.hasOwnProperty.call(engine.LEVELS, key) ? { id: key, ...engine.LEVELS[key] } : null;
}

// For the menu: the levels in order, weakest first.
function levels() {
  return engine.LEVEL_IDS.map((id) => {
    const L = engine.LEVELS[id];
    return { id, name: L.name, elo: L.elo, first: Boolean(L.first) };
  });
}

// Every bot name in lower case (real accounts may not use them).
const NAMES = new Set(engine.LEVEL_IDS.map((id) => engine.LEVELS[id].name.toLowerCase()).concat(['computer']));
function isBotName(name) { return NAMES.has(String(name || '').toLowerCase()); }

// ---------- THE WORKER POOL ----------

let Worker = null;
try { ({ Worker } = require('worker_threads')); } catch (e) { Worker = null; }

const POOL_SIZE = Math.max(1, Math.min(2, (os.cpus() || []).length - 1));
const pool = [];          // { worker, busy, job }
const queue = [];         // jobs waiting for a free worker

function spawn() {
  const slot = { worker: null, busy: false, job: null };
  const worker = new Worker(path.join(__dirname, 'bot-worker.js'));
  worker.unref();
  worker.on('message', (msg) => {
    const job = slot.job;
    slot.job = null;
    slot.busy = false;
    if (job) job.resolve(msg && msg.move ? msg.move : null);
    next();
  });
  worker.on('error', (err) => {
    console.error('[bot] worker error:', err && err.message);
  });
  worker.on('exit', () => {
    const job = slot.job;
    const i = pool.indexOf(slot);
    if (i !== -1) pool.splice(i, 1);
    // the worker died: finish its job here so the game does not hang
    if (job) job.resolve(engine.chooseMove(job.board, job.color, 'menace'));
    next();
  });
  slot.worker = worker;
  pool.push(slot);
  return slot;
}

function next() {
  if (!queue.length) return;
  let slot = pool.find((s) => !s.busy);
  if (!slot && pool.length < POOL_SIZE) slot = spawn();
  if (!slot) return;
  const job = queue.shift();
  slot.busy = true;
  slot.job = job;
  slot.worker.postMessage({ board: job.board, color: job.color, level: job.level });
}

function think(board, color, levelId) {
  const L = level(levelId) || level('menace');
  if (!L.depth || !Worker) return Promise.resolve(engine.chooseMove(board, color, L.id));
  return new Promise((resolve) => {
    queue.push({ board, color, level: L.id, resolve });
    next();
  });
}

// The old synchronous helper (kept for the tests): Menace strength, never misses a five or a block.
function chooseMove(board, color) {
  return engine.chooseMove(board, color, 'menace');
}

function shutdown() {
  for (const slot of pool.splice(0)) slot.worker.terminate();
}

module.exports = { think, chooseMove, levels, level, isBotName, shutdown };
