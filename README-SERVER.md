# Putting Gomoku on a server

This is the short, practical guide for running the site on a real server.
It assumes Linux (Debian/Ubuntu style). A Windows note is at the end.

The app is one Node.js process: `server/server.js`. It serves the pages in
`public/` and answers the `/api/...` routes on `PORT` (default 3000).

---

## 1. What you need

- **Node.js 18 or newer** (an LTS version is best) and `npm`
- **Optional PostgreSQL** - without it the app uses JSON files in `data/`
- **A domain** (for HTTPS and for sending signup emails)
- **A Resend account** (or an SMTP provider) if players should get signup codes by email
- A reverse proxy for HTTPS - **Caddy** is the easiest, **nginx** works too

---

## 2. Copy the files

```bash
sudo mkdir -p /opt/gomoku
sudo chown "$USER" /opt/gomoku
# copy the project into /opt/gomoku (git clone, scp, rsync ...)
cd /opt/gomoku
npm install --omit=dev
```

Keep these across updates: `.env`, `data/` (when not using PostgreSQL), and
the `public/` folder that belongs to the version you run.

---

## 3. Configure `.env`

Copy the example and edit it:

```bash
cp .env.example .env
chmod 600 .env
```

Minimum for a public server:

```ini
PORT=3000
SESSION_SECRET=long-random-text
```

Make the secret with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Useful settings:

| Setting | What it does |
|---|---|
| `DATABASE_URL` | `postgres://gomoku:PASSWORD@localhost:5432/gomoku` - leave empty for `data/*.json` |
| `DATA_DIR` | Where the JSON files live (default `./data`) |
| `RESEND_API_KEY` / `MAIL_FROM` / `MAIL_REPLY_TO` | Send signup codes through Resend |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` | Send signup codes through SMTP instead |
| `OTP_TTL_SECONDS` | How long a signup code lives (default 600 = 10 min) |
| `OTP_RESEND_COOLDOWN_SECONDS` | Wait before a code can be resent (default 60) |
| `ADMIN_TOKEN` | Switches on the backup routes (see section 9) and `npm run ban -- name` in the terminal |
| `ADMIN_USERS` | Usernames that get the Admin page (bans, anti-cheat, reports), e.g. `lauge,sophey` |
| `BACKUP_INTERVAL_HOURS`, `BACKUP_KEEP` | Automatic backup interval and how many to keep |

Without a mail provider the signup code is printed in the server log and
written to `data/outbox.jsonl` - fine for testing, not for real players.

`ALLOW_SIGNUP_WITHOUT_EMAIL=1` turns on the temporary "Don't use email for
now" button. Leave it out on a public server.

---

## 4. PostgreSQL (optional)

```bash
sudo -u postgres psql
```

```sql
CREATE USER gomoku WITH PASSWORD 'a-strong-password';
CREATE DATABASE gomoku OWNER gomoku;
\q
```

Then in `.env`:

```ini
DATABASE_URL=postgres://gomoku:a-strong-password@localhost:5432/gomoku
```

The server creates all tables itself on start (see `schema.sql` for the full
list). PostgreSQL only needs to listen on `localhost`.

---

## 5. First start

```bash
cd /opt/gomoku
npm start
```

Open `http://SERVER-IP:3000`, create an account and check that a game works.
Stop it with `Ctrl+C`.

When the mail provider is not configured yet, read the signup code from the
terminal output (or from `data/outbox.jsonl`).

---

## 6. Keep it running

### systemd (recommended on Linux)

Create `/etc/systemd/system/gomoku.service`:

```ini
[Unit]
Description=Gomoku server
After=network.target postgresql.service

[Service]
Type=simple
User=gomoku
WorkingDirectory=/opt/gomoku
ExecStart=/usr/bin/node server/server.js
Restart=always
RestartSec=3
Environment=NODE_ENV=production

# optional hardening
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full

[Install]
WantedBy=multi-user.target
```

The app reads `.env` from its working directory, so no `EnvironmentFile` is
needed. Make sure the service user can write `data/`:

```bash
sudo useradd --system --home /opt/gomoku --shell /usr/sbin/nologin gomoku
sudo chown -R gomoku:gomoku /opt/gomoku/data
sudo systemctl daemon-reload
sudo systemctl enable --now gomoku
sudo systemctl status gomoku
```

