// chat-panel.js: the in-game chat dock (also used in the lobby).
//
//   GomokuChatPanel.create({ matchId: '...', spectating: false });
//
// It only asks for NEW messages (?after=<id>), so an open chat costs almost
// nothing and a closed chat checks less often. Nothing is downloaded while the
// browser tab is hidden.
//
// Needs api.js, avatar.js and session.js (for the login check).

(function () {
  'use strict';

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function timeText(ms) {
    var d = new Date(ms);
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  function create(options) {
    if (!options || !options.matchId) return null;
    if (!window.GomokuAvatar) return null;

    var matchId = options.matchId;
    var spectating = Boolean(options.spectating);
    var url = '/api/match/' + encodeURIComponent(matchId) + '/chat';

    var dock = el('div', 'chat-dock');
    dock.id = 'game-chat';

    var toggle = el('button', 'chat-toggle');
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded', 'false');
    var toggleIcon = el('span', 'chat-toggle-icon', '\uD83D\uDCAC');
    toggleIcon.setAttribute('aria-hidden', 'true');
    var toggleText = el('span', 'chat-toggle-text', 'Chat');
    var badge = el('span', 'chat-badge', '0');
    badge.hidden = true;
    toggle.appendChild(toggleIcon);
    toggle.appendChild(toggleText);
    toggle.appendChild(badge);

    var panel = el('section', 'chat-panel');
    panel.hidden = true;
    panel.setAttribute('aria-label', 'Match chat');

    var head = el('div', 'chat-head');
    var headTitle = el('strong', '', spectating ? 'Watching chat' : 'Match chat');
    var closeBtn = el('button', 'chat-close', '\u2715');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close chat');
    head.appendChild(headTitle);
    head.appendChild(closeBtn);

    var listEl = el('div', 'chat-messages');
    listEl.setAttribute('role', 'log');
    listEl.setAttribute('aria-live', 'polite');

    var empty = el('p', 'chat-empty', 'Say hello \u2014 messages disappear when the match is over.');
    listEl.appendChild(empty);

    var note = el('p', 'chat-note', '');
    note.setAttribute('role', 'alert');

    var form = el('form', 'chat-form');
    form.autocomplete = 'off';
    var input = el('input', 'chat-input');
    input.type = 'text';
    input.maxLength = 300;
    input.placeholder = 'Say something\u2026';
    input.setAttribute('aria-label', 'Chat message');
    var sendBtn = el('button', 'chat-send', 'Send');
    sendBtn.type = 'submit';
    form.appendChild(input);
    form.appendChild(sendBtn);

    panel.appendChild(head);
    panel.appendChild(listEl);
    panel.appendChild(note);
    panel.appendChild(form);
    dock.appendChild(toggle);
    dock.appendChild(panel);
    document.body.appendChild(dock);

    var open = false;
    var after = 0;
    var seen = {};
    var unread = 0;
    var polling = false;
    var stopped = false;
    var firstLoad = true;
    var timer = null;

    function nearBottom() {
      return listEl.scrollTop + listEl.clientHeight >= listEl.scrollHeight - 40;
    }

    function scrollDown() { listEl.scrollTop = listEl.scrollHeight; }

    function updateBadge() {
      badge.textContent = unread > 9 ? '9+' : String(unread);
      badge.hidden = unread === 0 || open;
      toggle.classList.toggle('has-unread', unread > 0 && !open);
    }

    function addMessage(msg, mine) {
      if (!msg || seen[msg.id]) return false;
      seen[msg.id] = true;
      after = Math.max(after, msg.id);
      if (empty.parentNode) empty.parentNode.removeChild(empty);

      var row = el('div', 'chat-msg' + (mine ? ' mine' : ''));
      row.appendChild(GomokuAvatar.render(msg.username, msg.avatar, 'sm'));
      var body = el('div', 'chat-msg-body');
      var top = el('div', 'chat-msg-top');
      var nameBtn = el('button', 'chat-msg-name chat-user', msg.username);
      nameBtn.type = 'button';
      nameBtn.title = 'View ' + msg.username + '\u2019s profile';
      nameBtn.onclick = function () { if (window.GomokuProfileCard) GomokuProfileCard.open(msg.username); };
      top.appendChild(nameBtn);
      if (msg.elo !== undefined && msg.elo !== null) {
        var eloTag = el('span', 'chat-msg-elo', 'Elo ' + msg.elo);
        eloTag.title = msg.username + '\u2019s Elo rating';
        top.appendChild(eloTag);
      }
      top.appendChild(el('span', 'chat-msg-time', timeText(msg.at)));
      body.appendChild(top);
      body.appendChild(el('p', 'chat-msg-text', msg.text));
      row.appendChild(body);
      listEl.appendChild(row);

      if (!mine && !firstLoad && window.GomokuSounds) GomokuSounds.play('chat');

      var rows = listEl.querySelectorAll('.chat-msg');
      if (rows.length > 120) rows[0].remove();

      if (open || mine) scrollDown();
      else if (!firstLoad) {
        unread++;
        updateBadge();
        toggle.classList.remove('ping');
        void toggle.offsetWidth;
        toggle.classList.add('ping');
      }
      return true;
    }

    function load() {
      if (polling || stopped) return;
      polling = true;
      api('GET', url + '?after=' + after).then(function (data) {
        var added = 0;
        (data.messages || []).forEach(function (msg) { if (addMessage(msg, false)) added++; });
        if (data.lastId) after = data.lastId;   // trust the server's cursor (also after a restart)
        if (firstLoad) {
          firstLoad = false;
          scrollDown();
        }
        if (added && open) {
          unread = 0;
          updateBadge();
        }
      }).catch(function (e) {
        if (e.status === 403 || e.status === 404) {
          stopped = true;
          note.textContent = 'Chat is not available for this match.';
          note.className = 'chat-note';
          input.disabled = true;
          sendBtn.disabled = true;
          clearTimeout(timer);
        } else {
          note.textContent = e.message;
        }
      }).then(function () { polling = false; });
    }

    function schedule() {
      clearTimeout(timer);
      if (stopped) return;
      var delay = open ? 2600 : 9000;
      timer = setTimeout(function () {
        if (document.hidden) { schedule(); return; }
        load();
        schedule();
      }, delay);
    }

    function setOpen(next) {
      open = next;
      panel.hidden = !open;
      dock.classList.toggle('open', open);
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) {
        unread = 0;
        updateBadge();
        load();
        setTimeout(function () { input.focus(); }, 30);
        scrollDown();
      } else {
        input.blur();
      }
      schedule();
    }

    toggle.onclick = function () { setOpen(!open); };
    closeBtn.onclick = function () { setOpen(false); };
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && open && document.activeElement !== input) setOpen(false);
    });

    form.onsubmit = function (event) {
      event.preventDefault();
      var text = input.value.trim();
      if (!text || stopped) return;
      input.value = '';
      sendBtn.disabled = true;
      note.textContent = '';
      note.className = 'chat-note';
      api('POST', url, { text: text }).then(function (data) {
        if (data.message) addMessage(data.message, true);
        note.textContent = '';
      }).catch(function (e) {
        note.textContent = e.message;
        input.value = text;
      }).then(function () { sendBtn.disabled = false; });
    };

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) load();
      schedule();
    });

    load();
    schedule();
    return { open: function () { setOpen(true); }, close: function () { setOpen(false); } };
  }

  window.GomokuChatPanel = { create: create };
})();
