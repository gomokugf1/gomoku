// server/auth.js
// ALL account code lives in this file: register, log in, log out, sessions.
// Accounts are stored either in PostgreSQL (when DATABASE_URL is set) or in
// data/users.json (local testing). Swapping storage only changes the "store" part below.
//
// No password is ever stored or logged. Only a salted scrypt hash is saved.

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { promisify } = require('util');
const express = require('express');
const profiles = require('./profiles');
const emailAuth = require('./email-auth');

const scrypt = promisify(crypto.scrypt);

// Temporary switch: lets signup skip the email code (for local testing).
const ALLOW_SKIP_EMAIL = ['1', 'true', 'yes', 'on'].includes(
  String(process.env.ALLOW_SIGNUP_WITHOUT_EMAIL || '').toLowerCase()
);

// ---------- INPUT RULES ----------

function validateUsername(username) {
  if (typeof username !== 'string' || !/^[A-Za-z0-9_]{3,20}$/.test(username)) {
    return 'Username must be 3-20 characters: letters, numbers or _';
  }
  // the names of the computer opponents are taken
  if (require('./bot').isBotName(username)) return 'That name belongs to one of the computer opponents.';
  return null;
}

function validatePassword(password) {
  if (typeof password !== 'string' || password.length < 8) return 'Password must be at least 8 characters.';
  if (password.length > 128) return 'Password is too long (max 128 characters).';
  return null;
}

// ---------- PASSWORD HASHING (scrypt) ----------

const N = 16384, R = 8, P = 1, KEYLEN = 64;

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, KEYLEN, { N, r: R, p: P });
  return ['scrypt', N, R, P, salt.toString('base64'), hash.toString('base64')].join('$');
}

async function verifyPassword(password, stored) {
  const parts = String(stored).split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const expected = Buffer.from(parts[5], 'base64');
  const actual = await scrypt(password, Buffer.from(parts[4], 'base64'), expected.length, {
    N: Number(parts[1]), r: Number(parts[2]), p: Number(parts[3]),
  });
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

// Used when the username does not exist, so "unknown user" takes as long as "wrong password".
let dummyHashPromise = null;
function dummyHash() {
  if (!dummyHashPromise) dummyHashPromise = hashPassword('not-a-real-password');
  return dummyHashPromise;
}

// ---------- STORAGE ----------
// A store has two functions:
//   find(username)         -> { username, hash } or null
//   create(username, hash) -> true, or false if the name is already taken

function fileStore(file) {
  const users = new Map(); // lowercase username -> { username, hash, created }
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const [key, u] of Object.entries(data.users || {})) users.set(key, u);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e; // a broken file must NOT silently become an empty one
  }

  function save() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, users: Object.fromEntries(users) }, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file); // write-then-rename, so a crash can't corrupt the file
  }

  return {
    description: 'users.json (' + file + ')',
    async find(username) {
      const u = users.get(username.toLowerCase());
      return u ? { username: u.username, hash: u.hash } : null;
    },
    async create(username, hash, email) {
      const key = username.toLowerCase();
      if (users.has(key)) return false;
      users.set(key, { username, hash, email: email || null, created: new Date().toISOString() });
      save();
      return true;
    },
    async findByEmail(email) {
      const wanted = String(email || '').toLowerCase();
      if (!wanted) return null;
      for (const u of users.values()) {
        if (String(u.email || '').toLowerCase() === wanted) return { username: u.username };
      }
      return null;
    },
    async updateHash(username, hash) {
      const u = users.get(username.toLowerCase());
      if (!u) return false;
      u.hash = hash;
      save();
      return true;
    },
    async remove(username) {
      const removed = users.delete(username.toLowerCase());
      if (removed) save();
      return removed;
    },
    async rename(username, newUsername) {
      const from = username.toLowerCase();
      const to = newUsername.toLowerCase();
      const u = users.get(from);
      if (!u || (from !== to && users.has(to))) return false;
      users.delete(from);
      users.set(to, { ...u, username: newUsername });
      save();
      return true;
    },
    async list() {
      return [...users.values()].map((u) => ({ username: u.username, created: u.created || null }));
    },
  };
}

