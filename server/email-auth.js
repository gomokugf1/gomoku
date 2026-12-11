// server/email-auth.js
// Email one-time codes (OTP) used when signing up. The logic is copied from
// the EmailLogin example: the code is random, only an HMAC hash is kept, it
// expires, it allows a few tries, it can be resent after a cooldown, and it
// works once. Requests are rate limited per IP and per email.
//
// The codes live in memory: a restart simply means asking for a new code.
//
//   POST /api/register/request-code { email }  -> { ok, expiresIn, resendAfter }
//   POST /api/register/resend      { email }  -> the same
//
// auth.js checks the code with verifyCode() before it creates the account.

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const { buildOtpEmail } = require('./email-template');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CODE_RE = /^\d{6}$/;

function envInt(name, fallback) {
  const n = Number.parseInt(process.env[name], 10);
  return Number.isFinite(n) ? n : fallback;
}

function envBool(name, fallback) {
  const value = process.env[name];
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

const OTP_TTL_SECONDS = envInt('OTP_TTL_SECONDS', 10 * 60);
const RESEND_COOLDOWN_SECONDS = envInt('OTP_RESEND_COOLDOWN_SECONDS', 60);
const MAX_ATTEMPTS = envInt('OTP_MAX_ATTEMPTS', 5);

// Codes are hashed with this secret, so a leaked in-memory entry is useless.
// It falls back to SESSION_SECRET, and in local development to a random value.
const OTP_SECRET =
  process.env.OTP_SECRET || process.env.SESSION_SECRET || crypto.randomBytes(48).toString('base64url');

const LIMITS = {
  requestPerIp: {
    max: envInt('RATE_REQUEST_IP_MAX', 10),
    windowMs: envInt('RATE_REQUEST_IP_WINDOW_SECONDS', 15 * 60) * 1000,
  },
  requestPerEmail: {
    max: envInt('RATE_REQUEST_EMAIL_MAX', 5),
    windowMs: envInt('RATE_REQUEST_EMAIL_WINDOW_SECONDS', 15 * 60) * 1000,
  },
  verifyPerIp: {
    max: envInt('RATE_VERIFY_IP_MAX', 30),
    windowMs: envInt('RATE_VERIFY_IP_WINDOW_SECONDS', 15 * 60) * 1000,
  },
};

// ---------- SMALL SECURITY HELPERS (copied from the EmailLogin logic) ----------

/** A cryptographically secure 6-digit code (000000-999999, uniform). */
function generateOtp() {
  return crypto.randomInt(0, 1000000).toString().padStart(6, '0');
}

/** HMAC-SHA256 of the code, bound to the challenge id, keyed with a secret. */
function hashOtp(code, challengeId, secret) {
  return crypto.createHmac('sha256', secret).update(challengeId + ':' + code).digest('hex');
}

/** Constant-time comparison of two strings. */
function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/** Lowercase and trim an email, or null when it is not a valid address. */
function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  if (!email || email.length > 254) return null;
  if (!EMAIL_RE.test(email)) return null;
  return email;
}

// ---------- RATE LIMITER (fixed window, in memory) ----------

function createRateLimiter() {
  const buckets = new Map();
  let operations = 0;

  function cleanup(t) {
    for (const [key, bucket] of buckets) {
      if (t - bucket.start > 60 * 60 * 1000) buckets.delete(key);
    }
  }

  function hit(key, max, windowMs) {
    const t = Date.now();
    if (++operations % 500 === 0) cleanup(t);

    let bucket = buckets.get(key);
    if (!bucket || t - bucket.start >= windowMs) {
      bucket = { start: t, count: 0 };
      buckets.set(key, bucket);
    }
    bucket.count += 1;

    if (bucket.count > max) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterMs: Math.max(0, bucket.start + windowMs - t),
        limit: max,
      };
    }
    return { allowed: true, remaining: max - bucket.count, retryAfterMs: 0, limit: max };
  }

  return { hit };
}

const limiter = createRateLimiter();

// ---------- CHALLENGE STORE (in memory) ----------

const challenges = new Map(); // id -> { id, email, codeHash, createdAt, expiresAt, attempts, maxAttempts, usedAt, requestIp }

function prune(t) {
  for (const [id, challenge] of challenges) {
    // Keep used challenges for an hour, so the resend cooldown still sees them.
    if (challenge.expiresAt < t - 60 * 60 * 1000) challenges.delete(id);
  }
}

