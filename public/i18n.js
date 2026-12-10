// i18n.js: English and Danish for the site.
//
// Text in the HTML is marked with  data-i18n="key"  (also data-i18n-placeholder and
// data-i18n-title for inputs). The dictionary below holds both languages. The
// language selector is added to the user bar (or the top right corner on pages
// without one) and the choice is remembered in localStorage.
//
// From JavaScript:  GomokuI18n.t('key')  returns the text (or null).
// Adding a page: give its texts a key, put it in both dictionaries, done.

(function () {
  'use strict';

  var KEY = 'gomoku:lang';
  var lang = 'en';
  try {
    var saved = localStorage.getItem(KEY);
    if (saved === 'en' || saved === 'da') lang = saved;
  } catch (e) { /* private mode: English */ }

  var TEXT = {
    en: {
      'lang.name': 'Language',
      'common.home': 'Home',
      'common.logout': 'Log out',
      'common.account': 'Account',

      'action.find': 'Find a match',
      'action.public': 'Public',
      'action.private': 'Private',
      'action.createRoom': 'Create a room',
      'action.joinRoom': 'Join room',
      'action.playBot': 'Play the computer',
      'action.local': '2 players on this computer',
      'action.startMatchmaking': 'Start matchmaking',

      'tab.play': 'Play',
      'tab.tournament': 'Tournament',
      'tab.spectator': 'Spectator',
      'tab.leaderboard': 'Leaderboard',
      'tab.friends': 'Friends',
      'tab.feedback': 'Feedback',
      'tab.news': 'News',
      'tab.reset': 'Reset the card layout',

      'login.title': 'Five in a Row',
      'login.login': 'Log in',
      'login.register': 'Create account',
      'login.username': 'Username',
      'login.password': 'Password',
      'login.confirm': 'Repeat password',
      'login.email': 'Email',
      'login.emailHint': 'We send a 6-digit code to this address before the account is made.',
      'login.codeSent': 'We sent a 6-digit code to',
      'login.verify': 'Verify and create account',
      'login.resend': 'Resend code',
      'login.resendIn': 'Resend in',
      'login.expiresIn': 'Code expires in',
      'login.expired': 'Code expired. Request a new one.',
      'login.backEdit': 'Use a different email',
      'login.codeResent': 'A new code is on its way.',
      'login.skipEmail': "Don't use email for now",
      'login.useEmail': 'Use email instead',
      'login.show': 'Show',
      'login.hide': 'Hide',
      'login.note': 'Username: 3-20 letters, numbers or _. Password: at least 8 characters.',
      'login.back': '\u2190 Back to front page',

      'mm.casual': 'Unranked',
      'mm.ranked': 'Ranked',
      'mm.quick': 'Quick match',
      'mm.quickSub': 'Get paired with the next free player.',
      'mm.room': 'Create a room',
      'mm.code': 'Join with a code',
      'mm.codeSub': 'A friend gave you a room code.',
      'mm.practice': 'Practice',
      'mm.practiceSub': 'Against the computer, or two players here.',
      'mm.rankedSub': 'A ranked 1v1 against a player with a similar rating. Win to gain Elo, lose and you drop. You cannot invite friends or pick your opponent.',
      'mm.lobbiesSub': 'Public rooms waiting for a second player',
      'mm.liveSub': 'Public games you can watch',
      'mm.chatSub': 'Everyone in the menu',
      'mm.addFriendPlaceholder': 'Add a friend by username',
      'mm.add': 'Add',
      'mm.noFriends': 'No friends yet. Add someone above, then duel them with one click.',
      'mm.leaderboard': 'Leaderboard',
      'mm.live': 'Live games',
      'mm.lobbies': 'Open lobbies',
      'mm.friends': 'Friends',
      'mm.chat': 'Public chat',
      'mm.send': 'Send',
      'mm.saySomething': 'Say something\u2026',
    },

    da: {
      'lang.name': 'Sprog',
      'common.home': 'Hjem',
      'common.logout': 'Log ud',
      'common.account': 'Konto',

      'action.find': 'Find en kamp',
      'action.public': 'Offentligt',
      'action.private': 'Privat',
      'action.createRoom': 'Opret et rum',
      'action.joinRoom': 'Join rum',
      'action.playBot': 'Spil mod computeren',
      'action.local': '2 spillere p\u00e5 denne computer',
      'action.startMatchmaking': 'S\u00f8g modstander',

      'tab.play': 'Spil',
      'tab.tournament': 'Turnering',
      'tab.spectator': 'Tilskuer',
      'tab.leaderboard': 'Rangliste',
      'tab.friends': 'Venner',
      'tab.feedback': 'Feedback',
      'tab.news': 'Nyheder',
      'tab.reset': 'Nulstil kort-layoutet',

      'login.title': 'Fem p\u00e5 stribe',
      'login.login': 'Log ind',
      'login.register': 'Opret konto',
      'login.username': 'Brugernavn',
      'login.password': 'Adgangskode',
      'login.confirm': 'Gentag adgangskode',
      'login.email': 'E-mail',
      'login.emailHint': 'Vi sender en 6-cifret kode til denne adresse, f\u00f8r kontoen oprettes.',
      'login.codeSent': 'Vi har sendt en 6-cifret kode til',
      'login.verify': 'Bekr\u00e6ft og opret konto',
      'login.resend': 'Send koden igen',
      'login.resendIn': 'Send igen om',
      'login.expiresIn': 'Koden udl\u00f8ber om',
      'login.expired': 'Koden er udl\u00f8bet. Bed om en ny.',
      'login.backEdit': 'Brug en anden e-mail',
      'login.codeResent': 'En ny kode er p\u00e5 vej.',
      'login.skipEmail': 'Brug ikke e-mail lige nu',
      'login.useEmail': 'Brug e-mail i stedet',
      'login.show': 'Vis',
      'login.hide': 'Skjul',
      'login.note': 'Brugernavn: 3-20 bogstaver, tal eller _. Adgangskode: mindst 8 tegn.',
      'login.back': '\u2190 Tilbage til forsiden',

      'mm.casual': 'Urangeret',
      'mm.ranked': 'Rangeret',
      'mm.quick': 'Hurtig kamp',
      'mm.quickSub': 'Bliv parret med den n\u00e6ste ledige spiller.',
      'mm.room': 'Opret et rum',
      'mm.code': 'Join med en kode',
      'mm.codeSub': 'En ven gav dig en rumkode.',
      'mm.practice': 'Øv dig',
      'mm.practiceSub': 'Mod computeren eller to spillere her.',
      'mm.rankedSub': 'En rangeret 1v1 mod en spiller med nogenlunde samme rating. Vind for at f\u00e5 Elo, tab og du falder. Du kan ikke invitere venner eller v\u00e6lge modstander.',
      'mm.lobbiesSub': 'Offentlige rum der venter p\u00e5 en anden spiller',
      'mm.liveSub': 'Offentlige kampe du kan se',
      'mm.chatSub': 'Alle i menuen',
      'mm.addFriendPlaceholder': 'Tilf\u00f8j en ven med brugernavn',
      'mm.add': 'Tilf\u00f8j',
      'mm.noFriends': 'Ingen venner endnu. Tilf\u00f8j en ovenfor og udfordr dem til en duel med \u00e9t klik.',
      'mm.leaderboard': 'Rangliste',
      'mm.live': 'Kampe i gang',
      'mm.lobbies': '\u00c5bne rum',
      'mm.friends': 'Venner',
      'mm.chat': 'Offentlig chat',
      'mm.send': 'Send',
      'mm.saySomething': 'Skriv noget\u2026',
    },
  };

  function t(key) {
    var table = TEXT[lang] || TEXT.en;
    if (Object.prototype.hasOwnProperty.call(table, key)) return table[key];
    if (Object.prototype.hasOwnProperty.call(TEXT.en, key)) return TEXT.en[key];
    return null;
  }

  function apply() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-i18n]'), function (node) {
      var text = t(node.getAttribute('data-i18n'));
      if (text !== null) node.textContent = text;
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-i18n-placeholder]'), function (node) {
      var text = t(node.getAttribute('data-i18n-placeholder'));
      if (text !== null) node.placeholder = text;
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-i18n-title]'), function (node) {
      var text = t(node.getAttribute('data-i18n-title'));
      if (text !== null) { node.title = text; node.setAttribute('aria-label', text); }
    });
    document.documentElement.lang = lang;
  }

  function setLang(code) {
    if (code !== 'en' && code !== 'da') return;
    lang = code;
    try { localStorage.setItem(KEY, code); } catch (e) { /* private mode */ }
  }

  function addSelector() {
    if (document.getElementById('lang-select')) return;
    var select = document.createElement('select');
    select.id = 'lang-select';
    select.className = 'lang-select';
    select.title = 'Language / Sprog';
    select.setAttribute('aria-label', 'Language / Sprog');
    [['en', 'English'], ['da', 'Dansk']].forEach(function (pair) {
      var option = document.createElement('option');
      option.value = pair[0];
      option.textContent = pair[1];
      select.appendChild(option);
    });
    select.value = lang;
    select.onchange = function () {
      setLang(select.value);
      window.location.reload();
    };
    // Fixed in the bottom left corner, on every page (the sound button is bottom right).
    select.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:60;padding:4px 8px;' +
      'border-radius:8px;border:1px solid #5a3a1a;background:rgba(44,30,21,0.9);color:#fff;font-size:13px;';
    document.body.appendChild(select);
  }

  window.GomokuI18n = {
    t: t,
    apply: apply,
    setLang: setLang,
    lang: function () { return lang; },
  };

  apply();
  addSelector();
})();
