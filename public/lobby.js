// lobby.js (lobby.html?match=<id>)
// Asks the server 2 times a second who is in the match.
// As soon as the second player is in, game.html opens.

var roomCodeEl = document.getElementById('room-code');
var playersEl = document.getElementById('players');
var statusEl = document.getElementById('status');
var leaveBtn = document.getElementById('leave');
var startBtn = document.getElementById('start');
var settingsEl = document.getElementById('settings');

var matchId = new URLSearchParams(window.location.search).get('match');
var polling = false;
var timer = null;

function toMatchmaking() { window.location.replace('matchmaking.html'); }
function toGame() { window.location.href = 'game.html?match=' + encodeURIComponent(matchId); }

function seatLine(color, seat) {
  var el = document.createElement('div');
  el.className = 'lobby-seat ' + color;
  el.textContent = (color === 'black' ? 'Black: ' : 'White: ') + (seat ? seat.username : '(waiting…)');
  return el;
}

// "10 min per player · anna starts (picked at random)"
function settingsText(m) {
  var black = m.players.black ? m.players.black.username : 'The other player';
  if (m.myColor === 'black') black = 'You';
  return m.minutes + ' min per player \u00b7 ' + black + ' start' + (black === 'You' ? '' : 's') +
    ' (Black)' + (m.starter === 'random' ? ', picked at random' : '');
}

function render(m) {
  roomCodeEl.textContent = m.code;
  settingsEl.textContent = settingsText(m);
  playersEl.innerHTML = '';
  playersEl.appendChild(seatLine('black', m.players.black));
  playersEl.appendChild(seatLine('white', m.players.white));
  if (m.status === 'waiting') {
    statusEl.textContent = 'Waiting for the other player…';
    statusEl.className = 'status';
  } else {
    statusEl.textContent = 'Both players are here. Starting…';
    statusEl.className = 'status ok';
    startBtn.hidden = false;
  }
}

function poll() {
  if (polling) return;
  polling = true;
  api('GET', '/api/match/' + encodeURIComponent(matchId) + '/state').then(function (data) {
    if (data.match.room && data.match.status === 'waiting') {   // rooms wait on the front page
      clearInterval(timer);
      window.location.replace('start.html?mode=room&match=' + encodeURIComponent(matchId));
      return;
    }
    render(data.match);
    if (data.match.status !== 'waiting') { clearInterval(timer); toGame(); }
  }).catch(function (e) {
    if (e.status === 404 || e.status === 403) {
      clearInterval(timer);
      statusEl.textContent = 'This match does not exist any more.';
      statusEl.className = 'status error';
    } else {
      statusEl.textContent = e.message; // server hiccup: keep polling
      statusEl.className = 'status error';
    }
  }).then(function () { polling = false; });
}

leaveBtn.onclick = function () {
  clearInterval(timer);
  api('POST', '/api/match/' + encodeURIComponent(matchId) + '/leave').then(toMatchmaking, toMatchmaking);
};
startBtn.onclick = toGame;
document.getElementById('back-top').onclick = function () { leaveBtn.onclick(); };

if (!matchId) {
  toMatchmaking();
} else {
  window.sessionReady.then(function () {
    poll();
    timer = setInterval(poll, 500);
  }).catch(function () {});
}
