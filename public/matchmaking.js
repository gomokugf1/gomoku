// matchmaking.js: competitive (ranked) matchmaking, quick match, create a public/private room,
// join a room by code or from the open-lobby list, watch live games, and the friend list
// (requests, one-click invites, and joining a friend's open room). Playing ends in
// lobby.html?match=<id> (ranked: straight into game.html?match=<id>), watching in
// game.html?match=<id>&watch=1.

var findBtn = document.getElementById('find');
var createBtn = document.getElementById('create');
var joinBtn = document.getElementById('join');
var codeInput = document.getElementById('code');
var localBtn = document.getElementById('local');
var noteEl = document.getElementById('note');

// Public menu chat (also fed by the combined /api/menu request below).
var menuChatEl = document.getElementById('menu-chat-messages');
var menuChatForm = document.getElementById('menu-chat-form');
var menuChatInput = document.getElementById('menu-chat-input');
var menuChatSend = document.getElementById('menu-chat-send');
var menuChatNote = document.getElementById('menu-chat-note');
var menuChatDock = document.getElementById('menu-chat-dock');
var menuChatToggle = document.getElementById('menu-chat-toggle');
var menuChatOpen = true;
var chatSeen = {};          // ids already drawn (own messages arrive twice: once from POST, once from the poll)
var menuChatAfter = 0;      // ask only for newer messages
var menuChatFirst = true;
var menuChatSending = false;

// The public chat floats over the page on the left; open/closed is remembered.
function setMenuChatOpen(open) {
  menuChatOpen = open;
  if (menuChatDock) menuChatDock.classList.toggle('closed', !open);
  if (menuChatToggle) menuChatToggle.setAttribute('aria-expanded', String(open));
  try { localStorage.setItem('gomoku:menuChatOpen', open ? '1' : '0'); } catch (e) { /* private mode */ }
}

try {
  var savedChatOpen = localStorage.getItem('gomoku:menuChatOpen');
  if (savedChatOpen !== null) menuChatOpen = savedChatOpen === '1';
} catch (e) { /* private mode */ }
if (menuChatToggle) menuChatToggle.onclick = function () { setMenuChatOpen(!menuChatOpen); };
setMenuChatOpen(menuChatOpen);

// The chat panel can be resized (the handle in its corner); remember the size.
var menuChatPanel = document.getElementById('menu-chat-panel');
try {
  var savedChatSize = JSON.parse(localStorage.getItem('gomoku:menuChatSize') || 'null');
  if (savedChatSize && savedChatSize.w && savedChatSize.h) {
    menuChatPanel.style.width = savedChatSize.w + 'px';
    menuChatPanel.style.height = savedChatSize.h + 'px';
  }
} catch (e) { /* private mode */ }

if (window.ResizeObserver) {
  var chatSizeTimer = null;
  new ResizeObserver(function () {
    clearTimeout(chatSizeTimer);
    chatSizeTimer = setTimeout(function () {
      var rect = menuChatPanel.getBoundingClientRect();
      try {
        localStorage.setItem('gomoku:menuChatSize', JSON.stringify({ w: Math.round(rect.width), h: Math.round(rect.height) }));
      } catch (e) { /* private mode */ }
    }, 300);
  }).observe(menuChatPanel);
}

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
    ? 'Public: shown in the lobby list, anybody can join and watch the game.'
    : 'Private: hidden. Only people you give the room code to can join, and nobody can watch.';
}
visPublic.onclick = function () { setVisibility('public'); };
visPrivate.onclick = function () { setVisibility('private'); };
setVisibility('public');

function joinRoom() {
  var code = codeInput.value.trim();
  if (!code) { showError('Enter a room code first.'); return; }
  run('POST', '/api/match/join', { code: code });
}
joinBtn.onclick = joinRoom;
codeInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') joinRoom(); });

localBtn.onclick = function () { window.location.href = 'local.html'; };

