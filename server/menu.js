// server/menu.js
// One request for everything the matchmaking page polls: the friend card, the
// open lobbies and the live games. Before this the page sent several separate
// requests every few seconds; now it sends one.
//
//   GET /api/menu
//   -> { friends, lobbies, live, now }

'use strict';

const express = require('express');
const auth = require('./auth');
const friends = require('./friends');
const matches = require('./matches');

const router = express.Router();

router.get('/api/menu', auth.requireAuth, (req, res) => {
  const me = req.session.user.username;
  res.json({
    friends: friends.payload(me),
    lobbies: matches.lobbiesFor(me),
    live: matches.liveList(),
    now: Date.now(),
  });
});

module.exports = { router };
