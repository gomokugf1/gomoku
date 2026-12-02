// index.js: the front page.
// Play goes to matchmaking when you are logged in, otherwise to the login page.
// (Not using api.js/session.js here: a visitor who is not logged in must stay on this page.)

var playBtn = document.getElementById('play');
var whoEl = document.getElementById('who');
var userBar = document.getElementById('user-bar');
var loggedIn = false;

fetch('/api/me', { credentials: 'same-origin' }).then(function (res) {
  if (!res.ok) return null;
  return res.json();
}).then(function (data) {
  if (!data || !data.user) return;
  loggedIn = true;
  document.getElementById('user-name').textContent = data.user.username;
  userBar.hidden = false;
  whoEl.textContent = 'Welcome back, ' + data.user.username + '!';
}).catch(function () { /* offline: Play will send you to the login page */ });

playBtn.onclick = function () {
  window.location.href = loggedIn ? 'matchmaking.html' : 'login.html';
};

document.getElementById('logout').onclick = function () {
  function reload() { window.location.reload(); }
  fetch('/api/logout', { method: 'POST', credentials: 'same-origin' }).then(reload, reload);
};
