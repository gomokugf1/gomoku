// admin.js: the Admin tab - everything the server keeps, in simple tables.
//
// Only admins and the owner see it (the tab stays hidden for everybody else).
// It is read-only; moderation actions are in the Account dialog.

(function () {
  'use strict';

  var tab = document.getElementById('tab-admin');
  var dataEl = document.getElementById('admin-data');
  var noteEl = document.getElementById('admin-note');

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function when(value) {
    var d = new Date(value);
    return isNaN(d.getTime()) ? String(value) : d.toLocaleString();
  }

  function short(value) {
    if (value === null || value === undefined || value === '') return '-';
    return String(value);
  }

  function table(title, headers, rows) {
    var box = el('div', 'admin-table-block');
    box.appendChild(el('h3', 'admin-table-title', title + ' (' + rows.length + ')'));
    if (!rows.length) {
      box.appendChild(el('p', 'note', 'Empty.'));
      return box;
    }
    var scroll = el('div', 'admin-table-scroll');
    var t = el('table', 'admin-table');
    var thead = el('thead');
    var headRow = el('tr');
    headers.forEach(function (h) { headRow.appendChild(el('th', '', h)); });
    thead.appendChild(headRow);
    t.appendChild(thead);
    var tbody = el('tbody');
    rows.forEach(function (cells) {
      var row = el('tr');
      cells.forEach(function (cell) { row.appendChild(el('td', '', short(cell))); });
      tbody.appendChild(row);
    });
    t.appendChild(tbody);
    scroll.appendChild(t);
    box.appendChild(scroll);
    return box;
  }

  function render(data) {
    dataEl.innerHTML = '';

    dataEl.appendChild(table('Accounts',
      ['Username', 'Created'],
      data.accounts.map(function (u) { return [u.username, u.created ? when(u.created) : '-']; })));

    dataEl.appendChild(table('Ranked ratings',
      ['Rank', 'Player', 'Elo', 'Wins', 'Losses', 'Draws'],
      data.ratings.map(function (r) { return [r.rank, r.username, r.elo, r.wins, r.losses, r.draws]; })));

    dataEl.appendChild(table('Latest ranked games',
      ['When', 'Black', 'White', 'Result'],
      data.rankedGames.map(function (g) {
        return [when(g.at), g.black, g.white, g.result === 'draw' ? 'draw' : g.result === 'black' ? g.black + ' won' : g.white + ' won'];
      })));

    var pairs = [];
    var seen = {};
    Object.keys(data.friends.friends).forEach(function (a) {
      data.friends.friends[a].forEach(function (b) {
        var key = [a, b].sort().join('|');
        if (seen[key]) return;
        seen[key] = true;
        pairs.push([data.friends.names[a] || a, data.friends.names[b] || b]);
      });
    });
    dataEl.appendChild(table('Friendships', ['Player', 'Friend'], pairs));

    dataEl.appendChild(table('Friend requests', ['From', 'To', 'When'],
      data.friends.requests.map(function (r) { return [r.from, r.to, when(r.at)]; })));

    dataEl.appendChild(table('Profile pictures', ['Player', 'Picture'],
      Object.keys(data.profiles).map(function (k) { return [k, data.profiles[k].id]; })));

    dataEl.appendChild(table('Muted players', ['Player', 'Until', 'By', 'Reason'],
      Object.keys(data.moderation.muted).map(function (k) {
        var m = data.moderation.muted[k];
        return [k, m.until ? when(m.until) : 'forever', m.by, m.reason];
      })));

    dataEl.appendChild(table('Banned players', ['Player', 'By', 'Reason'],
      Object.keys(data.moderation.banned).map(function (k) {
        var b = data.moderation.banned[k];
        return [k, b.by, b.reason];
      })));

    dataEl.appendChild(table('Feedback', ['Kind', 'From', 'Text', 'Status'],
      data.feedback.map(function (f) { return [f.kind, f.username, f.text, f.status]; })));

    dataEl.appendChild(table('News', ['Title', 'Text', 'When'],
      data.news.map(function (n) { return [n.title, n.text, when(n.at)]; })));
  }

  function load() {
    return api('GET', '/api/admin-data').then(render).catch(function (e) {
      noteEl.textContent = e.message;
    });
  }

  // ---------- ANNOUNCEMENT, MAINTENANCE, RESTART ----------

  var siteTitle = document.getElementById('site-title');
  var sitePreset = document.getElementById('site-title-preset');
  var siteDuration = document.getElementById('site-duration');
  var siteText = document.getElementById('site-text');
  var sitePost = document.getElementById('site-post');
  var siteClear = document.getElementById('site-clear');
  var siteMaintenance = document.getElementById('site-maintenance');
  var siteRestart = document.getElementById('site-restart');
  var siteStatusLine = document.getElementById('site-status-line');
  var siteNote = document.getElementById('site-note');
  var siteState = null;
  var PRESETS = ['Announcement', 'Update', 'Maintenance', 'Event'];

  // The title is either one of the presets or anything you type ("custom").
  function applyPreset() {
    var custom = sitePreset.value === 'custom';
    siteTitle.disabled = !custom;
    if (!custom) siteTitle.value = sitePreset.value;
  }
  sitePreset.onchange = applyPreset;
  applyPreset();

  function siteFail(e) { siteNote.className = 'note error'; siteNote.textContent = e.message; }
  function siteGood(text) { siteNote.className = 'note ok'; siteNote.textContent = text; }

  function paintSite(data) {
    siteState = data;
    var m = data.maintenance || {};
    var running = m.runningMatches || 0;
    siteStatusLine.textContent = (m.on ? 'Maintenance is ON' : 'Online') + ' \u00b7 ' +
      running + (running === 1 ? ' match running' : ' matches running');
    siteMaintenance.textContent = m.on ? 'Turn maintenance OFF' : 'Turn maintenance ON';
    siteRestart.disabled = !(m.on && running === 0);
    siteRestart.title = !m.on ? 'Turn maintenance on first'
      : running ? 'Wait until the running games are over' : 'Restart now';
    if (data.announcement) {
      var title = data.announcement.title || '';
      sitePreset.value = PRESETS.indexOf(title) !== -1 ? title : (title ? 'custom' : 'Announcement');
      applyPreset();
      if (sitePreset.value === 'custom') siteTitle.value = title;
      siteText.value = data.announcement.text || '';
    }
  }

  function loadSite() {
    return api('GET', '/api/site-status').then(paintSite).catch(siteFail);
  }

  sitePost.onclick = function () {
    var title = sitePreset.value === 'custom' ? siteTitle.value : sitePreset.value;
    api('POST', '/api/site/announce', { title: title, text: siteText.value, seconds: Number(siteDuration.value) || 0 })
      .then(function (data) { paintSite(data); siteGood('Announcement posted - everybody sees it now.'); })
      .catch(siteFail);
  };

  siteClear.onclick = function () {
    api('POST', '/api/site/announce', { title: '', text: '' }).then(function (data) {
      paintSite(data);
      sitePreset.value = 'Announcement';
      applyPreset();
      siteDuration.value = '0';
      siteText.value = '';
      siteGood('Announcement cleared.');
    }).catch(siteFail);
  };

  siteMaintenance.onclick = function () {
    var on = !(siteState && siteState.maintenance && siteState.maintenance.on);
    api('POST', '/api/site/maintenance', { on: on }).then(function (data) {
      paintSite(data);
      siteGood(on ? 'Maintenance ON: nobody can start a new game.' : 'Maintenance OFF: the site is open again.');
    }).catch(siteFail);
  };

  siteRestart.onclick = function () {
    if (siteRestart.dataset.sure !== '1') {
      siteRestart.dataset.sure = '1';
      siteRestart.textContent = 'Sure?';
      setTimeout(function () {
        if (!siteRestart.isConnected) return;
        siteRestart.dataset.sure = '';
        siteRestart.textContent = 'Restart now';
      }, 3000);
      return;
    }
    siteRestart.disabled = true;
    api('POST', '/api/site/restart').then(function (data) {
      siteGood(data.mode === 'process'
        ? 'Restarting the server (a backup was made). The page will work again in a moment.'
        : 'Restarted and cleared (no pm2/systemd found). A backup was made.');
      if (data.mode !== 'process') setTimeout(function () { window.location.reload(); }, 900);
    }).catch(function (e) { siteFail(e); siteRestart.disabled = false; });
  };

  setInterval(function () {
    if (!document.hidden && !tab.hidden) loadSite();
  }, 3000);

  window.sessionReady.then(function () {
    return api('GET', '/api/account');
  }).then(function (me) {
    if (!me.admin) return;
    tab.hidden = false;
    load();
    loadSite();
  }).catch(function () { /* not logged in: session.js moves the page */ });
})();
