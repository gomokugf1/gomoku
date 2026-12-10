// site-banner.js: shows the admin announcement and the maintenance notice on a
// page. It only reads /api/site-status (no login needed) every few seconds.

(function () {
  'use strict';

  var banner = null;

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function render(data) {
    var announcement = data.announcement;
    var maintenance = data.maintenance && data.maintenance.on;
    if (!announcement && !maintenance) {
      if (banner && banner.parentNode) banner.parentNode.removeChild(banner);
      banner = null;
      return;
    }
    if (!banner) {
      banner = el('div');
      banner.id = 'site-banner';
      banner.setAttribute('role', 'status');
      document.body.appendChild(banner);
    }
    banner.textContent = '';
    banner.classList.toggle('maintenance', Boolean(maintenance));
    if (maintenance) banner.appendChild(el('strong', 'site-banner-title', '\uD83D\uDD27 Maintenance'));
    if (announcement) {
      if (announcement.title) banner.appendChild(el('strong', 'site-banner-title', announcement.title));
      if (announcement.text) banner.appendChild(el('span', 'site-banner-text', announcement.text));
    }
    if (maintenance) {
      var running = (data.maintenance && data.maintenance.runningMatches) || 0;
      banner.appendChild(el('span', 'site-banner-text',
        'The website has to stop and start again - waiting for everyone to finish their matches (' +
        running + (running === 1 ? ' match' : ' matches') + ' still running).'));
    }
    // hide exactly when a timed announcement runs out (the 5 s poll is the fallback)
    if (announcement && announcement.until) {
      setTimeout(check, Math.max(300, announcement.until - Date.now() + 250));
    }
  }

  function check() {
    fetch('/api/site-status', { credentials: 'same-origin' })
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (data) { if (data) render(data); })
      .catch(function () { /* offline: keep the old banner */ });
  }

  setInterval(check, 5000);
  check();
})();
