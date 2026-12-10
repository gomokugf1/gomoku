// server/maintenance.js
// Announcing a restart and putting the site into maintenance mode.
//
//   GET  /api/site-status                    -> { announcement, maintenance, runningGames }
//   POST /api/site/announce      { title, text }   (admins)
//   POST /api/site/maintenance   { on }             (admins)
//   POST /api/site/restart                          (admins, only when no game runs)
//
// While maintenance is on, no NEW game can start (games already running continue).
// Restart: under pm2/systemd the process exits and the supervisor starts it again.
// Without one, the in-memory games/queue/chat are cleared and the site goes back
// online (a "soft restart", the process keeps running).
//
// The announcement and the maintenance flag live in memory: a real restart clears them.

'use strict';

const express = require('express');
const auth = require('./auth');
const moderation = require('./moderation');
const matches = require('./matches');

const state = { announcement: null, maintenance: null };
// announcement: { title, text, at, by }
// maintenance:  { at, by }

function status() {
  if (state.announcement && state.announcement.until && state.announcement.until <= Date.now()) state.announcement = null;
  return {
    announcement: state.announcement,
    maintenance: state.maintenance
      ? { on: true, at: state.maintenance.at, by: state.maintenance.by, runningMatches: matches.runningCount() }
      : { on: false, runningMatches: matches.runningCount() },
  };
}

const router = express.Router();

function adminOnly(req, res, next) {
  const user = req.session && req.session.user && req.session.user.username;
  if (!user || !moderation.isAdmin(user)) return res.status(403).json({ error: 'Admins only.' });
  req.adminName = user;
  next();
}

router.get('/api/site-status', (req, res) => res.json(status()));

router.post('/api/site/announce', auth.requireAuth, adminOnly, (req, res) => {
  const body = req.body || {};
  const title = String(body.title || '').trim().slice(0, 80);
  const text = String(body.text || '').trim().slice(0, 500);
  if (!title && !text) {
    state.announcement = null;
    return res.json(status());
  }
  const seconds = Math.max(0, Math.min(24 * 60 * 60, Number(body.seconds) || 0));
  state.announcement = {
    title: title || 'Announcement',
    text,
    at: Date.now(),
    until: seconds ? Date.now() + seconds * 1000 : null,
    by: req.adminName,
  };
  res.json(status());
});

router.post('/api/site/maintenance', auth.requireAuth, adminOnly, (req, res) => {
  const on = Boolean((req.body || {}).on);
  state.maintenance = on ? { at: Date.now(), by: req.adminName } : null;
  res.json(status());
});

router.post('/api/site/restart', auth.requireAuth, adminOnly, async (req, res, next) => {
  try {
    if (!state.maintenance) return res.status(400).json({ error: 'Turn maintenance on first.' });
    const running = matches.runningCount();
    if (running > 0) return res.status(409).json({ error: running + ' game(s) are still running. Wait until they are over.' });

    // Always keep a copy of the ratings before going down.
    let backupFile = null;
    try { backupFile = await require('./backup').create('pre-restart'); } catch (e) { console.error('Backup before restart failed:', e.message); }

    const supervised = Boolean(process.env.pm_id || process.env.PM2_HOME || process.env.INVOCATION_ID);
    if (supervised) {
      res.json({ restarting: true, mode: 'process', backup: backupFile });
      require('./anticheat').flush();           // the last checked games are written first
      setTimeout(() => process.exit(0), 400);   // pm2 / systemd starts it again
      return;
    }

    // No supervisor: clear what lives in memory and go back online.
    matches.resetAll();
    require('./tournaments').resetAll();
    require('./ranked').reset();
    require('./chat').reset();
    state.maintenance = null;
    state.announcement = null;
    res.json({ restarting: true, mode: 'soft', backup: backupFile, ...status() });
  } catch (e) {
    next(e);
  }
});

function isMaintenance() { return Boolean(state.maintenance); }

module.exports = { router, status, isMaintenance };
