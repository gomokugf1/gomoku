# Setting up email for Gomoku

The signup code mail is sent by `server/email-auth.js`. It uses, in this order:

1. **SMTP** if `SMTP_HOST` is set
2. **Resend** if `RESEND_API_KEY` is set
3. **Console/dev outbox** otherwise - the code is printed in the terminal and
   written to `data/outbox.jsonl`

---

## First: an address is not a domain

You have the address **gomokugf1@proton.me**. That lets you *receive* mail there,
and the footer, login page and signup mail replies already use it.

But **proton.me belongs to Proton, not to you**. You cannot add DNS records to it
or verify it as a sending domain in Resend or any other email service. Sending
*from* your proton address only works through Proton's own SMTP (Proton Mail
Bridge).

---

## What the app uses right now

- No mail provider is configured: the mail mode is **console**. The signup code
  appears in the server output and in `data/outbox.jsonl`.
- `MAIL_FROM` and `MAIL_REPLY_TO` are both `gomokugf1@proton.me` (used once SMTP
  is configured).
- `gomokugf1@proton.me` is shown on the login page, in the footer and on the
  legal page.

---

## Option 1 - No email for now (free)

Do nothing. Signup codes are printed in the terminal, so you can still create
accounts on the machine running the server.

For convenience there is also the temporary **"Don't use email for now"**
button: set

```ini
ALLOW_SIGNUP_WITHOUT_EMAIL=1
```

in `.env` (remove it when real email works).

---

## Option 2 - Send through your Proton mailbox (Proton Mail Bridge)

> **Needs:** a paid Proton plan, and the Proton Mail Bridge running on the same
> machine as the Gomoku server.

Proton does not give outside programs a normal SMTP server. The **Proton Mail
Bridge** app runs on your machine and opens a local SMTP connection into your
mailbox.

### 1. Install the Bridge

- Download it from <https://proton.me/mail/bridge> (Windows, macOS or Linux).
- Log in with `gomokugf1@proton.me` (and your 2FA if it is on).
- On a server without a desktop, run it in CLI mode: `protonmail-bridge --cli`.

### 2. Find the SMTP details

In the Bridge window open **Mailbox details** / **Connection settings**:

| Field | Usually |
|---|---|
| SMTP host | `127.0.0.1` |
| SMTP port | `1025` |
| Username | `gomokugf1@proton.me` |
| Password | the **Bridge password** (not your Proton login password) |
| Security | STARTTLS |

Use exactly what your Bridge shows - the port can differ.

### 3. Put it in `.env`

```ini
SMTP_HOST=127.0.0.1
SMTP_PORT=1025
SMTP_SECURE=false
SMTP_TLS_INSECURE=true
SMTP_USER=gomokugf1@proton.me
SMTP_PASS=the-bridge-password
MAIL_FROM=gomokugf1@proton.me
MAIL_REPLY_TO=gomokugf1@proton.me
```

Remove any `RESEND_API_KEY` line. `SMTP_TLS_INSECURE=true` is only for the
Bridge's self-signed certificate on localhost - never use it with a normal mail
server.

### 4. Check the connection

```bash
node -e "require('dotenv').config(); const nm=require('nodemailer'); const t=nm.createTransport({host:process.env.SMTP_HOST,port:Number(process.env.SMTP_PORT),secure:false,tls:{rejectUnauthorized:false},auth:{user:process.env.SMTP_USER,pass:process.env.SMTP_PASS}}); t.verify().then(()=>console.log('SMTP login OK')).catch(e=>{console.error(e.message);process.exit(1)})"
```

### 5. Restart and test

Restart the server, then use **Create account** on the login page and check
that the code arrives in your proton inbox.

The Bridge must stay running: if it stops, sending stops. That is why this is
fine on a personal computer but awkward on a remote server - the Bridge has to
run on the same machine as the server.

---

## Option 3 - Your own domain + a mail provider

This is the reliable setup for a public site. A domain costs money (usually
~$10-12/year); the provider can be Resend or any SMTP service.

1. **Buy a domain** (Cloudflare Registrar sells them at cost, or use any
   registrar).
2. **Add it to your mail provider** (for Resend: Domains → Add Domain).
3. **Add the DNS records** the provider shows (DKIM `TXT`, SPF `CNAME`s) at
   your DNS host. On Cloudflare, CNAME records must be **DNS only** (grey
   cloud).
4. **Verify** the domain in the provider dashboard.
5. **Make an API key** (Resend: API Keys → Create → Sending access).
6. **Fill in `.env`**:

```ini
RESEND_API_KEY=re_your_key
MAIL_FROM=Gomoku <no-reply@YOURDOMAIN.com>
MAIL_REPLY_TO=gomokugf1@proton.me
```

`MAIL_FROM` must use the verified domain. Your proton address goes in
`MAIL_REPLY_TO`, so replies still land in your inbox.

7. Restart the server and test a signup.

### Cloudflare API (optional, for adding the records)

1. Cloudflare → profile → **My Profile** → **API Tokens** → **Create Token**.
2. Use the **Edit zone DNS** template, limited to your one domain.
3. Copy the token and the **Zone ID** from the domain overview.

---

## Where the proton address is shown

- `public/login.html` - the "Need help?" line
- `public/index.html` - the footer **Email us** link
- `public/legal.html` - the contact link
- `.env` - `MAIL_REPLY_TO`

Update all four if the address ever changes.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| Code never arrives | Check the server log: in console mode it is printed there and in `data/outbox.jsonl` |
| Resend says the domain cannot be verified | You cannot verify `proton.me` - it is Proton's domain. Use your own domain or Proton SMTP |
| Proton SMTP login fails | Use the **Bridge password**, not your Proton login, and make sure Bridge is running |
| `ECONNREFUSED 127.0.0.1:1025` | Bridge is not running, or it uses a different port |
| `self-signed certificate` error | Set `SMTP_TLS_INSECURE=true` (Bridge only) |
| Mail lands in spam | Verify SPF/DKIM, add a DMARC record, use a real domain |
| Replies do not go to proton | `MAIL_REPLY_TO` missing, or the server was not restarted |
| `.env` change does nothing | The server reads it at startup - restart |

---

## Security

- Keep `.env` private (`chmod 600 .env` on a server) and never commit it.
- Use the Bridge password for SMTP, never your main Proton password.
- If an API key leaks, delete it at the provider and make a new one.