Logs: `journalctl -u gomoku -f`

### pm2

```bash
sudo npm install -g pm2
cd /opt/gomoku
pm2 start server/server.js --name gomoku
pm2 save
pm2 startup
```

Logs: `pm2 logs gomoku`

---

## 7. HTTPS with a reverse proxy

Point your domain's DNS at the server first (an `A` record with the server IP).

### Caddy (easiest - gets a certificate automatically)

`/etc/caddy/Caddyfile`:

```caddy
gomoku.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

```bash
sudo systemctl reload caddy
```

### nginx

```nginx
server {
    listen 80;
    server_name gomoku.example.com;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Then get a certificate:

```bash
sudo certbot --nginx -d gomoku.example.com
```

The app already trusts one reverse proxy, so the login cookie becomes
`Secure` automatically when visitors use HTTPS.

---

## 8. Firewall

Only expose HTTP/HTTPS. Keep Node and PostgreSQL private.

```bash
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
```

Do **not** open 3000 or 5432 to the internet.

---

## 9. Email (Resend)

Full walkthrough: **[README-MAIL.md](README-MAIL.md)**.

1. Create a Resend account and an API key.
2. Add your domain under **Domains** and add the DNS records Resend gives you
   (a DKIM TXT record and two SPF CNAME records).
3. Wait until the domain is verified.
4. Put this in `.env`:

```ini
RESEND_API_KEY=re_...
MAIL_FROM=Gomoku <no-reply@yourdomain.com>
```

Until a domain is verified, `onboarding@resend.dev` only delivers to the email
address on your own Resend account.

---

## 10. Backups

- Automatic rating backups go to `data/backups/` (JSON). Copy them off the
  server regularly.
- With PostgreSQL, also dump the database:

```bash
pg_dump "$DATABASE_URL" > gomoku-$(date +%Y%m%d).sql
```

- Keep a copy of `.env` somewhere safe (but never in a public repo).

---

## 11. Updating

```bash
sudo systemctl stop gomoku
# make a backup first
cd /opt/gomoku
# copy the new version over the old files
npm install --omit=dev
sudo systemctl start gomoku
```

The database tables are created/updated at startup.

---

## 12. Security checklist

- [ ] HTTPS in front, never plain HTTP on the internet
- [ ] Long random `SESSION_SECRET`
- [ ] Strong database password, PostgreSQL on localhost only
- [ ] `.env` is `chmod 600` and not in git
- [ ] Only ports 80/443 open
- [ ] Regular off-site backups
- [ ] `ALLOW_SIGNUP_WITHOUT_EMAIL` **not** set in production
- [ ] Dependencies updated (`npm audit`, `npm update`)

---

## 13. Troubleshooting

| Problem | Fix |
|---|---|
| `Port 3000 is already in use` | Stop the other process or set another `PORT` |
| `SESSION_SECRET is not set` warning | Put a long random value in `.env` |
| Cannot reach PostgreSQL | Is it running? Is `DATABASE_URL` right? Special characters in the password must be URL-encoded |
| Emails do not arrive | Check the Resend domain is verified, `MAIL_FROM` uses that domain, and look in spam |
| Login does not stick behind a proxy | Make sure the proxy sends `X-Forwarded-Proto`/`Host` and you open the site via HTTPS |
| Everybody logged out after a restart | `SESSION_SECRET` is missing or changed |
| Data gone after restart | Matches, sessions and tournaments are in memory by design; accounts, friends and ratings persist |

Logs are the first place to look: `journalctl -u gomoku -f` or `pm2 logs gomoku`.

---

## Windows server note

The same steps work on Windows:

```powershell
cd C:\gomoku
npm install --omit=dev
npm start
```

To keep it running: install it as a service with [NSSM](https://nssm.cc/)
(`nssm install Gomoku "C:\Program Files\nodejs\node.exe" "C:\gomoku\server\server.js"`,
set the working directory to `C:\gomoku`), or use Task Scheduler with "Run
whether user is logged on or not". Caddy runs on Windows too and can do the
HTTPS proxy exactly as above.
