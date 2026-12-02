// matchmaking.js: quick match, create a room, join a room by code.
// Create and join go through the front page (start.html?mode=create / ?mode=join&code=X) first.
// All of them end in lobby.html?match=<id>.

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

// Create a room: first the front page (rules, who starts, time). It makes the room.
createBtn.onclick = function () { window.location.href = 'start.html?mode=create'; };

// Join a room: check the code here, then the front page shows the rules and the room's settings.
function joinRoom() {
  var code = codeInput.value.trim().toUpperCase();
  if (!code) { showError('Enter a room code first.'); return; }
  showError('');
  setBusy(true);
  api('GET', '/api/room?code=' + encodeURIComponent(code)).then(function (data) {
    if (data.room.mine) { toLobby(data.room); return; }   // your own room
    window.location.href = 'start.html?mode=join&code=' + encodeURIComponent(code);
  }).catch(function (e) {
    showError(e.message);
    setBusy(false);
  });
}
joinBtn.onclick = joinRoom;
codeInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') joinRoom(); });

localBtn.onclick = function () { window.location.href = 'start.html'; };
