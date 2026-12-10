# Setting up the Gomoku website on your network (from scratch, with PostgreSQL)

This is the step-by-step guide for putting the game on a computer that other people on
your network can use, with **PostgreSQL** as the storage. For how the code works and
every setting, see [README.md](README.md).

You will end up with: `http://<your-ip>:3000` for your network (and optionally an HTTPS
address for the internet), all accounts/friends/ratings/tournaments in one database.

---

## 0. What you need

* A computer that stays on while people play (Windows, Linux or macOS).
* **Node.js 18 or newer** - <https://nodejs.org> (`node -v` to check).
* **PostgreSQL 14 or newer** - installed and running.
* This project folder.

---

## 1. Install and start PostgreSQL

**Windows:** run the PostgreSQL installer (you may already have it, e.g. 19). It asks
for a port and a password for the `postgres` superuser - remember both. It runs as a
Windows service automatically.

**Linux (Debian/Ubuntu):**

```
sudo apt install postgresql
sudo systemctl enable --now postgresql
```

Check that it listens (the default port is 5432). If the installer chose another port -
this machine runs PostgreSQL on **5000** - use that number everywhere below and in
`DATABASE_URL`.

```
psql --version
```

The PostgreSQL `bin` folder has `psql`, `createdb`, `pg_dump`. On Windows it is
`C:\Program Files\PostgreSQL\<version>\bin` - add it to your PATH, or use the full path.

---

## 2. Create the database and a user

Open a shell as the PostgreSQL superuser (`postgres`):

```
psql -U postgres -h localhost -p 5432
```

Then (choose your own strong password!):

```sql
CREATE USER gomoku WITH PASSWORD 'CHANGE_ME_to_a_long_password';
CREATE DATABASE gomoku OWNER gomoku;
\q
```

That is all. At the first start the server creates **every table itself**: accounts,
ratings and the game log, the leaderboard view, profile pictures, friends, moderation,
feedback and the changelog. (If you prefer to create them by hand, run
`psql -U gomoku -h localhost -p 5432 -d gomoku -f schema.sql` - it is the same schema.)

---

## 3. Install the app

Open a terminal in the project folder:

```
npm install
```

---

## 4. Write the `.env` file

Copy `.env.example` to `.env` and fill it in:

```
PORT=3000

# long random text - without it everybody is logged out on every restart
SESSION_SECRET=...

# the database from step 2
DATABASE_URL=postgres://gomoku:YOUR_PASSWORD@localhost:5432/gomoku

# optional: token for the backup routes
ADMIN_TOKEN=...

# optional backup settings
BACKUP_INTERVAL_HOURS=6
BACKUP_KEEP=30
```

Make the two random values with:

```
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

`.env` holds secrets: never commit it or put it in `public/`.

---

## 5. First start

```
npm start
```

You should see:

```
GOMOKU server on http://localhost:3000  (accounts: PostgreSQL)
```

Open <http://localhost:3000>, create an account, and press **Account** in the top
bar to change your password or username, or to delete your account.

---

## 6. Reach it from other devices on your network

1. Find your LAN IP: `ipconfig` (Windows) or `ip addr` (Linux) - e.g. `192.168.1.50`.
2. Allow the port in the firewall:
   * Windows (PowerShell as admin):
     `New-NetFirewallRule -DisplayName "Gomoku" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow`
   * Linux with ufw: `sudo ufw allow 3000/tcp`
3. Other devices open `http://192.168.1.50:3000`.

**Do not expose PostgreSQL.** It only needs `localhost`. Check with `netstat -an | findstr 5432`:
the address should be `127.0.0.1`/`::1`, not `0.0.0.0`.

---

## 7. Optionally: make it reachable from the internet (HTTPS!)

For people outside your network you need HTTPS - passwords must never go over plain
HTTP. Two easy options:

**A. Tailscale (recommended, no router changes)**

```
tailscale up
tailscale funnel 3000
```

You get an `https://....ts.net` address. The server trusts the proxy header, so
sessions work.

**B. Your own domain with Caddy (or nginx)**

1. Forward ports 80/443 on the router to this computer.
2. Install [Caddy](https://caddyserver.com) and a `Caddyfile`:

```
gomoku.example.com {
    reverse_proxy localhost:3000
}
```

Caddy gets the HTTPS certificate by itself. Do NOT forward port 3000 directly.

---

## 8. Keep it running

Matches, sessions and tournaments are in memory, so a restart ends them - but
accounts, friends, ratings and everything else come back from the database.

**Any OS, with pm2:**

```
npm install -g pm2
pm2 start server/server.js --name gomoku
pm2 save
pm2 startup        # prints one command to run so it starts after a reboot
```

**Linux with systemd** (`/etc/systemd/system/gomoku.service`):

```
[Unit]
Description=Gomoku
After=network.target postgresql.service

[Service]
WorkingDirectory=/path/to/gomoku
ExecStart=/usr/bin/node server/server.js
Restart=always
User=gomoku

[Install]
WantedBy=multi-user.target
```

Then `sudo systemctl enable --now gomoku`.

---

## 9. Backups

* The server writes `data/backups/ratings-YYYYMMDD-HHMMSS.json` automatically
  (at start, every `BACKUP_INTERVAL_HOURS` when something changed, and on stop).
* Copy the backup folder somewhere else, or download it through the admin routes:

```
curl -H "x-admin-token: YOUR_TOKEN" http://localhost:3000/api/admin/backup/download
```

* For the whole database (accounts too), the real backup is PostgreSQL's:

```
pg_dump "postgres://gomoku:PASSWORD@localhost:5432/gomoku" > gomoku-backup.sql
```

* Restore: `psql "postgres://..." < gomoku-backup.sql` (or `npm run restore -- <file>`
  for the ratings backup).

---

## 10. Security checklist

- [ ] HTTPS in front (Tailscale Funnel or Caddy) - never plain HTTP for the internet.
- [ ] A long random `SESSION_SECRET`, `ADMIN_TOKEN` and database password.
- [ ] PostgreSQL listens only on localhost, not on the network.
- [ ] `.env` is not shared and not in git.
- [ ] Regular backups, stored on another disk.
- [ ] Keep Node.js, PostgreSQL and the dependencies updated (`npm update`, `npm audit`).
- [ ] The server already sends security headers, every page has a Content-Security-Policy,
      passwords are scrypt hashes, and every SQL query is parameterized.

---

## 11. Troubleshooting

| Problem | Fix |
|---|---|
| `EADDRINUSE` on start | Something else uses port 3000: stop it or set another `PORT` |
| `relation "users" does not exist` | Create the table from step 2 |
| `password authentication failed` | The password in `DATABASE_URL` is wrong (special characters must be URL-encoded) |
| `Cannot start: could not load the data from PostgreSQL` | Is PostgreSQL running, and is the database reachable? |
| Other devices cannot connect | Firewall rule, same network, use the LAN IP (not localhost) |
| Everybody logged out after restart | `SESSION_SECRET` is missing from `.env` |
