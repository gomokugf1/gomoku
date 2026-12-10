// feedback.js: the Feedback tab.
//
// Players send ideas, bug reports and "add/remove this" notes and see what others
// asked for - without names. Admins get the username and can mark entries done or
// hide them (the server decides; this page only draws).

(function () {
  'use strict';

  var form = document.getElementById('feedback-form');
  var kindEl = document.getElementById('feedback-kind');
  var textEl = document.getElementById('feedback-text');
  var noteEl = document.getElementById('feedback-note');
  var listEl = document.getElementById('feedback-list');
  var emptyEl = document.getElementById('feedback-empty');

  var isAdmin = false;

  var LABELS = { bug: 'Broken', add: 'Add', remove: 'Remove', other: 'Idea' };

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function note(text, isError) {
    noteEl.textContent = text || '';
    noteEl.className = isError ? 'note error' : 'note ok';
  }

  function timeAgo(ms) {
    var s = Math.max(0, Math.floor(ms / 1000));
    if (s < 60) return 'just now';
    var m = Math.floor(s / 60);
    if (m < 60) return m + ' min ago';
    var h = Math.floor(m / 60);
    if (h < 24) return h + ' h ago';
    return Math.floor(h / 24) + ' d ago';
  }

  function setStatus(id, status) {
    api('POST', '/api/feedback/' + encodeURIComponent(id) + '/status', { status: status })
      .then(load)
      .catch(function (e) { note(e.message, true); });
  }

  function drawItem(item) {
    var box = el('div', 'feedback-item ' + item.kind + (item.status !== 'open' ? ' ' + item.status : ''));
    var head = el('div', 'feedback-head');
    head.appendChild(el('span', 'feedback-kind ' + item.kind, LABELS[item.kind] || item.kind));
    if (item.username) head.appendChild(el('span', 'feedback-who', item.username));
    head.appendChild(el('span', 'feedback-when', timeAgo(Date.now() - item.at)));
    if (item.status !== 'open') head.appendChild(el('span', 'feedback-status', item.status));
    box.appendChild(head);
    box.appendChild(el('p', 'feedback-text', item.text));

    if (isAdmin) {
      var actions = el('div', 'feedback-actions');
      var done = el('button', 'tiny ghost', item.status === 'done' ? 'Reopen' : 'Done');
      done.type = 'button';
      done.onclick = function () { setStatus(item.id, item.status === 'done' ? 'open' : 'done'); };
      actions.appendChild(done);
      if (item.status !== 'hidden') {
        var hide = el('button', 'tiny ghost danger', 'Hide');
        hide.type = 'button';
        hide.onclick = function () { setStatus(item.id, 'hidden'); };
        actions.appendChild(hide);
      }
      box.appendChild(actions);
    }
    return box;
  }

  function draw(items) {
    listEl.innerHTML = '';
    emptyEl.hidden = items.length > 0;
    items.forEach(function (item) { listEl.appendChild(drawItem(item)); });
  }

  function load() {
    return api('GET', '/api/feedback').then(function (data) {
      isAdmin = Boolean(data.admin);
      draw(data.items || []);
    }).catch(function (e) {
      if (e.status !== 401) note(e.message, true);
    });
  }

  form.onsubmit = function (event) {
    event.preventDefault();
    var text = textEl.value.trim();
    if (!text) { note('Write something first.', true); return; }
    var submit = form.querySelector('button[type="submit"]');
    submit.disabled = true;
    api('POST', '/api/feedback', { kind: kindEl.value, text: text }).then(function () {
      textEl.value = '';
      note('Thanks! It is on the list.');
      load();
    }).catch(function (e) {
      note(e.message, true);
    }).then(function () { submit.disabled = false; });
  };

  window.sessionReady.then(load).catch(function () {});
  setInterval(function () { if (!document.hidden) load(); }, 10000);
})();
