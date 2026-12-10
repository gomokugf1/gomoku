// server/admin-data.js
// Everything the Admin tab shows, in one answer (admins and the owner only).
//
//   GET /api/admin-data -> { accounts, ratings, rankedGames, friends, profiles,
//                            moderation, feedback, news }
//
// It only reads: nothing here changes the game.

'use strict';

const express = require('express');
const auth = require('./auth');
const moderation = require('./moderation');
const ratings = require('./ratings');
const friends = require('./friends');
const profiles = require('./profiles');
const feedback = require('./feedback');
const changelog = require('./changelog');

const router = express.Router();

router.get('/api/admin-data', auth.requireAuth, async (req, res, next) => {
  try {
    const me = req.session.user.username;
    if (!moderation.isAdmin(me)) return res.status(403).json({ error: 'Admins only.' });
    const board = ratings.leaderboard(500, me);
    res.json({
      accounts: await auth.listUsers(),
      ratings: board.top,
      rankedGames: board.recent,
      friends: friends.dump(),
      profiles: profiles.dump(),
      moderation: moderation.dump(),
      feedback: feedback.dump(),
      news: changelog.dump(),
    });
  } catch (e) {
    next(e);
  }
});

module.exports = { router };
