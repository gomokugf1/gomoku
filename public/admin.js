// admin.js: the Admin page (admin.html) - bans, the anti-cheat list, reports and replays.
//
// Only admins see anything: the server answers 403 to everybody else, so this page is
// just a view. Every name and text from players is put in with textContent, never as HTML.

(function () {
  'use strict';

  var SIZE = 19;
  var gate = document.getElementById('admin-gate');
  var app = document.getElementById('admin-app');
  var tooltip = document.getElementById('admin-tooltip');
  var flagText = {};
  var lastOverview = null;
  var openPlayer = null;     // the name in the player card
  var replay = null;         // { game, index, timer }

  // ---------- SMALL HELPERS ----------

  function $(id) { return document.getElementById(id); }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function svg(tag, attrs) {
    var node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.keys(attrs || {}).forEach(function (k) { node.setAttribute(k, attrs[k]); });
    return node;
  }

  function when(value) {
    var d = new Date(value);
    if (isNaN(d.getTime())) return '-';
    return d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function seconds(ms) {
    var s = (Number(ms) || 0) / 1000;
    return (s < 10 ? s.toFixed(1) : String(Math.round(s))) + ' s';
  }

  function button(text, className, onclick) {
    var b = el('button', className || 'ghost small', text);
    b.type = 'button';
    b.onclick = onclick;
    return b;
  }

  // A table from rows of cells; a cell is text or a DOM node.
  function table(headers, rows, emptyText) {
    if (!rows.length) return el('p', 'note', emptyText || 'Nothing here.');
    var scroll = el('div', 'admin-table-scroll');
    var t = el('table', 'admin-table');
    var head = el('tr');
    headers.forEach(function (h) { head.appendChild(el('th', '', h)); });
    var thead = el('thead');
    thead.appendChild(head);
    t.appendChild(thead);
    var tbody = el('tbody');
    rows.forEach(function (cells) {
      var tr = el('tr');
      if (cells.className) tr.className = cells.className;
      cells.forEach(function (cell) {
        var td = el('td');
        if (cell && cell.nodeType) td.appendChild(cell);
        else td.textContent = cell === null || cell === undefined || cell === '' ? '-' : String(cell);
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    t.appendChild(tbody);
    scroll.appendChild(t);
    return scroll;
  }

  function fill(container, node) {
    container.innerHTML = '';
    container.appendChild(node);
  }

  function levelBadge(level, score) {
    var names = { high: 'High', medium: 'Medium', low: 'Low', none: 'None' };
    return el('span', 'level level-' + level, (names[level] || level) + ' · ' + score);
  }

  function flagChips(flags) {
    var box = el('span', 'chips');
    (flags || []).forEach(function (f) {
      var chip = el('span', 'chip', f);
      chip.title = flagText[f] || f;
      box.appendChild(chip);
    });
    if (!flags || !flags.length) box.textContent = '-';
    return box;
  }

  function playerLink(name) {
    var b = el('button', 'link-btn', name);
    b.type = 'button';
    b.title = 'Open ' + name;
    b.onclick = function () { loadPlayer(name); };
    return b;
  }

  // ---------- SUSPICIOUS PLAYERS + REPORTS ----------

  function loadOverview() {
    return api('GET', '/api/anticheat/overview').then(function (data) {
      lastOverview = data;
      flagText = data.flagText || flagText;
      $('suspects-sub').textContent = data.checkedGames + ' games checked · ' + data.openReports +
        ' open report' + (data.openReports === 1 ? '' : 's') + ' · last 30 days';
      fill($('suspects'), table(
        ['Player', 'Suspicion', 'Elo', 'Signs', 'Open reports', ''],
        data.players.map(function (p) {
          var signs = Object.keys(p.counts).filter(function (k) { return p.counts[k] > 0 && k !== 'reports'; })
            .map(function (k) { return k + ' ×' + p.counts[k]; });
          var row = [playerLink(p.username), levelBadge(p.level, p.score), p.elo,
            flagChips(signs), p.openReports, button('Open', 'small', function () { loadPlayer(p.username); })];
          row.className = p.banned ? 'is-banned' : '';
          if (p.banned) row[0].textContent += ' (banned)';
          return row;
        }),
        'No suspicious players right now. Flags show up here after ranked or tournament games.'));
      renderReports();
    });
  }

  function renderReports() {
    if (!lastOverview) return;
    var showHandled = $('show-handled').checked;
    var list = lastOverview.reports.filter(function (r) { return showHandled || !r.handled; });
    fill($('reports'), table(
      ['When', 'Reported', 'By', 'Reason', 'Details', ''],
      list.map(function (r) { return reportRow(r, true); }),
      showHandled ? 'No reports yet.' : 'No open reports.'));
  }

  function reportRow(r, withTarget) {
    var actions = el('span', 'actions');
    actions.appendChild(button(r.handled ? 'Reopen' : 'Mark handled', 'ghost small', function () {
      api('POST', '/api/anticheat/reports/' + encodeURIComponent(r.id) + '/handled', { undo: r.handled })
        .then(function () { refreshAll(); })
        .catch(function (e) { alert(e.message); });
    }));
    var row = [when(r.at)];
    if (withTarget) row.push(playerLink(r.target));
    row.push(r.reporter, r.reasonText, r.text || '', actions);
    row.className = r.handled ? 'is-handled' : '';
    return row;
  }

  // ---------- ONE PLAYER ----------

  function loadPlayer(name) {
    return api('GET', '/api/anticheat/player/' + encodeURIComponent(name)).then(function (data) {
      openPlayer = data.username;
      flagText = data.flagText || flagText;
      var card = $('player-card');
      card.hidden = false;
      $('player-title').textContent = data.username + (data.banned ? ' · banned' : '');
      var r = data.rating;
      $('player-sub').textContent = (data.exists ? '' : 'This account does not exist (any more). ') +
        'Elo ' + r.elo + ' · ' + r.wins + ' wins, ' + r.losses + ' losses, ' + r.draws + ' draws' +
        (data.admin ? ' · admin' : '');

      // Ban / unban
      var banBox = $('player-ban');
      banBox.innerHTML = '';
      if (data.banned) {
        banBox.appendChild(el('p', 'banned-line', 'Banned ' + when(data.ban.at) + ' by ' + (data.ban.by || '-') +
          (data.ban.reason ? ' · "' + data.ban.reason + '"' : '')));
        banBox.appendChild(button('Unban ' + data.username, 'small', function () { unban(data.username); }));
      } else if (data.exists && !data.admin) {
        var reason = el('input');
        reason.placeholder = 'Reason (the player sees it)';
        reason.maxLength = 200;
        banBox.appendChild(reason);
        banBox.appendChild(button('Ban ' + data.username, 'danger small', function () {
          ban(data.username, reason.value);
        }));
      }

      // Signs
      var s = data.summary;
      var signs = $('player-signs');
      signs.innerHTML = '';
      var any = false;
      Object.keys(s.counts).forEach(function (k) {
        if (!s.counts[k]) return;
        any = true;
        var li = el('li');
        li.appendChild(el('strong', '', (flagText[k] || k)));
        var extra = k === 'reports' ? ' different players' : (k === 'elo-jump' ? ' (+' + s.eloGain24h + ' Elo)' :
          k === 'upset-streak' ? ' (' + s.upsetStreak + ' in a row)' : ' game' + (s.counts[k] === 1 ? '' : 's'));
        li.appendChild(el('span', 'sub', ' — ' + s.counts[k] + extra));
        signs.appendChild(li);
      });
      if (!any) signs.appendChild(el('li', 'sub', 'No signs. ' + s.games + ' checked game' + (s.games === 1 ? '' : 's') + '.'));
      signs.appendChild(el('li', 'score-line', ''))
        .appendChild(levelBadge(s.level, s.score));

      // Games
      fill($('player-games'), table(
        ['When', 'Opponent', 'Type', 'Colour', 'Result', 'Moves', 'Flags', 'Opponent flags', ''],
        data.games.map(function (g) {
          var row = [when(g.at), g.opponent ? playerLink(g.opponent) : '-', g.ranked ? 'Ranked' : 'Tournament',
            g.color, g.result + (g.endReason && g.endReason !== 'five' ? ' (' + g.endReason + ')' : ''),
            g.moves, flagChips(g.flags), flagChips(g.opponentFlags),
            button('Replay', 'small', function () { loadGame(g.id); })];
          row.className = g.flags.length ? 'is-flagged' : '';
          return row;
        }),
        'No checked games yet.'));

      fill($('player-reports'), table(
        ['When', 'By', 'Reason', 'Details', ''],
        data.reports.map(function (r) { return reportRow(r, false); }),
        'Nobody has reported this player.'));

      card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }).catch(function (e) { alert(e.message); });
  }

  // ---------- BANS ----------

  function ban(name, reason) {
    if (!window.confirm('Ban ' + name + '? They are logged out at once and lose a running game.')) return;
    return api('POST', '/api/moderation/ban', { username: name, reason: reason || '' }).then(function () {
      refreshAll();
    }).catch(function (e) { alert(e.message); });
  }

  function unban(name) {
    if (!window.confirm('Unban ' + name + '?')) return;
    return api('POST', '/api/moderation/unban', { username: name }).then(function () {
      refreshAll();
    }).catch(function (e) { alert(e.message); });
  }

  function loadUsers() {
    return api('GET', '/api/moderation/users').then(function (data) {
      var list = $('all-users');
      list.innerHTML = '';
      data.users.forEach(function (u) { list.appendChild(el('option')).value = u.username; });
      fill($('banned'), table(
        ['Player', 'Banned', 'By', 'Reason', ''],
        data.users.filter(function (u) { return u.banned; }).map(function (u) {
          return [playerLink(u.username), when(u.ban && u.ban.at), (u.ban && u.ban.by) || '-',
            (u.ban && u.ban.reason) || '', button('Unban', 'small', function () { unban(u.username); })];
        }),
        'Nobody is banned.'));
    });
  }

  $('ban-form').onsubmit = function (event) {
    event.preventDefault();
    var name = $('ban-name').value.trim();
    var note = $('ban-note');
    if (!name) return;
    if (!window.confirm('Ban ' + name + '? They are logged out at once and lose a running game.')) return;
    note.className = 'note';
    note.textContent = 'Banning…';
    api('POST', '/api/moderation/ban', { username: name, reason: $('ban-reason').value }).then(function (data) {
      note.textContent = data.user.username + ' is banned.';
      $('ban-name').value = '';
      $('ban-reason').value = '';
      refreshAll();
    }).catch(function (e) {
      note.className = 'note error';
      note.textContent = e.message;
    });
  };

  // ---------- REPLAY ----------

  function loadGame(id) {
    api('GET', '/api/anticheat/game/' + encodeURIComponent(id)).then(function (data) {
      flagText = data.flagText || flagText;
      stopPlaying();
      replay = { game: data.game, index: data.game.moves.length, timer: null };
      var g = data.game;
      $('replay-card').hidden = false;
      $('replay-title').textContent = 'Replay: ' + g.black + ' (Black) vs ' + g.white + ' (White)';
      var winner = g.winner ? (g.winner === 'black' ? g.black : g.white) + ' won' : 'draw';
      $('replay-sub').textContent = when(g.at) + ' · ' + (g.ranked ? 'Ranked' : 'Tournament') + ' · ' + winner +
        (g.endReason && g.endReason !== 'five' ? ' (' + g.endReason + ')' : '') + ' · ' + g.moves.length + ' moves';
      var slider = $('rp-slider');
      slider.max = String(g.moves.length);
      renderAnalysis(g);
      renderTimeChart(g);
      renderMoveTable(g);
      showMove(g.moves.length);
      $('replay-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }).catch(function (e) { alert(e.message); });
  }

  // Which moves were forced (the opponent had just made a four)? Same check as the server.
  function forcedMoves(moves) {
    var board = [];
    for (var r = 0; r < SIZE; r++) { board.push([]); for (var c = 0; c < SIZE; c++) board[r].push(''); }
    var dirs = [[0, 1], [1, 0], [1, 1], [1, -1]];
    function five(row, col, color) {
      for (var d = 0; d < 4; d++) {
        var n = 1;
        for (var s = -1; s <= 1; s += 2) {
          var rr = row + dirs[d][0] * s, cc = col + dirs[d][1] * s;
          while (rr >= 0 && cc >= 0 && rr < SIZE && cc < SIZE && board[rr][cc] === color) { n++; rr += dirs[d][0] * s; cc += dirs[d][1] * s; }
        }
        if (n >= 5) return true;
      }
      return false;
    }
    function threat(row, col, color) {
      for (var d = 0; d < 4; d++) {
        for (var step = -4; step <= 4; step++) {
          if (!step) continue;
          var rr = row + dirs[d][0] * step, cc = col + dirs[d][1] * step;
          if (rr < 0 || cc < 0 || rr >= SIZE || cc >= SIZE || board[rr][cc] !== '') continue;
          board[rr][cc] = color;
          var wins = five(rr, cc, color);
          board[rr][cc] = '';
          if (wins) return true;
        }
      }
      return false;
    }
    var out = [];
    var last = null;
    moves.forEach(function (m, i) {
      out[i] = Boolean(last) && threat(last.row, last.col, last.color);
      var color = m[2] === 'b' ? 'black' : 'white';
      board[m[0]][m[1]] = color;
      last = { row: m[0], col: m[1], color: color };
    });
    return out;
  }

  function renderAnalysis(g) {
    var box = $('replay-analysis');
    box.innerHTML = '';
    ['black', 'white'].forEach(function (color) {
      var a = (g.analysis && g.analysis[color]) || {};
      var name = color === 'black' ? g.black : g.white;
      var part = el('div', 'analysis analysis-' + color);
      var title = el('h3', '');
      title.appendChild(el('span', 'swatch swatch-' + color));
      title.appendChild(document.createTextNode(' ' + (color === 'black' ? 'Black' : 'White') + ': '));
      title.appendChild(playerLink(name));
      part.appendChild(title);
      var lines = [
        ['Moves', a.moves],
        ['Typical thinking time', seconds(a.medianMs)],
        ['Spread of times (low = very even)', a.cv],
        ['Forced moves (block a four)', a.forcedMoves + (a.forcedMoves ? ' · typical ' + seconds(a.forcedMedianMs) + ' vs ' + seconds(a.normalMedianMs) + ' normally' : '')],
        ['Left the tab in own turn', a.awayTurns + ' turn' + (a.awayTurns === 1 ? '' : 's') + (a.awayMs ? ' · ' + seconds(a.awayMs) + ' away' : '')],
      ];
      var dl = el('dl', 'facts');
      lines.forEach(function (l) { dl.appendChild(el('dt', '', l[0])); dl.appendChild(el('dd', '', l[1] === undefined ? '-' : String(l[1]))); });
      part.appendChild(dl);
      var flags = el('div', 'flag-list');
      (a.flags || []).forEach(function (f) { flags.appendChild(el('p', 'flag', '⚑ ' + (flagText[f] || f))); });
      if (!a.flags || !a.flags.length) flags.appendChild(el('p', 'sub', 'No flags in this game.'));
      part.appendChild(flags);
      box.appendChild(part);
    });
  }

  // The board after `index` moves, drawn as SVG.
  function drawBoard(g, index) {
    var host = $('replay-board');
    host.innerHTML = '';
    var pad = 1, step = 2, size = pad * 2 + step * (SIZE - 1);
    var s = svg('svg', { viewBox: (-1) + ' ' + (-1) + ' ' + (size + 2) + ' ' + (size + 2), role: 'img' });
    s.appendChild(svg('rect', { x: -1, y: -1, width: size + 2, height: size + 2, rx: 0.8, class: 'rb-wood' }));
    for (var i = 0; i < SIZE; i++) {
      var p = pad + i * step;
      s.appendChild(svg('line', { x1: pad, y1: p, x2: pad + step * (SIZE - 1), y2: p, class: 'rb-line' }));
      s.appendChild(svg('line', { x1: p, y1: pad, x2: p, y2: pad + step * (SIZE - 1), class: 'rb-line' }));
    }
    [3, 9, 15].forEach(function (r) { [3, 9, 15].forEach(function (c) {
      s.appendChild(svg('circle', { cx: pad + c * step, cy: pad + r * step, r: 0.22, class: 'rb-star' }));
    }); });
    for (var k = 0; k < index; k++) {
      var m = g.moves[k];
      var cx = pad + m[1] * step, cy = pad + m[0] * step;
      s.appendChild(svg('circle', { cx: cx, cy: cy, r: 0.88, class: m[2] === 'b' ? 'rb-black' : 'rb-white' }));
      if (k === index - 1) s.appendChild(svg('circle', { cx: cx, cy: cy, r: 0.38, class: 'rb-last' }));
    }
    host.appendChild(s);
  }

  function showMove(index) {
    if (!replay) return;
    var g = replay.game;
    replay.index = Math.max(0, Math.min(g.moves.length, index));
    drawBoard(g, replay.index);
    $('rp-slider').value = String(replay.index);
    var info = $('rp-info');
    if (replay.index === 0) {
      info.textContent = 'Start position';
    } else {
      var m = g.moves[replay.index - 1];
      var forced = replay.forced[replay.index - 1];
      info.textContent = 'Move ' + replay.index + ' · ' + (m[2] === 'b' ? 'Black (' + g.black + ')' : 'White (' + g.white + ')') +
        ' · ' + seconds(m[3]) + (forced ? ' · forced block' : '');
    }
    var bars = $('time-chart').querySelectorAll('.tc-bar');
    Array.prototype.forEach.call(bars, function (b) {
      b.classList.toggle('current', Number(b.getAttribute('data-move')) === replay.index);
    });
  }

  function stopPlaying() {
    if (replay && replay.timer) { clearInterval(replay.timer); replay.timer = null; }
    $('rp-play').innerHTML = '&#9654; Play';
  }

  $('rp-first').onclick = function () { if (!replay) return; stopPlaying(); showMove(0); };
  $('rp-prev').onclick = function () { if (!replay) return; stopPlaying(); showMove(replay.index - 1); };
  $('rp-next').onclick = function () { if (!replay) return; stopPlaying(); showMove(replay.index + 1); };
  $('rp-last').onclick = function () { if (!replay) return; stopPlaying(); showMove(replay.game.moves.length); };
  $('rp-slider').oninput = function () { stopPlaying(); showMove(Number(this.value)); };
  $('rp-play').onclick = function () {
    if (!replay) return;
    if (replay.timer) { stopPlaying(); return; }
    if (replay.index >= replay.game.moves.length) showMove(0);
    this.innerHTML = '&#10074;&#10074; Pause';
    replay.timer = setInterval(function () {
      if (replay.index >= replay.game.moves.length) { stopPlaying(); return; }
      showMove(replay.index + 1);
    }, 600);
  };
  $('replay-close').onclick = function () { stopPlaying(); $('replay-card').hidden = true; replay = null; };
  $('player-close').onclick = function () { $('player-card').hidden = true; openPlayer = null; };

  // Bars: one per move, height = thinking time, colour = player. Forced moves get a
  // marker under the bar. Hover shows the details; click jumps the replay there.
  function renderTimeChart(g) {
    replay.forced = forcedMoves(g.moves);
    var host = $('time-chart');
    host.innerHTML = '';
    var max = 1000;
    g.moves.forEach(function (m) { max = Math.max(max, m[3]); });
    var niceMax = Math.ceil(max / 5000) * 5000;
    if (max <= 5000) niceMax = Math.ceil(max / 1000) * 1000;

    var legend = el('div', 'tc-legend');
    [['black', 'Black · ' + g.black], ['white', 'White · ' + g.white]].forEach(function (l) {
      var item = el('span', 'tc-legend-item');
      item.appendChild(el('span', 'swatch swatch-' + l[0]));
      item.appendChild(document.createTextNode(' ' + l[1]));
      legend.appendChild(item);
    });
    var forcedKey = el('span', 'tc-legend-item');
    forcedKey.appendChild(el('span', 'tc-forced-key'));
    forcedKey.appendChild(document.createTextNode(' forced block'));
    legend.appendChild(forcedKey);
    host.appendChild(legend);

    var plot = el('div', 'tc-plot');
    var axis = el('div', 'tc-axis');
    [1, 0.5, 0].forEach(function (f) { axis.appendChild(el('span', '', seconds(niceMax * f))); });
    plot.appendChild(axis);
    var area = el('div', 'tc-area');
    [0.5, 1].forEach(function (f) {
      var line = el('div', 'tc-grid');
      line.style.bottom = (f * 100) + '%';
      area.appendChild(line);
    });
    g.moves.forEach(function (m, i) {
      var slot = el('div', 'tc-slot');
      slot.setAttribute('data-move', String(i + 1));
      var bar = el('div', 'tc-bar ' + (m[2] === 'b' ? 'tc-black' : 'tc-white'));
      bar.setAttribute('data-move', String(i + 1));
      bar.style.height = Math.max(1.5, (m[3] / niceMax) * 100) + '%';
      slot.appendChild(bar);
      if (replay.forced[i]) slot.appendChild(el('span', 'tc-forced'));
      var label = 'Move ' + (i + 1) + ' · ' + (m[2] === 'b' ? g.black : g.white) + ' · ' + seconds(m[3]) +
        (replay.forced[i] ? ' · forced block' : '');
      slot.setAttribute('aria-label', label);
      slot.onmouseenter = function (e) { showTip(label, e); };
      slot.onmousemove = function (e) { showTip(label, e); };
      slot.onmouseleave = hideTip;
      slot.onclick = function () { stopPlaying(); showMove(i + 1); };
      area.appendChild(slot);
    });
    plot.appendChild(area);
    host.appendChild(plot);
    host.appendChild(el('p', 'sub tc-x', 'Move 1 → ' + g.moves.length + ' (click a bar to jump there)'));
  }

  function showTip(text, e) {
    tooltip.textContent = text;
    tooltip.hidden = false;
    var x = Math.min(window.innerWidth - tooltip.offsetWidth - 8, e.clientX + 12);
    tooltip.style.left = Math.max(8, x) + 'px';
    tooltip.style.top = (e.clientY - tooltip.offsetHeight - 12) + 'px';
  }

  function hideTip() { tooltip.hidden = true; }

  function renderMoveTable(g) {
    fill($('move-table'), table(
      ['#', 'Player', 'Square', 'Thinking time', 'Forced'],
      g.moves.map(function (m, i) {
        return [i + 1, m[2] === 'b' ? 'Black · ' + g.black : 'White · ' + g.white,
          String.fromCharCode(65 + m[1]) + (SIZE - m[0]), seconds(m[3]), replay.forced[i] ? 'yes' : ''];
      })));
  }

  // ---------- START ----------

  function refreshAll() {
    var jobs = [loadOverview(), loadUsers()];
    if (openPlayer) jobs.push(loadPlayer(openPlayer));
    return Promise.all(jobs).catch(function (e) { alert(e.message); });
  }

  $('refresh').onclick = refreshAll;
  $('show-handled').onchange = renderReports;

  window.sessionReady.then(function () {
    return api('GET', '/api/moderation/me');
  }).then(function (data) {
    if (!data.admin) {
      gate.hidden = false;
      gate.textContent = 'This page is only for admins. Admins are set with ADMIN_USERS in the server\'s .env file.';
      return;
    }
    app.hidden = false;
    var name = new URLSearchParams(window.location.search).get('player');
    refreshAll().then(function () { if (name) loadPlayer(name); });
  }).catch(function (e) {
    gate.hidden = false;
    gate.textContent = e.message;
  });
})();
