// tournament.js: the Tournament tab of the matchmaking page.
//
// Two tabs ("Play" / "Tournament") switch the left column; the friend list and the
// public chat on the right stay. The Tournament tab polls /api/tournaments while it
// is open and draws every tournament with its bracket.
//
// Host tools while a tournament is open: drag players to set the seeding order,
// edit the settings (name, size, join code, spectators).
// Once it runs: the host starts each round; players press Ready for their match;
// everybody can watch live games (when spectators are allowed).

var tabPlayBtn = document.getElementById('tab-play');
var tabTournamentBtn = document.getElementById('tab-tournament');
var panelPlay = document.getElementById('panel-play');
var panelTournament = document.getElementById('panel-tournament');

// Every tab of the page: its name, its button and the panel it shows.
var pageTabs = [
  { name: 'play', tab: tabPlayBtn, panel: panelPlay },
  { name: 'news', tab: document.getElementById('tab-news'), panel: document.getElementById('panel-news') },
  { name: 'tournament', tab: tabTournamentBtn, panel: panelTournament },
  { name: 'spectator', tab: document.getElementById('tab-spectator'), panel: document.getElementById('panel-spectator') },
  { name: 'leaderboard', tab: document.getElementById('tab-leaderboard'), panel: document.getElementById('panel-leaderboard') },
  { name: 'friends', tab: document.getElementById('tab-friends'), panel: document.getElementById('panel-friends') },
  { name: 'feedback', tab: document.getElementById('tab-feedback'), panel: document.getElementById('panel-feedback') },
];

var tabIndicator = document.querySelector('.play-tab-indicator');

// The gold pill slides from the old tab to the new one instead of blinking.
function moveTabIndicator() {
  var active = document.querySelector('.play-tab.on');
  if (!tabIndicator || !active) return;
  var navRect = active.parentElement.getBoundingClientRect();
  var rect = active.getBoundingClientRect();
  tabIndicator.style.left = (rect.left - navRect.left) + 'px';
  tabIndicator.style.top = (rect.top - navRect.top) + 'px';
  tabIndicator.style.width = rect.width + 'px';
  tabIndicator.style.height = rect.height + 'px';
  tabIndicator.style.opacity = '1';
}

window.addEventListener('resize', moveTabIndicator);
window.addEventListener('load', moveTabIndicator);

var tournamentListEl = document.getElementById('tournament-list');
var tournamentEmptyEl = document.getElementById('tournament-empty');
var tournamentMineEl = document.getElementById('tournament-mine');
var tournamentNoteEl = document.getElementById('tournament-note');
var tournamentForm = document.getElementById('tournament-create-form');
var tournamentNameInput = document.getElementById('tournament-name');
var tournamentSizeSelect = document.getElementById('tournament-size');
var tournamentCodeInput = document.getElementById('tournament-code');
var tournamentSpectateInput = document.getElementById('tournament-spectate');
var tournamentCodeForm = document.getElementById('tournament-code-form');
var tournamentCodeJoinInput = document.getElementById('tournament-code-input');

var tournamentTabOpen = false;
var tournamentItems = [];       // the latest /api/tournaments answer
var tournamentSignature = '';   // redraw only when something really changed (no flicker)
var tournamentLoading = false;
var tournamentTimer = null;
var tournamentNoteTimer = null;
var selectedPlayer = null;      // click-to-move seeding: { name, tournamentId }
var draggedPlayer = null;       // drag-and-drop seeding
var draggedTournament = null;
var bracketWraps = [];          // every bracket on the page, for redrawing the connector lines
var SVG_NS = 'http://www.w3.org/2000/svg';

// The same list as SIZES in server/tournaments.js: powers of two, so nobody ever
// gets a bye.
var TOURNAMENT_SIZES = [2, 4, 8, 16, 32];

function fillSizeSelect(select, current, tooSmall) {
  select.innerHTML = '';
  TOURNAMENT_SIZES.forEach(function (n) {
    var option = tel('option', '', n + ' players');
    option.value = String(n);
    if (n === current) option.selected = true;
    if (tooSmall && n < tooSmall) option.disabled = true;   // players already joined
    select.appendChild(option);
  });
}

