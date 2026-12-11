// index.js: the front page. It does NOT redirect; it shows the landing page,
// makes the "Play online" buttons smart, and plays the little demo board.
// Logged-in players see "Continue as <name>".

(function () {
  'use strict';

  function tr(key, vars, fallback) {
    if (window.GomokuI18n) { var text = GomokuI18n.t(key, vars); if (text) return text; }
    var fb = fallback === undefined ? key : fallback;
    if (vars) fb = String(fb).replace(/\{(\w+)\}/g, function (w, n) { return vars[n] !== undefined ? String(vars[n]) : w; });
    return fb;
  }

  var reduceMotion = window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---------- THE DEMO BOARD ----------

  var board = document.getElementById('demo-board');
  var POINTS = 12; // 13 intersections on each axis
  var MOVES = [
    [6, 3, 'black'],
    [5, 4, 'white'],
    [6, 4, 'black'],
    [7, 5, 'white'],
    [6, 5, 'black'],
    [4, 5, 'white'],
    [6, 6, 'black'],
    [4, 3, 'white'],
    [3, 6, 'white'],
    [6, 7, 'black'],
    [7, 7, 'white'],
    [5, 8, 'white']
  ];

  var winTimer = null;

  function isWinningStone(move) {
    return move[2] === 'black' && move[0] === 6 && move[1] >= 3 && move[1] <= 7;
  }

  function playDemo() {
    if (!board) return;
    clearTimeout(winTimer);
    board.innerHTML = '';

    var winners = [];

    MOVES.forEach(function (move, index) {
      var stone = document.createElement('div');
      stone.className = 'demo-stone ' + move[2];
      stone.style.left = (move[1] / POINTS * 100) + '%';
      stone.style.top = (move[0] / POINTS * 100) + '%';
      if (!reduceMotion) stone.style.animationDelay = (index * 0.16) + 's';
      if (isWinningStone(move)) winners.push(stone);
      board.appendChild(stone);
    });

    function lightTheWin() {
      winners.forEach(function (stone, index) {
        stone.style.animationDelay = (index * 0.1) + 's';
        stone.classList.add('win');
      });
    }

    if (reduceMotion) lightTheWin();
    else winTimer = setTimeout(lightTheWin, MOVES.length * 160 + 450);
  }

  playDemo();
  if (!reduceMotion) setInterval(playDemo, 10500);

  // ---------- WHO IS LOGGED IN? ----------

  var ctaPlay = document.getElementById('cta-play');
  var ctaStrip = document.getElementById('cta-strip');
  var navLogin = document.getElementById('nav-login');
  var welcome = document.getElementById('welcome');

  fetch('/api/me', { credentials: 'same-origin' }).then(function (res) {
    if (!res.ok) throw new Error('not logged in');
    return res.json();
  }).then(function (data) {
    var name = data.user.username;
    ctaPlay.textContent = tr('index.continueAs', { name: name }, 'Continue as {name} \u2192');
    ctaPlay.href = 'matchmaking.html';
    ctaStrip.textContent = tr('index.playAs', { name: name }, 'Play as {name}');
    ctaStrip.href = 'matchmaking.html';
    navLogin.textContent = name;
    navLogin.href = 'matchmaking.html';
    welcome.hidden = false;
    welcome.textContent = tr('index.welcome', { name: name }, 'Welcome back, {name}. Your friends are waiting.');
  }).catch(function () {
    // Not logged in: the normal "Play online" -> login flow stays.
  });
})();
