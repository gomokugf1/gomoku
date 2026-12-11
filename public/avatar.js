// avatar.js: player profile pictures, drawn from a preset id ("p1" ... "p24").
//
// The server only stores the id, so a picture costs a couple of bytes and no
// image downloads at all. A player who never picked one gets the first letter
// of their name on a colour that stays the same for that name.
//
//   GomokuAvatar.render(username, avatarId, 'sm') -> <span class="pavatar ...">
//
// Keep AVATAR_PRESETS in sync with AVATAR_IDS in server/profiles.js.

(function () {
  'use strict';

  var AVATAR_PRESETS = [
    { id: 'p1', emoji: '\uD83E\uDD8A', c1: '#ffb26b', c2: '#c2410c' }, // fox
    { id: 'p2', emoji: '\uD83D\uDC3C', c1: '#e5e7eb', c2: '#64748b' }, // panda
    { id: 'p3', emoji: '\uD83D\uDC2F', c1: '#fbbf24', c2: '#b45309' }, // tiger
    { id: 'p4', emoji: '\uD83D\uDC38', c1: '#86efac', c2: '#15803d' }, // frog
    { id: 'p5', emoji: '\uD83D\uDC19', c1: '#f0abfc', c2: '#a21caf' }, // octopus
    { id: 'p6', emoji: '\uD83E\uDD89', c1: '#e7c9a1', c2: '#6b4423' }, // owl
    { id: 'p7', emoji: '\uD83D\uDC3A', c1: '#cbd5e1', c2: '#475569' }, // wolf
    { id: 'p8', emoji: '\uD83D\uDC31', c1: '#fdba74', c2: '#ea580c' }, // cat
    { id: 'p9', emoji: '\uD83D\uDC36', c1: '#fcd34d', c2: '#b45309' }, // dog
    { id: 'p10', emoji: '\uD83E\uDD84', c1: '#f9a8d4', c2: '#be185d' }, // unicorn
    { id: 'p11', emoji: '\uD83D\uDC28', c1: '#bfdbfe', c2: '#4b5563' }, // koala
    { id: 'p12', emoji: '\uD83D\uDC35', c1: '#e7b98a', c2: '#8b5a2b' }, // monkey
    { id: 'p13', emoji: '\uD83E\uDD81', c1: '#f59e0b', c2: '#92400e' }, // lion
    { id: 'p14', emoji: '\uD83D\uDC39', c1: '#fda4af', c2: '#be123c' }, // hamster
    { id: 'p15', emoji: '\uD83D\uDC22', c1: '#6ee7b7', c2: '#047857' }, // turtle
    { id: 'p16', emoji: '\uD83E\uDD8B', c1: '#93c5fd', c2: '#1d4ed8' }, // butterfly
    { id: 'p17', emoji: '\uD83C\uDF19', c1: '#c7d2fe', c2: '#4338ca' }, // moon
    { id: 'p18', emoji: '\u2B50', c1: '#fde68a', c2: '#d97706' }, // star
    { id: 'p19', emoji: '\uD83D\uDD25', c1: '#fca5a5', c2: '#b91c1c' }, // fire
    { id: 'p20', emoji: '\uD83C\uDF0A', c1: '#7dd3fc', c2: '#0369a1' }, // wave
    { id: 'p21', emoji: '\uD83C\uDF38', c1: '#fbcfe8', c2: '#db2777' }, // blossom
    { id: 'p22', emoji: '\uD83C\uDF40', c1: '#bbf7d0', c2: '#15803d' }, // clover
    { id: 'p23', emoji: '\u26A1', c1: '#fef08a', c2: '#ca8a04' }, // bolt
    { id: 'p24', emoji: '\uD83C\uDFB2', c1: '#ddd6fe', c2: '#6d28d9' }, // dice
  ];

  var BY_ID = {};
  AVATAR_PRESETS.forEach(function (p) { BY_ID[p.id] = p; });

  // The computer opponents (not pickable by players; the server sends "bot:<id>").
  var BOT_AVATARS = [
    { id: 'bot:potato', emoji: '\uD83E\uDD54', c1: '#e7c9a1', c2: '#8b5a2b' },      // potato
    { id: 'bot:goober', emoji: '\uD83E\uDD2A', c1: '#fde68a', c2: '#d97706' },      // zany face
    { id: 'bot:menace', emoji: '\uD83D\uDE08', c1: '#c4b5fd', c2: '#6d28d9' },      // little devil
    { id: 'bot:nemisis', emoji: '\u2694\uFE0F', c1: '#fca5a5', c2: '#991b1b' },     // crossed swords
    { id: 'bot:omniscient', emoji: '\uD83D\uDC41\uFE0F', c1: '#a5f3fc', c2: '#0e7490' }, // eye
    { id: 'bot:stockhawk', emoji: '\uD83E\uDD85', c1: '#fcd34d', c2: '#1f2937' },   // eagle
  ];
  BOT_AVATARS.forEach(function (p) { BY_ID[p.id] = p; });

  // Eight calm gradients for players without an avatar (same name = same colour).
  var FALLBACKS = [
    ['#e0a96d', '#8b5a2b'],
    ['#9ab6d8', '#3f5f85'],
    ['#a8d8a8', '#3f7a4a'],
    ['#d8a8c8', '#854a70'],
    ['#c9b1e8', '#5d4280'],
    ['#8fd8d2', '#2f6f6b'],
    ['#e8b1a1', '#8c4a3c'],
    ['#d8d29a', '#77702f'],
  ];

  function hashName(name) {
    var h = 2166136261;
    var s = String(name || '?').toLowerCase();
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function initialOf(name) {
    var s = String(name || '?').trim();
    return (s.charAt(0) || '?').toUpperCase();
  }

  function styleFor(username, avatarId) {
    var preset = BY_ID[avatarId];
    if (preset) return { emoji: preset.emoji, c1: preset.c1, c2: preset.c2, preset: true };
    var pair = FALLBACKS[hashName(username) % FALLBACKS.length];
    return { emoji: initialOf(username), c1: pair[0], c2: pair[1], preset: false };
  }

  function render(username, avatarId, extraClass) {
    var el = document.createElement('span');
    var style = styleFor(username, avatarId);
    el.className = 'pavatar' + (style.preset ? '' : ' pavatar-initial') + (extraClass ? ' ' + extraClass : '');
    el.style.background = 'linear-gradient(140deg, ' + style.c1 + ', ' + style.c2 + ')';
    el.textContent = style.emoji;
    el.setAttribute('aria-hidden', 'true');
    el.dataset.username = username || '';
    return el;
  }

  window.GomokuAvatar = {
    presets: AVATAR_PRESETS,
    bots: BOT_AVATARS,
    styleFor: styleFor,
    render: render,
  };
})();