function latestChallenge(email) {
  let latest = null;
  for (const challenge of challenges.values()) {
    if (challenge.email !== email || challenge.usedAt) continue;
    if (!latest || challenge.createdAt > latest.createdAt) latest = challenge;
  }
  return latest;
}

function lastSentAt(email) {
  let latest = null;
  for (const challenge of challenges.values()) {
    if (challenge.email !== email) continue;
    if (!latest || challenge.createdAt > latest.createdAt) latest = challenge;
  }
  return latest;
}

// ---------- ERRORS ----------

function httpError(status, code, message, retryAfter, limit) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  if (retryAfter !== undefined) error.retryAfter = retryAfter;
  if (limit !== undefined) error.limit = limit;
  return error;
}

// ---------- MAILER (SMTP, Resend, or the console in development) ----------

function outboxFile() {
  const dataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
  return process.env.OUTBOX_FILE || path.join(dataDir, 'outbox.jsonl');
}

async function sendOtp({ to, code }) {
  const appName = process.env.APP_NAME || 'Gomoku';
  const expiresMinutes = Math.max(1, Math.round(OTP_TTL_SECONDS / 60));
  const mail = buildOtpEmail({ appName, code, expiresMinutes });
  const from = process.env.MAIL_FROM || appName + ' <no-reply@example.com>';
  const replyTo = process.env.MAIL_REPLY_TO || undefined;

  if (process.env.SMTP_HOST) {
    let nodemailer;
    try {
      nodemailer = require('nodemailer');
    } catch (e) {
      throw new Error('SMTP is configured but nodemailer is not installed. Run: npm install nodemailer');
    }
    const transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: envInt('SMTP_PORT', 587),
      secure: envBool('SMTP_SECURE', false),
      // Proton Mail Bridge uses a self-signed certificate on localhost.
      ...(envBool('SMTP_TLS_INSECURE', false) ? { tls: { rejectUnauthorized: false } } : {}),
      ...(process.env.SMTP_USER
        ? { auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS || '' } }
        : {}),
    });
    await transport.sendMail({
      from,
      to,
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
      ...(replyTo ? { replyTo } : {}),
    });
    return;
  }

  if (process.env.RESEND_API_KEY) {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + process.env.RESEND_API_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [to],
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
        ...(replyTo ? { reply_to: replyTo } : {}),
      }),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error('Resend API error ' + response.status + ': ' + detail.slice(0, 300));
    }
    return;
  }

  // Development fallback: print the code and keep it in data/outbox.jsonl.
  const file = outboxFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(
    file,
    JSON.stringify({ at: new Date().toISOString(), to, subject: mail.subject, code }) + '\n'
  );
  console.log('\n[mail:dev] To: ' + to + '\n[mail:dev] Subject: ' + mail.subject + '\n[mail:dev] Code: ' + code + '\n');
}

// ---------- THE TWO STEPS ----------

/**
 * Make (and email) a new code. Always answers the same way whether or not the
 * email already has an account.
 * @returns {Promise<{ok: true, expiresIn: number, resendAfter: number}>}
 */
async function requestCode(email, ip) {
  const clean = normalizeEmail(email);
  if (!clean) throw httpError(400, 'invalid_email', 'Please enter a valid email address.');

  const t = Date.now();
  prune(t);

  const ipLimit = limiter.hit('request:ip:' + ip, LIMITS.requestPerIp.max, LIMITS.requestPerIp.windowMs);
  if (!ipLimit.allowed) {
    throw httpError(
      429,
      'rate_limited',
      'Too many requests from this network. Please try again later.',
      Math.ceil(ipLimit.retryAfterMs / 1000),
      ipLimit.limit
    );
  }

  const emailLimit = limiter.hit('request:email:' + clean, LIMITS.requestPerEmail.max, LIMITS.requestPerEmail.windowMs);
  if (!emailLimit.allowed) {
    throw httpError(
      429,
      'rate_limited',
      'Too many codes requested for this email. Please try again later.',
      Math.ceil(emailLimit.retryAfterMs / 1000),
      emailLimit.limit
    );
  }

  const cooldownMs = RESEND_COOLDOWN_SECONDS * 1000;
  const last = lastSentAt(clean);
  if (last && t - last.createdAt < cooldownMs) {
    return {
      ok: true,
      expiresIn: Math.max(0, Math.ceil((last.expiresAt - t) / 1000)),
      resendAfter: Math.ceil((last.createdAt + cooldownMs - t) / 1000),
    };
  }

  // Only the newest code is valid.
  for (const challenge of challenges.values()) {
    if (challenge.email === clean && !challenge.usedAt) challenge.usedAt = t;
  }

  const id = crypto.randomUUID();
  const code = generateOtp();
  const challenge = {
    id,
    email: clean,
    codeHash: hashOtp(code, id, OTP_SECRET),
    createdAt: t,
    expiresAt: t + OTP_TTL_SECONDS * 1000,
    attempts: 0,
    maxAttempts: MAX_ATTEMPTS,
    usedAt: null,
    requestIp: ip || null,
  };
  challenges.set(id, challenge);

  try {
    await sendOtp({ to: clean, code });
  } catch (error) {
    console.error('Failed to send signup code email:', error.message);
    challenge.usedAt = Date.now();
    throw httpError(502, 'email_failed', "We couldn't send the email right now. Please try again.");
  }

  return { ok: true, expiresIn: OTP_TTL_SECONDS, resendAfter: RESEND_COOLDOWN_SECONDS };
}

