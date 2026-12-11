// session.js: shows who is logged in and makes the Log out button work.
// Needs api.js first, and an element #user-name and a button #logout on the page.
// If avatar.js is loaded too, #user-avatar (when present) shows the player's picture.
// window.sessionReady is a promise: it gives { username, avatar } when logged in.
// (If nobody is logged in, api.js has already sent the player to login.html.)

function renderSessionAvatar(user) {
  var btn = document.getElementById('user-avatar');
  if (!btn) return;
  btn.innerHTML = '';
  if (window.GomokuAvatar && user) {
    btn.appendChild(GomokuAvatar.render(user.username, user.avatar));
    btn.classList.add('has-avatar');
  }
  var titleText = (window.GomokuI18n && GomokuI18n.t('common.profilePic')) || 'Change your profile picture';
  btn.title = titleText;
  btn.setAttribute('aria-label', titleText);
}

window.sessionReady = api('GET', '/api/me').then(function (data) {
  var nameEl = document.getElementById('user-name');
  if (nameEl) nameEl.textContent = data.user.username;
  renderSessionAvatar(data.user);
  window.gomokuUser = data.user;
  return data.user;
});
window.sessionReady.catch(function () { /* each page shows its own error */ });

// Admins (ADMIN_USERS in the server's .env) get a link to the Admin page.
window.sessionReady.then(function () {
  var link = document.getElementById('admin-link');
  if (!link) return;
  api('GET', '/api/moderation/me').then(function (data) {
    if (data.admin) link.hidden = false;
  }).catch(function () { /* not an admin, or an older server */ });
}).catch(function () {});

(function () {
  var logoutBtn = document.getElementById('logout');
  if (!logoutBtn) return;
  logoutBtn.onclick = function () {
    function toLogin() { window.location.replace('login.html'); }
    api('POST', '/api/logout').then(toLogin, toLogin);
  };
})();
