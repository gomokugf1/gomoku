// lobby.js (lobby.html?match=<id>)
// Asks the server 2 times a second what is going on in the room.
//  - The HOST can change the settings and press "Start game".
//  - The other player sees the same settings (they update live) but cannot change them.
// When the game has started, game.html opens.

var roomCodeEl = document.getElementById('room-code');
var playersEl = document.getElementById('players');
var statusEl = document.getElementById('status');
var leaveBtn = document.getElementById('leave');
var startBtn = document.getElementById('start');
var lockEl = document.getElementById('settings-lock');
var summaryEl = document.getElementById('settings-summary');
var segVis = document.getElementById('seg-vis');
var segStarter = document.getElementById('seg-starter');
var segColor = document.getElementById('seg-color');
var segTimer = document.getElementById('seg-timer');
var roundsInput = document.getElementById('rounds');
var copyBtn = document.getElementById('copy-code');
var invitePanel = document.getElementById('invite-panel');
var inviteToggle = document.getElementById('invite-toggle');
var inviteList = document.getElementById('invite-list');
var inviteNote = document.getElementById('invite-note');

var inviteOpen = false;       // is the friend list under the Invite button visible?
var inviteAutoOpened = false; // the list opens by itself once when you enter your room

var matchId = new URLSearchParams(window.location.search).get('match');
var url = '/api/match/' + encodeURIComponent(matchId);
var polling = false;
var timer = null;
var stateSig = '';       // fingerprint from the server: unchanged answers are tiny
var saving = 0;          // settings on their way to the server (poll answers must not overwrite them)
var current = null;      // the last match object
var drawnKey = '';       // what the settings controls currently show

function toMatchmaking() { window.location.replace('matchmaking.html'); }
function toGame() { window.location.href = 'game.html?match=' + encodeURIComponent(matchId); }

function tr(key, vars, fallback) {
  if (window.GomokuI18n) { var text = GomokuI18n.t(key, vars); if (text) return text; }
  var fb = fallback === undefined ? key : fallback;
  if (vars) fb = String(fb).replace(/\{(\w+)\}/g, function (w, n) { return vars[n] !== undefined ? String(vars[n]) : w; });
  return fb;
}

function colorWord(c) { return c === 'black' ? tr('lobby.colorBlack', null, 'Black') : tr('lobby.colorWhite', null, 'White'); }

// ---------- PLAYERS ----------

function seatLine(label, name, isMe, avatar) {
  var el = document.createElement('div');
  el.className = 'lobby-seat' + (isMe ? ' seat-me' : '');

  if (window.GomokuAvatar) {
    el.appendChild(GomokuAvatar.render(name || '?', avatar, 'md'));
  }

  var text = document.createElement('div');
  text.className = 'lobby-seat-text';
  var strong = document.createElement('strong');
  strong.textContent = name ? name + (isMe ? ' ' + tr('lobby.opponentSuffix', null, '(you)') : '') : tr('lobby.waitingName', null, '(waiting…)');
  var small = document.createElement('small');
  small.textContent = label;
  text.appendChild(strong);
  text.appendChild(small);
  el.appendChild(text);
  return el;
}

function renderPlayers(m) {
  playersEl.innerHTML = '';
  playersEl.appendChild(seatLine(tr('lobby.hostSeat', null, 'Host'), m.host, m.isHost, m.hostAvatar));
  playersEl.appendChild(seatLine(tr('lobby.guestSeat', null, 'Guest'), m.guest, m.guest && !m.isHost, m.guestAvatar));
}

// ---------- SETTINGS ----------

// One row of choice buttons. The host can click them, for the other player they are disabled.
function drawSegment(container, key, options, value, canEdit) {
  container.innerHTML = '';
  options.forEach(function (opt) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'seg-btn' + (opt.value === value ? ' on' : '');
    b.disabled = !canEdit;
    b.setAttribute('aria-pressed', opt.value === value ? 'true' : 'false');
    var main = document.createElement('span');
    main.textContent = opt.label;
    b.appendChild(main);
    if (opt.sub) {
      var sub = document.createElement('small');
      sub.textContent = opt.sub;
      b.appendChild(sub);
    }
    b.onclick = function () { changeSetting(key, opt.value); };
    container.appendChild(b);
  });
}

function summaryText(m) {
  var s = m.settings;
  var seen = m.visibility === 'public'
    ? tr('lobby.roomPublic', null, 'The room is public (listed in the lobby, anybody can watch).')
    : tr('lobby.roomPrivate', null, 'The room is private (code only, nobody can watch).');
  var who;
  if (s.starter === 'random') who = tr('lobby.coinDecides', null, 'A coin flip decides who starts');
  else who = tr('lobby.nameStarts', { name: s.starter === 'host' ? m.host : (m.guest || tr('lobby.guestStarts', null, 'The guest')) }, '{name} starts');
  var rounds = s.rounds === 1
    ? tr('lobby.oneGame', null, 'One game.')
    : tr('lobby.nRounds', { n: s.rounds }, '{n} rounds, with the next one starting automatically.');
  var timerWord = s.showTimer ? tr('lobby.timerOn', null, 'The timer is on.') : tr('lobby.timerOff', null, 'The timer is off.');
  return seen + ' ' + who + ' ' + tr('lobby.starterPlays', { color: colorWord(s.starterColor) }, 'and the starter plays {color}.') + ' ' + timerWord + ' ' + rounds;
}

