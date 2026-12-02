
// local.js: the BRAIN of the local game (two players on one computer).
// Online matches use game.js, where the server decides everything.

// ---------- PLAYERS (chosen on the front page, start.html) ----------

// start.js saves { p1, p2, starter } here. Without it we go to the front page first.
var setup = null;
try { setup = JSON.parse(sessionStorage.getItem('gomokuLocalSetup') || 'null'); } catch (e) {}
if (!setup || !setup.p1 || !setup.p2) {
  window.location.replace('start.html');
}

// The player who starts plays Black (Black always moves first).
var names = setup
  ? (setup.starter === 'p2'
      ? { black: setup.p2, white: setup.p1 }
      : { black: setup.p1, white: setup.p2 })
  : { black: 'Black', white: 'White' };

// ---------- THINGS THE GAME REMEMBERS ----------

var SIZE = 19;
var board = [];
var turn = 'black';
var gameOver = false;
var moves = 0;
var lastStone = null;

// ---------- THE CLOCK (like a chess clock) ----------
// Every player has the same total time. Only the clock of the player whose turn it is runs.

var totalMs = ((setup && setup.minutes) || 10) * 60 * 1000;
var clock = { black: totalMs, white: totalMs };   // milliseconds left
var lastTick = 0;
var clockTimer = null;
var timedOut = false;

function formatTime(ms) {
  var s = Math.max(0, ms) / 1000;
  if (s < 10) return '0:0' + s.toFixed(1);          // last 10 seconds: 0:07.3
  var whole = Math.ceil(s);
  var m = Math.floor(whole / 60);
  var sec = whole % 60;
  return m + ':' + (sec < 10 ? '0' : '') + sec;
}

function renderClocks() {
  ['black', 'white'].forEach(function (color) {
    var box = document.getElementById('clock-box-' + color);
    var time = document.getElementById('clock-' + color);
    if (!box || !time) return;
    time.textContent = formatTime(clock[color]);
    box.classList.toggle('active', !gameOver && turn === color);
    box.classList.toggle('low', clock[color] > 0 && clock[color] < 30000);
    box.classList.toggle('flagged', clock[color] <= 0);
  });
}

function stopClock() {
  clearInterval(clockTimer);
  clockTimer = null;
}

function startClock() {
  stopClock();
  lastTick = Date.now();
  clockTimer = setInterval(tickClock, 100);
}

// Takes the time that has passed from the player whose turn it is.
// Returns true if that player ran out of time.
function chargeClock() {
  var now = Date.now();
  clock[turn] -= now - lastTick;
  lastTick = now;
  if (clock[turn] <= 0) {
    clock[turn] = 0;
    renderClocks();
    onTimeout(turn);
    return true;
  }
  return false;
}

function tickClock() {
  if (gameOver) { stopClock(); return; }
  if (!chargeClock()) renderClocks();
}

// The player whose time ran out loses, the other player wins.
function onTimeout(loser) {
  if (gameOver) return;
  gameOver = true;
  timedOut = true;
  stopClock();

  var winner = loser === 'black' ? 'white' : 'black';
  var winnerName = names[winner];

  if (message) message.textContent = winnerName + ' wins on time! ⏱';
  updateTurnDisplay(winner);
  renderClocks();

  setTimeout(function () {
    if (!gameOver) return; // restarted in the meantime
    showWinPopup({
      name: winnerName,
      sub: names[loser] + ' ran out of time, so ' + winnerName + ' won the game.',
      buttons: [{ text: 'Play again', main: true, onClick: startGame }]
    });
  }, 700);
}

// Page elements
var boardDiv = document.getElementById('board');
var message = document.getElementById('message');
var restartButton = document.getElementById('restart');
var hoverDot = null; // the moving circle on the board (follows the mouse)

// Turn indicator elements
var turnStone = document.getElementById('turn-stone');
var turnText = document.getElementById('turn-text');

// ---------- UPDATE TURN BAR ----------

function updateTurnDisplay(winner = null) {
  // Update the little stone icon if it exists.
  if (turnStone) {
    turnStone.className = 'turn-stone ' + turn;
  }

  // Update the turn text if it exists.
  if (turnText) {
    if (winner && timedOut) {
      turnText.textContent = names[winner] + ' wins on time! ⏱';
    } else if (winner) {
      turnText.textContent = names[winner] + ' wins! 🎉';
    } else if (gameOver) {
      turnText.textContent = "It's a draw!";
    } else {
      turnText.textContent = names[turn] + "'s turn";
    }
  }
}

// ---------- START A NEW GAME ----------

function startGame() {
  closeWinPopup();
  board = [];
  turn = 'black';
  gameOver = false;
  timedOut = false;
  moves = 0;
  lastStone = null;
  clock = { black: totalMs, white: totalMs };

  boardDiv.innerHTML = '';

  // Create the 19x19 board.
  for (var row = 0; row < SIZE; row++) {
    board.push([]);

    for (var col = 0; col < SIZE; col++) {
      board[row].push('');

      var cell = document.createElement('div');
      cell.className = 'cell';

      // Board edges.
      if (row === 0) cell.className += ' top';
      if (row === SIZE - 1) cell.className += ' bottom';
      if (col === 0) cell.className += ' left';
      if (col === SIZE - 1) cell.className += ' right';

      // Remember the cell position.
      cell.dataset.row = row;
      cell.dataset.col = col;

      // Click to place a stone.
      cell.onclick = onCellClick;

      boardDiv.appendChild(cell);
    }
  }

  if (message) {
    message.textContent = '';
  }

  // Create/attach the board-level hover dot (follows the mouse, see moveHoverDot).
  if (!hoverDot) {
    hoverDot = document.createElement('div');
    hoverDot.id = 'hover-dot';
  }
  boardDiv.appendChild(hoverDot);

  boardDiv.onmousemove = function (e) {
    moveHoverDot(e.target.closest ? e.target.closest('.cell') : null);
  };
  boardDiv.onmouseleave = function () {
    if (hoverDot) hoverDot.style.opacity = '0';
  };

  updateTurnDisplay();
  renderClocks();
  startClock();
}

