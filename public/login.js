// login.js: the code behind the login page.
// Logging in sends the username and password. Creating an account first checks
// the email with a 6-digit code (the EmailLogin logic, copied into
// server/email-auth.js), then sends username, password, email and code.
// The server decides everything.

var form = document.getElementById('form');
var usernameInput = document.getElementById('username');
var passwordInput = document.getElementById('password');
var confirmInput = document.getElementById('confirm');
var confirmRow = document.getElementById('confirm-row');
var emailInput = document.getElementById('email');
var emailRow = document.getElementById('email-row');
var skipEmailButton = document.getElementById('skip-email');
var codePanel = document.getElementById('code-panel');
var codeEmail = document.getElementById('code-email');
var expiryEl = document.getElementById('expiry');
var resendButton = document.getElementById('resend');
var backEditButton = document.getElementById('back-edit');
var otpBox = document.getElementById('otp');
var otpInputs = Array.prototype.slice.call(document.querySelectorAll('.otp-input'));
var errorBox = document.getElementById('error');
var submitButton = document.getElementById('submit');
var toggleButton = document.getElementById('toggle');
var tabLogin = document.getElementById('tab-login');
var tabRegister = document.getElementById('tab-register');
var tabIndicator = document.querySelector('.tab-indicator');
var modeNote = document.getElementById('mode-note');

var registering = false; // false = sign in, true = create account
var codeSent = false;    // true = waiting for the 6-digit code
var skipEmailMode = false;   // temporary: create the account without an email
var skipEmailAllowed = false; // the server says the skip button may be shown
var busy = false;
var timer = null;
var expiresAt = 0;
var resendAt = 0;
var autoSubmitted = false;

var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// The page's words come from i18n.js (English or Danish).
function tr(key, fallback) {
  return window.GomokuI18n ? (GomokuI18n.t(key) || fallback) : fallback;
}

function updateTabIndicator() {
  if (!tabIndicator || !tabLogin) return;
  var tabsRect = tabLogin.parentElement.getBoundingClientRect();
  var target = tabLogin;
  var active = document.querySelector('.tab.active');
  // Fall back to the Sign in tab when the active tab has no size
  // (e.g. the register tab starts hidden in some modes).
  if (active && active.getBoundingClientRect().width > 0) target = active;
  var rect = target.getBoundingClientRect();
  tabIndicator.style.left = (rect.left - tabsRect.left) + 'px';
  tabIndicator.style.width = rect.width + 'px';
  tabIndicator.style.opacity = '1';
}

function setBusy(value) {
  busy = value;
  submitButton.disabled = value;
  if (!value) tick();
}

function updateSkipEmailButton() {
  skipEmailButton.hidden = !registering || !skipEmailAllowed;
  skipEmailButton.textContent = skipEmailMode
    ? tr('login.useEmail', 'Use email instead')
    : tr('login.skipEmail', "Don't use email for now");
}

function setSkipEmail(on) {
  skipEmailMode = on;
  updateSkipEmailButton();
  emailRow.classList.toggle('open', registering && !on);
  emailRow.inert = !registering || on;
  resetCodeStep();
}

function setMode(isRegister) {
  var changed = registering !== isRegister;
  registering = isRegister;
  if (!isRegister) skipEmailMode = false;
  tabLogin.classList.toggle('active', !isRegister);
  tabRegister.classList.toggle('active', isRegister);
  confirmRow.classList.toggle('open', isRegister);
  updateSkipEmailButton();
  emailRow.classList.toggle('open', isRegister && !skipEmailMode);
  emailRow.inert = !isRegister || skipEmailMode;
  if (changed) {
    resetCodeStep();
  } else if (!codeSent) {
    submitButton.textContent = isRegister ? tr('login.register', 'Create account') : tr('login.login', 'Log in');
  }
  submitButton.classList.remove('bump');
  void submitButton.offsetWidth;
  submitButton.classList.add('bump');
  passwordInput.autocomplete = isRegister ? 'new-password' : 'current-password';
  errorBox.textContent = '';
  updateTabIndicator();
  if (!codeSent) usernameInput.focus();
}

tabLogin.onclick = function () { setMode(false); };
tabRegister.onclick = function () { setMode(true); };
skipEmailButton.onclick = function () { setSkipEmail(!skipEmailMode); };
updateTabIndicator();

toggleButton.onclick = function () {
  var show = passwordInput.type === 'password';
  passwordInput.type = show ? 'text' : 'password';
  confirmInput.type = passwordInput.type;
  toggleButton.textContent = show ? tr('login.hide', 'Hide') : tr('login.show', 'Show');
};

