// matchmaking.js: competitive (ranked) matchmaking, quick match, create a public/private room,
// join a room by code or from the open-lobby list, watch live games, and the friend list
// (requests, one-click invites, and joining a friend's open room). Playing ends in
// lobby.html?match=<id> (ranked: straight into game.html?match=<id>), watching in
// game.html?match=<id>&watch=1.

function tr(key, vars, fallback) {
  if (window.GomokuI18n) { var text = GomokuI18n.t(key, vars); if (text) return text; }
  var fb = fallback === undefined ? key : fallback;
  if (vars) fb = String(fb).replace(/\{(\w+)\}/g, function (w, n) { return vars[n] !== undefined ? String(vars[n]) : w; });
  return fb;
}

var findBtn = document.getElementById('find');
var createBtn = document.getElementById('create');
var joinBtn = document.getElementById('join');
var codeInput = document.getElementById('code');
var localBtn = document.getElementById('local');
var noteEl = document.getElementById('note');

// ---------- THE NORMAL PLAY BUTTONS ----------

function showError(text) {
  noteEl.textContent = text || '';
  noteEl.className = text ? 'note error' : 'note';
}

function setBusy(busy) {
  findBtn.disabled = busy;
  createBtn.disabled = busy;
  joinBtn.disabled = busy;
}

function toLobby(data) {
  window.location.href = 'lobby.html?match=' + encodeURIComponent(data.matchId);
}

// Runs one request, shows its error on the page, goes to the lobby when it works.
function run(method, url, body) {
  showError('');
  setBusy(true);
  api(method, url, body).then(toLobby).catch(function (e) {
    showError(e.message);
    setBusy(false);
  });
}

findBtn.onclick = function () { run('POST', '/api/matchmaking/find'); };
createBtn.onclick = function () { run('POST', '/api/match', { visibility: visibility }); };

// ---------- PUBLIC / PRIVATE ----------

var visibility = 'public';
var visPublic = document.getElementById('vis-public');
var visPrivate = document.getElementById('vis-private');
var visHint = document.getElementById('vis-hint');

function setVisibility(v) {
  visibility = v;
  visPublic.className = 'vis-btn' + (v === 'public' ? ' on' : '');
  visPrivate.className = 'vis-btn' + (v === 'private' ? ' on' : '');
  visPublic.setAttribute('aria-pressed', v === 'public' ? 'true' : 'false');
  visPrivate.setAttribute('aria-pressed', v === 'private' ? 'true' : 'false');
  visHint.textContent = v === 'public'
    ? tr('matchmaking.visPublic', null, 'Public: shown in the lobby list, anybody can join and watch the game.')
    : tr('matchmaking.visPrivate', null, 'Private: hidden. Only people you give the room code to can join, and nobody can watch.');
}
visPublic.onclick = function () { setVisibility('public'); };
visPrivate.onclick = function () { setVisibility('private'); };
setVisibility('public');

function joinRoom() {
  var code = codeInput.value.trim();
  if (!code) { showError(tr('join.needCode', null, 'Enter a room code first.')); return; }
  run('POST', '/api/match/join', { code: code });
}
joinBtn.onclick = joinRoom;
codeInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') joinRoom(); });

localBtn.onclick = function () { window.location.href = 'local.html'; };

// Play against the server's bot (casual only - it is never used for ranked games).
// The button opens a picker with the six opponents (Potato ... Stockhawk).
var playBotBtn = document.getElementById('play-bot');
var botOverlay = document.getElementById('bot-overlay');
var botList = document.getElementById('bot-list');
var BOT_FALLBACK = [
  { id: 'potato', name: 'Potato', elo: 200 },
  { id: 'goober', name: 'Goober', elo: 500 },
  { id: 'menace', name: 'Menace', elo: 1000 },
  { id: 'nemisis', name: 'Nemisis', elo: 2000 },
  { id: 'omniscient', name: 'Omniscient', elo: 4000 },
  { id: 'stockhawk', name: 'Stockhawk', elo: null, first: true },
];

function startBot(level, button) {
  showError('');
  var buttons = botList.querySelectorAll('button');
  for (var i = 0; i < buttons.length; i++) buttons[i].disabled = true;
  api('POST', '/api/match/bot', { level: level }).then(function (data) {
    window.location.href = 'game.html?match=' + encodeURIComponent(data.matchId);
  }).catch(function (e) {
    closeBotPicker();
    showError(e.message);
    for (var j = 0; j < buttons.length; j++) buttons[j].disabled = false;
  });
}

