// profile-card.js: the little player card that opens when a username is clicked in a match chat or the friend list.
//
//   GomokuProfileCard.open('alice');
//
// It asks the server for public information only (GET /api/profile/:username):
// Elo, rank, wins/losses/draws, tournament results and the latest ranked games.
// Needs api.js and avatar.js.

(function () {
  'use strict';

  function tr(key, vars, fallback) {
    if (window.GomokuI18n) { var text = GomokuI18n.t(key, vars); if (text) return text; }
    var fb = fallback === undefined ? key : fallback;
    if (vars) fb = String(fb).replace(/\{(\w+)\}/g, function (w, n) { return vars[n] !== undefined ? String(vars[n]) : w; });
    return fb;
  }

  var overlay = null;
  var openName = null;

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function close() {
    if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
    overlay = null;
    openName = null;
    document.removeEventListener('keydown', onKey);
  }

  function onKey(event) {
    if (event.key === 'Escape') close();
  }

  function day(at) {
    var d = new Date(at);
    return isNaN(d.getTime()) ? '' : d.toLocaleDateString();
  }

  function stat(label, value) {
    var box = el('div', 'profile-stat');
    box.appendChild(el('strong', '', String(value)));
    box.appendChild(el('span', '', label));
    return box;
  }

  var TOURNAMENT_TEXT = {
    champion: 'profile.tournament.champion',
    playing: 'profile.tournament.playing',
    waiting: 'profile.tournament.waiting',
    eliminated: 'profile.tournament.eliminated',
    joined: 'profile.tournament.joined',
  };

  function tournamentRow(entry) {
    var row = el('div', 'profile-tourney ' + entry.result);
    var text = el('div', 'profile-tourney-text');
    text.appendChild(el('span', 'profile-tourney-name', entry.name));
    var labelKey = TOURNAMENT_TEXT[entry.result];
    var sub = labelKey ? tr(labelKey, null, entry.result) : entry.result;
    if (entry.round) sub += ' \u00b7 ' + entry.round;
    text.appendChild(el('small', 'profile-tourney-sub', sub + ' \u00b7 ' + entry.size + ' ' + tr('profile.players', null, 'players')));
    row.appendChild(text);
    if (entry.champion) row.appendChild(el('span', 'profile-tourney-medal', '\uD83C\uDFC6'));
    return row;
  }

  function gameRow(game, me) {
    var row = el('div', 'profile-game ' + game.result);
    var letter = game.result === 'win' ? tr('profile.wins', null, 'W') : game.result === 'loss' ? tr('profile.losses', null, 'L') : tr('profile.draws', null, 'D');
    row.appendChild(el('span', 'profile-game-result', letter));
    var text = el('div', 'profile-game-text');
    text.appendChild(el('span', '', me + ' ' + tr('profile.vs', null, 'vs') + ' ' + game.opponent));
    text.appendChild(el('small', '', day(game.at)));
    row.appendChild(text);
    row.appendChild(el('span', 'profile-game-delta', (game.delta > 0 ? '+' : '') + game.delta));
    return row;
  }

  function draw(data) {
    var card = el('div', 'profile-card');
    var name = data.user.username;

    var head = el('div', 'profile-head');
    if (window.GomokuAvatar) head.appendChild(GomokuAvatar.render(name, data.user.avatar, 'xl'));
    var who = el('div', 'profile-who');

    var titleRow = el('div', 'profile-title-row');
    titleRow.appendChild(el('h2', 'profile-name', name));
    titleRow.appendChild(el('span', 'profile-online ' + (data.user.online ? 'on' : 'off'),
      data.user.online ? tr('profile.online', null, 'Online') : tr('profile.offline', null, 'Offline')));
    who.appendChild(titleRow);

    var eloRow = el('div', 'profile-elo-row');
    eloRow.appendChild(el('strong', 'profile-elo', String(data.rating.elo)));
    eloRow.appendChild(el('span', 'profile-elo-label', tr('profile.elo', null, 'Elo')));
    if (data.rating.rank) {
      eloRow.appendChild(el('span', 'profile-rank', tr('profile.rank', { rank: data.rating.rank, total: data.rating.totalPlayers }, '#{rank} of {total}')));
    }
    who.appendChild(eloRow);
    head.appendChild(who);

    var closeBtn = el('button', 'profile-close', '\u2715');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', tr('profile.close', null, 'Close profile'));
    closeBtn.onclick = close;
    head.appendChild(closeBtn);
    card.appendChild(head);

    var stats = el('div', 'profile-stats');
    stats.appendChild(stat(tr('profile.winsLabel', null, 'Wins'), data.rating.wins));
    stats.appendChild(stat(tr('profile.lossesLabel', null, 'Losses'), data.rating.losses));
    stats.appendChild(stat(tr('profile.drawsLabel', null, 'Draws'), data.rating.draws));
    stats.appendChild(stat(tr('profile.winPct', null, 'Win rate'), data.rating.games ? data.rating.winPercent + '%' : '\u2014'));
    card.appendChild(stats);

    var tSection = el('section', 'profile-section');
    var tTitle = el('h3', 'profile-section-title', '\uD83C\uDFC6 ' + tr('profile.tournaments', null, 'Tournaments'));
    if (data.tournaments.championships) {
      tTitle.appendChild(el('span', 'profile-section-badge', data.tournaments.championships + ' won'));
    }
    tSection.appendChild(tTitle);
    if (!data.tournaments.entries.length) {
      tSection.appendChild(el('p', 'profile-empty', tr('profile.noTournaments', null, 'No tournaments yet.')));
    } else {
      data.tournaments.entries.forEach(function (entry) { tSection.appendChild(tournamentRow(entry)); });
    }
    card.appendChild(tSection);

    var gSection = el('section', 'profile-section');
    gSection.appendChild(el('h3', 'profile-section-title', tr('profile.recentGames', null, 'Recent ranked games')));
    if (!data.rating.recent.length) {
      gSection.appendChild(el('p', 'profile-empty', data.rating.games ? tr('profile.noGamesSaved', null, 'No recent games saved.') : tr('profile.noGames', null, 'No ranked games yet.')));
    } else {
      data.rating.recent.forEach(function (game) { gSection.appendChild(gameRow(game, name)); });
    }
    card.appendChild(gSection);

    return card;
  }

  function open(username) {
    if (!username || openName === username) return;
    close();
    openName = username;

    overlay = el('div', 'profile-backdrop');
    overlay.onclick = function (event) { if (event.target === overlay) close(); };

    var loading = el('div', 'profile-card');
    loading.appendChild(el('p', 'profile-loading', tr('profile.loading', { name: username }, 'Loading {name}\u2026')));
    var cancel = el('button', 'profile-close', '\u2715');
    cancel.type = 'button';
    cancel.setAttribute('aria-label', tr('profile.close', null, 'Close profile'));
    cancel.onclick = close;
    loading.appendChild(cancel);
    overlay.appendChild(loading);
    document.body.appendChild(overlay);
    document.addEventListener('keydown', onKey);

    api('GET', '/api/profile/' + encodeURIComponent(username)).then(function (data) {
      if (!overlay || openName !== username) return;   // closed while loading
      overlay.replaceChild(draw(data), loading);
    }).catch(function (e) {
      if (!overlay || openName !== username) return;
      loading.textContent = '';
      loading.appendChild(el('p', 'profile-error', e.message));
      var retry = el('button', 'profile-error-close', tr('common.close', null, 'Close'));
      retry.type = 'button';
      retry.onclick = close;
      loading.appendChild(retry);
    });
  }

  window.GomokuProfileCard = { open: open, close: close };
})();