function renderSettings(m) {
  var key = JSON.stringify([m.settings, m.visibility, m.host, m.guest, m.isHost]);
  var edit = m.isHost;                 // always defined: the poll below may skip the redraw
  if (key !== drawnKey) {
    drawnKey = key;
    drawSegment(segVis, 'visibility', [
      { value: 'public', label: tr('lobby.public', null, '🌐 Public'), sub: tr('lobby.publicSub', null, 'listed, can be watched') },
      { value: 'private', label: tr('lobby.private', null, '🔒 Private'), sub: tr('lobby.privateSub', null, 'code only') },
    ], m.visibility, edit);
    drawSegment(segStarter, 'starter', [
      { value: 'host', label: m.host, sub: tr('lobby.host', null, 'Host') },
      { value: 'guest', label: m.guest || tr('lobby.guest', null, 'Guest'), sub: m.guest ? tr('lobby.guest', null, 'Guest') : tr('lobby.guestNotHere', null, 'not here yet') },
      { value: 'random', label: tr('lobby.random', null, '🪙 Random'), sub: tr('lobby.coinFlip', null, 'coin flip') },
    ], m.settings.starter, edit);
    drawSegment(segColor, 'starterColor', [
      { value: 'black', label: tr('lobby.black', null, '⚫ Black') },
      { value: 'white', label: tr('lobby.white', null, '⚪ White') },
    ], m.settings.starterColor, edit);
    drawSegment(segTimer, 'showTimer', [
      { value: true, label: tr('common.on', null, 'On') },
      { value: false, label: tr('common.off', null, 'Off') },
    ], m.settings.showTimer, edit);
    roundsInput.value = String(m.settings.rounds);
  }
  roundsInput.disabled = !edit;
  lockEl.textContent = m.isHost
    ? tr('lobby.hostCanChange', null, '✏️ You are the host: you can change these settings.')
    : tr('lobby.onlyHost', { name: m.host }, '🔒 Only the host ({name}) can change these settings.');
  summaryEl.textContent = summaryText(m);
}

function changeSetting(key, value) {
  if (!current || !current.isHost) return;       // the server checks this too
  var change = {};
  change[key] = value;
  if (key === 'visibility') current.visibility = value; else current.settings[key] = value; // show it right away
  renderSettings(current);
  saving++;
  api('POST', url + '/settings', change).then(function (data) {
    current = data.match;
  }).catch(function (e) {
    statusEl.textContent = e.message;
    statusEl.className = 'status error';
  }).then(function () {
    saving--;
    drawnKey = '';                               // redraw with what the server really has
    if (current) renderSettings(current);
  });
}

// ---------- COPY THE ROOM CODE ----------

function copyFeedback(ok) {
  copyBtn.textContent = ok ? tr('lobby.copied', null, '\u2713 Copied!') : tr('lobby.copyFailed', null, 'Copy failed');
  copyBtn.className = 'ghost small' + (ok ? ' copied' : '');
  setTimeout(function () {
    copyBtn.textContent = tr('lobby.copy', null, '\u{1F4CB} Copy');
    copyBtn.className = 'ghost small';
  }, 1800);
}

function copyRoomCode() {
  if (!current) return;
  var code = current.code;
  function fallback() {
    var area = document.createElement('textarea');
    area.value = code;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(area);
    copyFeedback(ok);
  }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(code).then(function () { copyFeedback(true); }, fallback);
  } else {
    fallback();
  }
}

copyBtn.onclick = copyRoomCode;

// ---------- INVITE A FRIEND INTO THIS ROOM ----------

function setInviteNote(text, isError) {
  inviteNote.textContent = text || '';
  inviteNote.className = isError ? 'note error' : 'note';
}

function sendInvite(username, btn) {
  btn.disabled = true;
  setInviteNote(tr('lobby.sendingInvitation', null, 'Sending invitation\u2026'));
  api('POST', '/api/friends/invite', { username: username, matchId: matchId }).then(function () {
    btn.textContent = tr('lobby.invitedName', { name: username }, '\u2713 Invited {name}');
    setInviteNote(tr('lobby.invitationSent', { name: username }, 'Invitation sent to {name}. They will see it on the matchmaking page.'));
  }).catch(function (e) {
    btn.disabled = false;
    setInviteNote(e.message, true);
  });
}

