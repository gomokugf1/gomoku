// drag-layout.js: reorder the cards of the matchmaking page by dragging them.
//
// Every container with data-sortable="<name>" holds cards with data-card="<id>".
// A card is picked up with the mouse (buttons, inputs, links inside it stay
// clickable), the other cards slide out of the way, and the dropped order is saved
// in localStorage so the page keeps the layout next time.
//
// Touch screens keep their normal scrolling (a finger drag is not a card drag).

(function () {
  'use strict';

  var SAVE_PREFIX = 'gomoku:cardOrder:';
  var INTERACTIVE = 'button, a, input, select, textarea, label, [contenteditable="true"], [draggable="true"], .chat-messages';
  var THRESHOLD = 4;      // px the pointer must move before it becomes a drag
  var SNAP_MS = 200;

  var drag = null;       // { card, container, placeholder, startRect, startX, startY, active, originalStyle }

  function cardsOf(container) {
    return Array.prototype.filter.call(container.children, function (node) {
      return node.nodeType === 1 && node.hasAttribute('data-card');
    });
  }

  // ---------- SAVING / RESTORING ----------

  function storageKey(container) {
    return SAVE_PREFIX + container.getAttribute('data-sortable');
  }

  function saveOrder(container) {
    try {
      var ids = cardsOf(container).map(function (card) { return card.getAttribute('data-card'); });
      localStorage.setItem(storageKey(container), JSON.stringify(ids));
    } catch (e) { /* private mode: the page just forgets the layout */ }
  }

  function restoreOrder(container) {
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem(storageKey(container)) || 'null'); } catch (e) { saved = null; }
    if (!Array.isArray(saved)) return;
    var cards = cardsOf(container);
    var rank = function (card) {
      var i = saved.indexOf(card.getAttribute('data-card'));
      return i === -1 ? saved.length : i;
    };
    cards.sort(function (a, b) { return rank(a) - rank(b); });  // stable: unknown cards keep their order
    cards.forEach(function (card) { container.appendChild(card); });
  }

  // ---------- FLIP: let the other cards glide to their new place ----------

  function flip(container, mutate) {
    var cards = cardsOf(container).filter(function (card) { return !drag || card !== drag.card; });
    var before = cards.map(function (card) { return card.getBoundingClientRect(); });
    mutate();
    cards.forEach(function (card, i) {
      var now = card.getBoundingClientRect();
      var dx = before[i].left - now.left;
      var dy = before[i].top - now.top;
      if (!dx && !dy) return;
      card.style.transition = 'none';
      card.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
      void card.offsetWidth;                                  // apply the start position
      card.style.transition = 'transform ' + SNAP_MS + 'ms cubic-bezier(0.2, 0.9, 0.3, 1)';
      card.style.transform = '';
      // Do not leave the transition behind: the next drag of this card must follow
      // the pointer instantly, not lag 180 ms behind it.
      setTimeout(function () {
        if (card.classList.contains('drag-card-active')) return;
        card.style.transition = '';
      }, SNAP_MS + 60);
    });
  }

  // ---------- THE DRAG ----------

  function beginDrag(event) {
    var card = drag.card;
    var rect = drag.startRect;

    drag.active = true;
    drag.placeholder = document.createElement('div');
    drag.placeholder.className = 'drag-placeholder';
    drag.placeholder.style.height = rect.height + 'px';
    card.parentNode.insertBefore(drag.placeholder, card);

    card.classList.add('drag-card-active');
    card.style.transition = 'none';           // follow the pointer exactly (no leftover snap transition)
    card.style.transformOrigin = (drag.startX - rect.left) + 'px ' + (drag.startY - rect.top) + 'px';
    card.style.left = rect.left + 'px';
    card.style.top = rect.top + 'px';
    card.style.width = rect.width + 'px';
    card.style.height = rect.height + 'px';
    card.style.transform = 'translate(0px, 0px) scale(1.02)';

    document.body.classList.add('dragging-card');
    event.preventDefault();
  }

  function movePlaceholder(y) {
    var container = drag.container;
    var others = cardsOf(container).filter(function (card) { return card !== drag.card; });
    var index = others.length;
    for (var i = 0; i < others.length; i++) {
      var rect = others[i].getBoundingClientRect();
      if (y < rect.top + rect.height / 2) { index = i; break; }
    }
    var current = others.filter(function (card) {
      return card.compareDocumentPosition(drag.placeholder) & Node.DOCUMENT_POSITION_FOLLOWING;
    }).length;
    if (index === current) return;

    flip(container, function () {
      if (index >= others.length) container.appendChild(drag.placeholder);
      else container.insertBefore(drag.placeholder, others[index]);
    });
  }

  function onMove(event) {
    if (!drag) return;
    if (!drag.active) {
      if (Math.abs(event.clientX - drag.startX) + Math.abs(event.clientY - drag.startY) < THRESHOLD) return;
      beginDrag(event);
    }
    event.preventDefault();
    drag.card.style.transform = 'translate(' + (event.clientX - drag.startX) + 'px,' + (event.clientY - drag.startY) + 'px) scale(1.02)';
    movePlaceholder(event.clientY);
  }

  function finishDrag() {
    var card = drag.card;
    var placeholder = drag.placeholder;
    var target = placeholder.getBoundingClientRect();
    var finalX = target.left - drag.startRect.left;
    var finalY = target.top - drag.startRect.top;

    var done = false;
    function after(event) {
      if (event && event.type === 'transitionend' && (event.target !== card || event.propertyName !== 'transform')) return;
      if (done) return;
      done = true;
      card.removeEventListener('transitionend', after);
      placeholder.parentNode.insertBefore(card, placeholder);
      placeholder.remove();
      card.classList.remove('drag-card-active');
      // Remove exactly what the drag added (never restore an old leftover).
      card.style.transition = '';
      card.style.transform = '';
      card.style.transformOrigin = '';
      card.style.left = '';
      card.style.top = '';
      card.style.width = '';
      card.style.height = '';
      document.body.classList.remove('dragging-card');
      saveOrder(drag.container);
      drag = null;
    }

    card.style.transition = 'transform ' + SNAP_MS + 'ms cubic-bezier(0.2, 0.9, 0.3, 1)';
    card.style.transform = 'translate(' + finalX + 'px,' + finalY + 'px) scale(1)';
    card.addEventListener('transitionend', after);
    setTimeout(after, SNAP_MS + 80);   // transitionend is not guaranteed
  }

  function onUp() {
    document.removeEventListener('pointermove', onMove);
    document.removeEventListener('pointerup', onUp);
    document.removeEventListener('pointercancel', onUp);
    if (!drag) return;
    if (!drag.active) { drag = null; return; }
    finishDrag();
  }

  function onDown(event) {
    if (event.pointerType === 'touch') return;            // keep touch scrolling
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    var container = event.currentTarget;
    var target = event.target;
    var card = target.closest ? target.closest('[data-card]') : null;
    if (!card || card.parentNode !== container) return;
    if (target.closest(INTERACTIVE)) return;              // buttons, inputs, chat... stay usable
    drag = {
      card: card,
      container: container,
      placeholder: null,
      startRect: card.getBoundingClientRect(),
      startX: event.clientX,
      startY: event.clientY,
      active: false,
      originalStyle: '',
    };
    event.preventDefault();
    try { container.setPointerCapture(event.pointerId); } catch (e) { /* not all targets can */ }
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onUp);
  }

  // ---------- SET UP ----------

  var originalOrder = new Map();   // the order written in the HTML, for the reset button

  Array.prototype.forEach.call(document.querySelectorAll('[data-sortable]'), function (container) {
    originalOrder.set(container, cardsOf(container).slice());
    restoreOrder(container);
    container.addEventListener('pointerdown', onDown);
  });

  // Put every card back where the HTML had it and forget the saved layout.
  var resetButton = document.getElementById('reset-layout');
  if (resetButton) {
    resetButton.onclick = function () {
      Array.prototype.forEach.call(document.querySelectorAll('[data-sortable]'), function (container) {
        try { localStorage.removeItem(storageKey(container)); } catch (e) { /* private mode */ }
        var cards = originalOrder.get(container) || [];
        flip(container, function () {
          cards.forEach(function (card) { container.appendChild(card); });
        });
      });
    };
  }
})();
