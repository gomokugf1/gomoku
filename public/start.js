// start.js: front page of the local game.
// Reads the two names and who starts, saves them in sessionStorage and opens local.html.
// (local.js reads the same key: 'gomokuLocalSetup'.)

var SETUP_KEY = 'gomokuLocalSetup';

var form = document.getElementById('setup');
var name1 = document.getElementById('name1');
var name2 = document.getElementById('name2');
var label1 = document.getElementById('label-p1');
var label2 = document.getElementById('label-p2');
var errorEl = document.getElementById('error');
var backBtn = document.getElementById('back');

// Remember the last names, so a rematch needs no typing.
try {
  var saved = JSON.parse(sessionStorage.getItem(SETUP_KEY) || 'null');
  if (saved) {
    name1.value = saved.p1 || '';
    name2.value = saved.p2 || '';
    var radio = form.querySelector('input[name="starter"][value="' + saved.choice + '"]');
    if (radio) radio.checked = true;
    var timeRadio = form.querySelector('input[name="time"][value="' + saved.minutes + '"]');
    if (timeRadio) timeRadio.checked = true;
  }
} catch (e) { /* no saved setup, fine */ }

// Suggest the logged-in user as Player 1 (only if the field is still empty).
window.sessionReady.then(function (user) {
  if (!name1.value) { name1.value = user.username; updateLabels(); }
}).catch(function () {});

// The "who starts" cards show the typed names.
function updateLabels() {
  label1.textContent = name1.value.trim() || 'Player 1';
  label2.textContent = name2.value.trim() || 'Player 2';
}
name1.addEventListener('input', updateLabels);
name2.addEventListener('input', updateLabels);
updateLabels();

form.addEventListener('submit', function (e) {
  e.preventDefault();

  var p1 = name1.value.trim();
  var p2 = name2.value.trim();

  if (!p1 || !p2) {
    errorEl.textContent = 'Please enter a name for both players.';
    (p1 ? name2 : name1).focus();
    return;
  }
  if (p1.toLowerCase() === p2.toLowerCase()) {
    errorEl.textContent = 'The two players need different names.';
    name2.focus();
    return;
  }
  errorEl.textContent = '';

  var choice = form.querySelector('input[name="starter"]:checked').value;
  var minutes = Number(form.querySelector('input[name="time"]:checked').value);

  // Random = a fair 50/50 coin flip, decided here once.
  var starter = choice;
  if (choice === 'random') {
    var r = new Uint8Array(1);
    window.crypto.getRandomValues(r);
    starter = (r[0] & 1) === 0 ? 'p1' : 'p2';
  }

  try {
    sessionStorage.setItem(SETUP_KEY, JSON.stringify({
      p1: p1,
      p2: p2,
      choice: choice,                 // what the user picked (p1 / p2 / random)
      starter: starter,               // who actually starts (p1 / p2)
      wasRandom: choice === 'random',
      minutes: minutes                // time per player: 2, 5, 10, 15 or 30
    }));
  } catch (err) {
    errorEl.textContent = 'Your browser blocks storage, so the game cannot start.';
    return;
  }

  window.location.href = 'local.html';
});

backBtn.onclick = function () { window.location.href = 'matchmaking.html'; };
