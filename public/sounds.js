// sounds.js: small sound effects for the game, made with the Web Audio API.
//
// There are no audio files: every sound is a few short tones, so it works with the
// page's Content-Security-Policy and adds nothing to download.
//
//   GomokuSounds.play('stoneBlack' | 'stoneWhite' | 'win' | 'lose' | 'draw' | 'chat');
//   GomokuSounds.toggle();
//
// A floating speaker button (bottom left) turns everything on or off; the choice is
// remembered in localStorage. Browsers only allow audio after the first click.
//
// The little clicks are deliberately varied (a different note per kind of control,
// and a random pitch each time), so a long session does not become one monotone beep.

(function () {
  'use strict';

  var KEY = 'gomoku:sound';
  var enabled = true;
  try {
    var saved = localStorage.getItem(KEY);
    if (saved !== null) enabled = saved === '1';
  } catch (e) { /* private mode: sound is on for this visit */ }

  var ctx = null;

  function context() {
    if (!ctx) {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
    }
    if (ctx.state === 'suspended') ctx.resume().catch(function () {});
    return ctx;
  }

  // One short tone: frequency (Hz), length (s), waveform, volume, start delay (s).
  function tone(freq, duration, type, volume, delay) {
    var c = context();
    if (!c) return;
    var at = c.currentTime + (delay || 0);
    var osc = c.createOscillator();
    var gain = c.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, at);
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(volume || 0.15, at + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + duration);
    osc.connect(gain);
    gain.connect(c.destination);
    osc.start(at);
    osc.stop(at + duration + 0.03);
  }

  // A small random detune, so the same click never sounds exactly the same twice.
  function vary(freq, amount) {
    return freq * (1 + (Math.random() * 2 - 1) * (amount || 0.05));
  }

  var SOUNDS = {
    // ordinary buttons: a soft mid tick
    click: function () { tone(vary(520), 0.04, 'triangle', 0.035); },
    // big/primary actions: a lower, rounder tick
    clickLow: function () { tone(vary(340), 0.06, 'triangle', 0.05); },
    // tabs: a light high tick
    tab: function () { tone(vary(700, 0.08), 0.045, 'sine', 0.04); },
    // links: a small two-note step
    navigate: function () { tone(vary(420), 0.05, 'sine', 0.045); tone(vary(560), 0.07, 'sine', 0.04, 0.045); },
    // a black stone: deeper wooden knock; a white stone: brighter
    stoneBlack: function () { tone(vary(170), 0.12, 'triangle', 0.22); tone(340, 0.05, 'square', 0.04); },
    stoneWhite: function () { tone(vary(235), 0.1, 'triangle', 0.2); tone(470, 0.045, 'square', 0.035); },
    // your turn: two soft high notes
    mine: function () { tone(660, 0.08, 'sine', 0.1); tone(880, 0.1, 'sine', 0.09, 0.07); },
    win: function () {
      [523, 659, 784, 1046].forEach(function (f, i) { tone(f, 0.22, 'triangle', 0.15, i * 0.1); });
    },
    lose: function () {
      [392, 330, 262].forEach(function (f, i) { tone(f, 0.26, 'sine', 0.13, i * 0.12); });
    },
    draw: function () { tone(440, 0.18, 'sine', 0.11); tone(440, 0.18, 'sine', 0.11, 0.2); },
    // matchmaking: started searching / a ranked match was found
    searching: function () {
      tone(330, 0.09, 'sine', 0.07);
      tone(440, 0.1, 'sine', 0.07, 0.09);
      tone(550, 0.12, 'sine', 0.06, 0.19);
    },
    found: function () {
      [659, 784, 988].forEach(function (f, i) { tone(f, 0.16, 'triangle', 0.13, i * 0.07); });
      tone(1319, 0.28, 'triangle', 0.12, 0.24);
      tone(988, 0.22, 'sine', 0.08, 0.3);
    },
    // somebody sent a chat message: one of two little motifs
    chat: function () {
      if (Math.random() < 0.5) { tone(980, 0.06, 'sine', 0.08); tone(1240, 0.08, 'sine', 0.06, 0.06); }
      else { tone(880, 0.05, 'sine', 0.08); tone(1100, 0.08, 'sine', 0.06, 0.055); }
    },
  };

  function play(name) {
    if (!enabled || !SOUNDS[name]) return;
    try { SOUNDS[name](); } catch (e) { /* no audio: the game goes on */ }
  }

  function isEnabled() { return enabled; }

  function setEnabled(on) {
    enabled = Boolean(on);
    try { localStorage.setItem(KEY, enabled ? '1' : '0'); } catch (e) { /* private mode */ }
    var btn = document.getElementById('sound-toggle');
    if (!btn) return;
    btn.textContent = enabled ? '\uD83D\uDD0A' : '\uD83D\uDD07';
    btn.title = enabled ? 'Sound on' : 'Sound off';
    btn.setAttribute('aria-pressed', String(enabled));
    btn.setAttribute('aria-label', btn.title);
  }

  function toggle() {
    setEnabled(!enabled);
    if (enabled) play('tab');
  }

  // A small round speaker in the bottom right corner (on every page, also the login page).
  function addButton() {
    if (document.getElementById('sound-toggle')) return;
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'sound-toggle';
    btn.onclick = toggle;
    var style = btn.style;
    style.position = 'fixed';
    style.right = '12px';
    style.bottom = '12px';
    style.zIndex = '60';
    style.width = '40px';
    style.height = '40px';
    style.padding = '0';
    style.borderRadius = '50%';
    style.border = '1px solid #5a3a1a';
    style.background = 'rgba(44, 30, 21, 0.9)';
    style.color = '#ffd97a';
    style.fontSize = '17px';
    style.lineHeight = '1';
    style.boxShadow = '0 6px 18px rgba(0, 0, 0, 0.4)';
    document.body.appendChild(btn);
    setEnabled(enabled);
  }

  // A tick for every button and link on the page - in the capture phase, so it also
  // plays when a handler stops the event. The kind of control picks the sound.
  var CLICKABLE = 'button, a, [role="tab"], input[type="submit"], .pavatar, .chat-msg-action';
  document.addEventListener('click', function (event) {
    if (!enabled) return;
    var target = event.target;
    var el = target && target.closest ? target.closest(CLICKABLE) : null;
    if (!el || el.id === 'sound-toggle' || el.disabled) return;
    if (el.tagName === 'A') play('navigate');
    else if (el.getAttribute('role') === 'tab' || el.classList.contains('play-tab')) play('tab');
    else if (el.classList.contains('primary')) play('clickLow');
    else play('click');
  }, true);

  window.GomokuSounds = { play: play, toggle: toggle, setEnabled: setEnabled, isEnabled: isEnabled };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', addButton);
  else addButton();
})();