function tel(tag, className, text) {
  var node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function tButton(label, className, onClick) {
  var b = tel('button', className, label);
  b.type = 'button';
  b.onclick = onClick;
  return b;
}

function tAvatar(name, avatarId, size) {
  if (window.GomokuAvatar) return GomokuAvatar.render(name, avatarId, size || 'sm');
  return tel('span', 'pavatar', (name || '?').charAt(0).toUpperCase());
}

function tNote(text, isError) {
  clearTimeout(tournamentNoteTimer);
  tournamentNoteEl.textContent = text || '';
  tournamentNoteEl.className = isError ? 'note error' : 'note ok';
  if (text && !isError) {
    tournamentNoteTimer = setTimeout(function () { tournamentNoteEl.textContent = ''; }, 5000);
  }
}

function tAction(method, url, body) {
  return api(method, url, body).then(function (data) {
    loadTournaments();
    return data;
  }).catch(function (e) { tNote(e.message, true); });
}

function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(function () { tNote('Code copied: ' + text); },
      function () { tNote('The code is ' + text); });
  } else {
    tNote('The code is ' + text);
  }
}

// ---------- TABS ----------

function showTab(which) {
  tournamentTabOpen = which === 'tournament';
  pageTabs.forEach(function (entry) {
    var on = entry.name === which;
    entry.panel.hidden = !on;
    entry.tab.classList.toggle('on', on);
    entry.tab.setAttribute('aria-selected', String(on));
  });
  moveTabIndicator();
  if (tournamentTabOpen) {
    loadTournaments();
    // The chart lines are measured from the boxes: draw them once the panel is
    // visible (and again after the entrance animation).
    requestAnimationFrame(redrawBrackets);
    setTimeout(redrawBrackets, 420);
  }
  scheduleTournamentPoll();
}

pageTabs.forEach(function (entry) {
  entry.tab.onclick = function () { showTab(entry.name); };
});
moveTabIndicator();

// ---------- POLLING ----------

function loadTournaments() {
  if (tournamentLoading || document.hidden) return Promise.resolve();
  tournamentLoading = true;
  return api('GET', '/api/tournaments').then(function (data) {
    tournamentItems = data.tournaments || [];
    renderTournaments();
  }).catch(function (e) {
    if (e.status !== 401) tNote(e.message, true);
  }).then(function () { tournamentLoading = false; });
}

function scheduleTournamentPoll() {
  clearTimeout(tournamentTimer);
  if (!tournamentTabOpen) return;
  tournamentTimer = setTimeout(function () {
    if (document.hidden) { scheduleTournamentPoll(); return; }
    loadTournaments();
    scheduleTournamentPoll();
  }, 3000);
}

document.addEventListener('visibilitychange', function () {
  if (!document.hidden && tournamentTabOpen) loadTournaments();
  scheduleTournamentPoll();
});

// ---------- SEEDING (drag and drop, or click two players) ----------

function moveSeed(t, fromName, toName) {
  var order = t.players.map(function (p) { return p.username; });
  var from = order.indexOf(fromName);
  var to = order.indexOf(toName);
  if (from === -1 || to === -1 || from === to) return;
  var moved = order.splice(from, 1)[0];
  order.splice(to, 0, moved);
  selectedPlayer = null;
  api('POST', '/api/tournaments/' + encodeURIComponent(t.id) + '/seed', { players: order })
    .then(function () { tournamentSignature = ''; loadTournaments(); })
    .catch(function (e) { tNote(e.message, true); });
}