function renderInviteFriends(data) {
  inviteList.innerHTML = '';
  if (!data.friends.length) {
    var empty = document.createElement('p');
    empty.className = 'note';
    empty.textContent = tr('lobby.noFriends', null, 'No friends yet. Add friends on the matchmaking page first.');
    inviteList.appendChild(empty);
    return;
  }
  data.friends.forEach(function (friend) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'invite-friend-btn';
    b.textContent = friend.username + (friend.online ? ' \u00b7 ' + tr('friend.online', null, 'online') : '');
    b.onclick = function () { sendInvite(friend.username, b); };
    inviteList.appendChild(b);
  });
}

function loadInviteFriends() {
  setInviteNote(tr('lobby.loadingFriends', null, 'Loading friends\u2026'));
  api('GET', '/api/friends').then(function (data) {
    renderInviteFriends(data);
    setInviteNote('');
  }).catch(function (e) {
    setInviteNote(e.message, true);
  });
}

function inviteToggleLabel(open) {
  return open ? tr('lobby.hideFriends', null, '\u2715 Hide friends') : tr('lobby.inviteFriend', null, '\u{1F465} Invite a friend');
}

inviteToggle.onclick = function () {
  inviteOpen = !inviteOpen;
  inviteList.hidden = !inviteOpen;
  inviteToggle.textContent = inviteToggleLabel(inviteOpen);
  if (inviteOpen) loadInviteFriends();
};

// ---------- STATUS ----------

function render(m) {
  current = m;
  roomCodeEl.textContent = m.code;
  renderPlayers(m);
  if (saving === 0) renderSettings(m);

  startBtn.hidden = !m.isHost;
  startBtn.disabled = m.status !== 'ready';

  // Inviting only makes sense while the host is still alone in the room.
  var canInvite = m.isHost && m.status === 'waiting';
  invitePanel.hidden = !canInvite;

  // The friend list opens by itself when you enter your room. If you close it,
  // it stays closed until you leave and come back.
  if (canInvite && !inviteAutoOpened) {
    inviteAutoOpened = true;
    inviteOpen = true;
    inviteList.hidden = false;
    inviteToggle.textContent = inviteToggleLabel(true);
    loadInviteFriends();
  } else if (!canInvite) {
    inviteAutoOpened = false;
    if (inviteOpen) {
      inviteOpen = false;
      inviteList.hidden = true;
      inviteToggle.textContent = inviteToggleLabel(false);
    }
  }

  if (m.status === 'waiting') {
    statusEl.textContent = tr('lobby.waiting', null, 'Waiting for the other player…');
    statusEl.className = 'status';
  } else if (m.isHost) {
    statusEl.textContent = tr('lobby.readyHost', null, 'Both players are here. Change the settings if you like, then press Start game.');
    statusEl.className = 'status ok';
  } else {
    statusEl.textContent = tr('lobby.waitingForHost', { name: m.host }, 'Waiting for the host ({name}) to start the game…');
    statusEl.className = 'status ok';
  }
}

function poll() {
  if (polling || document.hidden) return;
  polling = true;
  var requestUrl = url + '/state' + (stateSig ? '?since=' + encodeURIComponent(stateSig) : '');
  api('GET', requestUrl).then(function (data) {
    if (data.sig) stateSig = data.sig;
    if (!data.match) return;                 // nothing changed
    if (data.match.status === 'playing' || data.match.status === 'finished') {
      clearInterval(timer);
      toGame();
      return;
    }
    render(data.match);
  }).catch(function (e) {
    if (e.status === 404 || e.status === 403) {
      clearInterval(timer);
      statusEl.textContent = tr('lobby.matchGone', null, 'This match does not exist any more.');
      statusEl.className = 'status error';
      startBtn.hidden = true;
    } else {
      statusEl.textContent = e.message; // server hiccup: keep polling
      statusEl.className = 'status error';
    }
  }).then(function () { polling = false; });
}

leaveBtn.onclick = function () {
  clearInterval(timer);
  api('POST', url + '/leave').then(toMatchmaking, toMatchmaking);
};

roundsInput.onchange = function () {
  var value = Number(roundsInput.value);
  if (!Number.isInteger(value) || value < 1 || value > 99) {
    statusEl.textContent = tr('lobby.roundsInvalid', null, 'Rounds must be a whole number from 1 to 99.');
    statusEl.className = 'status error';
    if (current) renderSettings(current);
    return;
  }
  changeSetting('rounds', value);
};

startBtn.onclick = function () {
  startBtn.disabled = true;
  api('POST', url + '/start').then(function () {
    clearInterval(timer);
    toGame();
  }).catch(function (e) {
    statusEl.textContent = e.message;
    statusEl.className = 'status error';
    startBtn.disabled = false;
  });
};

if (!matchId) {
  toMatchmaking();
} else {
  window.sessionReady.then(function () {
    poll();
    timer = setInterval(poll, 800);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) poll(); });
  }).catch(function () {});
}
