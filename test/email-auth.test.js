'use strict';

// Tests for the signup email codes (server/email-auth.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gomoku-otp-'));
process.env.DATA_DIR = dir;
process.env.OTP_RESEND_COOLDOWN_SECONDS = '0';
process.env.OTP_MAX_ATTEMPTS = '3';

const emailAuth = require('../server/email-auth');

process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

function lastCode() {
  const lines = fs.readFileSync(path.join(dir, 'outbox.jsonl'), 'utf8').trim().split('\n');
  return JSON.parse(lines[lines.length - 1]).code;
}

function wrongCode(code) {
  return code === '000000' ? '000001' : '000000';
}

test('normalizes email addresses', () => {
  assert.equal(emailAuth.normalizeEmail('  Player@Example.COM '), 'player@example.com');
  assert.equal(emailAuth.normalizeEmail('not-an-email'), null);
  assert.equal(emailAuth.normalizeEmail(''), null);
});

test('a code works once', async () => {
  const email = 'once@example.com';
  await emailAuth.requestCode(email, '127.0.0.1');
  const code = lastCode();

  const challenge = emailAuth.verifyCode(email, code, '127.0.0.1');
  assert.equal(challenge.email, email);
  assert.equal(emailAuth.consumeChallenge(challenge), true);
  assert.equal(emailAuth.consumeChallenge(challenge), false);
  assert.throws(() => emailAuth.verifyCode(email, code, '127.0.0.1'), /isn't valid/);
});

test('wrong codes use up the attempts', async () => {
  const email = 'tries@example.com';
  await emailAuth.requestCode(email, '127.0.0.2');
  const wrong = wrongCode(lastCode());

  assert.throws(() => emailAuth.verifyCode(email, wrong, '127.0.0.2'), /2 attempts left/);
  assert.throws(() => emailAuth.verifyCode(email, wrong, '127.0.0.2'), /1 attempt left/);
  assert.throws(() => emailAuth.verifyCode(email, wrong, '127.0.0.2'), /Too many attempts/);
});

test('a new code replaces the old one', async () => {
  const email = 'resend@example.com';
  await emailAuth.requestCode(email, '127.0.0.3');
  const first = lastCode();

  await emailAuth.requestCode(email, '127.0.0.3');
  const second = lastCode();

  if (first !== second) {
    assert.throws(() => emailAuth.verifyCode(email, first, '127.0.0.3'), /isn't (valid|correct)/);
  }
  assert.ok(emailAuth.verifyCode(email, second, '127.0.0.3'));
});
