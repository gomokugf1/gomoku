// server/account.js
// The account tools of a logged-in player: change the password or username,
// delete your own account. (Registering, logging in and out is in auth.js.)
//
//   GET  /api/account           -> { user: { username, avatar } }
//   POST /api/account/password  { currentPassword, newPassword }
//   POST /api/account/username  { username }
//   POST /api/account/delete    { password } (also removes friends, picture and rating)

'use strict';

const express = require('express');
const auth = require('./auth');
const friends = require('./friends');
const profiles = require('./profiles');
const ratings = require('./ratings');

const router = express.Router();
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

router.get('/api/account', auth.requireAuth, (req, res) => {
  const username = req.session.user.username;
  res.json({
    user: { username, avatar: profiles.getAvatar(username) },
  });
});

router.post('/api/account/password', auth.requireAuth, wrap(async (req, res) => {
  const body = req.body || {};
  const result = await auth.changePassword(req.session.user.username, body.currentPassword, body.newPassword);
  if (result.error) return res.status(result.status || 400).json({ error: result.error });
  res.json({ ok: true });
}));

// Rename the account: every module moves its data to the new name.
router.post('/api/account/username', auth.requireAuth, wrap(async (req, res) => {
  const me = req.session.user.username;
  const wanted = String((req.body || {}).username || '').trim();
  const problem = auth.validateUsername(wanted);
  if (problem) return res.status(400).json({ error: problem });
  if (wanted.toLowerCase() === me.toLowerCase()) return res.status(400).json({ error: 'That is already your username.' });
  if (await auth.lookupUser(wanted)) return res.status(409).json({ error: 'That username is already taken.' });

  const renamed = await auth.renameUser(me, wanted);
  if (!renamed) return res.status(409).json({ error: 'That username is already taken.' });
  friends.renameUser(me, wanted);
  profiles.renameUser(me, wanted);
  ratings.renamePlayer(me, wanted);
  // Bans, anti-cheat flags and reports follow the new name (loaded here to avoid a require loop).
  require('./moderation').renameUser(me, wanted);
  require('./anticheat').renameUser(me, wanted);
  req.session.user.username = wanted;
  req.session.save(() => res.json({ user: { username: wanted, avatar: profiles.getAvatar(wanted) } }));
}));

router.post('/api/account/delete', auth.requireAuth, wrap(async (req, res) => {
  const username = await auth.checkPassword(req.session.user.username, (req.body || {}).password);
  if (!username) return res.status(403).json({ error: 'The password is wrong.' });
  await auth.deleteUser(username);
  friends.removeUser(username);
  profiles.setAvatar(username, null);
  ratings.removePlayer(username);
  req.session.destroy(() => res.json({ ok: true }));
}));

module.exports = { router };
