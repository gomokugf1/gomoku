# GOMOKU (Five in a Row) - browser version

One Node.js server delivers the pages, handles login and runs every match. Players
open the address in a browser; the browser only draws things and sends clicks. The
server decides who is logged in, who plays whom, whether a move is legal and who wins.

> New here? [SETUP.md](SETUP.md) is the step-by-step guide to put it on your network
> with PostgreSQL. This file explains how it works and every setting.

---

## 1. Setting it up

### What you need

* **Node.js 18 or newer** (`node -v`).
* **PostgreSQL** for the full version: accounts, ratings, friends, pictures, moderation and feedback all live in it. Without `DATABASE_URL` the server falls back to small JSON files in `data/`, which is fine for trying it out on one machine.

### Install and run

```
npm install
npm start
```

Open <http://localhost:3000>.

### The `.env` file

Copy `.env.example` to `.env` and fill it in. Without a `.env` everything still
starts, but you get a warning and everybody is logged out whenever the server restarts.

```
cp .env.example .env
```

At least set a secret (otherwise a random one is used on every start):

```
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Put the result in `SESSION_SECRET=...`. For the full version also set the database:

```
DATABASE_URL=postgres://USER:PASSWORD@localhost:5432/gomoku
```

**Restart the server after changing `.env`.**

### The database

Create the database (and optionally a user). Everything else - including the accounts
table - is created by the server at start:

```sql
CREATE DATABASE gomoku;
```

```env
DATABASE_URL=postgres://USER:PASSWORD@localhost:5432/gomoku
```

The tables are: `users`, `ratings`, `ranked_games`, the `leaderboard` view,
`profiles`, `friend_names`, `friendships`, `friend_requests`, `moderation`,
`feedback` and `changelog`. `schema.sql` creates all of them by hand if you prefer.

### Run it on a server (secure setup)

See **[README-SERVER.md](README-SERVER.md)** for the full step-by-step guide
(systemd/pm2, HTTPS reverse proxy, email, backups). The short version:

* Put it behind HTTPS (Tailscale Funnel, Caddy or nginx). The login cookie is only
  `secure` when the request came in over HTTPS - and plain HTTP would send passwords
  unencrypted.
* Use a **strong database password**, keep PostgreSQL on `localhost` (or a private
  network) and do not expose its port.
* Set `SESSION_SECRET` and (for backups) `ADMIN_TOKEN` in `.env`; never commit `.env`.
* Run it with pm2 or systemd so it restarts after a reboot, and copy `data/backups/`
  (and `pg_dump` dumps) somewhere else regularly.
* The server already sends `nosniff`, `X-Frame-Options: DENY` and
  `Referrer-Policy: same-origin`, every page has a Content-Security-Policy, and all
  SQL uses parameters (no string-built queries).

### Run the tests

```
npm test
```

They cover the rules, settings, matches, Elo/ranked pairing, the leaderboard and
tournaments. They need no database and no running server.

### Let other people on your network play

The server listens on all interfaces, so other devices can reach it:

1. Find your computer's LAN IP: `ipconfig` (Windows) - e.g. `192.168.1.50`.
2. Allow the port through the firewall (Windows: allow Node.js on **Private**
   networks, or as admin: `New-NetFirewallRule -DisplayName "Gomoku" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow`).
3. Others open `http://192.168.1.50:3000` - same Wi-Fi/LAN.

### Making it public (internet)

The easy way is **Tailscale Funnel** (`tailscale funnel 3000`), which gives you an
HTTPS address. Or forward a port on your router and put **HTTPS in front** (e.g.
Caddy or nginx) - never expose plain HTTP: passwords would travel unencrypted.
The server trusts the proxy header, so secure cookies work behind HTTPS.

---

## 2. How it works