function makeSeedable(chip, t, player) {
  chip.classList.add('seedable');
  chip.title = 'Drag to change the seeding (or click one player, then another)';
  chip.draggable = true;
  chip.addEventListener('dragstart', function (event) {
    draggedPlayer = player.username;
    draggedTournament = t.id;
    chip.classList.add('dragging');
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', player.username);
    }
  });
  chip.addEventListener('dragend', function () {
    draggedPlayer = null;
    draggedTournament = null;
    chip.classList.remove('dragging');
  });
  chip.addEventListener('dragover', function (event) {
    if (draggedTournament !== t.id || !draggedPlayer || draggedPlayer === player.username) return;
    event.preventDefault();
    chip.classList.add('drop-target');
  });
  chip.addEventListener('dragleave', function () { chip.classList.remove('drop-target'); });
  chip.addEventListener('drop', function (event) {
    event.preventDefault();
    chip.classList.remove('drop-target');
    if (draggedTournament !== t.id || !draggedPlayer || draggedPlayer === player.username) return;
    moveSeed(t, draggedPlayer, player.username);
  });
  chip.addEventListener('click', function () {
    if (selectedPlayer && selectedPlayer.tournamentId === t.id && selectedPlayer.name !== player.username) {
      moveSeed(t, selectedPlayer.name, player.username);
      return;
    }
    selectedPlayer = selectedPlayer && selectedPlayer.name === player.username && selectedPlayer.tournamentId === t.id
      ? null
      : { name: player.username, tournamentId: t.id };
    tournamentSignature = '';   // redraw so the selected chip is highlighted
    renderTournaments();
  });
  if (selectedPlayer && selectedPlayer.tournamentId === t.id && selectedPlayer.name === player.username) {
    chip.classList.add('selected');
  }
}

// ---------- SETTINGS EDITOR ----------

function showTournamentEditor(t, item) {
  if (item.querySelector('.tourney-edit')) return;
  var form = tel('form', 'tourney-edit');
  var name = tel('input', '');
  name.type = 'text';
  name.maxLength = 30;
  name.value = t.name;
  name.placeholder = 'Tournament name';
  name.setAttribute('aria-label', 'Tournament name');

  var size = tel('select', '');
  size.setAttribute('aria-label', 'Number of players');
  fillSizeSelect(size, t.size, t.playerCount);

  var code = tel('input', '');
  code.type = 'text';
  code.maxLength = 12;
  code.value = t.code || '';
  code.placeholder = 'Join code (empty = public)';
  code.setAttribute('aria-label', 'Join code');

  var watch = tel('label', 'tournament-check');
  var watchBox = tel('input', '');
  watchBox.type = 'checkbox';
  watchBox.checked = t.spectate;
  watch.appendChild(watchBox);
  watch.appendChild(tel('span', '', ' Let others watch'));

  var save = tel('button', 'primary small', 'Save');
  save.type = 'submit';
  var cancel = tButton('Cancel', 'small ghost', function () { form.remove(); });
  form.appendChild(name);
  form.appendChild(size);
  form.appendChild(code);
  form.appendChild(watch);
  form.appendChild(save);
  form.appendChild(cancel);

  form.onsubmit = function (event) {
    event.preventDefault();
    api('POST', '/api/tournaments/' + encodeURIComponent(t.id) + '/settings', {
      name: name.value,
      size: Number(size.value),
      code: code.value.trim(),
      spectate: watchBox.checked,
    }).then(function () {
      tNote('Tournament settings saved.');
      form.remove();
      tournamentSignature = '';
      loadTournaments();
    }).catch(function (e) { tNote(e.message, true); });
  };
  item.appendChild(form);
  name.focus();
}

// ---------- DRAWING ----------

function statusBadge(t) {
  var text = t.status === 'open' ? 'Open' : t.status === 'running' ? 'Running' : 'Finished';
  return tel('span', 'tourney-status ' + t.status, text);
}

function bracketPlayer(name, avatar, elo, winner, mine, placeholder) {
  var tbd = !name;
  var row = tel('div', 'bracket-player' + (winner ? ' winner' : '') + (mine ? ' mine' : '') + (tbd ? ' tbd' : ''));
  if (!tbd) row.appendChild(tAvatar(name, avatar, 'sm'));
  row.appendChild(tel('span', 'bracket-name', tbd ? (placeholder || 'Waiting for winner') : name));
  if (!tbd && elo !== undefined && elo !== null) row.appendChild(tel('span', 'bracket-elo', String(elo)));
  if (winner && !tbd) row.appendChild(tel('span', 'bracket-check', '\u2713'));
  return row;
}

