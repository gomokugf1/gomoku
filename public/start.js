// start.js: the front page before a game (start.html). Three modes:
//   start.html                   local game: both names, who starts, time. Saves it in sessionStorage
//                                ('gomokuLocalSetup', read by local.js) and opens local.html.
//   start.html?mode=create       online room: who starts (me / opponent / random) and time.
//                                POST /api/match makes the room, then lobby.html.
//   start.html?mode=join&code=X  online room: shows the host's settings, Join -> lobby.html.

var SETUP_KEY = 'gomokuLocalSetup';
var ROOM_KEY = 'gomokuRoomSetup';   // last room settings, so the next room needs no clicking

var params = new URLSearchParams(window.location.search);
var mode = params.get('mode') === 'create' ? 'create' : params.get('mode') === 'join' ? 'join' : 'local';

var form = document.getElementById('setup');
var name1 = document.getElementById('name1');
var name2 = document.getElementById('name2');
var label1 = document.getElementById('label-p1');
var label2 = document.getElementById('label-p2');
var errorEl = document.getElementById('error');
var backBtn = document.getElementById('back');
var beginBtn = document.getElementById('begin');

function toMatchmaking() { window.location.href = 'matchmaking.html'; }
function toLobby(matchId) { window.location.href = 'lobby.html?match=' + encodeURIComponent(matchId); }
backBtn.onclick = toMatchmaking;

function check(name, value) {
  var radio = form.querySelector('input[name="' + name + '"][value="' + value + '"]');
  if (radio) radio.checked = true;
}

// =====================================================================
// LOCAL GAME (two players on this computer)
// =====================================================================

function setupLocal() {
  // Remember the last names, so a rematch needs no typing.
  try {
    var saved = JSON.parse(sessionStorage.getItem(SETUP_KEY) || 'null');
    if (saved) {
      name1.value = saved.p1 || '';
      name2.value = saved.p2 || '';
      check('starter', saved.choice);
      check('time', saved.minutes);
    }
  } catch (e) { /* no saved setup, fine */ }

  // Suggest the logged-in user as Player 1 (only if the field is still empty).
  window.sessionReady.then(function (user) {
    if (!name1.value) { name1.value = user.username; updateLabels(); }
  }).catch(function () {});

  // The "who starts" cards show the typed names.
  function updateLabels() {
    label1.textContent = name1.value.trim() || 'Player 1';
    label2.textContent = name2.value.trim() || 'Player 2';
  }
  name1.addEventListener('input', updateLabels);
  name2.addEventListener('input', updateLabels);
  updateLabels();

  form.addEventListener('submit', function (e) {
    e.preventDefault();

    var p1 = name1.value.trim();
    var p2 = name2.value.trim();

    if (!p1 || !p2) {
      errorEl.textContent = 'Please enter a name for both players.';
      (p1 ? name2 : name1).focus();
      return;
    }
    if (p1.toLowerCase() === p2.toLowerCase()) {
      errorEl.textContent = 'The two players need different names.';
      name2.focus();
      return;
    }
    errorEl.textContent = '';

    var choice = form.querySelector('input[name="starter"]:checked').value;
    var minutes = Number(form.querySelector('input[name="time"]:checked').value);

    // Random = a fair 50/50 coin flip, decided here once.
    var starter = choice;
    if (choice === 'random') {
      var r = new Uint8Array(1);
      window.crypto.getRandomValues(r);
      starter = (r[0] & 1) === 0 ? 'p1' : 'p2';
    }

    try {
      sessionStorage.setItem(SETUP_KEY, JSON.stringify({
        p1: p1,
        p2: p2,
        choice: choice,                 // what the user picked (p1 / p2 / random)
        starter: starter,               // who actually starts (p1 / p2)
        wasRandom: choice === 'random',
        minutes: minutes                // time per player: 2, 5, 10, 15 or 30
      }));
    } catch (err) {
      errorEl.textContent = 'Your browser blocks storage, so the game cannot start.';
      return;
    }

    window.location.href = 'local.html';
  });
}

