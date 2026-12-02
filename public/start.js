// start.js: the front page before a game (start.html). Two modes:
//   start.html                     local game: both names, who starts, time. Saves it in sessionStorage
//                                  ('gomokuLocalSetup', read by local.js) and opens local.html.
//   start.html?mode=room&match=ID  online room LOBBY. Same page (rules + settings) and a side panel with
//                                  the room code and the players. Asks the server twice a second.
//                                  Host: changes the settings (POST /settings) and presses Start (POST /start).
//                                  Guest: sees the same page live, every choice is locked.
//                                  When the game starts both go to game.html.

var SETUP_KEY = 'gomokuLocalSetup';
var ROOM_KEY = 'gomokuRoomSetup';   // the host's last room settings (matchmaking.js sends them for a new room)

var params = new URLSearchParams(window.location.search);
var mode = params.get('mode') === 'room' ? 'room' : 'local';

var form = document.getElementById('setup');
var name1 = document.getElementById('name1');
var name2 = document.getElementById('name2');
var label1 = document.getElementById('label-p1');
var label2 = document.getElementById('label-p2');
var errorEl = document.getElementById('error');
var backBtn = document.getElementById('back');
var beginBtn = document.getElementById('begin');

function toMatchmaking() { window.location.href = 'matchmaking.html'; }
backBtn.onclick = toMatchmaking;

