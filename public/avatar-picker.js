// avatar-picker.js: the little "choose your picture" dialog.
// Needs api.js, avatar.js and session.js. Click the avatar in the top bar to open it.
// Picking a picture is optional and never needed to play.

(function () {
  'use strict';

  function tr(key, vars, fallback) {
    if (window.GomokuI18n) { var text = GomokuI18n.t(key, vars); if (text) return text; }
    var fb = fallback === undefined ? key : fallback;
    if (vars) fb = String(fb).replace(/\{(\w+)\}/g, function (w, n) { return vars[n] !== undefined ? String(vars[n]) : w; });
    return fb;
  }

  if (!window.GomokuAvatar) return;

  var dialog = null;
  var grid = null;
  var note = null;
  var clearBtn = null;
  var current = null;      // the user object from the server
  var buttons = [];        // [{ id, node }]
  var saving = false;

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function markSelected() {
    var chosen = current ? current.avatar : null;
    buttons.forEach(function (b) {
      var on = b.id === chosen;
      b.node.classList.toggle('on', on);
      b.node.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    if (clearBtn) clearBtn.classList.toggle('on', !chosen);
  }

  function setUser(user) {
    current = user;
    window.gomokuUser = user;
    if (typeof window.renderSessionAvatar === 'function') window.renderSessionAvatar(user);
    markSelected();
  }

  function save(avatar) {
    if (saving) return;
    saving = true;
    note.textContent = tr('avatar.saving', null, 'Saving\u2026');
    note.className = 'note';
    api('POST', '/api/profile/avatar', { avatar: avatar }).then(function (data) {
      setUser(data.user);
      note.textContent = data.user.avatar ? tr('avatar.saved', null, '\u2713 Picture saved.') : tr('avatar.initialUsed', null, 'Your initial will be used.');
      note.className = 'note ok';
    }).catch(function (e) {
      note.textContent = e.message;
      note.className = 'note error';
    }).then(function () {
      saving = false;
    });
  }

  function build() {
    if (dialog) return;

    dialog = el('dialog', 'avatar-dialog');
    dialog.setAttribute('aria-labelledby', 'avatar-title');

    var head = el('div', 'avatar-head');
    var title = el('h2', '', tr('avatar.title', null, 'Your profile picture'));
    title.id = 'avatar-title';
    head.appendChild(title);
    var closeX = el('button', 'icon-btn', '\u2715');
    closeX.type = 'button';
    closeX.setAttribute('aria-label', tr('common.close', null, 'Close'));
    closeX.onclick = function () { close(); };
    head.appendChild(closeX);
    dialog.appendChild(head);

    var intro = el('p', 'sub', tr('avatar.intro', null, 'Optional — pick a face for the lobby and the board. You never need one to play.'));
    dialog.appendChild(intro);

    grid = el('div', 'avatar-grid');
    grid.setAttribute('role', 'group');
    grid.setAttribute('aria-label', tr('profile.avatar', null, 'Profile pictures'));

    GomokuAvatar.presets.forEach(function (preset) {
      var b = el('button', 'avatar-choice');
      b.type = 'button';
      b.setAttribute('aria-label', tr('profile.avatar', null, 'Profile picture') + ' ' + preset.id.slice(1));
      b.setAttribute('aria-pressed', 'false');
      b.appendChild(GomokuAvatar.render('', preset.id, 'lg'));
      b.appendChild(el('span', 'avatar-check', '\u2713'));
      b.onclick = function () { save(preset.id); };
      grid.appendChild(b);
      buttons.push({ id: preset.id, node: b });
    });
    dialog.appendChild(grid);

    note = el('p', 'note', '');
    note.setAttribute('role', 'status');
    dialog.appendChild(note);

    var foot = el('div', 'avatar-foot');
    clearBtn = el('button', 'ghost', tr('avatar.letter', null, 'Use my initial'));
    clearBtn.type = 'button';
    clearBtn.onclick = function () { save(null); };
    foot.appendChild(clearBtn);
    var done = el('button', 'primary', tr('common.done', null, 'Done'));
    done.type = 'button';
    done.onclick = function () { close(); };
    foot.appendChild(done);
    dialog.appendChild(foot);

    dialog.addEventListener('click', function (event) {
      if (event.target === dialog) close();
    });

    document.body.appendChild(dialog);
  }

  function close() {
    if (!dialog) return;
    if (dialog.open) dialog.close();
    else dialog.removeAttribute('open');
  }

  function open() {
    build();
    note.textContent = '';
    note.className = 'note';
    markSelected();
    if (dialog.showModal) dialog.showModal();
    else dialog.setAttribute('open', '');
  }

  window.sessionReady.then(function (user) {
    current = user;
    var btn = document.getElementById('user-avatar');
    if (btn) {
      btn.onclick = open;
      btn.removeAttribute('disabled');
    }
    build();
    markSelected();
  }).catch(function () {});

  window.GomokuAvatarPicker = { open: open, close: close };
})();