// Move the hover dot to the cell the mouse is over (animated via CSS).
function moveHoverDot(cell) {
  if (!hoverDot || !cell) return;
  var row = Number(cell.dataset.row), col = Number(cell.dataset.col);
  if (board[row] && board[row][col] !== '') {
    hoverDot.style.opacity = '0';
    return;
  }
  var w = cell.offsetWidth * 0.7, h = cell.offsetHeight * 0.7;
  hoverDot.style.width = w + 'px';
  hoverDot.style.height = h + 'px';
  hoverDot.style.left = (cell.offsetLeft + cell.offsetWidth / 2 - w / 2) + 'px';
  hoverDot.style.top = (cell.offsetTop + cell.offsetHeight / 2 - h / 2) + 'px';
  hoverDot.style.opacity = '1';
}

// ---------- WHEN SOMEONE CLICKS A SQUARE ----------

function onCellClick(event) {
  if (gameOver) return;

  var cell = event.currentTarget;
  var row = Number(cell.dataset.row);
  var col = Number(cell.dataset.col);

  // Don't allow stones on occupied squares.
  if (board[row][col] !== '') return;

  // Take the time of this move from the player's clock (they may be out of time).
  if (chargeClock()) return;

  // Store the move.
  board[row][col] = turn;
  moves++;

  // Draw the stone.
  var stone = document.createElement('div');
  stone.className = 'stone ' + turn;
  cell.appendChild(stone);

  // Mark the most recent move.
  if (lastStone) {
    lastStone.classList.remove('last');
  }

  stone.classList.add('last');
  lastStone = stone;

  // Check for a win.
  var winningSpots = checkWin(row, col, turn);

  if (winningSpots) {
    gameOver = true;
    stopClock();
    renderClocks();

    var winner = turn;
    var winnerName = names[winner];

    // Update the main message.
    if (message) {
      message.textContent = winnerName + ' wins! 🎉';
    }

    // Pop up the congratulation after a moment, so the five stones are seen first.
    setTimeout(function () {
      if (!gameOver) return; // restarted in the meantime
      showWinPopup({
        name: winnerName,
        buttons: [{ text: 'Play again', main: true, onClick: startGame }]
      });
    }, 700);

    // Update the turn bar.
    updateTurnDisplay(winner);

    // Highlight the winning stones.
    for (var i = 0; i < winningSpots.length; i++) {
      var r = winningSpots[i][0];
      var c = winningSpots[i][1];

      var winningCell = boardDiv.children[r * SIZE + c];
      var winningStone = winningCell.querySelector('.stone');

      if (winningStone) {
        winningStone.classList.add('win');
      }
    }

    return;
  }

  // Check for a draw.
  if (moves === SIZE * SIZE) {
    gameOver = true;
    stopClock();
    renderClocks();

    if (message) {
      message.textContent = "It's a draw!";
    }

    updateTurnDisplay();
    return;
  }

  // Switch to the other player.
  turn = turn === 'black' ? 'white' : 'black';

  // Update the turn indicator and move the running clock to the other player.
  updateTurnDisplay();
  renderClocks();
}

// ---------- CHECK IF SOMEONE WON ----------

function checkWin(row, col, color) {
  var directions = [
    [0, 1],   // Horizontal
    [1, 0],   // Vertical
    [1, 1],   // Diagonal \
    [1, -1]   // Diagonal /
  ];

  for (var d = 0; d < directions.length; d++) {
    var dr = directions[d][0];
    var dc = directions[d][1];

    var line = [[row, col]];

    // Check forward.
    var r = row + dr;
    var c = col + dc;

    while (
      r >= 0 && r < SIZE &&
      c >= 0 && c < SIZE &&
      board[r][c] === color
    ) {
      line.push([r, c]);
      r += dr;
      c += dc;
    }

    // Check backward.
    r = row - dr;
    c = col - dc;

    while (
      r >= 0 && r < SIZE &&
      c >= 0 && c < SIZE &&
      board[r][c] === color
    ) {
      line.push([r, c]);
      r -= dr;
      c -= dc;
    }

    // Five or more consecutive stones wins.
    if (line.length >= 5) {
      return line;
    }
  }

  return null;
}

// ---------- RESTART BUTTON ----------

if (restartButton) {
  restartButton.onclick = startGame;
}

// ---------- BACK TO MENU (local game) ----------

var backButton = document.getElementById('back');
if (backButton) {
  backButton.onclick = function () {
    window.location.replace('matchmaking.html');
  };
}

// ---------- SHOW THE PLAYERS ----------

document.getElementById('name-black').textContent = names.black + ' (Black)';
document.getElementById('name-white').textContent = names.white + ' (White)';

var starterNote = document.getElementById('starter-note');
if (starterNote && setup) {
  starterNote.textContent = names.black + ' starts' + (setup.wasRandom ? ' (picked at random)' : '') + '.';
}

var setupButton = document.getElementById('setup-btn');
if (setupButton) {
  setupButton.onclick = function () { window.location.href = 'start.html'; };
}

// ---------- START THE GAME ----------

startGame();
