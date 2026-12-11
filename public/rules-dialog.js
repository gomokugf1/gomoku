// rules-dialog.js: the "Rules" pop-up. Every button with the attribute data-rules opens it.
// (Used on the lobby and the game page.)

(function () {
  'use strict';

  function tr(key, vars, fallback) {
    if (window.GomokuI18n) { var text = GomokuI18n.t(key, vars); if (text) return text; }
    var fb = fallback === undefined ? key : fallback;
    if (vars) fb = String(fb).replace(/\{(\w+)\}/g, function (w, n) { return vars[n] !== undefined ? String(vars[n]) : w; });
    return fb;
  }

  function sections() {
    return [
      { title: tr('rules.goalTitle', null, 'The goal'), items: [
        tr('rules.goal1', null, 'Place your stones on the board and be the first to get five (or more) of your colour in a row.'),
      ] },
      { title: tr('rules.howTitle', null, 'How a game works'), items: [
        tr('rules.how1', null, 'The board has 19 × 19 squares. A stone goes on a square and stays there: no moves can be taken back.'),
        tr('rules.how2', null, 'One player plays Black, the other White. Players take turns, one stone per turn.'),
        tr('rules.how3', null, 'The host decides in the lobby who makes the first move and which colour that player gets. With "Random" the game flips a coin.'),
        tr('rules.how4', null, 'The game is a draw if all 361 squares are full and nobody has five in a row.'),
      ] },
      { title: tr('rules.winTitle', null, 'Winning'), items: [
        tr('rules.win1', null, 'Five stones in a row win: horizontally, vertically or diagonally.'),
        tr('rules.win2', null, 'Six or more in a row also win (there are no special restrictions for Black).'),
        tr('rules.win3', null, 'If a player leaves a running game, the other player wins.'),
      ] },
      { title: tr('rules.timerTitle', null, 'Timer'), items: [
        tr('rules.timer1', null, 'The timer counts up from 00:00 when the first move may be made (after the coin flip) and stops when the game ends.'),
        tr('rules.timer2', null, 'It is only there to show how long the game takes. There is no time limit for a move.'),
        tr('rules.timer3', null, 'The host can switch the timer off in the lobby.'),
      ] },
      { title: tr('rules.settingsTitle', null, 'Settings and restart'), items: [
        tr('rules.settings1', null, 'Only the host can change the settings. The other player can see them but not change them.'),
        tr('rules.settings2', null, 'Settings are locked as soon as the game starts.'),
        tr('rules.settings3', null, 'Restart needs both players to press the button. The same settings are used (with "Random", the coin is flipped again).'),
      ] },
    ];
  }

  var dialog = document.createElement('dialog');
  dialog.id = 'rules-dialog';

  var head = document.createElement('div');
  head.className = 'rules-head';
  var title = document.createElement('h2');
  var closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  head.appendChild(title);
  head.appendChild(closeBtn);
  dialog.appendChild(head);

  var body = document.createElement('div');
  body.className = 'rules-body';
  dialog.appendChild(body);
  document.body.appendChild(dialog);

  function build() {
    title.textContent = tr('rules.title', null, 'Rules: Five in a Row');
    closeBtn.textContent = tr('rules.close', null, 'Close');
    body.innerHTML = '';
    sections().forEach(function (section) {
      var h = document.createElement('h3');
      h.textContent = section.title;
      body.appendChild(h);
      var ul = document.createElement('ul');
      section.items.forEach(function (text) {
        var li = document.createElement('li');
        li.textContent = text;
        ul.appendChild(li);
      });
      body.appendChild(ul);
    });
  }

  function open() {
    build();   // re-translate each time it opens
    if (typeof dialog.showModal === 'function') { if (!dialog.open) dialog.showModal(); }
    else dialog.setAttribute('open', '');
  }
  function close() {
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
  }

  closeBtn.onclick = close;
  dialog.addEventListener('click', function (e) { if (e.target === dialog) close(); }); // click outside = close

  Array.prototype.forEach.call(document.querySelectorAll('[data-rules]'), function (btn) {
    btn.onclick = open;
  });

  build();
})();