// The host can drag the names inside the chart (while the tournament is open)
// and remove a player with the small x.
function decorateSeedRow(row, t, name) {
  if (!name || !t.you.host || t.status !== 'open') return;
  makeSeedable(row, t, { username: name });
  var kick = tButton('\u2715', 'kick-btn', function (event) {
    event.stopPropagation();
    api('POST', '/api/tournaments/' + encodeURIComponent(t.id) + '/kick', { username: name })
      .then(function () { tournamentSignature = ''; loadTournaments(); })
      .catch(function (e) { tNote(e.message, true); });
  });
  kick.title = 'Remove ' + name;
  kick.setAttribute('aria-label', 'Remove ' + name);
  row.appendChild(kick);
}

function matchFooter(t, m) {
  if (m.winner) return null;
  if (m.live) {
    var footer = tel('div', 'bracket-footer');
    if (m.mine) {
      footer.appendChild(tButton('\u25B6 Play', 'small primary', function () {
        window.location.href = 'game.html?match=' + encodeURIComponent(m.matchId);
      }));
    }
    if (m.watch) {
      footer.appendChild(tButton('\uD83D\uDC41 Watch', 'small', function () {
        window.location.href = 'game.html?match=' + encodeURIComponent(m.matchId) + '&watch=1';
      }));
    }
    var readyCount = (m.readyA ? 1 : 0) + (m.readyB ? 1 : 0);
    footer.appendChild(tel('span', 'bracket-ready', readyCount + '/2 ready'));
    return footer;
  }
  if (m.a && m.b) {
    return tel('span', 'bracket-state', 'Waiting for both players');
  }
  return null;
}

function drawBracket(rounds, t, preview) {
  var wrap = tel('div', 'bracket');
  rounds.forEach(function (round) {
    var column = tel('div', 'bracket-round' + (!preview && round.active ? ' active' : '') + (!preview && round.done ? ' done' : ''));
    var head = tel('div', 'bracket-round-head');
    head.appendChild(tel('h4', 'bracket-round-name', round.name));
    if (!preview) {
      if (round.active) head.appendChild(tel('span', 'bracket-round-tag', 'Next'));
      else if (!round.started) head.appendChild(tel('span', 'bracket-round-tag waiting', 'Waiting'));
    }
    column.appendChild(head);
    var body = tel('div', 'bracket-round-body');
    round.matches.forEach(function (m) {
      var box = tel('div', 'bracket-match' + (m.mine ? ' mine' : '') + (m.live ? ' live' : '') + (m.bye ? ' bye' : ''));
      var placeholder = preview ? 'Open spot' : 'Waiting for winner';
      if (m.bye) {
        box.appendChild(bracketPlayer(m.a, m.aAvatar, m.aElo, true, m.mine, placeholder));
        box.appendChild(tel('span', 'bracket-state', 'bye \u2014 goes straight to the next round'));
      } else {
        var rowA = bracketPlayer(m.a, m.aAvatar, m.aElo, Boolean(m.winner) && m.winner === m.a, m.mine, placeholder);
        if (m.aBot) rowA.appendChild(tel('span', 'bot-tag', 'bot'));
        if (preview) decorateSeedRow(rowA, t, m.a);
        box.appendChild(rowA);

        var rowB = bracketPlayer(m.b, m.bAvatar, m.bElo, Boolean(m.winner) && m.winner === m.b, m.mine, placeholder);
        if (m.bBot) rowB.appendChild(tel('span', 'bot-tag', 'bot'));
        if (preview) decorateSeedRow(rowB, t, m.b);
        box.appendChild(rowB);

        if (!preview) {
          var footer = matchFooter(t, m);
          if (footer) box.appendChild(footer);
        }
      }
      column.appendChild(box);
    });
    column.appendChild(body);
    wrap.appendChild(column);
  });

  // The connector lines are an SVG layer above the boxes, measured after layout.
  var svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'bracket-lines');
  svg.setAttribute('aria-hidden', 'true');
  wrap.appendChild(svg);
  bracketWraps.push(wrap);
  return wrap;
}

// ---------- THE CONNECTOR LINES ----------
// The chart is drawn with HTML boxes; the lines between them are an SVG layer that is
// measured after layout. Every target consumes winners exactly like the server:
// a bye box takes one player, a normal match takes two.