/**
 * Check a code without using it up. The caller marks it used with
 * consumeChallenge() only after the account is really created, so a taken
 * username does not burn the code.
 * @returns the challenge object
 */
function verifyCode(email, code, ip) {
  const clean = normalizeEmail(email);
  if (!clean) throw httpError(400, 'invalid_email', 'Please enter a valid email address.');

  const trimmed = typeof code === 'string' ? code.trim() : '';
  if (!CODE_RE.test(trimmed)) throw httpError(400, 'invalid_code', 'Enter the 6-digit code from your email.');

  const t = Date.now();
  prune(t);

  const ipLimit = limiter.hit('verify:ip:' + ip, LIMITS.verifyPerIp.max, LIMITS.verifyPerIp.windowMs);
  if (!ipLimit.allowed) {
    throw httpError(
      429,
      'rate_limited',
      'Too many attempts. Please wait a moment and try again.',
      Math.ceil(ipLimit.retryAfterMs / 1000),
      ipLimit.limit
    );
  }

  const challenge = latestChallenge(clean);
  if (!challenge) throw httpError(401, 'invalid_code', "That code isn't valid. Request a new one.");
  if (challenge.expiresAt <= t) throw httpError(410, 'code_expired', 'That code has expired. Request a new one.');
  if (challenge.attempts >= challenge.maxAttempts) {
    challenge.usedAt = t;
    throw httpError(429, 'too_many_attempts', 'Too many attempts. Request a new code.');
  }

  const expected = hashOtp(trimmed, challenge.id, OTP_SECRET);
  challenge.attempts += 1;

  if (!safeEqual(expected, challenge.codeHash)) {
    const remaining = challenge.maxAttempts - challenge.attempts;
    if (remaining <= 0) {
      challenge.usedAt = t;
      throw httpError(429, 'too_many_attempts', 'Too many attempts. Request a new code.');
    }
    throw httpError(
      401,
      'invalid_code',
      "That code isn't correct. " + remaining + ' attempt' + (remaining === 1 ? '' : 's') + ' left.'
    );
  }

  return challenge;
}

/** Mark a checked code as used. Returns false if it was already used. */
function consumeChallenge(challenge) {
  if (!challenge || challenge.usedAt) return false;
  challenge.usedAt = Date.now();
  return true;
}

// ---------- ROUTES ----------

const router = express.Router();

function sendError(res, error) {
  const status = error.status || 500;
  if (error.retryAfter) res.set('Retry-After', String(error.retryAfter));
  if (error.code === 'rate_limited') {
    res.set('X-RateLimit-Remaining', '0');
    if (error.limit) res.set('X-RateLimit-Limit', String(error.limit));
  }
  res.status(status).json({
    error: error.message || 'Something went wrong. Please try again.',
    code: error.code || 'server_error',
    ...(error.retryAfter ? { retryAfter: error.retryAfter } : {}),
  });
}

async function requestHandler(req, res) {
  try {
    const body = req.body || {};
    // the browser also sends the wanted username, so a bad or taken bot name is
    // reported BEFORE an email goes out (the real check is still in /api/register)
    if (typeof body.username === 'string') {
      const problem = require('./auth').validateUsername(body.username.trim());
      if (problem) return res.status(400).json({ error: problem });
    }
    res.json(await requestCode(body.email, req.ip));
  } catch (error) {
    if (!error.status) console.error('Signup code request failed:', error);
    sendError(res, error);
  }
}

router.post('/api/register/request-code', requestHandler);
router.post('/api/register/resend', requestHandler);

module.exports = {
  router,
  normalizeEmail,
  requestCode,
  verifyCode,
  consumeChallenge,
};
