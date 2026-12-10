// rules-dialog.js: the "Rules" pop-up. Every button with the attribute data-rules opens it.
// (Used on the lobby and the game page.)

(function () {
  'use strict';

  var SECTIONS = [
    { title: 'The goal', items: [
      'Place your stones on the board and be the first to get five (or more) of your colour in a row.',
    ] },
    { title: 'How a game works', items: [
      'The board has 19 × 19 squares. A stone goes on a square and stays there: no moves can be taken back.',
      'One player plays Black, the other White. Players take turns, one stone per turn.',
      'The host decides in the lobby who makes the first move and which colour that player gets. With "Random" the game flips a coin.',
      'The game is a draw if all 361 squares are full and nobody has five in a row.',
    ] },
    { title: 'Winning', items: [
      'Five stones in a row win: horizontally, vertically or diagonally.',
      'Six or more in a row also win (there are no special restrictions for Black).',
      'If a player leaves a running game, the other player wins.',
    ] },
    { title: 'Timer', items: [
      'The timer counts up from 00:00 when the first move may be made (after the coin flip) and stops when the game ends.',
      'It is only there to show how long the game takes. There is no time limit for a move.',
      'The host can switch the timer off in the lobby.',
    ] },
    { title: 'Settings and restart', items: [
      'Only the host can change the settings. The other player can see them but not change them.',
      'Settings are locked as soon as the game starts.',
      'Restart needs both players to press the button. The same settings are used (with "Random", the coin is flipped again).',
    ] },
  ];

  var dialog = document.createElement('dialog');
  dialog.id = 'rules-dialog';

  var head = document.createElement('div');
  head.className = 'rules-head';
  var title = document.createElement('h2');
  title.textContent = 'Rules: Five in a Row';
  var closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.textContent = 'Close';
  head.appendChild(title);
  head.appendChild(closeBtn);
  dialog.appendChild(head);

  var body = document.createElement('div');
  body.className = 'rules-body';
  SECTIONS.forEach(function (section) {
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
  dialog.appendChild(body);
  document.body.appendChild(dialog);

  function open() {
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
})();