function addBracketLine(svg, source, target, originX, originY) {
  var s = source.getBoundingClientRect();
  var t = target.getBoundingClientRect();
  var x1 = s.right - originX;
  var y1 = s.top + s.height / 2 - originY;
  var x2 = t.left - originX;
  var y2 = t.top + t.height / 2 - originY;
  if (x2 <= x1) return;
  var mid = Math.round((x1 + x2) / 2);
  var path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', 'M ' + Math.round(x1) + ' ' + Math.round(y1) +
    ' H ' + mid + ' V ' + Math.round(y2) + ' H ' + Math.round(x2));
  path.setAttribute('class', 'bracket-line');
  svg.appendChild(path);
}

function drawBracketLines(wrap) {
  var svg = wrap.querySelector('.bracket-lines');
  if (!svg || !wrap.offsetWidth) return;       // hidden tab: try again when it is shown
  var box = wrap.getBoundingClientRect();
  if (!box.width) return;
  var originX = box.left - wrap.scrollLeft;
  var originY = box.top - wrap.scrollTop;
  svg.setAttribute('width', wrap.scrollWidth);
  svg.setAttribute('height', wrap.scrollHeight);
  while (svg.firstChild) svg.removeChild(svg.firstChild);

  var columns = wrap.querySelectorAll('.bracket-round');
  for (var r = 1; r < columns.length; r++) {
    var sources = columns[r - 1].querySelectorAll('.bracket-match');
    var targets = columns[r].querySelectorAll('.bracket-match');
    var next = 0;
    Array.prototype.forEach.call(targets, function (target) {
      var take = target.classList.contains('bye') ? 1 : 2;
      for (var k = 0; k < take && next < sources.length; k++) {
        addBracketLine(svg, sources[next++], target, originX, originY);
      }
    });
  }
}

function redrawBrackets() {
  bracketWraps.forEach(drawBracketLines);
}

window.addEventListener('resize', function () { requestAnimationFrame(redrawBrackets); });

function deleteTournamentButton(t) {
  var btn = tButton('Delete', 'small ghost danger', function () {
    if (btn.dataset.sure !== '1') {
      btn.dataset.sure = '1';
      btn.textContent = 'Sure?';
      setTimeout(function () {
        if (!btn.isConnected) return;
        btn.dataset.sure = '';
        btn.textContent = 'Delete';
      }, 3000);
      return;
    }
    api('POST', '/api/tournaments/' + encodeURIComponent(t.id) + '/delete')
      .then(function () { tNote('Tournament deleted.'); tournamentSignature = ''; loadTournaments(); })
      .catch(function (e) { tNote(e.message, true); });
  });
  btn.title = 'Delete this tournament';
  return btn;
}

