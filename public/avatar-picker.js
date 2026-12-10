// avatar-picker.js: the little "choose your picture" dialog.
// Needs api.js, avatar.js and session.js. Click the avatar in the top bar to open it.
// Picking a picture is optional and never needed to play.

(function () {
  'use strict';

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
    note.textContent = 'Saving\u2026';
    note.className = 'note';
    api('POST', '/api/profile/avatar', { avatar: avatar }).then(function (data) {
      setUser(data.user);
      note.textContent = data.user.avatar ? '\u2713 Picture saved.' : 'Your initial will be used.';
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
    var title = el('h2', '', 'Your profile picture');
    title.id = 'avatar-title';
    head.appendChild(title);
    var closeX = el('button', 'icon-btn', '\u2715');
    closeX.type = 'button';
    closeX.setAttribute('aria-label', 'Close');
    closeX.onclick = function () { close(); };
    head.appendChild(closeX);
    dialog.appendChild(head);

    var intro = el('p', 'sub', 'Optional \u2014 pick a face for the lobby, the board and the chat. You never need one to play.');
    dialog.appendChild(intro);

    grid = el('div', 'avatar-grid');
    grid.setAttribute('role', 'group');
    grid.setAttribute('aria-label', 'Profile pictures');

    GomokuAvatar.presets.forEach(function (preset) {
      var b = el('button', 'avatar-choice');
      b.type = 'button';
      b.setAttribute('aria-label', 'Profile picture ' + preset.id.slice(1));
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
    clearBtn = el('button', 'ghost', 'Use my initial');
    clearBtn.type = 'button';
    clearBtn.onclick = function () { save(null); };
    foot.appendChild(clearBtn);
    var done = el('button', 'primary', 'Done');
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