// ---------------------------------------------------------------- the code

function formatClock(ms) {
  var total = Math.max(0, Math.ceil(ms / 1000));
  var minutes = Math.floor(total / 60);
  var seconds = total % 60;
  return minutes + ':' + (seconds < 10 ? '0' : '') + seconds;
}

function stopTimer() {
  if (timer) clearInterval(timer);
  timer = null;
}

function tick() {
  if (!codeSent) return;
  var now = Date.now();

  var remaining = expiresAt - now;
  if (remaining > 0) {
    expiryEl.textContent = tr('login.expiresIn', 'Code expires in') + ' ' + formatClock(remaining);
    expiryEl.classList.remove('is-expired');
  } else {
    expiryEl.textContent = tr('login.expired', 'Code expired. Request a new one.');
    expiryEl.classList.add('is-expired');
  }

  var resendIn = resendAt - now;
  resendButton.disabled = resendIn > 0 || busy;
  resendButton.textContent = resendIn > 0
    ? tr('login.resendIn', 'Resend in') + ' ' + formatClock(resendIn)
    : tr('login.resend', 'Resend code');
}

function startTimer() {
  stopTimer();
  tick();
  timer = setInterval(tick, 1000);
}

function otpValue() {
  return otpInputs.map(function (input) { return input.value; }).join('');
}

function focusFirstEmptyOtp() {
  var empty = null;
  for (var i = 0; i < otpInputs.length; i++) {
    if (!otpInputs[i].value) { empty = otpInputs[i]; break; }
  }
  (empty || otpInputs[otpInputs.length - 1]).focus();
}

function resetOtp() {
  otpInputs.forEach(function (input) {
    input.value = '';
    input.classList.remove('filled');
  });
  autoSubmitted = false;
  if (codePanel.classList.contains('open')) focusFirstEmptyOtp();
}

function fillOtp(digits) {
  var chars = digits.replace(/\D/g, '').slice(0, otpInputs.length).split('');
  otpInputs.forEach(function (input, index) {
    input.value = chars[index] || '';
    input.classList.toggle('filled', Boolean(input.value));
  });
  if (chars.length) {
    var next = otpInputs[Math.min(chars.length, otpInputs.length - 1)];
    next.focus();
    if (next.select) next.select();
  }
  maybeAutoSubmit();
}

function maybeAutoSubmit() {
  if (busy || autoSubmitted || !codeSent) return;
  if (!/^\d{6}$/.test(otpValue())) return;
  autoSubmitted = true;
  // Let the last digit paint before firing the request.
  setTimeout(function () {
    if (!busy && otpValue().length === 6) {
      if (typeof form.requestSubmit === 'function') form.requestSubmit();
      else form.dispatchEvent(new Event('submit', { cancelable: true }));
    } else {
      autoSubmitted = false;
    }
  }, 120);
}

otpInputs.forEach(function (input, index) {
  input.addEventListener('input', function () {
    var digits = input.value.replace(/\D/g, '');
    if (digits.length > 1) {
      fillOtp(digits);
      return;
    }
    input.value = digits.slice(-1);
    input.classList.toggle('filled', Boolean(input.value));
    if (input.value && index < otpInputs.length - 1) otpInputs[index + 1].focus();
    maybeAutoSubmit();
  });

  input.addEventListener('keydown', function (event) {
    if (event.key === 'Backspace' && !input.value && index > 0) {
      var previous = otpInputs[index - 1];
      previous.value = '';
      previous.classList.remove('filled');
      previous.focus();
      event.preventDefault();
    } else if (event.key === 'ArrowLeft' && index > 0) {
      otpInputs[index - 1].focus();
      event.preventDefault();
    } else if (event.key === 'ArrowRight' && index < otpInputs.length - 1) {
      otpInputs[index + 1].focus();
      event.preventDefault();
    }
  });

  input.addEventListener('focus', function () {
    if (input.select) input.select();
  });

  input.addEventListener('paste', function (event) {
    event.preventDefault();
    var text = (event.clipboardData && event.clipboardData.getData('text')) || '';
    fillOtp(text);
  });
});

// ------------------------------------------------------------- code step

function showCodeStep(email, data) {
  codeSent = true;
  codeEmail.textContent = email;
  expiresAt = Date.now() + (data.expiresIn || 0) * 1000;
  resendAt = Date.now() + (data.resendAfter || 0) * 1000;
  emailInput.readOnly = true;
  codePanel.inert = false;
  codePanel.classList.add('open');
  errorBox.textContent = '';
  submitButton.textContent = tr('login.verify', 'Verify and create account');
  resetOtp();
  startTimer();
  otpInputs[0].focus();
}