* **One Express server** (`server/server.js`) serves the files in `public/` and answers the `/api/...` routes. No build step, no framework on the browser side.
* **Login** is a signed session cookie (`express-session`). It lasts 30 days from the last visit, and with `DATABASE_URL` the logins are kept in PostgreSQL (table `user_sessions`), so a restart does not log anybody out. Passwords are never stored - only a salted scrypt hash (`server/auth.js`).
* **The server is the referee:** the board, the clock, room state and ranked pairing live in `server/matches.js`, `server/ranked.js` and `server/rules.js`. The page only draws what the server says.
* **In memory:** running matches, tournaments, invitations and the ranked queue (and logins, when there is no database). A restart ends them (tournaments and matches have to be re-made).
* **Storage:** with `DATABASE_URL`, everything that must survive a restart is in PostgreSQL (accounts, ratings and the game log, friends, profile pictures, moderation, feedback). Without it, small JSON files in `data/` are used instead. Ratings backups stay JSON files in `data/backups/`.

### The pages

| Page | What it does |
|---|---|
| `index.html` | Front page with an animated demo board, "Continue as …" when logged in |
| `about.html` | Who are we? - the jobs behind the site |
| `legal.html` | Terms of use and privacy policy |
| `login.html` | Log in or create an account (with a smooth login/signup switch) |
| `matchmaking.html` | The hub: **Play**, **Tournament**, **Spectator**, **Leaderboard** and **Friends** tabs |
| `lobby.html` | Waiting room: the host sets the game settings and starts it |
| `game.html` | The 19×19 match (or a watched match with `?watch=1`) |
| `leaderboard.html` | Full leaderboard page |
| `local.html` | Two players on one computer |

On the matchmaking page the cards can be **dragged into another order** (it is saved
in your browser), and usernames in the friend list open a
**profile card** (Elo, rank, record, tournament results, recent games).

### The ways to play

* **Quick match** - the server pairs you with the next free player.
* **Room** - create a public or private room, share the code, or join a public lobby from the list.
* **Ranked (Competitive)** - the matchmaker pairs players by Elo. Everybody starts at 300; new players' ratings move fastest (see `server/ratings.js`).
* **Tournament** - a knockout cup with 2, 4, 8, 16 or 32 players (see below).
* **Local** - two players taking turns on one screen.

### The game clock

Every online game has 5 minutes per player (`CLOCK_MS` in `server/matches.js`).
Only the clock of the player to move runs. Whoever reaches 0 loses - also in ranked
games. See `game.html` for the countdown, the bars and the low-time colours.

---

## 3. Configuration (`.env`)

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `3000` | Port the server listens on |
| `SESSION_SECRET` | random each start | Signs the login cookie. Set it, or everyone is logged out after a restart |
| `DATABASE_URL` | empty | PostgreSQL for everything that is stored. Empty = JSON files in `data/` (local testing) |
| `DATA_DIR` | `./data` | Where the JSON files live |
| `BACKUP_INTERVAL_HOURS` | `6` | Automatic backup interval (only when something changed) |
| `BACKUP_KEEP` | `30` | How many backup files to keep |
| `ADMIN_TOKEN` | empty | Switches on the `/api/admin/...` backup routes and the `npm run ban` terminal commands (header `x-admin-token`) |
| `ADMIN_USERS` | empty | Usernames (comma separated) that get the **Admin** page: bans, anti-cheat, reports, replays |

`DATA_DIR`, backup settings and the token are read when the server starts -
**restart after changing them**.

For signup email (Resend, DNS records, reply-to address), see
**[README-MAIL.md](README-MAIL.md)**.

---

## 4. Accounts and feedback

### Seeing the accounts that were made

* **With PostgreSQL:** `SELECT username, created_at FROM users ORDER BY created_at;`
  (or open the database with any SQL tool). **Without a database:** `data/users.json`
  (names, scrypt hashes, creation time).
* Player stats live in the `ratings` table (or `data/ratings.json`); the leaderboard
  page shows them ranked.

Passwords cannot be read back - only hashes are stored. A player who forgot theirs
needs a new one set in the database/file (or a new account).

### Feedback from players

The **Feedback** tab lets players report a bug or ask to add/remove something. The
list is visible to everybody **without names**. It is stored in the `feedback` table
(or `data/feedback.json`).

### Backup routes

`ADMIN_TOKEN` switches on the backup routes (see the next section). There is no web
page for them - use `curl` or Postman.

### Bans and anti-cheat

