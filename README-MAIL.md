# Setting up email for Gomoku

The signup code mail is sent by `server/email-auth.js`. It uses, in this order:

1. **SMTP** if `SMTP_HOST` is set
2. **Resend** if `RESEND_API_KEY` is set
3. **Console/dev outbox** otherwise (the code is printed in the terminal and
   written to `data/outbox.jsonl`)

This guide sets up Resend with your own domain, so codes go to real players and
replies go to **gomokugf1@proton.me**.

> Owning the proton.me mailbox lets you *receive* mail there. It does **not**
> let Resend *send* from it: Resend needs DNS control over the sending domain,
> and proton.me belongs to Proton. So we send from your domain and set
> your proton address as **Reply-To**.

---

## 1. What you need

- A domain you control (example below: `YOURDOMAIN.com`)
- Access to that domain's DNS (Cloudflare is fine)
- A Resend account: <https://resend.com>
- The Gomoku project with `.env`

---

## 2. Add the domain to Resend

1. Open the Resend dashboard → **Domains** → **Add Domain**.
2. Enter your domain (`YOURDOMAIN.com`) and pick the region closest to you.
3. Resend shows a list of DNS records. Typically:
   - a **DKIM** `TXT` record on `resend._domainkey`
   - one or two **SPF** `CNAME` records (`send`, `rsend`)
   - sometimes an **MX** record for bounces
4. Keep this page open - you need the exact values in step 3.

If the domain is already in the list but failed (for example `gomoku.com`),
open it and use the records it shows.

---

## 3. Add the records at your DNS provider

### Cloudflare

1. Log in at <https://dash.cloudflare.com>, choose your domain → **DNS** →
   **Records**.
2. Add every record Resend showed:
   - `TXT` records: paste the full value exactly.
   - `CNAME` records: **Proxy status must be “DNS only”** (grey cloud), otherwise
     verification fails.
3. Save.

### Another registrar

Do the same in their DNS panel: same type, name and value.

### Cloudflare API (optional)

If you want to add the records with the API instead of the dashboard:

1. Profile → **My Profile** → **API Tokens** → **Create Token**.
2. Use the **Edit zone DNS** template, limit it to your one domain, create it,
   and copy the token (shown once).
3. The **Zone ID** is on the domain's overview page.

Then a record can be added with:

```bash
curl -X POST "https://api.cloudflare.com/client/v4/zones/ZONE_ID/dns_records" \
  -H "Authorization: Bearer CLOUDFLARE_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"type":"TXT","name":"resend._domainkey.YOURDOMAIN.com","content":"the-value-from-resend","ttl":3600}'
```

---

## 4. Verify the domain in Resend

Back on the Resend domain page, click **Verify** (DNS can take a few minutes).
The status must change from *pending/failed* to **Verified**.

If it stays failed:

- check for typos in the record name/value
- make sure the CNAMEs are not proxied by Cloudflare
- wait a bit - DNS changes can take time
- use `nslookup -type=TXT resend._domainkey.YOURDOMAIN.com` to check

---

## 5. Make an API key

Resend → **API Keys** → **Create API Key**:

- name: `gomoku`
- permission: **Sending access**
- copy the key (`re_...`) - it is shown only once

---

## 6. Put it in `.env`

```ini
RESEND_API_KEY=re_your_key

# The sender: must be at the verified domain. No real mailbox is needed.
MAIL_FROM=Gomoku <no-reply@YOURDOMAIN.com>

# Where replies go - your proton inbox.
MAIL_REPLY_TO=gomokugf1@proton.me
```

Notes:

- `MAIL_FROM` must use the verified domain. `gomokugf1@proton.me` will be
  rejected as a sender.
- Do not set `SMTP_HOST` unless you really want the SMTP path instead.
- Keep `.env` private: `chmod 600 .env` on a server. Never commit it.

---

## 7. Restart and test

```bash
npm start
```

1. Open the site → **Create account**.
2. Type an email address you can read and press **Create account**.
3. The 6-digit code arrives from `Gomoku <no-reply@YOURDOMAIN.com>`.
4. Enter it - the account is made.
5. Press **Reply** in your mail app: it should go to
   **gomokugf1@proton.me**.

With no mail provider configured, the code instead appears in the server log
and in `data/outbox.jsonl` - handy for local tests.

---

## 8. Where the proton address is shown

`gomokugf1@proton.me` is already used in:

- `public/login.html` - the “Need help?” line
- `public/index.html` - the footer **Email us** link
- `public/legal.html` - the contact link
- `.env` - `MAIL_REPLY_TO` (replies from signup mails)

If you ever change it, update those four places.

---

## 9. Troubleshooting

| Problem | Fix |
|---|---|
| `We couldn't send the email right now` | Domain not verified, wrong `MAIL_FROM` domain, or bad/expired API key |
| Resend returns 403 | The API key has no sending access, or `MAIL_FROM` is not on the verified domain |
| Mail lands in spam | Verify DKIM/SPF are correct, add a DMARC record (`v=DMARC1; p=none; rua=mailto:gomokugf1@proton.me`), and use a real domain |
| Code never arrives | Check the Resend dashboard → Emails for the delivery status, and the spam folder |
| Replies do not go to proton | `MAIL_REPLY_TO` is missing from `.env`, or the server was not restarted |
| Domain stuck on failed | Re-check every DNS record, CNAMEs must be DNS-only, then press Verify again |
| Everything worked before a restart | `.env` is read at startup - restart after changing it |

---

## 10. Security

- The Resend key can send mail as your domain: keep it only in `.env`, never in
  `public/` or a git repo.
- If the key leaked, delete it in Resend and make a new one.
- Use a scoped Cloudflare token (one zone, DNS edit only) if you automate DNS,
  and delete it when done.
