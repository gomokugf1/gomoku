// server/menu.js
// One request for everything the matchmaking page polls: the friend card, the
// open lobbies, the live games and the public menu chat. Before this the page
// sent three separate requests every few seconds; now it sends one.
//
//   GET /api/menu?chatAfter=<message id>
//   -> { friends, lobbies, live, chat: { messages, lastId }, now }

'use strict';

const express = require('express');
const auth = require('./auth');
const friends = require('./friends');
const matches = require('./matches');
const chat = require('./chat');

const router = express.Router();

router.get('/api/menu', auth.requireAuth, (req, res) => {
  const me = req.session.user.username;
  const after = Number(req.query && req.query.chatAfter);
  const chatAfter = Number.isFinite(after) && after > 0 ? Math.floor(after) : 0;
  res.json({
    friends: friends.payload(me),
    lobbies: matches.lobbiesFor(me),
    live: matches.liveList(),
    chat: chat.list(chat.MENU_ROOM, chatAfter),
    now: Date.now(),
  });
});

module.exports = { router };