// Play against the server's bot (casual only - it is never used for ranked games).
var playBotBtn = document.getElementById('play-bot');
playBotBtn.onclick = function () {
  showError('');
  playBotBtn.disabled = true;
  api('POST', '/api/match/bot').then(function (data) {
    window.location.href = 'game.html?match=' + encodeURIComponent(data.matchId);
  }).catch(function (e) {
    showError(e.message);
    playBotBtn.disabled = false;
  });
};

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
var rankedClockTimer = null;
var rankedPolling = false;
var rankedWaitedMs = 0;        // what the server said at the last answer...
var rankedAnswerAt = 0;        // ...and when it said it, so the clock can run on its own in between
var rankedLeaving = false;
var shownElo = null;           // for the number-roll animation when a ranked result arrives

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
  clearInterval(rankedPollTimer);
  clearInterval(rankedClockTimer);
  rankedNote('Opponent found! Starting\u2026');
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
  rankedRecordEl.textContent = rating.games
    ? rating.wins + (rating.wins === 1 ? ' win' : ' wins') + ' \u00b7 ' + rating.losses + (rating.losses === 1 ? ' loss' : ' losses') +
      (rating.draws ? ' \u00b7 ' + rating.draws + (rating.draws === 1 ? ' draw' : ' draws') : '')
    : 'No ranked games yet. Everybody starts at 1000.';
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
    ? 'Taking the closest player available'
    : 'Looking for players within \u00b1' + data.maxDiff + ' Elo of you';
  if (data.nextWidenInMs !== null && data.nextWidenInMs !== undefined) {
    text += ' \u00b7 widens in ' + Math.ceil(data.nextWidenInMs / 1000) + ' s';
  }
  if (data.queueSize > 1) text += ' \u00b7 ' + data.queueSize + ' searching';
  return text;
}

function applyRanked(data) {
  if (rankedLeaving) return;
  showRating(data.rating);

  // A match was found: both players must accept it within 10 seconds.
  if (data.status === 'found') {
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
    if (!rankedSearching) {
      setRankedSearching(true);
      rankedPollTimer = setInterval(pollRanked, 1000);
      if (window.GomokuSounds) GomokuSounds.play('searching');
    }
    rankedNote(wasFound ? 'The other player did not accept. Searching again\u2026' : '');
    return;
  }

  // idle: either nothing started, or the server dropped us (we stopped answering for a while)
  if (rankedSearching) {
    clearInterval(rankedPollTimer);
    setRankedSearching(false);
    rankedNote(wasFound
      ? 'Match canceled.'
      : 'You were removed from the queue (connection lost). Start matchmaking again.', true);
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
  acceptBtn.textContent = data.accepted ? 'Accepted' : 'Accept';
  acceptState.textContent = data.opponentAccepted
    ? (data.accepted ? 'Your opponent is ready - starting\u2026' : 'Your opponent is ready - press Accept!')
    : 'Both players have to accept.';
}

function showAccept(data) {
  rankedFoundId = data.proposalId;
  rankedFoundDeadline = performance.now() + data.acceptInMs;
  acceptOverlay.hidden = false;
  acceptOpponent.textContent = 'Against ' + data.opponent.username + ' \u00b7 Elo ' + data.opponent.elo;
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
    clearInterval(rankedPollTimer);
    setRankedSearching(false);
    rankedNote('You declined the match.');
  }).catch(function (e) { rankedNote(e.message, true); });
};

function pollRanked() {
  if (rankedPolling || rankedLeaving) return;
  rankedPolling = true;
  api('GET', '/api/ranked/status').then(applyRanked).catch(function (e) {
    if (rankedSearching && e.status === 0) rankedNote(e.message + ' Trying again\u2026', true); // keep asking
  }).then(function () { rankedPolling = false; });
}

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
    clearInterval(rankedPollTimer);
    setRankedSearching(false);
    rankedNote('Matchmaking cancelled.');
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
    friendName.title = 'View ' + friend.username + '\u2019s profile';
    friendName.onclick = function () {
      if (window.GomokuProfileCard) GomokuProfileCard.open(friend.username);
    };
    info.appendChild(friendName);
    var sub = friend.room ? 'Waiting in a room' : (friend.online ? 'Online' : 'Offline');
    info.appendChild(el('span', 'friend-sub' + (friend.online ? ' is-online' : ''), sub));
    row.appendChild(info);

    var actions = el('div', 'friend-actions');
    if (friend.room) {
      actions.appendChild(button('Join', 'small primary', function () {
        joinFriendRoom(friend);
      }));
    }
    actions.appendChild(button('Duel', 'small', function () {
      inviteFriend(friend.username);
    }));
    actions.appendChild(button('\u2715', 'small ghost remove-btn', function (event) {
      removeFriend(friend.username, event.currentTarget);
    }));
    row.appendChild(actions);
    friendsListEl.appendChild(row);
  });
}

