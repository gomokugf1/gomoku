// leaderboard.js: draws GET /api/leaderboard. Needs api.js and session.js first.
// Used by leaderboard.html (full page) and as a card on matchmaking.html.
// Names are put in with textContent, never innerHTML.

function tr(key, vars, fallback) {
  if (window.GomokuI18n) { var text = GomokuI18n.t(key, vars); if (text) return text; }
  var fb = fallback === undefined ? key : fallback;
  if (vars) fb = String(fb).replace(/\{(\w+)\}/g, function (w, n) { return vars[n] !== undefined ? String(vars[n]) : w; });
  return fb;
}

var lbBody = document.getElementById('lb-body');
var lbMe = document.getElementById('lb-me');
var lbEmpty = document.getElementById('lb-empty');
var lbNote = document.getElementById('lb-note');
var lbTotal = document.getElementById('lb-total');
var lbRecent = document.getElementById('lb-recent');            // only on leaderboard.html
var lbRecentEmpty = document.getElementById('lb-recent-empty');
var lbTable = lbBody.parentNode;
var lbLimit = Number(lbTable.getAttribute('data-limit')) || 100;   // matchmaking shows 25, the full page 100

var MEDALS = { 1: '\uD83E\uDD47', 2: '\uD83E\uDD48', 3: '\uD83E\uDD49' };

function cell(tag, text, cls) {
  var el = document.createElement(tag);
  el.textContent = text;
  if (cls) el.className = cls;
  return el;
}

function nameCell(row) {
  var td = document.createElement('td');
  td.className = 'name';
  var wrap = document.createElement('span');
  wrap.className = 'lb-player';
  if (window.GomokuAvatar) wrap.appendChild(GomokuAvatar.render(row.username, row.avatar, 'sm'));
  wrap.appendChild(cell('span', row.username));
  td.appendChild(wrap);
  return td;
}

function drawTable(data, myName) {
  lbBody.textContent = '';
  data.top.forEach(function (r) {
    var tr = document.createElement('tr');
    if (r.rank <= 3) tr.className = 'top' + r.rank;
    if (myName && r.username.toLowerCase() === myName.toLowerCase()) tr.className += ' me';
    tr.appendChild(cell('td', MEDALS[r.rank] || String(r.rank), 'rank'));
    tr.appendChild(nameCell(r));
    tr.appendChild(cell('td', String(r.elo), 'elo'));
    tr.appendChild(cell('td', String(r.wins)));
    tr.appendChild(cell('td', String(r.losses)));
    tr.appendChild(cell('td', String(r.draws)));
    if (lbTable.rows[0].cells.length > 6) tr.appendChild(cell('td', r.winPercent + '%'));
    lbBody.appendChild(tr);
  });
  lbEmpty.hidden = data.top.length > 0;
  var players = data.totalPlayers
    ? tr(data.totalPlayers === 1 ? 'leaderboard.totalPlayers1' : 'leaderboard.totalPlayersN', { n: data.totalPlayers }, '{n} ranked player' + (data.totalPlayers === 1 ? '' : 's'))
    : '';
  var games = data.totalPlayers
    ? tr(data.totalGames === 1 ? 'leaderboard.totalGames1' : 'leaderboard.totalGamesN', { n: data.totalGames }, '{n} game' + (data.totalGames === 1 ? '' : 's') + ' played')
    : '';
  lbTotal.textContent = players && games ? players + ', ' + games : (players || games);
}

function drawMe(data) {
  if (!data.me) {
    lbMe.hidden = false;
    lbMe.textContent = tr('leaderboard.me.notRanked', null, 'You are not ranked yet. Play a competitive game to get on the board.');
    return;
  }
  var inTop = data.top.some(function (r) { return r.username === data.me.username; });
  lbMe.hidden = inTop;                 // already visible (and highlighted) in the table
  if (!inTop) lbMe.textContent = tr('leaderboard.me.yourRank', {
    rank: data.me.rank, elo: data.me.elo, wins: data.me.wins, losses: data.me.losses, draws: data.me.draws,
  }, 'Your rank: #{rank} with {elo} Elo ({wins}W {losses}L {draws}D)');
}

function drawRecent(data) {
  if (!lbRecent) return;
  lbRecent.textContent = '';
  data.recent.forEach(function (g) {
    var row = document.createElement('div');
    row.className = 'lb-game';
    var who = document.createElement('span');
    who.className = 'who';
    var b = cell('span', g.black, g.result === 'black' ? 'win' : '');
    var w = cell('span', g.white, g.result === 'white' ? 'win' : '');
    if (window.GomokuAvatar) who.appendChild(GomokuAvatar.render(g.black, g.blackAvatar, 'sm'));
    who.appendChild(b);
    who.appendChild(document.createTextNode(g.result === 'draw' ? ' ' + tr('leaderboard.drewWith', null, 'drew with') + ' ' : ' ' + tr('leaderboard.vs', null, 'vs') + ' '));
    if (window.GomokuAvatar) who.appendChild(GomokuAvatar.render(g.white, g.whiteAvatar, 'sm'));
    who.appendChild(w);
    row.appendChild(who);
    function sign(n) { return (n > 0 ? '+' : '') + n; }
    row.appendChild(cell('span', sign(g.blackDelta) + ' / ' + sign(g.whiteDelta), 'delta'));
    lbRecent.appendChild(row);
  });
  lbRecentEmpty.hidden = data.recent.length > 0;
}

function loadBoard() {
  return Promise.all([window.sessionReady, api('GET', '/api/leaderboard?limit=' + lbLimit)]).then(function (res) {
    var user = res[0], data = res[1];
    lbNote.textContent = '';
    drawTable(data, user && user.username);
    drawMe(data);
    drawRecent(data);
  }).catch(function (e) {
    lbNote.textContent = e.message;
  });
}

loadBoard();
setInterval(function () { if (!document.hidden) loadBoard(); }, 15000);
