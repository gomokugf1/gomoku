// winner.js: the win popup.
//   showWinPopup({ name: 'Anna', sub: 'optional text', buttons: [{ text: 'Play again', main: true, onClick: fn }] })
//   closeWinPopup()
// Used by local.js and game.js. Needs winner.css.

(function () {
  'use strict';

  var overlay = null;
  var keyHandler = null;
  var COLORS = ['#e2a84b', '#ffd877', '#f66', '#7fe07f', '#6cb8ff', '#fff', '#d98cff'];

  function closeWinPopup() {
    if (!overlay) return;
    var el = overlay;
    overlay = null;
    if (keyHandler) { document.removeEventListener('keydown', keyHandler); keyHandler = null; }
    el.classList.add('closing');
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 250);
  }

  function addConfetti(parent) {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    for (var i = 0; i < 70; i++) {
      var piece = document.createElement('span');
      piece.className = 'confetti';
      piece.style.left = (Math.random() * 100) + '%';
      piece.style.background = COLORS[i % COLORS.length];
      piece.style.animationDuration = (2.6 + Math.random() * 2.4) + 's';
      piece.style.animationDelay = (Math.random() * 1.2) + 's';
      piece.style.setProperty('--drift', (Math.random() * 240 - 120) + 'px');
      piece.style.setProperty('--spin', (360 + Math.random() * 720) + 'deg');
      parent.appendChild(piece);
    }
  }

  function showWinPopup(options) {
    closeWinPopup();

    var el = document.createElement('div');
    el.className = 'win-overlay';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-labelledby', 'win-title');

    var card = document.createElement('div');
    card.className = 'win-card';

    var trophy = document.createElement('div');
    trophy.className = 'win-trophy';
    trophy.textContent = '🏆';

    var title = document.createElement('h2');
    title.id = 'win-title';
    title.className = 'win-title';
    title.textContent = 'Congratulations, ' + options.name + '!';   // textContent: names can never inject HTML

    var sub = document.createElement('p');
    sub.className = 'win-sub';
    sub.textContent = options.sub || (options.name + ' got five in a row and won the game.');

    var buttons = document.createElement('div');
    buttons.className = 'win-buttons';

    var list = options.buttons && options.buttons.length ? options.buttons : [];
    list.push({ text: 'Close' });
    var firstMain = null;
    list.forEach(function (b, i) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = b.text;
      if (b.main) { btn.className = 'win-main'; firstMain = firstMain || btn; }
      btn.onclick = function () { closeWinPopup(); if (b.onClick) b.onClick(); };
      buttons.appendChild(btn);
    });

    card.appendChild(trophy);
    card.appendChild(title);
    card.appendChild(sub);
    card.appendChild(buttons);
    el.appendChild(card);
    addConfetti(el);

    // click on the dark background closes it; Escape too
    el.addEventListener('click', function (e) { if (e.target === el) closeWinPopup(); });
    keyHandler = function (e) { if (e.key === 'Escape') closeWinPopup(); };
    document.addEventListener('keydown', keyHandler);

    document.body.appendChild(el);
    overlay = el;
    (firstMain || buttons.lastChild).focus();
  }

  window.showWinPopup = showWinPopup;
  window.closeWinPopup = closeWinPopup;
})();
