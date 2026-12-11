// about.js: fills the "Who are we?" page with the people listed in workers.js.

(function () {
  'use strict';

  function tr(key, vars, fallback) {
    if (window.GomokuI18n) { var text = GomokuI18n.t(key, vars); if (text) return text; }
    var fb = fallback === undefined ? key : fallback;
    if (vars) fb = String(fb).replace(/\{(\w+)\}/g, function (w, n) { return vars[n] !== undefined ? String(vars[n]) : w; });
    return fb;
  }

  var container = document.getElementById('worker-grid');
  if (!container) return;

  var raw = window.GOMOKU_WORKERS || {};
  if (Array.isArray(raw)) raw = { Team: raw };

  function workerCard(worker) {
    if (!worker || typeof worker !== 'object') return null;
    var name = String(worker.name || '').trim();
    if (!name) return null;

    var card = document.createElement('article');
    card.className = 'worker-card';

    // everybody has the same plain profile picture, unless they have their own photo
    var avatar = document.createElement('img');
    avatar.className = 'worker-avatar';
    avatar.src = typeof worker.photo === 'string' && worker.photo ? worker.photo : 'assets/default-pfp.svg';
    avatar.alt = '';
    avatar.width = 72;
    avatar.height = 72;
    card.appendChild(avatar);

    var title = document.createElement('h2');
    title.textContent = name;
    card.appendChild(title);

    if (worker.role) {
      var role = document.createElement('p');
      role.className = 'worker-role';
      role.textContent = worker.role;
      card.appendChild(role);
    }

    if (worker.text) {
      var text = document.createElement('p');
      text.textContent = worker.text;
      card.appendChild(text);
    }

    return card;
  }

  container.innerHTML = '';
  container.hidden = false;

  // The four categories always get a card, even when nobody is listed yet.
  var CATEGORIES = ['Coders', 'Infrastructure', 'Cyber', 'IT Support'];
  var extras = Object.keys(raw).filter(function (name) { return CATEGORIES.indexOf(name) === -1; });

  CATEGORIES.concat(extras).forEach(function (category) {
    var list = Array.isArray(raw[category]) ? raw[category] : [];
    // alphabetical (Danish order, so Æ, Ø and Å come last)
    var people = list
      .map(function (entry) { return typeof entry === 'string' ? { name: entry } : entry; })
      .filter(function (p) { return p && typeof p === 'object' && String(p.name || '').trim(); })
      .sort(function (a, b) { return String(a.name).trim().localeCompare(String(b.name).trim(), 'da'); });
    var cards = people.map(workerCard).filter(Boolean);

    var group = document.createElement('section');
    group.className = 'worker-group';

    var heading = document.createElement('h2');
    heading.className = 'worker-group-title';
    heading.textContent = tr('about.category.' + category, null, category);
    group.appendChild(heading);

    if (cards.length) {
      var grid = document.createElement('div');
      grid.className = 'worker-grid';
      cards.forEach(function (card) { grid.appendChild(card); });
      group.appendChild(grid);
    } else {
      var empty = document.createElement('p');
      empty.className = 'worker-empty';
      empty.textContent = tr('about.noNames', null, 'No names yet.');
      group.appendChild(empty);
    }

    container.appendChild(group);
  });
})();
