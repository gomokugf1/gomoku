# GOMOKU (Five in a Row), browser version

One Node.js server delivers the pages, handles login and runs every match.
Players open the address in a browser. The browser only draws things and sends
clicks. The server decides who is logged in, who plays whom, whether a move is
legal and who wins.

## Run it on your computer

```
npm install
npm start
```

Open http://localhost:3000. To test two players, use one normal window and one
private/incognito window (each has its own login cookie).

Settings go in a `.env` file (copy `.env.example`). Without a `.env` everything
still starts, but you get a warning and everybody is logged out when the server restarts.

```
npm test      # tests for the game rules
```

## Files

```
server/
  server.js    Express on PORT (default 3000), trust proxy, sessions, serves public/
  auth.js      register, login, logout, sessions, password hashing, account storage
  matches.js   quick match, rooms, lobby, running matches
  rules.js     Gomoku rules: legal move, five in a row, draw
  db.js        PostgreSQL connection (only used when DATABASE_URL is set)
public/
  index.html (+ index.js, home.css)    front page: the Play button goes to matchmaking (or login)
  login / matchmaking / lobby / game   .html .css .js each
  start.html (+ .css .js)              front page before a game: rules, who starts, time per player.
                                       start.html = local game, ?mode=room&match=ID = the online room lobby
                                       (same page + side panel with the room code and the players)
  local.html + local.js                two players on one computer (opened from start.html)
  winner.js + winner.css               the win popup with confetti (local.js and game.js)
  (local game) chess clock: time per player is chosen on start.html (2/5/10/15/30 min), logic is in local.js
  api.js       the one fetch helper: api('POST', '/api/match/' + id + '/move', { row, col })
  session.js   shows the user name, Log out button
  style.css    shared colours, board and fonts
  assets/      icon
```

Page flow: front page -> login -> matchmaking -> lobby -> game. Every page has a Back button top left.
Rooms: matchmaking -> Create a room makes the room at once -> start.html?mode=room&match=ID is the LOBBY:
the rules, who starts, time per player, and a side panel with the room code and the players (host + guest).
Join: type the code -> the same lobby. The page asks the server twice a second, so both see the same thing live.
The HOST can change the settings and press Start game (when the guest is there). The GUEST sees every change,
but all choices and the Start button are locked; the server refuses settings/start from anybody but the host.
Colours are handed out when the host presses Start (who starts = Black, Random is picked then).
If the host leaves the lobby the room closes; if the guest leaves, the seat is free again.
Quick match uses the defaults (10 min, the first player is Black).
Online games have the same chess clock as the local game. The SERVER keeps the time (game.js only counts down
between polls so it looks smooth). When a clock reaches zero the other player wins (`endReason: 'time'`).
Local game: login -> matchmaking -> start (rules, names, who starts) -> local.
start.js saves the setup in `sessionStorage` (`gomokuLocalSetup`); local.js sends you back to start.html if it is missing.
The player who starts plays Black. "Random" is a 50/50 pick made once when you press Start. Leaving or finishing a game
goes back to matchmaking, logging out goes back to login. Every page checks
`GET /api/me` and goes to login.html when you are not logged in.

## API

All routes send and return JSON. Errors are a 4xx status with `{ "error": "text for the player" }`.

| Method | Route | Sends | Returns |
|---|---|---|---|
| POST | /api/register | { username, password } | { user } and logs in |
| POST | /api/login | { username, password } | { user } |
| POST | /api/logout | | { ok: true } |
| GET | /api/me | | { user } or 401 |
| POST | /api/matchmaking/find | | { matchId, status } (waiting or playing) |
| POST | /api/match | { minutes, starter } (optional starting settings) | { matchId, code } (new room) |
| POST | /api/match/:id/settings | { minutes, starter } (host only, in the lobby) | { match } |
| POST | /api/match/:id/start | (host only, guest must be there) | { match } |
| POST | /api/match/join | { code } | { matchId, room } |
| GET | /api/match/:id/state | | { match } |
| POST | /api/match/:id/move | { row, col } | { match } |
| POST | /api/match/:id/restart | | { match } |
| POST | /api/match/:id/leave | | { ok: true } |

The match object has what the spec lists (`status`, `board`, `turn`, `moves`,
`winner`, `players`, `myRestartAccepted`, `otherRestartAccepted`) plus a few
extras the page needs: `id`, `code`, `myColor`, `lastMove`, `winningLine`,
`endReason` (`five`, `draw`, `left` or `time`), `opponentLeft`, `clock` ({ black, white } ms left),
`minutes`, `starter` (host/guest/random), `startedWithRandom`, `room`, `host`, `guest` and `isHost`.

## Rules (all checked in server/rules.js)

19x19 board, Black starts, a move needs status `playing`, your turn, a square
on the board and empty. Five **or more** in a row wins. A full board is a draw.
Restart needs both players to press it (same colours, both clocks full again). If a player leaves during a game the
other player wins. If a player's clock reaches zero the other player wins.

## Accounts

* Usernames 3-20 characters (letters, numbers, `_`), passwords at least 8.
* Only a salted scrypt hash is stored. Login cookie: `httpOnly`, `sameSite: 'lax'`, `secure` on https.
* **No `DATABASE_URL`:** accounts go in `data/users.json` (local testing).
  Accounts from the old Electron app can be copied here: same file format.
* **With `DATABASE_URL`:** PostgreSQL with a `users` table (`id`, `username`,
  `password_hash`, `created_at`). The SQL to create it is at the top of `server/db.js`.
  Queries use `$1`, `$2`. All account code is in `server/auth.js`.

## Going online

The server team runs it with pm2 and Tailscale Funnel. Deploy with:

```
git pull && npm install && pm2 restart gomoku
```

Matches and login sessions are kept in memory, so a restart ends running
matches and logs everybody out. Set `SESSION_SECRET` in `.env` on the server.

## Git

Never commit `node_modules/`, `.env`, `data/` or `dist/` (already in `.gitignore`).
Pull before you start, push small commits often.