function renderBots(bots) {
  botList.innerHTML = '';
  bots.forEach(function (b) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'bot-pick bot-' + b.id;
    if (window.GomokuAvatar) btn.appendChild(GomokuAvatar.render(b.name, 'bot:' + b.id, 'lg'));
    var text = document.createElement('span');
    text.className = 'bot-text';
    var name = document.createElement('strong');
    name.textContent = b.name;
    var elo = document.createElement('span');
    elo.className = 'bot-elo';
    elo.textContent = (b.elo === null || b.elo === undefined ? '\u221e' : b.elo) + ' Elo';
    var blurb = document.createElement('small');
    blurb.textContent = tr('bots.' + b.id, null, '');
    text.appendChild(name);
    text.appendChild(elo);
    text.appendChild(blurb);
    btn.appendChild(text);
    btn.onclick = function () { startBot(b.id, btn); };
    botList.appendChild(btn);
  });
}

function closeBotPicker() { botOverlay.hidden = true; }

playBotBtn.onclick = function () {
  renderBots(BOT_FALLBACK);
  botOverlay.hidden = false;
  api('GET', '/api/bots').then(function (data) {
    if (data && Array.isArray(data.bots) && data.bots.length) renderBots(data.bots);
  }).catch(function () { /* the built-in list is fine */ });
};
document.getElementById('bot-cancel').onclick = closeBotPicker;
botOverlay.addEventListener('click', function (e) { if (e.target === botOverlay) closeBotPicker(); });
document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !botOverlay.hidden) closeBotPicker(); });

// ---------- COMPETITIVE (RANKED) ----------
// One button. The server keeps the queue and pairs players by Elo; this page only asks "how is it going?"
// once a second (that also tells the server you are still here) and goes to the game when it starts.

var rankedStartBtn = document.getElementById('ranked-start');
var rankedCancelBtn = document.getElementById('ranked-cancel');
var rankedIdleEl = document.getElementById('ranked-idle');
var rankedSearchEl = document.getElementById('ranked-searching');
var rankedTimerEl = document.getElementById('ranked-timer');
var rankedRangeEl = document.getElementById('ranked-range');
var rankedNoteEl = document.getElementById('ranked-note');
var rankedEloEl = document.getElementById('ranked-elo');
var rankedRecordEl = document.getElementById('ranked-record');

// the "match found - accept" popup
var acceptOverlay = document.getElementById('accept-overlay');
var acceptOpponent = document.getElementById('accept-opponent');
var acceptCount = document.getElementById('accept-count');
var acceptBarFill = document.getElementById('accept-bar-fill');
var acceptState = document.getElementById('accept-state');
var acceptBtn = document.getElementById('accept-btn');
var acceptDeclineBtn = document.getElementById('accept-decline');
var acceptRing = acceptOverlay ? acceptOverlay.querySelector('.accept-ring') : null;
var rankedFoundId = null;
var rankedFoundDeadline = 0;
var acceptTick = null;

var rankedSearching = false;   // is the "searching" panel showing?
var rankedPollTimer = null;
var rankedPollMs = 0;
var rankedClockTimer = null;
var rankedPolling = false;
var rankedWaitedMs = 0;        // what the server said at the last answer...
var rankedAnswerAt = 0;        // ...and when it said it, so the clock can run on its own in between
var rankedLeaving = false;
var shownElo = null;           // for the number-roll animation when a ranked result arrives

// Ask the server for news on a timer for as long as we are searching OR a found match
// is waiting for Accepts. (It used to start only on "searching": a player who was
// paired the moment they joined the queue never asked again, and after pressing
// Accept first their page waited forever until a refresh.)
function startRankedPolling(ms) {
  if (rankedPollTimer && rankedPollMs === ms) return;
  clearInterval(rankedPollTimer);
  rankedPollMs = ms;
  rankedPollTimer = setInterval(pollRanked, ms);
}

function stopRankedPolling() {
  clearInterval(rankedPollTimer);
  rankedPollTimer = null;
  rankedPollMs = 0;
}

function rankedNote(text, isError) {
  rankedNoteEl.textContent = text || '';
  rankedNoteEl.className = isError ? 'note error' : 'note';
}

function rankedClock(ms) {
  var s = Math.max(0, Math.floor(ms / 1000));
  return Math.floor(s / 60) + ':' + (s % 60 < 10 ? '0' : '') + (s % 60);
}