function drawTournament(t) {
  var item = tel('div', 'tourney-item' + (t.you.in ? ' joined' : '') + (t.status === 'done' ? ' done' : ''));

  var head = tel('div', 'tourney-head');
  head.appendChild(tel('strong', 'tourney-name', t.name));
  head.appendChild(statusBadge(t));
  if (t.closed) head.appendChild(tel('span', 'tourney-status closed', 'Entry closed'));
  if (t.demo) head.appendChild(tel('span', 'tourney-status demo', 'Demo'));
  head.appendChild(tel('span', 'tourney-count', t.playerCount + '/' + t.size));
  item.appendChild(head);

  var meta = tel('div', 'tourney-meta');
  meta.appendChild(tel('span', 'tourney-host', 'Host: ' + t.host));
  meta.appendChild(tel('span', 'tourney-host', t.spectate ? '\uD83D\uDC41 Spectators allowed' : '\uD83D\uDEAB Spectators off'));
  if (t.code) {
    var codeRow = tel('span', 'tourney-code');
    codeRow.appendChild(tel('span', '', 'Code: '));
    codeRow.appendChild(tel('strong', '', t.code));
    codeRow.appendChild(tButton('Copy', 'tiny ghost', function () { copyText(t.code); }));
    meta.appendChild(codeRow);
  }
  item.appendChild(meta);

  if (t.previewRounds.length) item.appendChild(drawBracket(t.previewRounds, t, true));
  if (t.you.host && t.status === 'open' && t.playerCount > 1) {
    item.appendChild(tel('p', 'tourney-hint', 'Drag a name onto another one (or click one, then the other) to change who plays whom. The \u2715 removes a player.'));
  }
  if (t.champion) item.appendChild(tel('p', 'tourney-champion', '\uD83C\uDFC6 Winner: ' + t.champion));
  if (t.rounds.length) item.appendChild(drawBracket(t.rounds, t, false));

  if (t.you.eliminated) item.appendChild(tel('p', 'tourney-you out', 'You are out of this tournament.'));
  else if (t.you.champion) item.appendChild(tel('p', 'tourney-champion', '\uD83C\uDFC6 You won this tournament!'));
  else if (t.you.matchId) item.appendChild(tel('p', 'tourney-you live', 'Your match is ready: ' + (t.you.opponent || '?') + ' is waiting!'));
  else if (t.you.waiting) item.appendChild(tel('p', 'tourney-you', 'You are through! Waiting for the next round\u2026'));
  else if (t.you.canReady) item.appendChild(tel('p', 'tourney-you', 'Press Ready when you are at your computer. The game starts when both are ready.'));
  else if (t.status === 'running' && t.roundDone) {
    item.appendChild(tel('p', 'tourney-you', t.you.host
      ? 'The round is over. Start the next one when everybody is back.'
      : 'The round is over. Waiting for the host to start the next one\u2026'));
  } else if (t.you.in && t.status === 'open') {
    item.appendChild(tel('p', 'tourney-you', 'You are in. The host starts it when the list is ready.'));
  } else if (t.you.host && t.status === 'open') {
    item.appendChild(tel('p', 'tourney-you', t.playerCount < 2
      ? 'You organize this tournament. Share the code or the lobby, and players will join.'
      : (t.closed
        ? 'Entry is closed with ' + t.playerCount + ' players. Start it when you are ready.'
        : 'You organize this tournament. Drag players into place; start it when it is full, or close the entry.')));
  }

  item.appendChild(drawActions(t, item));
  return item;
}

function drawActions(t, item) {
  var actions = tel('div', 'tourney-actions');

  if (t.you.matchId) {
    actions.appendChild(tButton('\u25B6 Play match', 'primary small', function () {
      window.location.href = 'game.html?match=' + encodeURIComponent(t.you.matchId);
    }));
  } else if (t.you.canReady) {
    actions.appendChild(tButton(t.you.ready ? 'Ready \u2713 (waiting)' : 'Ready to play', t.you.ready ? 'small' : 'primary small', function () {
      api('POST', '/api/tournaments/' + encodeURIComponent(t.id) + '/ready').then(function (data) {
        if (data.matchId) {
          window.location.href = 'game.html?match=' + encodeURIComponent(data.matchId);
          return;
        }
        tNote('You are ready. Waiting for your opponent\u2026');
        loadTournaments();
      }).catch(function (e) { tNote(e.message, true); });
    }));
  }

  if (t.canStartNext) {
    actions.appendChild(tButton('Start next round', 'primary small', function () {
      tAction('POST', '/api/tournaments/' + encodeURIComponent(t.id) + '/next-round')
        .then(function (data) { if (data) tNote('The next round has started.'); });
    }));
  }

  if (t.canStart) {
    actions.appendChild(tButton('Start tournament', 'primary small', function () {
      tAction('POST', '/api/tournaments/' + encodeURIComponent(t.id) + '/start');
    }));
  }

  if (t.you.host && t.status === 'open') {
    actions.appendChild(tButton('Edit settings', 'small ghost', function () {
      showTournamentEditor(t, item);
    }));
  }

  if (t.you.host && t.status === 'open' && t.playerCount >= 2) {
    actions.appendChild(tButton(t.closed ? 'Reopen entry' : 'Close entry', 'small ghost', function () {
      api('POST', '/api/tournaments/' + encodeURIComponent(t.id) + '/close', { closed: !t.closed })
        .then(function () { tNote(t.closed ? 'Entry reopened.' : 'Entry closed.'); tournamentSignature = ''; loadTournaments(); })
        .catch(function (e) { tNote(e.message, true); });
    }));
  }

  if (t.you.host && t.status === 'open' && t.playerCount > 1) {
    actions.appendChild(tButton('\uD83C\uDFB2 Randomize', 'small ghost', function () {
      var order = t.players.map(function (p) { return p.username; });
      for (var i = order.length - 1; i > 0; i--) {
        var j = Math.floor(Math.random() * (i + 1));
        var swap = order[i]; order[i] = order[j]; order[j] = swap;
      }
      api('POST', '/api/tournaments/' + encodeURIComponent(t.id) + '/seed', { players: order })
        .then(function () { tournamentSignature = ''; loadTournaments(); })
        .catch(function (e) { tNote(e.message, true); });
    }));
  }

  if (t.you.host && t.status === 'open' && !t.closed && t.playerCount < t.size) {
    actions.appendChild(tButton('Fill with bots', 'small ghost', function () {
      tAction('POST', '/api/tournaments/' + encodeURIComponent(t.id) + '/bots');
    }));
  }

  if (t.you.host) {
    actions.appendChild(deleteTournamentButton(t));
  }

  if (t.status === 'open' && t.you.in) {
    actions.appendChild(tButton('Leave', 'small ghost', function () {
      tAction('POST', '/api/tournaments/' + encodeURIComponent(t.id) + '/leave');
    }));
  } else if (t.canJoin) {
    actions.appendChild(tButton('Join', 'small', function () {
      tAction('POST', '/api/tournaments/' + encodeURIComponent(t.id) + '/join');
    }));
  }

  return actions;
}

