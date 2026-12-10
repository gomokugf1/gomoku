// Run with:  npm test
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const settings = require('../server/settings');

test('defaults: host starts as Black, timer on, one round', () => {
  assert.deepStrictEqual({ ...settings.DEFAULTS }, { starter: 'host', starterColor: 'black', showTimer: true, rounds: 1 });
});

test('valid changes are accepted (one or several at once)', () => {
  assert.deepStrictEqual(settings.validate({ starter: 'random' }).changes, { starter: 'random' });
  assert.deepStrictEqual(
    settings.validate({ starter: 'guest', starterColor: 'white', showTimer: false }).changes,
    { starter: 'guest', starterColor: 'white', showTimer: false });
  assert.deepStrictEqual(settings.validate({ rounds: 5 }).changes, { rounds: 5 });
});

test('rounds must be a whole number from 1 to 99', () => {
  assert.strictEqual(settings.validate({ rounds: 1 }).changes.rounds, 1);
  assert.strictEqual(settings.validate({ rounds: 99 }).changes.rounds, 99);
  for (const bad of [0, 100, -1, 1.5, '3', null, true]) {
    assert.ok(settings.validate({ rounds: bad }).error, JSON.stringify(bad));
  }
});

test('invalid settings are rejected', () => {
  for (const bad of [null, undefined, 'x', [], {}, { starter: 'nobody' }, { starterColor: 'red' },
    { showTimer: 'yes' }, { showTimer: 1 }, { rounds: 0 }, { rounds: 100 }, { nope: true }, { starter: 'host', extra: 1 }]) {
    assert.ok(settings.validate(bad).error, JSON.stringify(bad));
  }
});

test('__proto__ and other tricks are not accepted', () => {
  assert.ok(settings.validate(JSON.parse('{"__proto__": {"starter":"host"}}')).error);
  assert.ok(settings.validate(JSON.parse('{"constructor": "x"}')).error);
});