function sqlStore() {
  const { getPool } = require('./db');
  return {
    description: 'PostgreSQL',
    async find(username) {
      const r = await getPool().query(
        'SELECT username, password_hash FROM users WHERE lower(username) = lower($1)', [username]);
      return r.rows[0] ? { username: r.rows[0].username, hash: r.rows[0].password_hash } : null;
    },
    async create(username, hash, email) {
      try {
        await getPool().query('INSERT INTO users (username, password_hash, email) VALUES ($1, $2, $3)', [username, hash, email || null]);
        return true;
      } catch (e) {
        if (e.code === '23505') return false; // unique violation: name or email taken
        throw e;
      }
    },
    async findByEmail(email) {
      if (!email) return null;
      const r = await getPool().query('SELECT username FROM users WHERE lower(email) = lower($1)', [email]);
      return r.rows[0] ? { username: r.rows[0].username } : null;
    },
    async updateHash(username, hash) {
      const r = await getPool().query('UPDATE users SET password_hash = $2 WHERE lower(username) = lower($1)', [username, hash]);
      return r.rowCount > 0;
    },
    async remove(username) {
      const r = await getPool().query('DELETE FROM users WHERE lower(username) = lower($1)', [username]);
      return r.rowCount > 0;
    },
    async rename(username, newUsername) {
      try {
        const r = await getPool().query('UPDATE users SET username = $2 WHERE lower(username) = lower($1)', [newUsername, username]);
        return r.rowCount > 0;
      } catch (e) {
        if (e.code === '23505') return false;   // the new name is taken
        throw e;
      }
    },
    async list() {
      const r = await getPool().query('SELECT username, created_at FROM users ORDER BY username');
      return r.rows.map((u) => ({ username: u.username, created: u.created_at }));
    },
  };
}

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const store = process.env.DATABASE_URL ? sqlStore() : fileStore(path.join(DATA_DIR, 'users.json'));

// ---------- BRUTE-FORCE PROTECTION ----------
// After `maxFails` tries a key is locked for `lockMs`.

class Limiter {
  constructor(maxFails, lockMs) { this.maxFails = maxFails; this.lockMs = lockMs; this.map = new Map(); }
  check(key) {
    const e = this.map.get(key);
    if (e && e.until > Date.now()) return Math.ceil((e.until - Date.now()) / 60000);
    return 0; // 0 = not locked, otherwise minutes left
  }
  fail(key) {
    let e = this.map.get(key) || { count: 0, until: 0, last: 0 };
    if (e.until && e.until <= Date.now()) e = { count: 0, until: 0, last: 0 };
    e.count++;
    e.last = Date.now();
    if (e.count >= this.maxFails) e.until = Date.now() + this.lockMs;
    this.map.set(key, e);
  }
  success(key) { this.map.delete(key); }
  sweep() {
    const now = Date.now();
    for (const [k, e] of this.map) {
      if (e.until ? e.until <= now : now - e.last > this.lockMs) this.map.delete(k); // old entries go away
    }
  }
}

const userLimiter = new Limiter(5, 15 * 60 * 1000);        // per username + IP
const ipLimiter = new Limiter(30, 15 * 60 * 1000);         // per IP overall
const registerLimiter = new Limiter(20, 60 * 60 * 1000);   // every register try counts
setInterval(() => { userLimiter.sweep(); ipLimiter.sweep(); registerLimiter.sweep(); }, 60 * 1000).unref();

// ---------- SESSIONS (express-session) ----------

// A fresh session id on every login (stops "session fixation").
function startSession(req, username) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => {
      if (err) return reject(err);
      req.session.user = { username };
      req.session.save((err2) => (err2 ? reject(err2) : resolve()));
    });
  });
}

function requireAuth(req, res, next) {
  if (req.session && req.session.user) return next();
  res.status(401).json({ error: 'Please log in first.' });
}

// What the browser may know about an account (never the password hash).
function userView(username) {
  return { username, avatar: profiles.getAvatar(username) };
}

// A hook so server.js can stop a banned account at login without auth having to
// know about the moderation module (auth <-> moderation would be a circle).
let loginBlockCheck = () => null;
function setLoginBlockCheck(fn) { loginBlockCheck = fn; }

// ---------- ACCOUNT TOOLS ----------

async function changePassword(username, currentPassword, newPassword) {
  const user = await store.find(username);
  if (!user || !(await verifyPassword(String(currentPassword || ''), user.hash))) {
    return { error: 'The current password is wrong.', status: 403 };
  }
  const problem = validatePassword(newPassword);
  if (problem) return { error: problem, status: 400 };
  await store.updateHash(user.username, await hashPassword(newPassword));
  return { ok: true };
}

// The real spelling of the account when the password is right, else null.
async function checkPassword(username, password) {
  const user = await store.find(username);
  if (!user || !(await verifyPassword(String(password || ''), user.hash))) return null;
  return user.username;
}

// Names deleted while the server runs: their old sessions must stop too.
// (Sessions are in memory, so this only has to remember the current process.)
const goneAccounts = new Set();
function isGone(username) { return goneAccounts.has(String(username || '').toLowerCase()); }

async function deleteUser(username) {
  const removed = await store.remove(username);
  if (removed) goneAccounts.add(String(username).toLowerCase());
  return removed;
}

// The account itself is renamed here; the other modules move their data too
// (see the route in server/account.js).
async function renameUser(username, newUsername) {
  return store.rename(username, newUsername);
}