**Admins** are the usernames in `ADMIN_USERS` in `.env` (e.g. `ADMIN_USERS=lauge,sophey`,
restart after changing it). They see an **Admin** link in the top bar of the matchmaking
page, which opens `admin.html`:

* **Suspicious players** - most suspicious first, with a score and the signs behind it.
* **A player** - their signs, every checked game, the reports about them, and Ban/Unban.
* **Replay** - any checked game move by move, with the thinking time of every move as a
  chart (forced moves are marked) and the numbers the checks are based on.
* **Reports** - what players reported (the 🚩 Report button in a game), "Mark handled".
* **Ban a player** - by name, with a reason the player sees.

A **ban** logs the player out at once, refuses their login ("This account is banned:
reason"), makes them lose the game they are playing (the opponent wins, Elo as usual),
takes them out of the ranked queue, and hides them from the leaderboard. Unban undoes
all of it except the lost game. Admins cannot be banned.

From the **server terminal** (needs `ADMIN_TOKEN` in `.env`, talks to the running server):

```
npm run ban -- <username> [reason...]
npm run unban -- <username>
npm run bans
npm run suspects
```

**Anti-cheat never bans by itself.** After every ranked and tournament game between two
people, `server/anticheat.js` checks each player:

| Sign | What it means |
|---|---|
| `steady-timing` | almost the same thinking time on every move (people are fast on easy moves and slow on hard ones) |
| `no-fast-forced` | not faster when there was only one move (blocking a four) - people block at once |
| `left-tab` | left the game tab/window in many of their own turns (the browser reports it) |
| `elo-jump` | +200 Elo or more within 24 hours |
| `upset-streak` | 3+ wins in a row against players rated 150+ higher |
| reports | different opponents reported the player |

The signs of the last 30 days add up to a score (low / medium / high). A flag is a
reason to look closer, never proof: a very good player can trigger it, and a careful
cheater can avoid some of it. The limits are in `LIMITS` at the top of
`server/anticheat.js`. Checked games and reports are stored in `data/anticheat.json`
(or the `anticheat_state` table); the newest 2000 games are kept.

---

## 5. Backups and restore

* **Automatic:** one when the server starts, then every `BACKUP_INTERVAL_HOURS`
  (default 6) if something changed, and one when it stops. Files:
  `data/backups/ratings-YYYYMMDD-HHMMSS.json`. The newest `BACKUP_KEEP` (30) are kept.
* A backup is plain JSON - copy the folder to another disk, USB stick or cloud folder.
* **Admin routes** (need `ADMIN_TOKEN` in `.env` and the header `x-admin-token: <token>`):

  | Method | Route | Does |
  |---|---|---|
  | GET | `/api/admin/backups` | list the backup files |
  | POST | `/api/admin/backup` | make a backup now |
  | GET | `/api/admin/backup/download` | download the current data as one JSON file |
  | POST | `/api/admin/restore` | `{ "file": "ratings-....json" }` puts a backup back (a safety backup is made first) |

  Example: `curl -H "x-admin-token: TOKEN" -X POST http://localhost:3000/api/admin/backup`
* **From the command line** (stop the server first):
  `npm run restore -- data/backups/ratings-20261207-120000.json` (without a file it lists them).
* For the **whole database** (accounts too) also use PostgreSQL's own tool:
  `pg_dump "$DATABASE_URL" > gomoku.sql`.

---

## 6. Changing things

Most limits are constants at the top of the file that owns them. Restart after a server change.

| I want to change… | Where |
|---|---|
| Tournament sizes (2/4/8/16/32) | `SIZES` in `server/tournaments.js` **and** `TOURNAMENT_SIZES` in `public/tournament.js` (and the `<select>` in `matchmaking.html`) |
| Max open tournaments / when one expires | `MAX_OPEN`, `TTL_MS` in `server/tournaments.js` |
| Elo start, floor, K per player, new season | `START_ELO`, `MIN_ELO`, `kFactor()`, `RATING_SEASON` in `server/ratings.js` (reset now: `npm run reset-elo -- yes`) |
| Ranked pairing windows | `STAGES` in `server/ranked.js` |
| Game clock (5 min) | `CLOCK_MS` in `server/matches.js` |
| Ranked forfeit time / watchable ranked games | `RANKED_FORFEIT_MS`, `RANKED_WATCHABLE` in `server/matches.js` |
| Default lobby settings | `DEFAULTS` in `server/settings.js` |
| Board size (19) | `SIZE` in `server/rules.js` (the pages draw whatever board the server sends) |
| Friends limit / "online" window | `MAX_FRIENDS`, `ONLINE_MS` in `server/friends.js` |
| Login brute-force limits | the `Limiter(...)` lines in `server/auth.js` |
| Backups | `BACKUP_INTERVAL_HOURS`, `BACKUP_KEEP` in `.env` |

There is no config for the look: edit the CSS files in `public/` (the theme colours
are repeated in `style.css` and the page CSS files).

---

## 7. Tournaments

A tournament is a knockout cup organized by its host:

1. The host creates one (2, 4, 8, 16 or 32 players) - the host **organizes and does not play**.
2. Players join from the Tournament tab (or with a join code, if the host set one; coded tournaments are not listed publicly).
3. The host can drag the names inside the chart to change the pairings, randomize, kick players, close the entry (then fewer players can start) or delete it.
4. When the list is ready the host starts it. The whole bracket is drawn at once, sized to the exact number of players - there are no byes.
5. Each match needs both players to press **Ready**; the game then starts as a normal casual game (no Elo change). When a round is complete the host presses **Start next round**.
6. Live matches can be watched by others (unless the host turned spectators off). The winner of the final is the champion, and the result shows on the players' profile cards.

The host can also fill the empty places with **bots** to preview the whole flow -
bots never play a real game (bot vs bot picks a winner, a bot against a person
always loses), and bot-filled tournaments are marked as a demo and stay out of profiles.

---

## 8. API (short reference)

All routes send and return JSON. Errors are a 4xx status with `{ "error": "text for the player" }`.

**Accounts**

| Method | Route | Sends / Returns |
|---|---|---|
| POST | `/api/register` | `{ username, password }` → logs in |
| POST | `/api/login` | `{ username, password }` |
| POST | `/api/logout` | `{ ok: true }` |
| GET | `/api/me` | `{ user: { username, avatar } }` or 401 |
| POST | `/api/profile/avatar` | `{ avatar: "p1"…"p24" }` or `null` |
| GET | `/api/account` | `{ user, admin }` |
| POST | `/api/account/password` | `{ currentPassword, newPassword }` |
| POST | `/api/account/delete` | `{ password }` → removes the account too |

**Moderation and anti-cheat** (admins from `ADMIN_USERS`, or the header `x-admin-token`)

| Method | Route | Sends |
|---|---|---|
| GET | `/api/moderation/me` | `{ admin }` - any logged-in player |
| GET | `/api/moderation/users` | the account list with online/admin/banned |
| POST | `/api/moderation/ban` · `unban` | `{ username, reason? }` |
| GET | `/api/anticheat/overview` | suspicious players (score, signs) + the latest reports |
| GET | `/api/anticheat/player/:name` | one player's signs, checked games and reports |
| GET | `/api/anticheat/game/:id` | one checked game with every move and thinking time |
| POST | `/api/anticheat/reports/:id/handled` | `{ undo? }` |
| POST | `/api/match/:id/report` | `{ reason: engine\|abuse\|other, text? }` - a player reports the opponent |
| POST | `/api/match/:id/away` | `{ away }` - the game page, when the player leaves/returns during their turn |
| POST | `/api/account/delete` | `{ password }` - deletes your own account |

**Playing**

| Method | Route | Sends / Returns |
|---|---|---|
| GET | `/api/menu` | friends, lobbies and live games in one request |
| POST | `/api/matchmaking/find` | → `{ matchId, status }` |
| POST | `/api/match` | `{ visibility }` → `{ matchId, code }` |
| POST | `/api/match/join` | `{ code }` or `{ matchId }` |
| GET | `/api/match/:id/state` | `?since=` → the match (or `{ unchanged }`) |
| POST | `/api/match/:id/move` | `{ row, col }` |
| POST | `/api/match/:id/settings` · `start` · `restart` · `leave` | host / player actions |
| GET | `/api/watch/:id` | spectator view of a started public match |
| POST | `/api/ranked/queue` · GET `/status` · POST `/cancel` | competitive matchmaking |
| GET | `/api/leaderboard` | `?limit=` → top players, your row, latest games |
| GET | `/api/profile/:username` | the public profile card |
| POST | `/api/feedback` | `{ kind: "bug" \| "add" \| "remove" \| "other", text }` |
| GET | `/api/feedback` | `{ items }` (always anonymous) |

**Friends, tournaments**

| Method | Route |
|---|---|
| GET/POST | `/api/friends` · `/request` · `/accept` · `/decline` · `/remove` · `/invite` · `/invites/:id/join` · `/invites/:id/dismiss` |
| GET | `/api/tournaments` |
| POST | `/api/tournaments` · `/join-by-code` · `/:id/join` · `/:id/leave` · `/:id/settings` · `/:id/seed` · `/:id/bots` · `/:id/start` · `/:id/next-round` · `/:id/ready` · `/:id/kick` · `/:id/close` · `/:id/delete` |

---

## 9. Files

```
server/
  server.js       Express on PORT, trust proxy, sessions, static files, wiring
  auth.js         register/login/logout/sessions, password hashing, account storage
  account.js      account tools (change password, delete account)
  moderation.js   bans (enforced), admins from ADMIN_USERS, /api/moderation routes
  anticheat.js    anti-cheat: move timing, forced moves, tab switches, Elo patterns, reports
  admin-cli.js    npm run ban / unban / bans / suspects (terminal, uses ADMIN_TOKEN)
  friends.js      friends, requests, online status, invitations
  profiles.js     optional profile pictures (a preset id per player)
  menu.js         one request for friends + lobbies + live games
  matches.js      quick match, rooms, lobby, running matches, clocks
  ranked.js       competitive matchmaking: queue, accept phase, Elo windows, pairing
  ratings.js      Elo maths, ranked game log, leaderboard, profile stats
  tournaments.js  knockout tournaments: brackets, seeding, rounds, bots
  bot.js          the casual Gomoku opponent
  feedback.js     anonymous ideas/bug reports
  backup.js       automatic + manual backups, /api/admin routes
  restore.js      command-line restore
  rules.js        Gomoku rules: legal move, five in a row, draw
  db.js           PostgreSQL connection (only with DATABASE_URL) + SQL schema
public/
  index / login / matchmaking / lobby / game / leaderboard / local   .html .css .js
  tournament.js/.css        the Tournament tab, the bracket chart
  profile-card.js/.css      the player card opened from a friend name
  account-dialog.js/.css    the Account popup (password, username, delete my account)
  admin.html/.js/.css       the Admin page: bans, anti-cheat list, reports, game replays
  drag-layout.js            reorder the cards (saved in the browser)
  api.js                    the one fetch helper
  session.js                user name, logout, avatar button
  avatar.js / avatar-picker.js   profile pictures and the picker dialog
  style.css                 shared colours, board, buttons, avatars, dropdowns…
data/  (not in git - only used without DATABASE_URL, plus the backups)
  users.json friends.json profiles.json ratings.json moderation.json feedback.json backups/
```

---

## 10. Troubleshooting

* **"SESSION_SECRET is not set"** - put one in `.env` (see above); otherwise everyone is logged out on restart.
* **Port 3000 is already in use** - another server is running; stop it (`Ctrl+C`) or set another `PORT`.
* **Other devices cannot connect** - check the firewall rule, that both devices are on the same network, and use the LAN IP (`ipconfig`), not `localhost`.
* **Data disappeared after a restart** - accounts/friends/ratings persist, but matches and tournaments are in memory by design (logins too when there is no database).
* **Lost the admin token** - read it from `.env`; it has no other copy.

## 11. Git

Never commit `node_modules/`, `.env`, `data/` or `dist/` (already in `.gitignore`).
Pull before you start, push small commits often.