function renderRequests(data) {
  requestsEl.innerHTML = '';
  var count = data.incoming.length + data.outgoing.length;
  requestsEl.hidden = count === 0;

  if (count) {
    requestsEl.appendChild(el('h3', 'friend-subhead', 'Requests'));
  }

  data.incoming.forEach(function (person) {
    var row = el('div', 'request-row');
    row.appendChild(personAvatar(person.username, person.avatar));
    var info = el('div', 'friend-info');
    info.appendChild(el('span', 'friend-name', person.username));
    info.appendChild(el('span', 'friend-sub', 'wants to be friends'));
    row.appendChild(info);

    var actions = el('div', 'friend-actions');
    actions.appendChild(button('Accept', 'small primary', function () {
      answerRequest('accept', person.username);
    }));
    actions.appendChild(button('Decline', 'small ghost', function () {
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
    info.appendChild(el('span', 'friend-sub', 'request sent'));
    row.appendChild(info);

    var actions = el('div', 'friend-actions');
    actions.appendChild(button('Cancel', 'small ghost', function () {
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
  syncChatActionLabels();   // an "Add friend" button turns into "Invite" once accepted
}

// Replace the old "friends + lobbies + live" polling with ONE request.
// It also brings the new menu-chat messages (?chatAfter=), so an idle page sends
// one small request every 2.5 s instead of three requests every 2-4 s.
var menuLoading = false;
var menuTimer = null;

function refreshMenu(manual) {
  if (menuLoading || document.hidden) return Promise.resolve();
  menuLoading = true;
  if (manual) refreshBtn.classList.add('spinning');
  return api('GET', '/api/menu?chatAfter=' + menuChatAfter).then(function (data) {
    renderFriends(data.friends);
    drawLists(data.lobbies, data.live);
    appendChatMessages(data.chat && data.chat.messages);
    if (data.chat && data.chat.lastId) menuChatAfter = data.chat.lastId;
  }).catch(function (e) {
    if (e.status !== 401) friendNote(e.message, true);
  }).then(function () {
    menuLoading = false;
    refreshBtn.classList.remove('spinning');
  });
}



// ---------- PUBLIC MENU CHAT ----------

function chatTime(ms) {
  var d = new Date(ms);
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

function chatNearBottom() {
  return menuChatEl.scrollTop + menuChatEl.clientHeight >= menuChatEl.scrollHeight - 40;
}

// Who is "me" on this page (session.js fills both of these in).
function chatMe() {
  if (window.gomokuUser && window.gomokuUser.username) return window.gomokuUser.username;
  var nameEl = document.getElementById('user-name');
  return (nameEl && nameEl.textContent) || '';
}

function chatIsMe(name) {
  var me = chatMe();
  return Boolean(me && String(name).toLowerCase() === me.toLowerCase());
}

function chatIsFriend(name) {
  var n = String(name || '').toLowerCase();
  return friendData.friends.some(function (f) { return f.username.toLowerCase() === n; });
}

// A friend request to this player is already on its way.
function chatHasRequest(name) {
  var n = String(name || '').toLowerCase();
  return (friendData.outgoing || []).some(function (r) { return r.username.toLowerCase() === n; });
}

function chatAddFriend(username, btn) {
  if (btn) { btn.disabled = true; btn.textContent = 'Sending\u2026'; }
  api('POST', '/api/friends/request', { username: username }).then(function (data) {
    friendNote(data.accepted
      ? 'You and ' + username + ' are friends now.'
      : 'Friend request sent to ' + username + '.');
    if (btn) btn.textContent = data.accepted ? 'Friends \u2713' : 'Requested \u2713';
    refreshMenu();
  }).catch(function (e) {
    friendNote(e.message, true);
    if (btn) { btn.disabled = false; btn.textContent = 'Add'; }
  });
}

// The little hover button on a chat message: invite a friend, or ask a
// stranger to become a friend first (the server only lets friends be invited).
function chatMessageAction(username, btn) {
  if (chatIsFriend(username)) inviteFriend(username);
  else chatAddFriend(username, btn);
}

function syncChatActionLabels() {
  var rows = menuChatEl.querySelectorAll('.chat-msg[data-username]');
  Array.prototype.forEach.call(rows, function (row) {
    var btn = row.querySelector('.chat-msg-action');
    if (!btn) return;
    var name = row.getAttribute('data-username');
    var friend = chatIsFriend(name);
    var pending = !friend && chatHasRequest(name);
    btn.textContent = friend ? 'Invite' : pending ? 'Requested' : 'Add';
    btn.disabled = pending;
    btn.title = friend
      ? 'Invite ' + name + ' to a room'
      : pending
        ? 'Friend request already sent to ' + name
        : 'Send ' + name + ' a friend request';
    btn.setAttribute('aria-label', btn.title);
  });
}

function appendChatMessages(messages) {
  if (!messages || !messages.length) return;
  var stick = chatNearBottom() || menuChatFirst;
  var empty = menuChatEl.querySelector('.chat-empty');
  if (empty) empty.remove();
  messages.forEach(function (msg) {
    if (!msg || chatSeen[msg.id]) return;
    chatSeen[msg.id] = true;
    menuChatAfter = Math.max(menuChatAfter, msg.id);

    var row = el('div', 'chat-msg');
    if (window.GomokuAvatar) row.appendChild(GomokuAvatar.render(msg.username, msg.avatar, 'sm'));
    var body = el('div', 'chat-msg-body');
    var top = el('div', 'chat-msg-top');
    var nameBtn = el('button', 'chat-msg-name chat-user', msg.username);
    nameBtn.type = 'button';
    nameBtn.title = 'View ' + msg.username + '\u2019s profile';
    nameBtn.onclick = function () { if (window.GomokuProfileCard) GomokuProfileCard.open(msg.username); };
    top.appendChild(nameBtn);
    if (msg.elo !== undefined && msg.elo !== null) {
      var eloTag = el('span', 'chat-msg-elo', 'Elo ' + msg.elo);
      eloTag.title = msg.username + '\u2019s Elo rating';
      top.appendChild(eloTag);
    }
    top.appendChild(el('span', 'chat-msg-time', chatTime(msg.at)));
    body.appendChild(top);
    body.appendChild(el('p', 'chat-msg-text', msg.text));
    row.appendChild(body);

    if (!chatIsMe(msg.username)) {
      row.dataset.username = msg.username;
      var action = el('button', 'chat-msg-action');
      action.type = 'button';
      action.onclick = function () { chatMessageAction(msg.username, action); };
      row.appendChild(action);
    }

    menuChatEl.appendChild(row);

    if (!chatIsMe(msg.username) && !menuChatFirst && window.GomokuSounds) GomokuSounds.play('chat');
  });
  var rows = menuChatEl.querySelectorAll('.chat-msg');
  if (rows.length > 120) rows[0].remove();
  syncChatActionLabels();
  if (stick) menuChatEl.scrollTop = menuChatEl.scrollHeight;
  menuChatFirst = false;
}

menuChatForm.onsubmit = function (event) {
  event.preventDefault();
  var text = menuChatInput.value.trim();
  if (!text || menuChatSending) return;
  menuChatSending = true;
  menuChatSend.disabled = true;
  menuChatNote.textContent = '';
  api('POST', '/api/chat/menu', { text: text }).then(function (data) {
    menuChatInput.value = '';
    appendChatMessages([data.message]);
    menuChatEl.scrollTop = menuChatEl.scrollHeight;
  }).catch(function (e) {
    menuChatNote.textContent = e.message;
  }).then(function () {
    menuChatSending = false;
    menuChatSend.disabled = false;
    menuChatInput.focus();
  });
};

// ---------- FRIEND ACTIONS ----------

function answerRequest(action, username) {
  api('POST', '/api/friends/' + action, { username: username }).then(function () {
    if (action === 'accept') friendNote('You and ' + username + ' are friends now.');
    else friendNote('Request with ' + username + ' removed.');
    loadFriends();
  }).catch(function (e) { friendNote(e.message, true); });
}

function inviteFriend(username) {
  friendNote('Starting a duel with ' + username + '\u2026');
  api('POST', '/api/friends/invite', { username: username }).then(function (data) {
    friendNote('Duel invite sent to ' + username + '. Opening your room\u2026');
    window.location.href = 'lobby.html?match=' + encodeURIComponent(data.matchId);
  }).catch(function (e) { friendNote(e.message, true); });
}

function joinFriendRoom(friend) {
  if (!friend.room) return;
  friendNote('Joining ' + friend.username + '\u2026');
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
    btn.textContent = 'Sure?';
    setTimeout(function () {
      btn.dataset.sure = '';
      btn.textContent = '\u2715';
    }, 3000);
    return;
  }
  api('POST', '/api/friends/remove', { username: username }).then(function () {
    friendNote(username + ' was removed from your friends.');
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
  if (!username) { friendNote('Enter a username first.', true); return; }

  addBtn.disabled = true;
  friendNote('');
  api('POST', '/api/friends/request', { username: username }).then(function (data) {
    if (data.accepted) friendNote('You and ' + data.user.username + ' are friends now.');
    else friendNote('Friend request sent to ' + data.user.username + '.');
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
  if (s < 10) return 'just now';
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
  if (!list.length) { lobbyListEl.appendChild(emptyText('No open lobbies right now. Create a public room to be the first.')); return; }
  var now = Date.now();
  list.forEach(function (l) {
    var row = document.createElement('div');
    row.className = 'match-row';
    var info = document.createElement('span');
    info.className = 'match-who';
    if (window.GomokuAvatar) info.appendChild(GomokuAvatar.render(l.host, l.hostAvatar, 'sm'));
    var text = document.createElement('span');
    var name = document.createElement('strong');
    name.textContent = l.host + (l.mine ? ' (you)' : '');
    var when = document.createElement('small');
    when.className = 'sub';
    when.textContent = ' · ' + ago(now - l.createdAt);
    text.appendChild(name);
    text.appendChild(when);
    info.appendChild(text);
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = l.mine ? 'Open' : 'Join';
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
  if (!list.length) { liveListEl.appendChild(emptyText('No public games are being played right now.')); return; }
  list.forEach(function (g) {
    var row = document.createElement('div');
    row.className = 'match-row';
    var info = document.createElement('span');
    info.className = 'match-people';
    var pair = document.createElement('span');
    pair.className = 'live-pair';
    if (window.GomokuAvatar) pair.appendChild(GomokuAvatar.render(g.black || '?', g.blackAvatar, 'sm'));
    pair.appendChild(el('strong', '', '\u26AB ' + (g.black || '?')));
    pair.appendChild(el('span', 'live-vs', ' vs '));
    if (window.GomokuAvatar) pair.appendChild(GomokuAvatar.render(g.white || '?', g.whiteAvatar, 'sm'));
    pair.appendChild(el('strong', '', '\u26AA ' + (g.white || '?')));
    var meta = document.createElement('small');
    meta.className = 'sub';
    meta.textContent = g.moves + ' moves · ' + clock(g.elapsedMs) +
      (g.watching ? ' · \uD83D\uDC41 ' + g.watching : '');
    info.appendChild(pair);
    info.appendChild(meta);
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = '\uD83D\uDC41 Watch';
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