// Called before the server listens: with PostgreSQL, make sure the account table
// exists (the rest of the tables are made by their own modules).
async function init() {
  if (!process.env.DATABASE_URL) return;
  const { getPool } = require('./db');
  await getPool().query(`CREATE TABLE IF NOT EXISTS users (
    id            SERIAL PRIMARY KEY,
    username      TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    email         TEXT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now())`);
  // Older databases have no email column yet.
  await getPool().query('ALTER TABLE users ADD COLUMN IF NOT EXISTS email TEXT');
  await getPool().query('CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower ON users (lower(username))');
  await getPool().query('CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower ON users (lower(email)) WHERE email IS NOT NULL');
}

async function listUsers() { return store.list(); }

// ---------- ROUTES ----------

const router = express.Router();
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

// Does the signup page offer the temporary "skip email" button?
router.get('/api/register/options', (req, res) => {
  res.json({ skipEmail: ALLOW_SKIP_EMAIL });
});

router.post('/api/register', wrap(async (req, res) => {
  const { username, password, email, code, skipEmail } = req.body || {};
  if (registerLimiter.check(req.ip)) {
    return res.status(429).json({ error: 'Too many new accounts from this address. Try again later.' });
  }
  registerLimiter.fail(req.ip);
  const err = validateUsername(username) || validatePassword(password);
  if (err) return res.status(400).json({ error: err });

  let cleanEmail = null;
  let challenge = null;

  if (skipEmail === true) {
    // The email check is off on purpose (ALLOW_SIGNUP_WITHOUT_EMAIL=1).
    if (!ALLOW_SKIP_EMAIL) {
      return res.status(403).json({ error: 'Email verification cannot be skipped.' });
    }
  } else {
    cleanEmail = emailAuth.normalizeEmail(email);
    if (!cleanEmail) return res.status(400).json({ error: 'Please enter a valid email address.' });
    if (typeof code !== 'string' || !/^\d{6}$/.test(code.trim())) {
      return res.status(400).json({ error: 'Enter the 6-digit code from your email.' });
    }

    // The code is checked here but only used up after the account exists, so a
    // taken username does not force the player to ask for a new code.
    try {
      challenge = emailAuth.verifyCode(cleanEmail, code.trim(), req.ip);
    } catch (e) {
      if (!e.status) console.error('Email code check failed:', e);
      return res.status(e.status || 500).json({ error: e.message || 'Something went wrong.', code: e.code });
    }

    if (await store.findByEmail(cleanEmail)) {
      return res.status(409).json({ error: 'An account with that email already exists.' });
    }
  }

  const passwordHash = await hashPassword(password);
  const created = await store.create(username, passwordHash, cleanEmail);
  if (!created) {
    // The name or the email was taken between the check and the insert.
    if (cleanEmail && await store.findByEmail(cleanEmail)) {
      return res.status(409).json({ error: 'An account with that email already exists.' });
    }
    return res.status(409).json({ error: 'That username is already taken.' });
  }
  if (challenge) emailAuth.consumeChallenge(challenge);
  goneAccounts.delete(username.toLowerCase()); // a new account with an old deleted name
  await startSession(req, username);
  res.json({ user: userView(username) });
}));

router.post('/api/login', wrap(async (req, res) => {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
    return res.status(400).json({ error: 'Please enter a username and a password.' });
  }
  const ukey = req.ip + '|' + username.toLowerCase();
  const minutes = userLimiter.check(ukey) || ipLimiter.check(req.ip);
  if (minutes) return res.status(429).json({ error: `Too many attempts. Try again in ${minutes} min.` });

  const user = await store.find(username);
  const good = await verifyPassword(password, user ? user.hash : await dummyHash());
  if (!user || !good) {
    userLimiter.fail(ukey); ipLimiter.fail(req.ip);
    return res.status(401).json({ error: 'Wrong username or password.' });
  }
  userLimiter.success(ukey);
  const blocked = loginBlockCheck(user.username);
  if (blocked) return res.status(403).json({ error: blocked });
  await startSession(req, user.username);
  res.json({ user: userView(user.username) });
}));

router.post('/api/logout', (req, res) => {
  const done = () => { res.clearCookie('gomoku.sid'); res.json({ ok: true }); };
  if (!req.session) return done();
  req.session.destroy(done);
});

router.get('/api/me', requireAuth, (req, res) => {
  res.json({ user: userView(req.session.user.username) });
});

// Used by the friend list: does this account exist, and what is its real spelling?
// Only the name is returned, never the password hash.
async function lookupUser(username) {
  if (typeof username !== 'string' || !username.trim()) return null;
  const user = await store.find(username.trim());
  return user ? { username: user.username } : null;
}

module.exports = {
  router, requireAuth, lookupUser, validateUsername, storeDescription: store.description,
  setLoginBlockCheck, changePassword, checkPassword, deleteUser, renameUser, listUsers, isGone, init,
};
