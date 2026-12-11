// account-dialog.js: the Account popup of the matchmaking page.
//
// Opened by the "Account" button in the top bar. It shows:
//   * change your password
//   * change your username
//   * delete your account (with your password)
//
// Needs api.js, avatar.js and session.js.

(function () {
  'use strict';

  function tr(key, vars, fallback) {
    if (window.GomokuI18n) { var text = GomokuI18n.t(key, vars); if (text) return text; }
    var fb = fallback === undefined ? key : fallback;
    if (vars) fb = String(fb).replace(/\{(\w+)\}/g, function (w, n) { return vars[n] !== undefined ? String(vars[n]) : w; });
    return fb;
  }

  var overlay = null;

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function button(label, className, onClick) {
    var b = el('button', className, label);
    b.type = 'button';
    b.onclick = onClick;
    return b;
  }

  function close() {
    if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
    overlay = null;
    document.body.classList.remove('account-open');
    document.removeEventListener('keydown', onKey);
  }

  function onKey(event) {
    if (event.key === 'Escape') close();
  }

  function passwordField(label) {
    var field = el('label', 'account-field');
    field.appendChild(el('span', '', label));
    var input = el('input', '');
    input.type = 'password';
    input.autocomplete = 'current-password';
    field.appendChild(input);
    return { field: field, input: input };
  }

  // ---------- YOUR ACCOUNT ----------

  function accountSection(data) {
    var wrap = el('section', 'account-section');
    var head = el('div', 'account-head');
    if (window.GomokuAvatar) head.appendChild(GomokuAvatar.render(data.user.username, data.user.avatar, 'lg'));
    var who = el('div', 'account-who');
    who.appendChild(el('strong', 'account-name', data.user.username));
    head.appendChild(who);
    wrap.appendChild(head);

    var form = el('form', 'account-form');
    form.appendChild(el('h3', 'account-subtitle', tr('account.changePassword', null, 'Change password')));
    var current = passwordField(tr('account.currentPassword', null, 'Current password'));
    var next = passwordField(tr('account.newPassword', null, 'New password (at least 8 characters)'));
    form.appendChild(current.field);
    form.appendChild(next.field);
    var save = el('button', 'primary small', tr('account.savePassword', null, 'Save password'));
    save.type = 'submit';
    form.appendChild(save);
    var note = el('p', 'note', '');
    form.appendChild(note);
    form.onsubmit = function (event) {
      event.preventDefault();
      save.disabled = true;
      api('POST', '/api/account/password', {
        currentPassword: current.input.value,
        newPassword: next.input.value,
      }).then(function () {
        note.className = 'note ok';
        note.textContent = tr('account.passwordChanged', null, 'Password changed.');
        current.input.value = '';
        next.input.value = '';
      }).catch(function (e) {
        note.className = 'note error';
        note.textContent = e.message;
      }).then(function () { save.disabled = false; });
    };
    wrap.appendChild(form);

    var nameForm = el('form', 'account-form');
    nameForm.appendChild(el('h3', 'account-subtitle', tr('account.changeUsername', null, 'Change username')));
    var nameField = el('label', 'account-field');
    nameField.appendChild(el('span', '', tr('account.newUsername', null, 'New username')));
    var nameInput = el('input', '');
    nameInput.type = 'text';
    nameInput.maxLength = 20;
    nameInput.value = data.user.username;
    nameField.appendChild(nameInput);
    nameForm.appendChild(nameField);
    var nameSave = el('button', 'primary small', tr('account.saveUsername', null, 'Save username'));
    nameSave.type = 'submit';
    nameForm.appendChild(nameSave);
    var nameNote = el('p', 'note', '');
    nameForm.appendChild(nameNote);
    nameForm.onsubmit = function (event) {
      event.preventDefault();
      nameSave.disabled = true;
      api('POST', '/api/account/username', { username: nameInput.value.trim() }).then(function (result) {
        nameNote.className = 'note ok';
        nameNote.textContent = tr('account.youAreNow', { name: result.user.username }, 'You are now {name}.');
      }).catch(function (e) {
        nameNote.className = 'note error';
        nameNote.textContent = e.message;
      }).then(function () { nameSave.disabled = false; });
    };
    wrap.appendChild(nameForm);

    var danger = el('div', 'account-danger');
    danger.appendChild(el('h3', 'account-subtitle', tr('account.delete', null, 'Delete account')));
    danger.appendChild(el('p', 'note', tr('account.deleteNote', null, 'This cannot be undone. Your friends, picture and rating are removed too.')));
    var pw = passwordField(tr('account.yourPassword', null, 'Your password'));
    danger.appendChild(pw.field);
    var remove = button(tr('account.deleteMine', null, 'Delete my account'), 'small danger', function () {
      if (remove.dataset.sure !== '1') {
        remove.dataset.sure = '1';
        remove.textContent = tr('account.deleteConfirm', null, 'Click again to really delete');
        setTimeout(function () {
          if (!remove.isConnected) return;
          remove.dataset.sure = '';
          remove.textContent = tr('account.deleteMine', null, 'Delete my account');
        }, 3000);
        return;
      }
      remove.disabled = true;
      api('POST', '/api/account/delete', { password: pw.input.value }).then(function () {
        window.location.href = 'login.html';
      }).catch(function (e) {
        remove.disabled = false;
        danger.appendChild(el('p', 'note error', e.message));
      });
    });
    danger.appendChild(remove);
    wrap.appendChild(danger);
    return wrap;
  }

  // ---------- OPEN ----------

  function open() {
    close();
    overlay = el('div', 'account-backdrop');
    overlay.onclick = function (event) { if (event.target === overlay) close(); };

    var card = el('div', 'account-card');
    var head = el('div', 'account-title-row');
    head.appendChild(el('h2', 'account-title', tr('account.title', null, 'Account')));
    var closeBtn = button('\u2715', 'account-close', close);
    closeBtn.setAttribute('aria-label', tr('account.close', null, 'Close'));
    head.appendChild(closeBtn);
    card.appendChild(head);

    var body = el('div', 'account-body');
    body.appendChild(el('p', 'account-loading', tr('common.loading', null, 'Loading\u2026')));
    card.appendChild(body);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    document.body.classList.add('account-open');
    document.addEventListener('keydown', onKey);

    api('GET', '/api/account').then(function (data) {
      body.innerHTML = '';
      body.appendChild(accountSection(data));
    }).catch(function (e) {
      body.textContent = e.message;
    });
  }

  var trigger = document.getElementById('account-btn');
  if (trigger) trigger.onclick = open;

  window.GomokuAccount = { open: open, close: close };
})();
