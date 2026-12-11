// server/server.js
// One Node.js process: delivers the files in public/ and answers the /api/... routes.
//   npm start   ->   http://localhost:3000

'use strict';

try { require('dotenv').config(); } catch (e) { /* dotenv is optional, settings can come from the system */ }

const path = require('path');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const auth = require('./auth');
const emailAuth = require('./email-auth');
const friendsRouter = require('./friends');
const matchesRouter = require('./matches');
const rankedRouter = require('./ranked');
const ratings = require('./ratings');
const profiles = require('./profiles');
const menuRouter = require('./menu');
const tournamentsRouter = require('./tournaments');
const accountRouter = require('./account');
const feedbackRouter = require('./feedback');
const changelogRouter = require('./changelog');
const maintenance = require('./maintenance');
const backup = require('./backup');
const moderation = require('./moderation');
const anticheat = require('./anticheat');

// ---------- BANS AND ANTI-CHEAT WIRING ----------
// A banned account cannot log in, drops out of the leaderboard, and is taken out of
// the ranked queue and every game at the moment it is banned.
auth.setLoginBlockCheck((username) => moderation.banMessage(username));
ratings.setHiddenCheck((username) => moderation.isBanned(username));
moderation.setBanHook((username) => {
  rankedRouter.removePlayer(username);
  matchesRouter.kickPlayer(username);
});
// Every finished ranked / tournament game is checked for engine help (server/anticheat.js).
matchesRouter.setFinishHook((m) => anticheat.recordGame(m));

const PORT = Number(process.env.PORT) || 3000;

let secret = process.env.SESSION_SECRET;
if (!secret || secret === 'change-me') {
  secret = crypto.randomBytes(32).toString('hex');
  console.warn('WARNING: SESSION_SECRET is not set in .env. Using a random one, so everybody is logged out when the server restarts.');
}

const app = express();
app.set('trust proxy', 1);       // online traffic arrives through Tailscale Funnel; without this secure cookies fail
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
  });
  next();
});

// Logins are kept in PostgreSQL (table user_sessions) when DATABASE_URL is set, so a
// restart, an update or a reboot no longer logs everybody out. Without a database
// (local testing) they stay in memory and a restart logs you out.
let sessionStore;
if (process.env.DATABASE_URL) {
  const PgSession = require('connect-pg-simple')(session);
  sessionStore = new PgSession({
    pool: require('./db').getPool(),
    tableName: 'user_sessions',
    createTableIfMissing: true,      // made the first time the server starts
    pruneSessionInterval: 60 * 60,   // expired logins are removed once an hour
    errorLog: (...args) => console.error('Session store:', ...args),
  });
}

app.use(session({
  name: 'gomoku.sid',
  secret,
  store: sessionStore,
  resave: false,
  saveUninitialized: false,
  rolling: true,                     // every visit gives the login another 30 days
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: 'auto',                  // secure when the request came in over https (needs trust proxy above)
    maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days since the last visit
  },
}));

app.use(express.json({ limit: '10kb' }));
app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

// A deleted account cannot keep using its old session.
app.use('/api', (req, res, next) => {
  const username = req.session && req.session.user && req.session.user.username;
  const gone = username && auth.isGone(username);
  if (!gone) return next();
  req.session.destroy(() => res.status(401).json({ error: 'This account no longer exists.' }));
});

// A banned account is logged out on its next request (and cannot log in again).
app.use('/api', (req, res, next) => {
  const username = req.session && req.session.user && req.session.user.username;
  const message = username && moderation.banMessage(username);
  if (!message) return next();
  req.session.destroy(() => res.status(403).json({ error: message, banned: true }));
});

// Every logged-in request counts as "seen", so friends can show who is online.
app.use('/api', (req, res, next) => {
  if (req.session && req.session.user) friendsRouter.touch(req.session.user.username);
  next();
});

// While a player is in the ranked queue or a ranked game, they cannot create, join or be invited to
// other rooms. (The browser greys these out too, this is the real lock.)
const CASUAL_ENTRY = /^\/(matchmaking\/find|match|match\/bot|match\/join|friends\/invite|friends\/invites\/[^/]+\/join)\/?$/;
app.use('/api', (req, res, next) => {
  if (req.method === 'POST' && req.session && req.session.user && CASUAL_ENTRY.test(req.path)) {
    const reason = rankedRouter.busyReason(req.session.user.username);
    if (reason) return res.status(409).json({ error: reason });
  }
  next();
});