function resetCodeStep() {
  codeSent = false;
  stopTimer();
  codePanel.classList.remove('open');
  codePanel.inert = true;
  emailInput.readOnly = false;
  resetOtp();
  expiryEl.textContent = '';
  expiryEl.classList.remove('is-expired');
  resendButton.disabled = true;
  resendButton.textContent = tr('login.resend', 'Resend code');
  submitButton.textContent = registering ? tr('login.register', 'Create account') : tr('login.login', 'Log in');
}

function requestCode(email) {
  setBusy(true);
  errorBox.textContent = '';
  api('POST', '/api/register/request-code', { email: email, username: usernameInput.value.trim() })
    .then(function (data) {
      showCodeStep(email, data);
      setBusy(false);
    }, function (e) {
      errorBox.textContent = e.message;
      setBusy(false);
      emailInput.focus();
    });
}

resendButton.onclick = function () {
  if (busy || resendButton.disabled) return;
  var email = emailInput.value.trim().toLowerCase();
  setBusy(true);
  errorBox.textContent = '';
  api('POST', '/api/register/resend', { email: email })
    .then(function (data) {
      expiresAt = Date.now() + (data.expiresIn || 0) * 1000;
      resendAt = Date.now() + (data.resendAfter || 0) * 1000;
      expiryEl.classList.remove('is-expired');
      resetOtp();
      startTimer();
      errorBox.textContent = tr('login.codeResent', 'A new code is on its way.');
    }, function (e) {
      errorBox.textContent = e.message;
    })
    .then(function () { setBusy(false); });
};

backEditButton.onclick = function () {
  resetCodeStep();
  emailInput.focus();
};

// ------------------------------------------------------------------ submit

form.onsubmit = function (event) {
  event.preventDefault();
  if (busy) return;
  errorBox.textContent = '';

  var username = usernameInput.value.trim();
  var password = passwordInput.value;

  if (!username || !password) {
    errorBox.textContent = 'Please enter a username and a password.';
    return;
  }
  if (registering && password !== confirmInput.value) {
    errorBox.textContent = 'The two passwords are not the same.';
    return;
  }

  if (registering) {
    if (skipEmailMode) {
      setBusy(true);
      api('POST', '/api/register', { username: username, password: password, skipEmail: true })
        .then(function () {
          window.location.replace('matchmaking.html');
        }, function (e) {
          errorBox.textContent = e.message;
          setBusy(false);
        });
      return;
    }

    var email = emailInput.value.trim().toLowerCase();
    if (!EMAIL_RE.test(email)) {
      errorBox.textContent = 'Enter a valid email address, like name@example.com.';
      emailInput.focus();
      return;
    }
    if (!codeSent) {
      requestCode(email);
      return;
    }

    var code = otpValue();
    if (!/^\d{6}$/.test(code)) {
      errorBox.textContent = 'Enter all 6 digits from your email.';
      focusFirstEmptyOtp();
      return;
    }

    setBusy(true);
    api('POST', '/api/register', {
      username: username,
      password: password,
      email: email,
      code: code,
    }).then(function () {
      window.location.replace('matchmaking.html');
    }, function (e) {
      errorBox.textContent = e.message;
      otpBox.classList.add('error');
      setTimeout(function () { otpBox.classList.remove('error'); }, 450);
      if (e.status !== 429) resetOtp();
      else autoSubmitted = false;
      setBusy(false);
    });
    return;
  }

  setBusy(true);
  api('POST', '/api/login', { username: username, password: password })
    .then(function () {
      window.location.replace('matchmaking.html');
    }, function (e) {
      errorBox.textContent = e.message;
      passwordInput.select();
      setBusy(false);
    });
};

// Sent here because the account was banned (api.js keeps the message for this page).
try {
  var bannedText = sessionStorage.getItem('gomoku:banned');
  if (bannedText) {
    sessionStorage.removeItem('gomoku:banned');
    errorBox.textContent = bannedText;
  }
} catch (e) { /* private mode */ }

// Already logged in? Skip this page.
api('GET', '/api/me').then(function () {
  window.location.replace('matchmaking.html');
}, function () { /* not logged in: stay here */ });

// The temporary "skip email" button only exists when the server allows it.
api('GET', '/api/register/options').then(function (data) {
  skipEmailAllowed = Boolean(data && data.skipEmail);
  updateSkipEmailButton();
}).catch(function () { /* older server: no button */ });
