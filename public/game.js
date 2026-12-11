// game.js: the online game page (game.html?match=<id>).
//
// The server decides everything: whose turn it is, if a move is allowed, who won.
// This page asks the server for the board 4 times a second, draws it, and
// sends clicks as moves. No game rule is trusted here.
//
// game.html?match=<id>&watch=1 is the SPECTATOR view of a public match: same board, same
// live updates, but nobody can click, restart or leave (the player routes refuse it anyway).

(function () {
  'use strict';

  var SIZE = 19;

  var boardEl = document.getElementById('board');
  var messageEl = document.getElementById('message');
  var turnBar = document.getElementById('turn-bar');
  var turnStone = document.getElementById('turn-stone');
  var turnText = document.getElementById('turn-text');
  var playersEl = document.getElementById('players');
  var restartBtn = document.getElementById('restart');
  var restartStatusEl = document.getElementById('restart-status');
  var leaveBtn = document.getElementById('leave');
  var timerBar = document.getElementById('timer-bar');
  var timerEl = document.getElementById('timer');
  var roundBar = document.getElementById('round-bar');
  var coinOverlay = document.getElementById('coin-overlay');
  var coinEl = document.getElementById('coin');
  var coinHostEl = document.getElementById('coin-host');
  var coinGuestEl = document.getElementById('coin-guest');
  var coinText = document.getElementById('coin-text');
  var resultOverlay = document.getElementById('result-overlay');
  var resultCard = document.getElementById('result-card');
  var resultEmblem = document.getElementById('result-emblem');
  var resultTitle = document.getElementById('result-title');
  var resultSub = document.getElementById('result-sub');
  var resultStats = document.getElementById('result-stats');
  var resultElo = document.getElementById('result-elo');
  var resultAgainBtn = document.getElementById('result-again');
  var resultCloseBtn = document.getElementById('result-close');
  var resultLeaveBtn = document.getElementById('result-leave');
  var resultReportBtn = document.getElementById('result-report');
  var reportBtn = document.getElementById('report-btn');
  var reportDialog = document.getElementById('report-dialog');
  var reportForm = document.getElementById('report-form');
  var reportName = document.getElementById('report-name');
  var reportReason = document.getElementById('report-reason');
  var reportText = document.getElementById('report-text');
  var reportNote = document.getElementById('report-note');
  var reportSend = document.getElementById('report-send');
  var reportCancel = document.getElementById('report-cancel');
  var confettiEl = document.getElementById('confetti');

  var query = new URLSearchParams(window.location.search);
  var matchId = query.get('match');
  var spectating = query.get('watch') === '1';
  var stateUrl = (spectating ? '/api/watch/' : '/api/match/') + encodeURIComponent(matchId || '') + (spectating ? '' : '/state');
  var watchBar = document.getElementById('watch-bar');
  var state = null;       // the last match object from the server
  var stateSig = '';      // fingerprint from the server: idle polls get a tiny "unchanged" answer
  var cells = [];         // cells[r * SIZE + c] = the square element
  var drawn = [];         // drawn[r * SIZE + c] = colour of the stone we show there ('' = none)
  var hoverDot = null;    // the moving circle that follows the mouse
  var polling = false;
  var moving = false;     // a move is on its way to the server (stops double clicks)
  var pollTimer = null;
  var playersKey = '';    // the player cards are only rebuilt when they really change
  var leaveTimer = null;
  var connLost = false;   // the last poll failed (so we can clear the message when it works again)
  var receivedAt = 0;     // performance.now() when the last answer came in (the timer counts on from there)
  var startsAt = 0;       // performance.now() when moves are allowed (after the coin flip)
  var coinShownFor = 0;   // number of the game whose coin flip we already showed
  var COIN_ANIMATION_MS = 3200; // must match the animation time in game.css
  var coinTimers = [];
  var clockEls = {};      // { black: { seat, clock, fill }, white: ... } made by renderPlayers

  // board + result animations
  var firstBoardDraw = true;      // stones already on the board when the page opens do not "drop in"
  var lastMarkedStone = null;     // keeps the last-move marker from restarting its animation on every poll
  var winMarked = [];
  var winSignature = '';
  var resultKey = '';             // which finished game we already showed
  var dismissedResultKey = '';    // the player closed this result themselves
  var previousGameNo = 0;

  // ---------- MESSAGES ----------

  function tr(key, vars, fallback) {
    if (window.GomokuI18n) { var text = GomokuI18n.t(key, vars); if (text) return text; }
    var fb = fallback === undefined ? key : fallback;
    if (vars) fb = String(fb).replace(/\{(\w+)\}/g, function (w, n) { return vars[n] !== undefined ? String(vars[n]) : w; });
    return fb;
  }

  function showMessage(text, isError) {
    messageEl.textContent = text || '';
    messageEl.className = isError ? 'error' : '';
  }

  function colorName(color) { return color === 'black' ? tr('game.colorName.black', null, 'Black') : tr('game.colorName.white', null, 'White'); }

  // ---------- BOARD ----------

  function buildBoard() {
    boardEl.innerHTML = '';
    for (var row = 0; row < SIZE; row++) {
      for (var col = 0; col < SIZE; col++) {
        var cell = document.createElement('div');
        cell.className = 'cell';
        if (row === 0) cell.className += ' top';
        if (row === SIZE - 1) cell.className += ' bottom';
        if (col === 0) cell.className += ' left';
        if (col === SIZE - 1) cell.className += ' right';
        cell.dataset.row = row;
        cell.dataset.col = col;
        cell.onclick = onCellClick;
        boardEl.appendChild(cell);
        cells.push(cell);
        drawn.push('');
      }
    }
    hoverDot = document.createElement('div');
    hoverDot.id = 'hover-dot';
    boardEl.appendChild(hoverDot);

    boardEl.onmousemove = function (e) {
      moveHoverDot(e.target.closest ? e.target.closest('.cell') : null);
    };
    boardEl.onmouseleave = function () { hoverDot.style.opacity = '0'; };
  }

  // Make the squares show exactly what the server says (also after a restart).
  // New stones drop in; the last-move dot and winning glow are only touched when
  // they really change, so the animations do not restart on every 250 ms poll.
  function drawBoard(m) {
    var newStones = 0;
    var newColor = null;
    for (var r = 0; r < SIZE; r++) {
      for (var c = 0; c < SIZE; c++) {
        var i = r * SIZE + c;
        var color = m.board[r][c];
        if (drawn[i] !== color) {
          var oldStone = cells[i].querySelector('.stone');
          if (oldStone) cells[i].removeChild(oldStone);
          if (color) {
            var stone = document.createElement('div');
            stone.className = 'stone ' + color;
            if (!firstBoardDraw) stone.classList.add('drop');
            cells[i].appendChild(stone);
            newStones++;
            newColor = color;
          }
          drawn[i] = color;
        }
      }
    }
    if (!firstBoardDraw && newStones && window.GomokuSounds) {
      GomokuSounds.play(newColor === 'black' ? 'stoneBlack' : 'stoneWhite');
    }

    // the "last stone" marker
    var last = null;
    if (m.lastMove) last = cells[m.lastMove.row * SIZE + m.lastMove.col].querySelector('.stone');
    if (last !== lastMarkedStone) {
      if (lastMarkedStone) lastMarkedStone.classList.remove('last');
      if (last) last.classList.add('last');
      lastMarkedStone = last;
    }

    // the five (or more) winning stones, lit up one after the other
    var winNow = [];
    if (m.winningLine) {
      m.winningLine.forEach(function (p) {
        var s = cells[p[0] * SIZE + p[1]].querySelector('.stone');
        if (s) winNow.push(s);
      });
    }
    var signature = winNow.map(function (s) { return s.parentNode.dataset.row + ':' + s.parentNode.dataset.col; }).join(',');
    if (signature !== winSignature) {
      winMarked.forEach(function (s) { s.classList.remove('win'); });
      winMarked = winNow;
      winNow.forEach(function (s, index) {
        s.style.animationDelay = (index * 0.09) + 's';
        s.classList.add('win');
      });
      winSignature = signature;
    }

    firstBoardDraw = false;
  }

  function canMove() {
    return !spectating && Boolean(state) && !moving && state.status === 'playing' && state.myColor === state.turn &&
      performance.now() >= startsAt;
  }

  // Move the hover dot to the square under the mouse (animated by CSS).
  function moveHoverDot(cell) {
    if (!hoverDot || !cell) return;
    var row = Number(cell.dataset.row), col = Number(cell.dataset.col);
    if (!canMove() || drawn[row * SIZE + col]) {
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

  // ---------- TEXTS ----------

  function renderPlayers(m) {
    var coinInAir = Boolean(m.coin && performance.now() < startsAt);
    var key = JSON.stringify([
      m.players, m.myColor, m.ranked, m.settings.starterColor, coinInAir, spectating,
    ]);
    if (key === playersKey) { renderClocks(); return; }
    playersKey = key;

    playersEl.innerHTML = '';
    clockEls = {};
    ['black', 'white'].forEach(function (color) {
      var seat = document.createElement('div');
      seat.className = 'seat ' + color;

      var stone = document.createElement('span');
      stone.className = 'seat-stone ' + color;
      stone.setAttribute('aria-hidden', 'true');

      var who = document.createElement('div');
      who.className = 'seat-who';
      var name = document.createElement('span');
      name.className = 'seat-name';
      var meta = document.createElement('small');
      meta.className = 'seat-meta';
      var player = m.players[color];
      if (coinInAir) {
        name.textContent = '?';                       // the coin has not landed yet: no spoilers
        meta.textContent = colorName(color);
      } else {
        name.textContent = (player ? player.username : tr('game.nobodyYet', null, '(nobody yet)')) + (!spectating && m.myColor === color ? ' ' + tr('chat.you', null, '(you)') : '');
        if (!spectating && m.myColor === color) name.className += ' seat-me';
        var bits = [colorName(color)];
        if ((m.ranked || (player && player.bot)) && player && player.elo !== undefined) bits.push(tr('game.eloTag', { n: player.elo }, '{n} Elo'));
        if (m.settings.starterColor === color) bits.push(tr('game.starts', null, 'starts'));
        meta.textContent = bits.join(' \u00b7 ');
      }
      who.appendChild(name);
      who.appendChild(meta);

      var top = document.createElement('div');
      top.className = 'seat-top';
      top.appendChild(stone);
      if (window.GomokuAvatar) {
        top.appendChild(coinInAir
          ? GomokuAvatar.render('?', null, 'seat-avatar')
          : GomokuAvatar.render(player ? player.username : '?', player ? player.avatar : null, 'seat-avatar'));
      }
      top.appendChild(who);

      var clock = document.createElement('div');
      clock.className = 'seat-clock';
      clock.setAttribute('role', 'timer');
      clock.setAttribute('aria-label', tr('game.seatTimeLeft', { color: colorName(color) }, '{color} time left'));

      var bar = document.createElement('div');
      bar.className = 'seat-bar';
      var fill = document.createElement('i');
      bar.appendChild(fill);

      seat.appendChild(top);
      seat.appendChild(clock);
      playersEl.appendChild(seat);
      clockEls[color] = { seat: seat, clock: clock, fill: fill };
    });
    renderClocks();
  }

  // ---------- MOVE TIME (5 minutes per move; the server keeps the time, we only count down) ----------

  function clockLeft(color) {
    var c = state.clock;
    var left = c[color] - (c.running === color ? performance.now() - receivedAt : 0);
    return Math.max(0, left);
  }

  function formatClock(ms) {
    if (ms < 10000) return (Math.floor(ms / 100) / 10).toFixed(1);   // 9.4 in the last seconds
    var s = Math.ceil(ms / 1000);
    return Math.floor(s / 60) + ':' + pad(s % 60);
  }

  function renderClocks() {
    if (!state || !state.clock) return;
    ['black', 'white'].forEach(function (color) {
      var els = clockEls[color];
      if (!els) return;
      var left = clockLeft(color);
      var active = state.status === 'playing' && state.clock.running === color;
      var level = left <= 0 ? ' out' : (left <= 10000 ? ' critical' : (left <= 30000 ? ' low' : ''));
      // only the player to move has a countdown, and it only shows in the last 30 seconds
      var show = active && left <= 30000;
      var text = show ? formatClock(left) : '';
      if (els.clock.textContent !== text) els.clock.textContent = text;
      els.clock.hidden = !show;
      var cls = 'seat ' + color + (active ? ' active' : '') + (show ? level : '');
      if (els.seat.className !== cls) els.seat.className = cls;
    });
  }

  function renderTurn(m) {
    var mine = !spectating && m.status === 'playing' && m.myColor === m.turn;
    turnBar.className = mine ? 'mine' : '';
    turnStone.className = m.winner ? m.winner : (m.turn || 'black');

    if (m.status === 'waiting') {
      turnText.textContent = tr('game.waiting', null, 'Waiting for the other player…');
    } else if (m.status === 'finished') {
      if (m.winner) {
        turnText.textContent = tr('game.finishedWin', {
          color: colorName(m.winner),
          onTime: m.endReason === 'time' ? tr('game.onTime', null, ' on time') : '',
          you: (!spectating && m.winner === m.myColor ? tr('game.youSuffix', null, ' (you)') : ''),
        }, '{color} wins{onTime}! 🎉{you}');
      } else {
        turnText.textContent = tr('game.draw', null, "It's a draw!");
      }
    } else if (performance.now() < startsAt) {
      turnText.textContent = tr('game.flippingCoin', null, 'Flipping the coin…');
    } else {
      turnText.textContent = mine
        ? tr('game.colorTurnYours', { color: colorName(m.turn) }, "{color}'s turn - your turn!")
        : tr('game.colorTurn', { color: colorName(m.turn) }, "{color}'s turn");
    }
  }

  // ---------- TIMER (counts up) ----------

  function pad(n) { return n < 10 ? '0' + n : String(n); }

  function formatTime(ms) {
    var s = Math.floor(ms / 1000);
    var h = Math.floor(s / 3600), min = Math.floor((s % 3600) / 60), sec = s % 60;
    return (h ? h + ':' + pad(min) : pad(min)) + ':' + pad(sec);
  }

  // The server tells us the elapsed time when the answer was made; between answers we count on ourselves.
  function currentElapsed() {
    var t = state.timer;
    return t.elapsedMs + (t.running ? performance.now() - receivedAt : 0);
  }

  function renderTimer() {
    if (!state) return;
    timerBar.hidden = !state.timer.enabled;
    if (state.timer.enabled) timerEl.textContent = formatTime(currentElapsed());
  }

  // ---------- COIN FLIP ----------

  function clearCoinTimers() { coinTimers.forEach(clearTimeout); coinTimers = []; }

  // Shown once per game when the host chose "Random". The server already decided; this is the show.
  function handleCoin(m) {
    if (!m.coin || m.coin.n === coinShownFor) return;
    coinShownFor = m.coin.n;
    var left = m.timer.startsInMs;             // time until moves are allowed
    if (left <= 0) return;                     // the flip is already over (page opened late)

    clearCoinTimers();
    var elapsed = Math.max(0, m.coin.flipMs - left);
    coinHostEl.textContent = m.host;
    coinGuestEl.textContent = m.guest;
    coinEl.className = m.coin.winner === m.host ? 'land-front' : 'land-back';
    coinEl.style.animationDelay = '-' + elapsed + 'ms';          // join the animation where it is now
    coinOverlay.querySelector('.coin-scene').style.animationDelay = '-' + elapsed + 'ms';
    coinText.textContent = tr('game.coin.flipping', null, 'Flipping the coin…');
    coinText.className = '';
    coinOverlay.hidden = false;

    var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var reveal = reduced ? 0 : Math.max(0, COIN_ANIMATION_MS - elapsed);
    coinTimers.push(setTimeout(function () {
      coinText.textContent = tr('game.coin.winnerStarts', { name: m.coin.winner }, '{name} starts! 🎉');
      coinText.className = 'done';
    }, reveal));
    coinTimers.push(setTimeout(function () { coinOverlay.hidden = true; }, left));
  }

  function renderResult(m) {
    if (m.status !== 'finished') return;
    if (spectating) {
      var who = m.winner ? colorName(m.winner) + (m.players[m.winner] ? ' (' + m.players[m.winner].username + ')' : '') : '';
      if (m.endReason === 'draw') showMessage(tr('game.result.spectatorDraw', null, 'The board is full. Nobody wins.'));
      else if (m.endReason === 'left') showMessage(who
        ? tr('game.result.spectatorLeft', { who: who }, 'A player left the match. {who} wins.')
        : tr('game.result.spectatorLeftNoWho', null, 'A player left the match.'));
      else if (m.endReason === 'time') showMessage(who
        ? tr('game.result.spectatorTime', { color: colorName(m.winner === 'black' ? 'white' : 'black'), who: who }, '{color} ran out of time. {who} wins.')
        : tr('game.result.spectatorTimeNoWho', { color: colorName(m.winner === 'black' ? 'white' : 'black') }, '{color} ran out of time.'));
      else showMessage(who
        ? tr('game.result.spectatorFive', { who: who }, '{who} got five in a row.')
        : tr('game.result.spectatorFiveNoWho', null, 'Someone got five in a row.'));
      if (m.timer.enabled && m.endReason !== 'left') messageEl.textContent += ' ' + tr('game.result.gameTimeSuffix', { time: formatTime(m.timer.elapsedMs) }, 'Game time: {time}.');
      return;
    }
    if (m.opponentLeft) {
      showMessage(m.endReason === 'left'
        ? tr('game.result.opponentLeftYouWin', null, 'Your opponent left the match. You win!')
        : tr('game.result.opponentLeftStatus', null, 'Your opponent has left the match.'));
    } else if (m.endReason === 'draw') {
      showMessage(tr('game.result.boardFull', null, 'The board is full. Nobody wins.'));
    } else if (m.endReason === 'time') {
      showMessage(m.winner === m.myColor
        ? tr('game.result.opponentTime', null, 'Your opponent ran out of time. You win!')
        : tr('game.result.youTime', null, 'Your time ran out.'));
    } else if (m.winner) {
      showMessage(m.winner === m.myColor
        ? tr('game.result.fiveYou', null, 'Five in a row. You win!')
        : tr('game.result.fiveOther', null, 'The other player got five in a row.'));
    }
    if (m.timer.enabled && m.endReason !== 'left') {
      messageEl.textContent += ' ' + tr('game.result.gameTimeSuffix', { time: formatTime(m.timer.elapsedMs) }, 'Game time: {time}.');
    }
  }

  // ---------- WIN / LOSE / DRAW OVERLAY ----------

  function clearConfetti() { confettiEl.innerHTML = ''; }

  function makeConfetti() {
    clearConfetti();
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) return;
    var colors = ['#f0b95b', '#ffd97a', '#7fe07f', '#e0736a', '#7bb8f0', '#ffffff', '#d9a21b'];
    for (var i = 0; i < 70; i++) {
      var piece = document.createElement('span');
      piece.className = 'confetti-piece';
      piece.style.left = (Math.random() * 100) + '%';
      piece.style.background = colors[i % colors.length];
      piece.style.width = (5 + Math.random() * 7) + 'px';
      piece.style.height = (8 + Math.random() * 9) + 'px';
      piece.style.animationDuration = (1.9 + Math.random() * 1.8) + 's';
      piece.style.animationDelay = (Math.random() * 0.7) + 's';
      piece.style.setProperty('--drift', ((Math.random() * 2 - 1) * 130) + 'px');
      confettiEl.appendChild(piece);
    }
  }

  function resultKeyFor(m) {
    return m.gameNo + ':' + m.status + ':' + m.endReason + ':' + (m.winner || '-');
  }

  function showResult(m) {
    var key = resultKeyFor(m);
    if (key === resultKey || key === dismissedResultKey) return;
    resultKey = key;

    var iWon = Boolean(m.winner && m.winner === m.myColor);
    var draw = !m.winner && m.endReason === 'draw';
    var left = m.endReason === 'left' || m.opponentLeft;
    var timeout = m.endReason === 'time';
    var outcome = iWon ? 'win' : (draw ? 'draw' : 'lose');
    if (window.GomokuSounds) GomokuSounds.play(iWon ? 'win' : (draw ? 'draw' : 'lose'));

    resultOverlay.hidden = false;
    resultOverlay.className = 'result-overlay ' + outcome;

    if (iWon) {
      resultEmblem.textContent = '\u{1F3C6}';
      resultTitle.textContent = tr('game.result.youWin', null, 'You win!');
      resultSub.textContent = left
        ? tr('game.result.winOpponentLeft', null, 'Your opponent left, so the win is yours.')
        : (timeout ? tr('game.result.winTime', null, 'Your opponent ran out of time.') : tr('game.result.winFive', null, 'Five in a row. Beautifully played.'));
    } else if (draw) {
      resultEmblem.textContent = '\u{1F91D}';
      resultTitle.textContent = tr('game.result.drawTitle', null, "It's a draw");
      resultSub.textContent = tr('game.result.drawSub', null, 'The board is full. Nobody wins this one.');
    } else if (left) {
      resultEmblem.textContent = '\u{1F6AA}';
      resultTitle.textContent = tr('game.result.leftTitle', null, 'Opponent left');
      resultSub.textContent = tr('game.result.leftSub', null, 'The match ended because the other player left.');
    } else if (timeout) {
      resultEmblem.textContent = '\u23F0';
      resultTitle.textContent = tr('game.result.timeTitle', null, 'Out of time');
      resultSub.textContent = tr('game.result.timeSub', null, 'Your clock ran out, so the other player wins.');
    } else {
      resultEmblem.textContent = '\u{1F4AB}';
      resultTitle.textContent = tr('game.result.closeTitle', null, 'So close!');
      resultSub.textContent = m.ranked
        ? tr('game.result.closeSubRanked', null, 'The other player got five in a row.')
        : tr('game.result.closeSubRematch', null, 'The other player got five in a row. Ask for a rematch.');
    }

    var stat = m.moves === 1
      ? tr('game.result.moves1', { n: m.moves }, '{n} move')
      : tr('game.result.movesN', { n: m.moves }, '{n} moves');
    if (m.timer.enabled && !left) stat += ' \u00b7 ' + tr('game.result.gameTime', { time: formatTime(m.timer.elapsedMs) }, '{time} game time');
    resultStats.textContent = stat;

    var series = m.series || { rounds: 1, over: false, wins: {} };
    var seriesOver = Boolean(series.over);
    var canRestart = !left && !seriesOver && !m.ranked;   // ranked games are one game: no rematch
    resultAgainBtn.hidden = !canRestart;
    resultAgainBtn.textContent = series.rounds > 1 ? tr('game.result.nextRound', null, 'Next round') : tr('game.result.again', null, 'Play again');
    resultLeaveBtn.textContent = canRestart ? tr('game.result.mainMenu', null, 'Main menu') : tr('game.result.backMatchmaking', null, 'Back to matchmaking');

    if (series.rounds > 1 && !left) {
      if (seriesOver) {
        var wins = series.wins || {};
        var blackName = m.players.black ? m.players.black.username : tr('game.colorName.black', null, 'Black');
        var whiteName = m.players.white ? m.players.white.username : tr('game.colorName.white', null, 'White');
        resultSub.textContent += ' ' + tr('game.result.matchOverScore', {
          a: blackName, aScore: (wins[blackName] || 0), bScore: (wins[whiteName] || 0), b: whiteName,
        }, 'Match over: {a} {aScore} \u2013 {bScore} {b}.');
      } else {
        resultSub.textContent += ' ' + tr('game.result.roundOfN', { played: series.played, rounds: series.rounds },
          'Round {played} of {rounds} \u2014 the next one starts automatically.');
      }
    }

    showEloChange(m);

    if (iWon) makeConfetti();
    else clearConfetti();

    resultCard.classList.remove('pop');
    void resultCard.offsetWidth;   // restart the card animation even for a rematch
    resultCard.classList.add('pop');
  }

  // Ranked games: "1000 → 1016 (+16)" with a rolling number and a moving meter.
  function showEloChange(m) {
    var mine = m.ranked && m.myColor && m.players[m.myColor] && m.elo ? m.elo[m.players[m.myColor].username] : null;
    if (!mine || mine.after === null) { resultElo.hidden = true; return; }
    if (resultElo.dataset.key === m.gameNo + ':' + mine.after) return;

    var gain = mine.delta > 0;
    var loss = mine.delta < 0;
    resultElo.textContent = '';
    resultElo.className = 'result-elo ' + (gain ? 'gain' : (loss ? 'loss' : 'even'));
    resultElo.dataset.key = m.gameNo + ':' + mine.after;
    resultElo.hidden = false;

    var line = document.createElement('div');
    line.className = 'elo-line';
    var from = document.createElement('span');
    from.className = 'elo-num from';
    from.textContent = String(mine.before);
    var arrow = document.createElement('span');
    arrow.className = 'elo-arrow';
    arrow.textContent = '\u2192';
    var to = document.createElement('span');
    to.className = 'elo-num to';
    to.textContent = String(mine.before);
    var sign = gain ? '+' : (loss ? '\u2212' : '\u00b1');
    var delta = document.createElement('span');
    delta.className = 'elo-delta';
    delta.textContent = sign + Math.abs(mine.delta);
    line.appendChild(from);
    line.appendChild(arrow);
    line.appendChild(to);
    line.appendChild(delta);

    var meter = document.createElement('div');
    meter.className = 'elo-meter';
    var fill = document.createElement('i');
    meter.appendChild(fill);

    resultElo.appendChild(line);
    resultElo.appendChild(meter);

    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) {
      to.textContent = String(mine.after);
      fill.style.width = '100%';
      return;
    }

    var started = performance.now();
    function step(now) {
      var p = Math.min(1, (now - started) / 900);
      var eased = 1 - Math.pow(1 - p, 3);
      to.textContent = String(Math.round(mine.before + (mine.after - mine.before) * eased));
      if (p < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
    requestAnimationFrame(function () {
      fill.style.width = Math.min(100, 35 + Math.abs(mine.delta) * 2) + '%';
    });
  }

  function hideResult(dismiss) {
    if (dismiss && resultKey) dismissedResultKey = resultKey;
    resultOverlay.hidden = true;
    clearConfetti();
  }

  function resetResultForNewGame() {
    resultKey = '';
    dismissedResultKey = '';
    resultElo.dataset.key = '';
    resultOverlay.hidden = true;
    clearConfetti();
  }

  // "N watching" for the players, "You are watching" for a spectator.
  function renderWatch(m) {
    if (spectating) {
      watchBar.hidden = false;
      watchBar.className = 'spectator';
      watchBar.textContent = m.watching > 1
        ? (m.watching > 2
          ? tr('game.result.watchingOthersN', { n: m.watching - 1 }, '👁 You are watching with {n} others')
          : tr('game.result.watchingOthers1', null, '👁 You are watching with 1 other'))
        : tr('game.result.watching', null, '👁 You are watching');
    } else {
      watchBar.className = '';
      watchBar.hidden = !m.watching;
      watchBar.textContent = m.watching ? tr('game.result.watchingN', { n: m.watching }, '👁 {n} watching') : '';
    }
  }

  // The next round countdown is calculated from the absolute deadline, so it keeps
  // ticking even while the state polls answer "unchanged".
  function roundLeft(m) {
    if (m.nextRoundAt) return Math.max(0, m.nextRoundAt - Date.now());
    return m.nextRoundInMs || 0;
  }

  function seriesLine(m) {
    var s = m.series;
    if (m.ranked && (m.status === 'playing' || m.status === 'finished')) return tr('game.result.rankedMatch', null, '\uD83C\uDFC6 Ranked match');
    if (!s || s.rounds <= 1 || (m.status !== 'playing' && m.status !== 'finished')) return '';
    var wins = s.wins || {};
    var parts = [];
    if (m.players.black) parts.push(m.players.black.username + ' ' + (wins[m.players.black.username] || 0));
    if (m.players.white) parts.push(m.players.white.username + ' ' + (wins[m.players.white.username] || 0));
    var text = tr('game.result.round', { played: Math.min(s.played, s.rounds), rounds: s.rounds }, 'Round {played} of {rounds}');
    if (parts.length) text += ' \u00b7 ' + parts.join(' \u2013 ');
    if (s.over) text += ' \u00b7 ' + tr('game.result.matchOverFlag', null, 'match over');
    else if (roundLeft(m) > 0) text += ' \u00b7 ' + tr('game.result.nextIn', { n: Math.ceil(roundLeft(m) / 1000) }, 'next in {n}s');
    return text;
  }

  function renderSeries(m) {
    var text = seriesLine(m);
    roundBar.hidden = !text;
    roundBar.textContent = text;
  }

  function renderRestart(m) {
    var series = m.series || { rounds: 1, over: false };
    if (m.ranked) {   // one game, no restart: you start a new search from matchmaking
      restartBtn.hidden = true;
      restartStatusEl.textContent = m.status === 'finished'
        ? tr('game.result.restartRankedFinished', null, 'Ranked game finished. Press Leave to go back to matchmaking.')
        : tr('game.result.restartRankedLosing', null, 'Ranked match: leaving or disconnecting counts as a loss.');
      return;
    }
    if (series.over) {
      restartBtn.hidden = false;
      restartBtn.textContent = tr('game.result.matchOver', null, 'Match over');
      restartBtn.disabled = true;
      restartStatusEl.textContent = spectating
        ? tr('game.result.roundsPlayedSpectator', { n: series.rounds }, 'All {n} rounds have been played.')
        : tr('game.result.roundsPlayedLeave', { n: series.rounds }, 'All {n} rounds have been played. Leave to start a new match.');
      return;
    }
    if (spectating) {
      restartBtn.hidden = true;
      restartStatusEl.textContent = m.status === 'finished' ? tr('game.result.spectatorFollow', null, 'The players can start the next game. This page will follow it.') : '';
      return;
    }
    restartBtn.textContent = m.otherRestartAccepted
      ? (series.rounds > 1 ? tr('game.result.acceptNext', null, 'Accept next round') : tr('game.result.acceptRestart', null, 'Accept restart'))
      : (series.rounds > 1 ? tr('game.result.nextRound', null, 'Next round') : tr('game.restart', null, 'Restart'));
    restartBtn.disabled = m.status === 'waiting' || m.opponentLeft || m.myRestartAccepted;
    if (m.opponentLeft) {
      restartStatusEl.textContent = tr('game.result.opponentLeft', null, 'Your opponent has left. Press Leave to go back to matchmaking.');
    } else if (m.otherRestartAccepted) {
      restartStatusEl.textContent = series.rounds > 1
        ? tr('game.result.restartPressRound', null, 'The other player wants to start the next round. Press Accept next round to start now.')
        : tr('game.result.restartPressAgain', null, 'The other player wants to start again. Press Accept restart to start now.');
    } else if (m.myRestartAccepted) {
      restartStatusEl.textContent = series.rounds > 1
        ? tr('game.result.restartWaitRound', null, 'Waiting for the other player to accept the next round.')
        : tr('game.result.restartWaitAgain', null, 'Waiting for the other player to accept.');
    } else if (m.status === 'finished' && roundLeft(m) > 0) {
      restartStatusEl.textContent = tr('game.result.restartRoundAuto', { n: Math.ceil(roundLeft(m) / 1000) }, 'Next round starts automatically in {n}s.');
    } else if (m.status === 'finished') {
      restartStatusEl.textContent = series.rounds > 1
        ? tr('game.result.restartBothRound', { label: tr('game.result.nextRound', null, 'Next round') }, 'Both players must press {label} to play again.')
        : tr('game.result.restartBothAgain', null, 'Both players must press Restart to play again.');
    } else {
      restartStatusEl.textContent = '';
    }
  }

  // ---------- REPORTING THE OPPONENT ----------

  // The other player of this game (null for spectators, the computer, or nobody yet).
  function opponentName(m) {
    if (spectating || !m || m.bot || !m.myColor) return null;
    var opp = m.players[m.myColor === 'black' ? 'white' : 'black'];
    return opp ? opp.username : null;
  }

  function renderReport(m) {
    var name = opponentName(m);
    var show = Boolean(name) && (m.status === 'playing' || m.status === 'finished');
    reportBtn.hidden = !show;
    resultReportBtn.hidden = !show;
  }

  function openReport() {
    var name = opponentName(state);
    if (!name) return;
    reportName.textContent = name;
    reportNote.textContent = '';
    reportNote.className = 'note';
    reportText.value = '';
    reportReason.value = 'engine';
    reportSend.disabled = false;
    if (typeof reportDialog.showModal === 'function') reportDialog.showModal();
    else reportDialog.setAttribute('open', '');
  }

  function closeReport() {
    if (typeof reportDialog.close === 'function') reportDialog.close();
    else reportDialog.removeAttribute('open');
  }

  reportBtn.onclick = openReport;
  resultReportBtn.onclick = openReport;
  reportCancel.onclick = closeReport;
  reportForm.onsubmit = function (event) {
    event.preventDefault();
    reportSend.disabled = true;
    reportNote.className = 'note';
    reportNote.textContent = tr('game.reportSending', null, 'Sending…');
    api('POST', '/api/match/' + encodeURIComponent(matchId) + '/report', {
      reason: reportReason.value, text: reportText.value,
    }).then(function (data) {
      reportNote.textContent = tr('game.reportThanks', null, data.message || 'Thank you. The admins will look at it.');
      setTimeout(closeReport, 1600);
    }).catch(function (e) {
      reportNote.className = 'note error';
      reportNote.textContent = e.message;
      reportSend.disabled = false;
    });
  };

  // ---------- LEAVING THE TAB DURING YOUR TURN (anti-cheat) ----------
  // When a player switches to another tab or window during their own turn, the server
  // is told (and again when they come back). The server only counts it on the player's
  // own turn and measures the time itself. Admins see it next to the game replay.

  var awaySent = false;

  function myTurnNow() {
    return !spectating && Boolean(state) && state.status === 'playing' && !state.bot &&
      Boolean(state.myColor) && state.myColor === state.turn && performance.now() >= startsAt;
  }

  function sendAway(away) {
    if (!matchId) return;
    try {
      fetch('/api/match/' + encodeURIComponent(matchId) + '/away', {
        method: 'POST',
        credentials: 'same-origin',
        keepalive: true,   // still delivered when the tab is being hidden or closed
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ away: away }),
      }).catch(function () { /* not important enough to show an error */ });
    } catch (e) { /* very old browser */ }
  }

  function wentAway() {
    if (awaySent || !myTurnNow()) return;
    awaySent = true;
    sendAway(true);
  }

  function cameBack() {
    if (!awaySent) return;
    awaySent = false;
    sendAway(false);
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) wentAway(); else cameBack();
  });
  window.addEventListener('blur', wentAway);
  window.addEventListener('focus', cameBack);

  // ---------- TALKING TO THE SERVER ----------

  function applyState(m) {
    var wasFinished = state && state.status === 'finished';
    if (spectating && m.myColor) {   // you are one of the players: this is not the spectator page
      clearInterval(pollTimer);
      window.location.replace('game.html?match=' + encodeURIComponent(matchId));
      return;
    }
    state = m;
    receivedAt = performance.now();
    startsAt = receivedAt + m.timer.startsInMs;

    // A new game (after Restart) starts with a clean result overlay.
    if (m.status === 'playing' && m.gameNo !== previousGameNo) {
      previousGameNo = m.gameNo;
      resetResultForNewGame();
    }

    handleCoin(m);
    renderTimer();
    renderSeries(m);
    drawBoard(m);
    renderPlayers(m);
    renderTurn(m);
    renderWatch(m);
    renderRestart(m);
    renderReport(m);
    if (m.status === 'finished') {
      renderResult(m);
      if (!spectating) showResult(m);   // the win / lose card is for the two players; spectators get the text line
    } else if (wasFinished || messageEl.className !== 'error') {
      showMessage('');
    }
  }

  function stopWithError(text) {
    clearInterval(pollTimer);
    showMessage(text, true);
    turnText.textContent = tr('game.matchNotAvailable', null, 'Match not available');
    leaveBtn.textContent = tr('game.backToMatchmaking', null, 'Back to matchmaking');
    leaveBtn.className = 'primary';
    leaveBtn.dataset.gone = '1';
    restartBtn.disabled = true;
  }

  function poll() {
    if (polling) return;
    polling = true;
    var url = stateUrl + (stateSig ? (stateUrl.indexOf('?') === -1 ? '?' : '&') + 'since=' + encodeURIComponent(stateSig) : '');
    api('GET', url).then(function (data) {
      if (connLost) { connLost = false; showMessage(''); }
      if (data.sig) stateSig = data.sig;
      if (data.match) applyState(data.match);   // "unchanged" answers carry no board
    }).catch(function (e) {
      if (e.status === 404 || e.status === 403) {
        stopWithError(spectating
          ? tr('game.errMatchOver', null, 'This match is over, or it is not public any more.')
          : tr('game.errMatchGone', null, 'This match does not exist any more, or you are not in it.'));
      } else if (spectating && e.status === 400) {
        stopWithError(e.message);
      }
      else { connLost = true; showMessage(e.message + ' ' + tr('game.errTryingAgain', null, 'Trying again…'), true); } // keep polling
    }).then(function () { polling = false; });
  }

  function onCellClick(event) {
    if (spectating || !state) return;
    if (state.status !== 'playing') return;
    if (performance.now() < startsAt) { showMessage(tr('game.errCoin', null, 'The coin is still in the air…'), true); return; }
    if (state.myColor !== state.turn) { showMessage(tr('game.errNotYourTurn', null, "It's the other player's turn."), true); return; }
    if (moving) return;
    var cell = event.currentTarget;
    var row = Number(cell.dataset.row), col = Number(cell.dataset.col);
    if (drawn[row * SIZE + col]) return;

    moving = true;
    api('POST', '/api/match/' + encodeURIComponent(matchId) + '/move', { row: row, col: col })
      .then(function (data) { showMessage(''); applyState(data.match); })
      .catch(function (e) { showMessage(e.message, true); })
      .then(function () { moving = false; });
  }

  restartBtn.onclick = function () {
    restartBtn.disabled = true;
    api('POST', '/api/match/' + encodeURIComponent(matchId) + '/restart')
      .then(function (data) { showMessage(''); applyState(data.match); })
      .catch(function (e) { showMessage(e.message, true); restartBtn.disabled = false; });
  };

  // Buttons inside the win / lose overlay.
  resultAgainBtn.onclick = function () {
    hideResult(true);
    restartBtn.click();
  };
  resultCloseBtn.onclick = function () { hideResult(true); };
  resultLeaveBtn.onclick = function () {
    hideResult(true);
    leaveBtn.click();
  };
  resultOverlay.addEventListener('click', function (event) {
    if (event.target === resultOverlay) hideResult(true);
  });
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && !resultOverlay.hidden) hideResult(true);
  });

  function goToMatchmaking() { window.location.replace('matchmaking.html'); }

  // Leaving a running game means the other player wins, so ask once more.
  leaveBtn.onclick = function () {
    if (spectating || leaveBtn.dataset.gone) { goToMatchmaking(); return; } // watching: nothing to give up
    if (state && state.status === 'playing' && !leaveBtn.dataset.sure) {
      leaveBtn.dataset.sure = '1';
      leaveBtn.textContent = state.ranked ? tr('game.errReallyLeaveRanked', null, 'Really leave? You lose Elo.') : tr('game.errReallyLeave', null, 'Really leave? You lose.');
      leaveTimer = setTimeout(function () {
        delete leaveBtn.dataset.sure;
        leaveBtn.textContent = tr('game.leave', null, 'Leave');
      }, 4000);
      return;
    }
    clearTimeout(leaveTimer);
    clearInterval(pollTimer);
    api('POST', '/api/match/' + encodeURIComponent(matchId) + '/leave').then(goToMatchmaking, goToMatchmaking);
  };

  // ---------- START ----------

  buildBoard();
  if (spectating) {
    document.body.classList.add('spectating');
    leaveBtn.textContent = tr('game.stopWatching', null, 'Stop watching');
    restartBtn.hidden = true;
  }
  setInterval(renderTimer, 200);
  setInterval(renderClocks, 100);
  // Countdowns and the coin landing happen on their own, even when the server
  // has nothing new to say.
  setInterval(function () {
    if (!state) return;
    renderPlayers(state);
    renderTurn(state);
    renderSeries(state);
    renderRestart(state);
  }, 500);

  function startPolling() {
    clearInterval(pollTimer);
    pollTimer = setInterval(poll, document.hidden ? 1200 : 350);
  }
  document.addEventListener('visibilitychange', function () {
    startPolling();
    if (!document.hidden) poll();
  });

  if (!matchId) {
    goToMatchmaking();
  } else {
    window.sessionReady.then(function () {
      poll();
      startPolling();
    }).catch(function () { showMessage(tr('game.errLogin', null, 'Could not check your login.'), true); });
  }
})();