// While maintenance is on, no NEW game can start (running games continue).
const GAME_START = /^\/(matchmaking\/find|match|match\/join|match\/bot|ranked\/queue|friends\/invite|friends\/invites\/[^/]+\/join|tournaments\/[^/]+\/(start|next-round|ready))\/?$/;
app.use('/api', (req, res, next) => {
  if (req.method !== 'POST' || !maintenance.isMaintenance() || !GAME_START.test(req.path)) return next();
  res.status(503).json({ error: 'The site is restarting soon, so no new game can start. Please wait a moment.' });
});

app.use(emailAuth.router);       // /api/register/request-code /api/register/resend
app.use(auth.router);            // /api/register /api/login /api/logout /api/me

// Profile pictures: a small preset id, or null for "use my first letter".
app.post('/api/profile/avatar', auth.requireAuth, (req, res) => {
  const username = req.session.user.username;
  const result = profiles.setAvatar(username, req.body && req.body.avatar);
  if (result.error) return res.status(400).json({ error: result.error });
  res.json({ user: { username, avatar: result.avatar } });
});

app.use(menuRouter.router);      // /api/menu (friends + lobbies + live in one request)
app.use(friendsRouter.router);   // /api/friends/...
app.use(matchesRouter);          // /api/matchmaking/... /api/match/...
app.use(rankedRouter);           // /api/ranked/... (competitive matchmaking, Elo)
app.use(tournamentsRouter.router); // /api/tournaments/... (knockout tournaments)
app.use(accountRouter.router);     // /api/account/... (password, username, delete my account)
app.use(feedbackRouter.router);     // /api/feedback/... (anonymous ideas)
app.use(changelogRouter.router);    // /api/changelog/... (the news list)
app.use(maintenance.router);      // /api/site-status /api/site/... (announcement, restart)
app.use(backup.router);          // /api/admin/... (backups, needs ADMIN_TOKEN)
app.use(moderation.router);      // /api/moderation/... (bans: admins from ADMIN_USERS, or the terminal)

// Admins: everybody's Elo back to the start rating (npm run reset-elo). The game log stays.
app.post('/api/admin/ratings/reset', moderation.adminOnly, (req, res) => {
  const players = ratings.resetAll();
  console.log('[admin] Elo reset for ' + players + ' players' + (req.session && req.session.user ? ' by ' + req.session.user.username : ' from the terminal'));
  res.json({ ok: true, players, elo: ratings.START_ELO });
});
app.use(anticheat.router);       // /api/match/:id/away|report + /api/anticheat/... (admins)

// The leaderboard: top players by Elo, your own rank (even if you are not in the top) and the latest games.
app.get('/api/leaderboard', auth.requireAuth, (req, res) => {
  res.json(ratings.leaderboard(req.query.limit, req.session.user.username));
});

// A player's public profile card: Elo, rank, record, tournaments and latest games.
// (Opened by clicking a username in the friend list.)
app.get('/api/profile/:username', auth.requireAuth, (req, res) => {
  const username = String(req.params.username || '');
  if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) return res.status(400).json({ error: 'That is not a valid player name.' });
  const rating = ratings.profile(username);
  res.json({
    user: { username: rating.username, avatar: profiles.getAvatar(username), online: friendsRouter.isOnline(username) },
    rating,
    tournaments: tournamentsRouter.historyFor(username),
  });
});
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

// Pages, scripts and styles: the browser must ask every time whether there is a
// newer version (it gets a tiny "304 not changed" when there is none), so an update
// shows up at once instead of after hours. Pictures and sounds may be kept a week.
app.use(express.static(path.join(__dirname, '..', 'public'), {
  setHeaders(res, file) {
    if (/\.(html|js|css|json|webmanifest)$/i.test(file)) res.setHeader('Cache-Control', 'no-cache');
    else res.setHeader('Cache-Control', 'public, max-age=604800');
  },
}));

// Errors always come back as { error: "text" }
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 500) console.error(err);
  res.status(status).json({ error: status === 500 ? 'Server error. Please try again.' : 'Bad request.' });
});

// Everything that keeps data in PostgreSQL loads it before the server listens.
Promise.all([ratings.init(), auth.init(), friendsRouter.init(), profiles.init(), feedbackRouter.init(), changelogRouter.init(),
  moderation.init(), anticheat.init()]).then(() => {
  app.listen(PORT, () => {
    console.log('GOMOKU server on http://localhost:' + PORT + '  (accounts: ' + auth.storeDescription + ')');
    backup.start();
  });
}, (err) => {
  console.error('Cannot start: could not load the data from PostgreSQL:', err.message);
  process.exit(1);
});