// =====================================================================
// CREATE A ROOM (online). The server makes the random pick and runs the clock.
// =====================================================================

function setupCreate() {
  document.getElementById('mode-sub').textContent = 'Gomoku · online room – you get a code to give your friend';
  document.getElementById('players-title').hidden = true;
  document.getElementById('names').hidden = true;     // online, the names are the user names
  beginBtn.textContent = 'Create room';

  // The radio values stay p1 / p2 / random; for a room p1 = me (host), p2 = my opponent.
  label1.textContent = 'Me';
  label2.textContent = 'My opponent';
  window.sessionReady.then(function (user) { label1.textContent = user.username + ' (me)'; }).catch(function () {});

  try {
    var saved = JSON.parse(sessionStorage.getItem(ROOM_KEY) || 'null');
    if (saved) { check('starter', saved.choice); check('time', saved.minutes); }
  } catch (e) {}

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var choice = form.querySelector('input[name="starter"]:checked').value;
    var minutes = Number(form.querySelector('input[name="time"]:checked').value);
    var starter = choice === 'p1' ? 'host' : choice === 'p2' ? 'guest' : 'random';
    try { sessionStorage.setItem(ROOM_KEY, JSON.stringify({ choice: choice, minutes: minutes })); } catch (err) {}

    errorEl.textContent = '';
    beginBtn.disabled = true;
    api('POST', '/api/match', { minutes: minutes, starter: starter }).then(function (data) {
      toLobby(data.matchId);
    }).catch(function (err) {
      errorEl.textContent = err.message;
      beginBtn.disabled = false;
    });
  });
}

// =====================================================================
// JOIN A ROOM (online): show what the host picked, then join.
// =====================================================================

function setupJoin() {
  var code = (params.get('code') || '').trim().toUpperCase();
  var joinForm = document.getElementById('join');
  var joinBtn = document.getElementById('join-btn');
  var joinError = document.getElementById('join-error');
  var matchId = null;

  form.hidden = true;
  joinForm.hidden = false;
  document.getElementById('mode-sub').textContent = 'Gomoku · online room';
  document.getElementById('join-code').textContent = code;
  document.getElementById('join-back').onclick = toMatchmaking;

  function fail(text) {
    document.getElementById('join-loading').hidden = true;
    joinError.textContent = text;
    joinBtn.disabled = true;
  }

  if (!code) { fail('No room code. Go back and enter one.'); return; }

  window.sessionReady.then(function () {
    return api('GET', '/api/room?code=' + encodeURIComponent(code));
  }).then(function (data) {
    var room = data.room;
    if (room.mine) { toLobby(room.matchId); return; }   // your own room: straight to the lobby

    var colorText = room.yourColor === 'black' ? 'Black' : 'White';
    var whoStarts = room.yourColor === 'black' ? 'You' : room.host;
    document.getElementById('join-host').textContent = room.host;
    document.getElementById('join-color').textContent = colorText;
    document.getElementById('join-starter').textContent = whoStarts + (room.starter === 'random' ? ' (random)' : '');
    document.getElementById('join-time').textContent = room.minutes + ' min';
    document.getElementById('join-loading').hidden = true;
    document.getElementById('join-facts').hidden = false;
    joinBtn.disabled = false;
    joinBtn.focus();
  }).catch(function (err) { fail(err.message); });

  joinForm.addEventListener('submit', function (e) {
    e.preventDefault();
    joinBtn.disabled = true;
    joinError.textContent = '';
    api('POST', '/api/match/join', { code: code }).then(function (data) {
      matchId = data.matchId;
      toLobby(matchId);
    }).catch(function (err) {
      joinError.textContent = err.message;
      joinBtn.disabled = false;
    });
  });
}

if (mode === 'create') setupCreate();
else if (mode === 'join') setupJoin();
else setupLocal();
