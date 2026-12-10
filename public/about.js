// about.js: fills the "Who are we?" page with the people listed in workers.js.

(function () {
  'use strict';

  var grid = document.getElementById('worker-grid');
  if (!grid) return;

  var workers = (window.GOMOKU_WORKERS || []).filter(function (worker) {
    return worker && typeof worker.name === 'string' && worker.name.trim();
  });

  // Nobody added yet: keep the general role cards from about.html.
  if (!workers.length) return;

  grid.innerHTML = '';
  workers.forEach(function (worker) {
    var name = worker.name.trim();

    var card = document.createElement('article');
    card.className = 'worker-card';

    var avatar = document.createElement('span');
    avatar.className = 'worker-avatar';
    avatar.textContent = name.charAt(0).toUpperCase();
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

    grid.appendChild(card);
  });
})();
