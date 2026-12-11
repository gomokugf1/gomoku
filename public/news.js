// news.js: the News tab ("What's new").
//
// Everybody reads the notes the owner published. The owner (OWNER_USERS in .env)
// also gets a small form to publish and delete them. The owner's name is never
// shown - the server does not even return it.

(function () {
  'use strict';

  function tr(key, vars, fallback) {
    if (window.GomokuI18n) { var text = GomokuI18n.t(key, vars); if (text) return text; }
    var fb = fallback === undefined ? key : fallback;
    if (vars) fb = String(fb).replace(/\{(\w+)\}/g, function (w, n) { return vars[n] !== undefined ? String(vars[n]) : w; });
    return fb;
  }

  var listEl = document.getElementById('news-list');
  var emptyEl = document.getElementById('news-empty');
  var form = document.getElementById('news-form');
  var titleEl = document.getElementById('news-title');
  var textEl = document.getElementById('news-text');
  var noteEl = document.getElementById('news-note');

  var canPublish = false;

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

  function day(at) {
    var d = new Date(at);
    return isNaN(d.getTime()) ? '' : d.toLocaleDateString();
  }

  function removeItem(id, button) {
    if (button.dataset.sure !== '1') {
      button.dataset.sure = '1';
      button.textContent = tr('news.sure', null, 'Sure?');
      setTimeout(function () {
        if (!button.isConnected) return;
        button.dataset.sure = '';
        button.textContent = tr('news.delete', null, 'Delete');
      }, 3000);
      return;
    }
    api('POST', '/api/changelog/' + encodeURIComponent(id) + '/delete')
      .then(load)
      .catch(function (e) { note(e.message, true); });
  }

  function drawItem(item) {
    var box = el('article', 'news-item');
    var head = el('div', 'news-head');
    head.appendChild(el('h3', 'news-title', item.title));
    head.appendChild(el('span', 'news-date', day(item.at)));
    if (canPublish) {
      var del = el('button', 'tiny ghost danger', tr('news.delete', null, 'Delete'));
      del.type = 'button';
      del.onclick = function () { removeItem(item.id, del); };
      head.appendChild(del);
    }
    box.appendChild(head);
    box.appendChild(el('p', 'news-text', item.text));
    return box;
  }

  function draw(items) {
    listEl.innerHTML = '';
    emptyEl.hidden = items.length > 0;
    items.forEach(function (item) { listEl.appendChild(drawItem(item)); });
  }

  function load() {
    return api('GET', '/api/changelog').then(function (data) {
      canPublish = Boolean(data.canPublish);
      form.hidden = !canPublish;
      draw(data.items || []);
    }).catch(function (e) {
      if (e.status !== 401) note(e.message, true);
    });
  }

  form.onsubmit = function (event) {
    event.preventDefault();
    var title = titleEl.value.trim();
    var text = textEl.value.trim();
    if (!title || !text) { note(tr('news.needTitle', null, 'A title and the text are needed.'), true); return; }
    var submit = form.querySelector('button[type="submit"]');
    submit.disabled = true;
    api('POST', '/api/changelog', { title: title, text: text }).then(function () {
      titleEl.value = '';
      textEl.value = '';
      note(tr('news.published', null, 'Published.'));
      load();
    }).catch(function (e) {
      note(e.message, true);
    }).then(function () { submit.disabled = false; });
  };

  window.sessionReady.then(load).catch(function () {});
})();
