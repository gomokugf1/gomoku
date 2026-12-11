// server/bot-worker.js
// Runs in its own thread (see bot.js): gets a board, sends back the bot's move.
'use strict';

const { parentPort } = require('worker_threads');
const engine = require('./engine');

parentPort.on('message', (job) => {
  let move = null;
  try {
    move = engine.chooseMove(job.board, job.color, job.level);
  } catch (e) {
    try { move = engine.chooseMove(job.board, job.color, 'menace'); } catch (e2) { move = null; }
  }
  parentPort.postMessage({ move });
});
