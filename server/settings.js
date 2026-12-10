// server/settings.js
// The game settings the HOST of a room can change in the lobby.
// The server checks every value here, the browser is never trusted.
//
//   starter       who makes the first move: 'host', 'guest' or 'random' (coin flip)
//   starterColor  the colour the starter plays: 'black' or 'white'
//   showTimer     show the count-up game timer (true / false)
//   rounds        how many games the match lasts (1-99, default 1)

'use strict';

const DEFAULTS = Object.freeze({ starter: 'host', starterColor: 'black', showTimer: true, rounds: 1 });
const MIN_ROUNDS = 1;
const MAX_ROUNDS = 99;

const CHOICES = {
  starter: ['host', 'guest', 'random'],
  starterColor: ['black', 'white'],
};

function has(obj, key) { return Object.prototype.hasOwnProperty.call(obj, key); }

// Checks the settings the host sent (one or more of them).
// Returns { changes } with the clean values, or { error: 'text for the player' }.
function validate(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'No settings were sent.' };
  const changes = {};
  for (const key of Object.keys(input)) {
    if (!has(DEFAULTS, key)) return { error: 'Unknown setting.' };
    const value = input[key];
    if (key === 'showTimer') {
      if (typeof value !== 'boolean') return { error: 'The timer setting must be on or off.' };
    } else if (key === 'rounds') {
      if (!Number.isInteger(value) || value < MIN_ROUNDS || value > MAX_ROUNDS) {
        return { error: 'Rounds must be a whole number from ' + MIN_ROUNDS + ' to ' + MAX_ROUNDS + '.' };
      }
    } else if (!CHOICES[key].includes(value)) {
      return { error: 'That is not a valid choice for this setting.' };
    }
    changes[key] = value;
  }
  if (Object.keys(changes).length === 0) return { error: 'No settings were sent.' };
  return { changes };
}

module.exports = { DEFAULTS, CHOICES, MIN_ROUNDS, MAX_ROUNDS, validate };