// Your live match (if any) goes in its own card at the top of the tab.
function drawMine() {
  tournamentMineEl.innerHTML = '';
  var live = tournamentItems.find(function (t) { return t.you.matchId; });
  if (!live) return;

  var card = tel('section', 'card tourney-mine-card');
  card.appendChild(tel('h2', '', '\uD83C\uDFC6 Your tournament match'));
  card.appendChild(tel('p', 'sub', live.name + ' \u00b7 against ' + (live.you.opponent || '?') + ' \u00b7 Round in progress'));
  card.appendChild(tButton('\u25B6 Play now', 'primary', function () {
    window.location.href = 'game.html?match=' + encodeURIComponent(live.you.matchId);
  }));
  tournamentMineEl.appendChild(card);
}

function renderTournaments() {
  var signature = JSON.stringify([tournamentItems, selectedPlayer]);
  if (signature === tournamentSignature) return;
  tournamentSignature = signature;

  drawMine();
  tournamentListEl.innerHTML = '';
  bracketWraps = [];
  tournamentEmptyEl.hidden = tournamentItems.length > 0;
  tournamentItems.forEach(function (t) { tournamentListEl.appendChild(drawTournament(t)); });
  requestAnimationFrame(redrawBrackets);
}

// ---------- CREATE / JOIN BY CODE ----------

tournamentForm.onsubmit = function (event) {
  event.preventDefault();
  tournamentForm.classList.add('busy');
  api('POST', '/api/tournaments', {
    name: tournamentNameInput.value.trim(),
    size: Number(tournamentSizeSelect.value),
    code: tournamentCodeInput.value.trim(),
    spectate: tournamentSpectateInput.checked,
  }).then(function (data) {
    tournamentNameInput.value = '';
    tournamentCodeInput.value = '';
    tNote(data.tournament && data.tournament.code ? 'Tournament created. Join code: ' + data.tournament.code : 'Tournament created.');
    loadTournaments();
  }).catch(function (e) {
    tNote(e.message, true);
  }).then(function () { tournamentForm.classList.remove('busy'); });
};

tournamentCodeForm.onsubmit = function (event) {
  event.preventDefault();
  var code = tournamentCodeJoinInput.value.trim();
  if (!code) { tNote('Enter a join code first.', true); return; }
  api('POST', '/api/tournaments/join-by-code', { code: code }).then(function () {
    tournamentCodeJoinInput.value = '';
    tNote('Joined the tournament.');
    loadTournaments();
  }).catch(function (e) { tNote(e.message, true); });
};

// The tab starts hidden: the normal Play panel is shown first.
window.sessionReady.then(function () {
  fillSizeSelect(tournamentSizeSelect, 8);
  loadTournaments();   // the friend column is on the same page, the tab can fill in while hidden
}).catch(function () {});
