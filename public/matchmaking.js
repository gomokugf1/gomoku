// matchmaking.js: quick match, create a room, join a room by code.
// Rooms (create / join by code) go to the room lobby: start.html?mode=room&match=<id>.
// Quick match goes to lobby.html?match=<id>.

var findBtn = document.getElementById('find');
var createBtn = document.getElementById('create');
var joinBtn = document.getElementById('join');
var codeInput = document.getElementById('code');
var localBtn = document.getElementById('local');
var noteEl = document.getElementById('note');

function showError(text) { noteEl.textContent = text; }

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

// Create a room: the room is made at once and you go to its lobby (the front page with the rules).
// The host's last settings are the starting point; they can still be changed in the lobby.
function toRoom(matchId) {
  window.location.href = 'start.html?mode=room&match=' + encodeURIComponent(matchId);
}

createBtn.onclick = function () {
  var last = {};
  try { last = JSON.parse(sessionStorage.getItem('gomokuRoomSetup') || '{}') || {}; } catch (e) {}
  var starter = { p1: 'host', p2: 'guest', random: 'random' }[last.choice];
  showError('');
  setBusy(true);
  api('POST', '/api/match', { minutes: last.minutes, starter: starter }).then(function (data) {
    toRoom(data.matchId);
  }).catch(function (e) { showError(e.message); setBusy(false); });
};

// Join a room: into the same lobby as the host (a quick match code goes to the old lobby).
function joinRoom() {
  var code = codeInput.value.trim().toUpperCase();
  if (!code) { showError('Enter a room code first.'); return; }
  showError('');
  setBusy(true);
  api('POST', '/api/match/join', { code: code }).then(function (data) {
    if (data.room) toRoom(data.matchId); else toLobby(data);
  }).catch(function (e) { showError(e.message); setBusy(false); });
}
joinBtn.onclick = joinRoom;
codeInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') joinRoom(); });

localBtn.onclick = function () { window.location.href = 'start.html'; };