function check(name, value) {
  var radio = form.querySelector('input[name="' + name + '"][value="' + value + '"]');
  if (radio) radio.checked = true;
  return radio;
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
// ONLINE ROOM LOBBY
// The radio values stay p1 / p2 / random; in a room p1 = the host, p2 = the guest.
// =====================================================================

function setupRoom() {
  var matchId = params.get('match');
  if (!matchId) { toMatchmaking(); return; }

  var url = '/api/match/' + encodeURIComponent(matchId);
  var side = document.getElementById('room-side');
  var codeEl = document.getElementById('room-code');
  var copyBtn = document.getElementById('copy-code');
  var listEl = document.getElementById('player-list');
  var countEl = document.getElementById('player-count');
  var statusEl = document.getElementById('room-status');
  var leaveBtn = document.getElementById('leave-room');
  var lockedNote = document.getElementById('locked-note');
  var radios = form.querySelectorAll('input[type="radio"]');

  var STARTER_TO_RADIO = { host: 'p1', guest: 'p2', random: 'random' };
  var RADIO_TO_STARTER = { p1: 'host', p2: 'guest', random: 'random' };

  var state = null;
  var me = null;
  var isHost = false;
  var timer = null;
  var polling = false;
  var saving = 0;           // host: settings on their way to the server (do not overwrite them with old ones)
  var closed = false;

  document.getElementById('mode-sub').textContent = 'Gomoku \u00b7 online room lobby';
  document.getElementById('players-title').hidden = true;
  document.getElementById('names').hidden = true;   // online, the names are the user names
  backBtn.hidden = true;                            // "Leave room" is in the side panel
  side.hidden = false;
  beginBtn.disabled = true;
  beginBtn.textContent = 'Start game';
  radios.forEach(function (r) { r.disabled = true; });   // unlocked for the host once we know who we are

  function setStatus(text, kind) {
    statusEl.textContent = text;
    statusEl.className = 'room-status' + (kind ? ' ' + kind : '');
  }

  function stop() { closed = true; clearInterval(timer); }

  // ---- side panel: the players ----

  function playerItem(name, isHostSeat) {
    var li = document.createElement('li');
    if (!name) {
      li.className = 'empty';
      li.appendChild(document.createElement('span')).className = 'dot';
      li.appendChild(document.createTextNode('Waiting for a player\u2026'));
      return li;
    }
    if (name === me) li.className = 'me';
    li.appendChild(document.createElement('span')).className = 'dot';
    var n = document.createElement('span');
    n.className = 'pname';
    n.textContent = name;                      // textContent: a user name can never inject HTML
    li.appendChild(n);
    if (isHostSeat) {
      var h = document.createElement('span');
      h.className = 'tag host';
      h.textContent = '\u265B Host';
      li.appendChild(h);
    }
    if (name === me) {
      var y = document.createElement('span');
      y.className = 'tag';
      y.textContent = 'You';
      li.appendChild(y);
    }
    return li;
  }

  function renderSide(m) {
    codeEl.textContent = m.code;
    listEl.innerHTML = '';
    listEl.appendChild(playerItem(m.host, true));
    listEl.appendChild(playerItem(m.guest, false));
    countEl.textContent = '(' + (m.guest ? 2 : 1) + '/2)';
  }

  // ---- the settings on the page ----

  function renderSettings(m) {
    label1.textContent = m.host + (isHost ? ' (me)' : ' (host)');
    label2.textContent = m.guest ? m.guest + (isHost ? '' : ' (me)') : (isHost ? 'My opponent' : 'Opponent');

    // The host's own clicks win; everybody else just shows what the server says.
    if (isHost && (saving > 0 || state)) return;
    var a = check('starter', STARTER_TO_RADIO[m.starter]);
    var b = check('time', m.minutes);
    if (!isHost && state) {
      if (state.starter !== m.starter && a) flash(a);
      if (state.minutes !== m.minutes && b) flash(b);
    }
  }

  function flash(radio) {
    var box = radio.nextElementSibling;
    box.classList.remove('flash');
    void box.offsetWidth;            // restart the animation
    box.classList.add('flash');
  }

  function renderButton(m) {
    if (isHost) {
      beginBtn.disabled = !m.guest;
      beginBtn.textContent = m.guest ? 'Start game' : 'Waiting for a player to join\u2026';
      setStatus(m.guest ? m.guest + ' is here. Press Start game when you are ready.' : 'Waiting for the other player\u2026',
        m.guest ? 'ok' : '');
    } else {
      beginBtn.disabled = true;
      beginBtn.textContent = 'Waiting for ' + m.host + ' to start\u2026';
      setStatus('You are in! Waiting for the host to start the game.', 'ok');
    }
  }

  function applyState(m) {
    if (m.status !== 'waiting') {          // the host pressed Start
      stop();
      window.location.replace('game.html?match=' + encodeURIComponent(matchId));
      return;
    }
    isHost = m.isHost;
    radios.forEach(function (r) { r.disabled = !isHost; });
    lockedNote.hidden = isHost;
    copyBtn.hidden = !isHost;
    renderSide(m);
    renderSettings(m);
    renderButton(m);
    state = m;
  }

  function roomGone() {
    stop();
    setStatus(isHost ? 'This room does not exist any more.' : 'The host closed the room.', 'error');
    beginBtn.disabled = true;
    radios.forEach(function (r) { r.disabled = true; });
    leaveBtn.textContent = 'Back to matchmaking';
  }

  function applyFromApi(data) { applyState(data.match); }

  function poll() {
    if (polling || closed) return;
    polling = true;
    api('GET', url + '/state').then(applyFromApi).catch(function (e) {
      if (e.status === 404 || e.status === 403) roomGone();
      else setStatus(e.message + ' Trying again\u2026', 'error');   // server hiccup: keep polling
    }).then(function () { polling = false; });
  }

  // ---- host: change a setting ----

  form.addEventListener('change', function () {
    if (!isHost || closed) return;
    var choice = form.querySelector('input[name="starter"]:checked').value;
    var minutes = Number(form.querySelector('input[name="time"]:checked').value);
    try { sessionStorage.setItem(ROOM_KEY, JSON.stringify({ choice: choice, minutes: minutes })); } catch (err) {}
    saving++;
    errorEl.textContent = '';
    api('POST', url + '/settings', { starter: RADIO_TO_STARTER[choice], minutes: minutes })
      .catch(function (e) { errorEl.textContent = e.message; })
      .then(function () { saving--; });
  });

  // ---- host: start the game ----

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (!isHost || !state || !state.guest) return;
    beginBtn.disabled = true;
    errorEl.textContent = '';
    api('POST', url + '/start').then(applyFromApi).catch(function (err) {
      errorEl.textContent = err.message;
      beginBtn.disabled = false;
    });
  });

  // ---- both: copy the code, leave ----

  copyBtn.onclick = function () {
    if (!navigator.clipboard) return;
    navigator.clipboard.writeText(codeEl.textContent).then(function () {
      copyBtn.textContent = 'Copied!';
      setTimeout(function () { copyBtn.textContent = 'Copy'; }, 1500);
    }, function () {});
  };

  function leave() {
    stop();
    api('POST', url + '/leave').then(toMatchmaking, toMatchmaking);
  }
  leaveBtn.onclick = function () { if (closed) toMatchmaking(); else leave(); };
  var topBack = document.querySelector('.back-link');
  if (topBack) topBack.onclick = function (e) { e.preventDefault(); leaveBtn.onclick(); };

  window.sessionReady.then(function (user) {
    me = user.username;
    poll();
    timer = setInterval(poll, 500);
  }).catch(function () {});
}

if (mode === 'room') setupRoom();
else setupLocal();