function goToRankedGame(matchId) {
  rankedLeaving = true;
  stopRankedPolling();
  clearInterval(rankedClockTimer);
  rankedNote(tr('invite.opponentFound', null, 'Opponent found! Starting\u2026'));
  window.location.href = 'game.html?match=' + encodeURIComponent(matchId);
}

function rollElo(from, to) {
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce || from === to) { rankedEloEl.textContent = String(to); return; }
  var started = performance.now();
  function step(now) {
    var p = Math.min(1, (now - started) / 700);
    var eased = 1 - Math.pow(1 - p, 3);
    rankedEloEl.textContent = String(Math.round(from + (to - from) * eased));
    if (p < 1) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}

function lastStoredElo() {
  try {
    var n = Number(window.localStorage.getItem('gomoku:lastElo'));
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch (e) { return null; }
}

function storeElo(elo) {
  try { window.localStorage.setItem('gomoku:lastElo', String(elo)); } catch (e) { /* private mode */ }
}

function showRating(rating) {
  if (!rating) return;
  var previous = shownElo !== null ? shownElo : lastStoredElo();
  if (previous !== null && previous !== rating.elo) {
    rollElo(previous, rating.elo);
    var badge = rankedEloEl.parentNode;
    badge.classList.remove('bump', 'gain', 'loss');
    void badge.offsetWidth;
    badge.classList.add('bump', rating.elo > previous ? 'gain' : 'loss');
  } else {
    rankedEloEl.textContent = String(rating.elo);
  }
  shownElo = rating.elo;
  storeElo(rating.elo);
  if (rating.games) {
    var parts = [rating.wins + (rating.wins === 1
      ? tr('ranked.win1', null, 'win') : tr('ranked.winN', null, 'wins'))];
    parts.push(rating.losses + (rating.losses === 1
      ? tr('ranked.loss1', null, 'loss') : tr('ranked.lossN', null, 'losses')));
    if (rating.draws) parts.push(rating.draws + (rating.draws === 1
      ? tr('ranked.draw1', null, 'draw') : tr('ranked.drawN', null, 'draws')));
    rankedRecordEl.textContent = parts.join(' \u00b7 ');
  } else {
    rankedRecordEl.textContent = tr('ranked.noGames', null, 'No ranked games yet. Everybody starts at 1000.');
  }
}

// The panel is either "start" or "searching". While searching, the other ways to play are locked.
function setRankedSearching(on) {
  if (on === rankedSearching) return;
  rankedSearching = on;
  rankedIdleEl.hidden = on;
  rankedSearchEl.hidden = !on;
  document.body.classList.toggle('ranked-locked', on);
  Array.prototype.forEach.call(document.querySelectorAll('.lock-when-ranked'), function (node) {
    node.inert = on;                       // no clicks and no keyboard focus
    node.setAttribute('aria-disabled', on ? 'true' : 'false');
  });
  rankedStartBtn.disabled = false;
  rankedCancelBtn.disabled = false;
  clearInterval(rankedClockTimer);
  if (on) {
    rankedClockTimer = setInterval(function () {
      rankedTimerEl.textContent = rankedClock(rankedWaitedMs + (performance.now() - rankedAnswerAt));
    }, 250);
  }
}

function rangeText(data) {
  var text = data.maxDiff === null
    ? tr('ranked.closestPlayer', null, 'Taking the closest player available')
    : tr('ranked.withinElo', { n: data.maxDiff }, 'Looking for players within \u00b1{n} Elo of you');
  if (data.nextWidenInMs !== null && data.nextWidenInMs !== undefined) {
    text += ' \u00b7 ' + tr('ranked.widensIn', { n: Math.ceil(data.nextWidenInMs / 1000) }, 'widens in {n} s');
  }
  if (data.queueSize > 1) text += ' \u00b7 ' + data.queueSize + ' ' + tr('ranked.searching', null, 'searching');
  return text;
}

function applyRanked(data) {
  if (rankedLeaving) return;
  showRating(data.rating);

  // A match was found: both players must accept it within 10 seconds.
  if (data.status === 'found') {
    startRankedPolling(500);                 // both must accept: check twice a second
    if (rankedFoundId !== data.proposalId) {
      showAccept(data);
      if (window.GomokuSounds) GomokuSounds.play('found');
    } else {
      updateAccept(data);
    }
    return;
  }
  if (data.status === 'matched') {
    hideAccept();
    goToRankedGame(data.matchId);
    return;
  }

  var wasFound = Boolean(rankedFoundId);
  if (wasFound) hideAccept();

  if (data.status === 'searching') {
    rankedWaitedMs = data.waitedMs;
    rankedAnswerAt = performance.now();
    rankedTimerEl.textContent = rankedClock(data.waitedMs);
    rankedRangeEl.textContent = rangeText(data);
    startRankedPolling(1000);
    if (!rankedSearching) {
      setRankedSearching(true);
      if (window.GomokuSounds) GomokuSounds.play('searching');
    }
    rankedNote(wasFound ? tr('invite.otherDidNotAccept', null, 'The other player did not accept. Searching again\u2026') : '');
    return;
  }

  // idle: either nothing started, or the server dropped us (we stopped answering for a while)
  stopRankedPolling();
  if (rankedSearching) {
    setRankedSearching(false);
    rankedNote(wasFound
      ? tr('invite.matchCanceled', null, 'Match canceled.')
      : tr('invite.removedQueue', null, 'You were removed from the queue (connection lost). Start matchmaking again.'), true);
  }
}

// ---------- ACCEPT A FOUND MATCH ----------

function hideAccept() {
  clearInterval(acceptTick);
  acceptTick = null;
  rankedFoundId = null;
  if (acceptOverlay) acceptOverlay.hidden = true;
}

function acceptCountdown() {
  if (!rankedFoundId) return;
  var left = Math.max(0, rankedFoundDeadline - performance.now());
  acceptCount.textContent = String(Math.ceil(left / 1000));
  acceptBarFill.style.width = Math.max(0, Math.min(100, left / 100)) + '%';
  if (acceptRing) acceptRing.classList.toggle('urgent', left <= 3000);
}

function paintAccept(data) {
  acceptBtn.disabled = Boolean(data.accepted);
  acceptBtn.textContent = data.accepted ? tr('invite.accepted', null, 'Accepted') : tr('common.accept', null, 'Accept');
  acceptState.textContent = data.opponentAccepted
    ? (data.accepted
      ? tr('invite.opponentReadyStarting', null, 'Your opponent is ready - starting\u2026')
      : tr('invite.opponentReadyPress', null, 'Your opponent is ready - press Accept!'))
    : tr('invite.bothMustAccept', null, 'Both players have to accept.');
}

function showAccept(data) {
  rankedFoundId = data.proposalId;
  rankedFoundDeadline = performance.now() + data.acceptInMs;
  acceptOverlay.hidden = false;
  acceptOpponent.textContent = tr('invite.against', { name: data.opponent.username, elo: data.opponent.elo }, 'Against {name} \u00b7 Elo {elo}');
  paintAccept(data);
  clearInterval(acceptTick);
  acceptTick = setInterval(acceptCountdown, 100);
  acceptCountdown();
}

function updateAccept(data) {
  rankedFoundDeadline = performance.now() + data.acceptInMs;
  paintAccept(data);
}

acceptBtn.onclick = function () {
  acceptBtn.disabled = true;
  api('POST', '/api/ranked/accept').then(applyRanked).catch(function (e) {
    rankedNote(e.message, true);
    acceptBtn.disabled = false;
  });
};

acceptDeclineBtn.onclick = function () {
  api('POST', '/api/ranked/decline').then(function (data) {
    if (data.status === 'matched') { hideAccept(); goToRankedGame(data.matchId); return; }
    hideAccept();
    stopRankedPolling();
    setRankedSearching(false);
    rankedNote(tr('invite.declined', null, 'You declined the match.'));
  }).catch(function (e) { rankedNote(e.message, true); });
};

var rankedPollStarted = 0;
function pollRanked() {
  if (rankedLeaving) return;
  // one question at a time, but a request that hangs (bad wifi) must not stop the asking for good
  if (rankedPolling && performance.now() - rankedPollStarted < 8000) return;
  rankedPolling = true;
  rankedPollStarted = performance.now();
  api('GET', '/api/ranked/status').then(applyRanked).catch(function (e) {
    if (rankedSearching && e.status === 0) rankedNote(e.message + ' ' + tr('game.errTryingAgain', null, 'Trying again\u2026'), true); // keep asking
  }).then(function () { rankedPolling = false; });
}

// Browsers slow down timers in a tab that is in the background: ask at once when
// the player comes back, so a match that started meanwhile opens straight away.
document.addEventListener('visibilitychange', function () {
  if (!document.hidden && rankedPollTimer) pollRanked();
});
window.addEventListener('focus', function () { if (rankedPollTimer) pollRanked(); });

rankedStartBtn.onclick = function () {
  rankedNote('');
  rankedStartBtn.disabled = true;
  api('POST', '/api/ranked/queue').then(applyRanked).catch(function (e) {
    rankedNote(e.message, true);
    rankedStartBtn.disabled = false;
  });
};

rankedCancelBtn.onclick = function () {
  rankedCancelBtn.disabled = true;
  api('POST', '/api/ranked/cancel').then(function (data) {
    if (data.status === 'matched') { goToRankedGame(data.matchId); return; }  // found one a moment before the click
    stopRankedPolling();
    setRankedSearching(false);
    rankedNote(tr('invite.cancelled', null, 'Matchmaking cancelled.'));
  }).catch(function (e) {
    rankedNote(e.message, true);
    rankedCancelBtn.disabled = false;
  });
};

// Closing the tab or going somewhere else while searching: leave the queue, so nobody is matched with a player who is gone.
window.addEventListener('pagehide', function () {
  if (rankedSearching && !rankedLeaving && navigator.sendBeacon) navigator.sendBeacon('/api/ranked/cancel');
});

// When the page opens: show the rating, and pick up a search or a running ranked game.
window.sessionReady.then(pollRanked).catch(function () {});

// ---------- FRIEND LIST ----------

var friendsListEl = document.getElementById('friends-list');
var friendCountEl = document.getElementById('friend-count');
var friendsEmptyEl = document.getElementById('friends-empty');
var requestsEl = document.getElementById('friend-requests');
var friendsNoteEl = document.getElementById('friends-note');
var refreshBtn = document.getElementById('friends-refresh');
var addForm = document.getElementById('add-friend-form');
var addInput = document.getElementById('add-friend-input');
var addBtn = document.getElementById('add-friend-btn');

var inviteToast = document.getElementById('invite-toast');
var inviteFromEl = document.getElementById('invite-from');
var inviteAcceptBtn = document.getElementById('invite-accept');
var inviteDismissBtn = document.getElementById('invite-dismiss');

var friendData = { friends: [], incoming: [], outgoing: [], invites: [] };
var friendNoteTimer = null;
var shownInviteId = null;
var friendsSignature = '';   // re-render only when something really changed (no flicker while polling)

function el(tag, className, text) {
  var node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label, className, onClick) {
  var b = el('button', className, label);
  b.type = 'button';
  b.onclick = onClick;
  return b;
}

function friendNote(text, isError) {
  clearTimeout(friendNoteTimer);
  friendsNoteEl.textContent = text || '';
  friendsNoteEl.className = isError ? 'note error' : 'note ok';
  if (text && !isError) {
    friendNoteTimer = setTimeout(function () { friendsNoteEl.textContent = ''; }, 5000);
  }
}

function personAvatar(name, avatarId) {
  if (window.GomokuAvatar) return GomokuAvatar.render(name, avatarId, 'md');
  return el('div', 'avatar', (name || '?').charAt(0).toUpperCase());
}

function avatarFor(name, online, avatarId) {
  var wrap = el('span', 'friend-avatar-wrap');
  wrap.appendChild(personAvatar(name, avatarId));
  wrap.appendChild(el('span', 'presence ' + (online ? 'online' : 'offline')));
  return wrap;
}

// ---------- RENDERING ----------

function renderFriendList(friends) {
  friendsListEl.innerHTML = '';
  friendCountEl.textContent = String(friends.length);
  friendsEmptyEl.hidden = friends.length > 0;

  friends.forEach(function (friend) {
    var row = el('div', 'friend-row');
    row.appendChild(avatarFor(friend.username, friend.online, friend.avatar));

    var info = el('div', 'friend-info');
    var friendName = el('button', 'friend-name friend-link', friend.username);
    friendName.type = 'button';
    friendName.title = tr('friend.viewProfile', { name: friend.username }, 'View {name}\u2019s profile');
    friendName.onclick = function () {
      if (window.GomokuProfileCard) GomokuProfileCard.open(friend.username);
    };
    info.appendChild(friendName);
    var sub = friend.room
      ? tr('friend.waitingInRoom', null, 'Waiting in a room')
      : (friend.online ? tr('friend.online', null, 'Online') : tr('friend.offline', null, 'Offline'));
    info.appendChild(el('span', 'friend-sub' + (friend.online ? ' is-online' : ''), sub));
    row.appendChild(info);

    var actions = el('div', 'friend-actions');
    if (friend.room) {
      actions.appendChild(button(tr('friend.join', null, 'Join'), 'small primary', function () {
        joinFriendRoom(friend);
      }));
    }
    actions.appendChild(button(tr('friend.duel', null, 'Duel'), 'small', function () {
      inviteFriend(friend.username);
    }));
    actions.appendChild(button('\u2715', 'small ghost remove-btn', function (event) {
      removeFriend(friend.username, event.currentTarget);
    }));
    actions.lastChild.title = tr('friend.removeTitle', null, 'Remove');
    row.appendChild(actions);
    friendsListEl.appendChild(row);
  });
}

function renderRequests(data) {
  requestsEl.innerHTML = '';
  var count = data.incoming.length + data.outgoing.length;
  requestsEl.hidden = count === 0;

  if (count) {
    requestsEl.appendChild(el('h3', 'friend-subhead', tr('friend.requests', null, 'Requests')));
  }

  data.incoming.forEach(function (person) {
    var row = el('div', 'request-row');
    row.appendChild(personAvatar(person.username, person.avatar));
    var info = el('div', 'friend-info');
    info.appendChild(el('span', 'friend-name', person.username));
    info.appendChild(el('span', 'friend-sub', tr('friend.wantsFriend', null, 'wants to be friends')));
    row.appendChild(info);

    var actions = el('div', 'friend-actions');
    actions.appendChild(button(tr('common.accept', null, 'Accept'), 'small primary', function () {
      answerRequest('accept', person.username);
    }));
    actions.appendChild(button(tr('common.decline', null, 'Decline'), 'small ghost', function () {
      answerRequest('decline', person.username);
    }));
    row.appendChild(actions);
    requestsEl.appendChild(row);
  });

  data.outgoing.forEach(function (person) {
    var row = el('div', 'request-row');
    row.appendChild(personAvatar(person.username, person.avatar));
    var info = el('div', 'friend-info');
    info.appendChild(el('span', 'friend-name', person.username));
    info.appendChild(el('span', 'friend-sub', tr('friend.requestSent', null, 'request sent')));
    row.appendChild(info);

    var actions = el('div', 'friend-actions');
    actions.appendChild(button(tr('common.cancel', null, 'Cancel'), 'small ghost', function () {
      answerRequest('decline', person.username);
    }));
    row.appendChild(actions);
    requestsEl.appendChild(row);
  });
}

function renderInviteToast(invites) {
  if (!invites.length) {
    inviteToast.hidden = true;
    inviteToast.classList.remove('in');
    shownInviteId = null;
    return;
  }
  var invite = invites[0];
  if (invite.id === shownInviteId) return;
  shownInviteId = invite.id;
  inviteFromEl.textContent = invite.from;
  var oldAvatar = inviteToast.querySelector('.pavatar');
  if (oldAvatar) oldAvatar.remove();
  if (window.GomokuAvatar) inviteToast.insertBefore(GomokuAvatar.render(invite.from, invite.avatar, 'md'), inviteToast.children[1] || null);
  inviteToast.hidden = false;
  inviteToast.classList.remove('in');
  // restart the slide-in animation
  void inviteToast.offsetWidth;
  inviteToast.classList.add('in');

  inviteAcceptBtn.onclick = function () {
    inviteAcceptBtn.disabled = true;
    api('POST', '/api/friends/invites/' + encodeURIComponent(invite.id) + '/join')
      .then(function (data) {
        window.location.href = 'lobby.html?match=' + encodeURIComponent(data.matchId);
      })
      .catch(function (e) {
        inviteAcceptBtn.disabled = false;
        friendNote(e.message, true);
        hideInvite(invite.id);
      });
  };
  inviteDismissBtn.onclick = function () { hideInvite(invite.id); };
}

// A fingerprint of the parts that are actually drawn, so the ticking
// "expires in…" numbers do not restart the row animations every few seconds.
function friendsSignatureOf(data) {
  return JSON.stringify({
    friends: data.friends.map(function (f) { return [f.username, f.avatar, f.online, f.room && f.room.matchId]; }),
    incoming: data.incoming.map(function (r) { return [r.username, r.avatar]; }),
    outgoing: data.outgoing.map(function (r) { return [r.username, r.avatar]; }),
    invites: data.invites.map(function (i) { return [i.id, i.from, i.avatar, i.matchId]; }),
  });
}

function renderFriends(data) {
  friendData = data;
  var signature = friendsSignatureOf(data);
  if (signature === friendsSignature) return; // nothing new: do not restart the row animations
  friendsSignature = signature;
  renderRequests(data);
  renderFriendList(data.friends);
  renderInviteToast(data.invites);
}

// ---------- POLLING ----------
// ONE request brings the friend card, the open lobbies and the live games.
var menuLoading = false;
var menuTimer = null;

function refreshMenu(manual) {
  if (menuLoading || document.hidden) return Promise.resolve();
  menuLoading = true;
  if (manual) refreshBtn.classList.add('spinning');
  return api('GET', '/api/menu').then(function (data) {
    renderFriends(data.friends);
    drawLists(data.lobbies, data.live);
  }).catch(function (e) {
    if (e.status !== 401) friendNote(e.message, true);
  }).then(function () {
    menuLoading = false;
    refreshBtn.classList.remove('spinning');
  });
}

function loadFriends() { return refreshMenu(); }

// ---------- FRIEND ACTIONS ----------

function answerRequest(action, username) {
  api('POST', '/api/friends/' + action, { username: username }).then(function () {
    if (action === 'accept') friendNote(tr('invite.youAndFriend', { name: username }, 'You and {name} are friends now.'));
    else friendNote(tr('friend.requestRemoved', { name: username }, 'Request with {name} removed.'));
    loadFriends();
  }).catch(function (e) { friendNote(e.message, true); });
}

function inviteFriend(username) {
  friendNote(tr('invite.startingDuel', { name: username }, 'Starting a duel with {name}\u2026'));
  api('POST', '/api/friends/invite', { username: username }).then(function (data) {
    friendNote(tr('invite.duelInviteSent', { name: username }, 'Duel invite sent to {name}. Opening your room\u2026'));
    window.location.href = 'lobby.html?match=' + encodeURIComponent(data.matchId);
  }).catch(function (e) { friendNote(e.message, true); });
}

function joinFriendRoom(friend) {
  if (!friend.room) return;
  friendNote(tr('invite.joining', { name: friend.username }, 'Joining {name}\u2026'));
  api('POST', '/api/match/join', { code: friend.room.code }).then(function (data) {
    window.location.href = 'lobby.html?match=' + encodeURIComponent(data.matchId);
  }).catch(function (e) {
    friendNote(e.message, true);
    loadFriends();
  });
}

function removeFriend(username, btn) {
  if (btn.dataset.sure !== '1') {
    btn.dataset.sure = '1';
    btn.textContent = tr('common.sure', null, 'Sure?');
    setTimeout(function () {
      btn.dataset.sure = '';
      btn.textContent = '\u2715';
    }, 3000);
    return;
  }
  api('POST', '/api/friends/remove', { username: username }).then(function () {
    friendNote(tr('friend.removed', { name: username }, '{name} was removed from your friends.'));
    loadFriends();
  }).catch(function (e) { friendNote(e.message, true); });
}

function hideInvite(inviteId) {
  api('POST', '/api/friends/invites/' + encodeURIComponent(inviteId) + '/dismiss').catch(function () {});
  friendData.invites = friendData.invites.filter(function (invite) { return invite.id !== inviteId; });
  renderInviteToast(friendData.invites);
}

// ---------- ADD A FRIEND ----------

addForm.onsubmit = function (event) {
  event.preventDefault();
  var username = addInput.value.trim();
  if (!username) { friendNote(tr('friend.enterUsername', null, 'Enter a username first.'), true); return; }

  addBtn.disabled = true;
  friendNote('');
  api('POST', '/api/friends/request', { username: username }).then(function (data) {
    if (data.accepted) friendNote(tr('invite.youAndFriend', { name: data.user.username }, 'You and {name} are friends now.'));
    else friendNote(tr('invite.friendRequestSent', { name: data.user.username }, 'Friend request sent to {name}.'));
    addInput.value = '';
    loadFriends();
  }).catch(function (e) {
    friendNote(e.message, true);
  }).then(function () { addBtn.disabled = false; });
};

refreshBtn.onclick = function () { refreshMenu(true); };


// ---------- LOBBY LIST + LIVE GAMES ----------
// Both come from the same /api/menu answer. They are only redrawn when something changed.

var lobbyListEl = document.getElementById('lobby-list');
var liveListEl = document.getElementById('live-list');
var lastLobbies = null;
var lastLive = null;

function emptyText(text) {
  var p = document.createElement('p');
  p.className = 'note';
  p.textContent = text;
  return p;
}

function ago(ms) {
  var s = Math.max(0, Math.floor(ms / 1000));
  if (s < 10) return tr('feedback.justNow', null, 'just now');
  if (s < 60) return s + ' s ago';
  var m = Math.floor(s / 60);
  if (m < 60) return m + ' min ago';
  return Math.floor(m / 60) + ' h ago';
}

function clock(ms) {
  var s = Math.floor(ms / 1000);
  var m = Math.floor(s / 60);
  return m + ':' + (s % 60 < 10 ? '0' : '') + (s % 60);
}

function drawLobbies(list) {
  lobbyListEl.innerHTML = '';
  if (!list.length) { lobbyListEl.appendChild(emptyText(tr('lobbyList.empty', null, 'No open lobbies right now. Create a public room to be the first.'))); return; }
  var now = Date.now();
  list.forEach(function (l) {
    var row = document.createElement('div');
    row.className = 'match-row';
    var info = document.createElement('span');
    info.className = 'match-who';
    if (window.GomokuAvatar) info.appendChild(GomokuAvatar.render(l.host, l.hostAvatar, 'sm'));
    var text = document.createElement('span');
    var name = document.createElement('strong');
    name.textContent = l.host + (l.mine ? ' ' + tr('lobby.meSuffix', null, '(you)') : '');
    var when = document.createElement('small');
    when.className = 'sub';
    when.textContent = ' · ' + ago(now - l.createdAt);
    text.appendChild(name);
    text.appendChild(when);
    info.appendChild(text);
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = l.mine ? tr('common.open', null, 'Open') : tr('friend.join', null, 'Join');
    btn.onclick = function () {
      if (l.mine) { toLobby({ matchId: l.id }); return; }
      run('POST', '/api/match/join', { matchId: l.id });
    };
    row.appendChild(info);
    row.appendChild(btn);
    lobbyListEl.appendChild(row);
  });
}

function drawLive(list) {
  liveListEl.innerHTML = '';
  if (!list.length) { liveListEl.appendChild(emptyText(tr('liveList.empty', null, 'No public games are being played right now.'))); return; }
  list.forEach(function (g) {
    var row = document.createElement('div');
    row.className = 'match-row';
    var info = document.createElement('span');
    info.className = 'match-people';
    var pair = document.createElement('span');
    pair.className = 'live-pair';
    if (window.GomokuAvatar) pair.appendChild(GomokuAvatar.render(g.black || '?', g.blackAvatar, 'sm'));
    pair.appendChild(el('strong', '', '\u26AB ' + (g.black || '?')));
    pair.appendChild(el('span', 'live-vs', ' ' + tr('leaderboard.vs', null, 'vs') + ' '));
    if (window.GomokuAvatar) pair.appendChild(GomokuAvatar.render(g.white || '?', g.whiteAvatar, 'sm'));
    pair.appendChild(el('strong', '', '\u26AA ' + (g.white || '?')));
    var meta = document.createElement('small');
    meta.className = 'sub';
    meta.textContent = g.moves + ' ' + tr('matchmaking.moves', null, 'moves') + ' · ' + clock(g.elapsedMs) +
      (g.watching ? ' · \uD83D\uDC41 ' + g.watching : '');
    info.appendChild(pair);
    info.appendChild(meta);
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = '\uD83D\uDC41 ' + tr('liveList.watch', null, 'Watch');
    btn.onclick = function () {
      window.location.href = 'game.html?match=' + encodeURIComponent(g.id) + '&watch=1';
    };
    row.appendChild(info);
    row.appendChild(btn);
    liveListEl.appendChild(row);
  });
}

function drawLists(lobbies, live) {
  // times like "5 s ago" change all the time, so only the rooms themselves decide about a redraw
  var lobbyKey = JSON.stringify((lobbies || []).map(function (l) { return [l.id, l.host, l.hostAvatar, l.mine]; }));
  if (lobbyKey !== lastLobbies) { lastLobbies = lobbyKey; drawLobbies(lobbies || []); }
  var liveKey = JSON.stringify((live || []).map(function (g) { return [g.id, g.moves, g.watching, g.blackAvatar, g.whiteAvatar]; }));
  if (liveKey !== lastLive) { lastLive = liveKey; drawLive(live || []); }
}

window.sessionReady.then(function () {
  refreshMenu();
  menuTimer = setInterval(function () { if (!document.hidden) refreshMenu(); }, 2500);
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) refreshMenu();
  });
}).catch(function () {});
