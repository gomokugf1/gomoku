// server/backup.js
// Backups of the leaderboard data (all ratings + every ranked game).
//
//   * Automatic: one backup when the server starts, then every BACKUP_INTERVAL_HOURS (default 6)
//     when something changed, and one when the server is stopped (Ctrl+C / pm2 stop).
//     Files: data/backups/ratings-YYYYMMDD-HHMMSS.json. The newest BACKUP_KEEP (default 30) are kept.
//   * By hand, with the admin routes below (needs ADMIN_TOKEN in .env, otherwise they are switched off):
//       GET  /api/admin/backups          list the backup files
//       POST /api/admin/backup           make a backup right now
//       GET  /api/admin/backup/download  download the current data as a JSON file (keep it somewhere else!)
//       POST /api/admin/restore          { file: "ratings-....json" } put a backup back
//     Send the token in the header  x-admin-token: <ADMIN_TOKEN>
//   * Restore with the server stopped:  npm run restore -- data/backups/ratings-....json
//
// A backup is a plain JSON file, so it is easy to copy to a USB stick or another computer.

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const ratings = require('./ratings');

const DIR = path.join(ratings.DATA_DIR, 'backups');
const KEEP = Math.max(1, Number(process.env.BACKUP_KEEP) || 30);
const INTERVAL_MS = Math.max(0.01, Number(process.env.BACKUP_INTERVAL_HOURS) || 6) * 60 * 60 * 1000;
const NAME = /^ratings-\d{8}-\d{6}(-[a-z]+)?\.json$/;

function stamp(d) {
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

function list() {
  try {
    return fs.readdirSync(DIR).filter((f) => NAME.test(f)).sort().reverse().map((f) => {
      const st = fs.statSync(path.join(DIR, f));
      return { file: f, bytes: st.size, modified: st.mtime.toISOString() };
    });
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
}

function prune() {
  for (const b of list().slice(KEEP)) {
    try { fs.unlinkSync(path.join(DIR, b.file)); } catch (e) { /* ignore */ }
  }
}

// Writes a backup file. tag (optional, letters only) is added to the name, e.g. "prerestore".
async function create(tag) {
  await ratings.flush();
  fs.mkdirSync(DIR, { recursive: true });
  const name = 'ratings-' + stamp(new Date()) + (tag ? '-' + tag : '') + '.json';
  const file = path.join(DIR, name);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(ratings.snapshot(), null, 2));
  fs.renameSync(tmp, file);
  prune();
  return name;
}

function read(name) {
  if (!NAME.test(name)) throw new Error('Not a backup file name.');
  return JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8'));
}

// ---------- AUTOMATIC BACKUPS ----------

let timer = null;

function start() {
  const s = ratings.status();
  if (s.players > 0 || s.games > 0) create().then((n) => console.log('Backup written: data/backups/' + n)).catch(logFail);
  timer = setInterval(async () => {
    try {
      await ratings.retryDatabase();
      if (ratings.consumeChanged()) {
        const n = await create();
        console.log('Backup written: data/backups/' + n);
      }
    } catch (e) { logFail(e); }
  }, INTERVAL_MS);
  timer.unref();

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    try { if (ratings.consumeChanged()) await create(); } catch (e) { logFail(e); }
    try { await require('./anticheat').flush(); } catch (e) { console.error('anticheat: last save failed:', e.message); }
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

function logFail(e) { console.error('Backup failed:', e.message); }

// ---------- ADMIN ROUTES ----------

const router = express.Router();
const fails = new Map(); // ip -> { n, until }

function requireAdmin(req, res, next) {
  // A logged-in admin may use the page's backup buttons; the token is for curl/scripts.
  const user = req.session && req.session.user && req.session.user.username;
  if (user && require('./moderation').isAdmin(user)) return next();

  const token = process.env.ADMIN_TOKEN;
  if (!token || token === 'change-me') return res.status(404).json({ error: 'Not found.' }); // switched off
  const f = fails.get(req.ip);
  if (f && f.n >= 5 && Date.now() < f.until) return res.status(429).json({ error: 'Too many wrong tokens. Wait a minute.' });
  const given = Buffer.from(String(req.get('x-admin-token') || ''));
  const want = Buffer.from(token);
  const ok = given.length === want.length && crypto.timingSafeEqual(given, want);
  if (!ok) {
    fails.set(req.ip, { n: (f && Date.now() < f.until ? f.n : 0) + 1, until: Date.now() + 60 * 1000 });
    return res.status(403).json({ error: 'Wrong admin token.' });
  }
  fails.delete(req.ip);
  next();
}

router.use('/api/admin', requireAdmin);

router.get('/api/admin/backups', (req, res) => {
  res.json({ backups: list(), data: ratings.status() });
});

router.post('/api/admin/backup', async (req, res, next) => {
  try { res.json({ file: await create(), data: ratings.status() }); } catch (e) { next(e); }
});

router.get('/api/admin/backup/download', async (req, res, next) => {
  try {
    await ratings.flush();
    res.set({
      'Content-Type': 'application/json',
      'Content-Disposition': 'attachment; filename="ratings-' + stamp(new Date()) + '.json"',
    });
    res.send(JSON.stringify(ratings.snapshot(), null, 2));
  } catch (e) { next(e); }
});

router.post('/api/admin/restore', async (req, res, next) => {
  try {
    const file = req.body && req.body.file;
    if (typeof file !== 'string' || !NAME.test(file) || !fs.existsSync(path.join(DIR, file))) {
      return res.status(400).json({ error: 'Unknown backup file. See GET /api/admin/backups.' });
    }
    const snap = read(file);
    const safety = await create('prerestore'); // so a wrong restore can be undone
    await ratings.restore(snap);
    res.json({ restored: file, safetyBackup: safety, data: ratings.status() });
  } catch (e) {
    if (/backup/i.test(e.message)) return res.status(400).json({ error: e.message });
    next(e);
  }
});

module.exports = { router, start, create, list, read, DIR };
