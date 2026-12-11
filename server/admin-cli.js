// server/admin-cli.js
// Ban and unban players from the server's terminal (over SSH), without the website:
//
//   npm run ban -- <username> [reason...]
//   npm run unban -- <username>
//   npm run bans                 list the banned players
//   npm run suspects             the anti-cheat list: most suspicious players first
//   npm run reset-elo -- yes     everybody back to the start Elo (wins/losses too)
//
// It talks to the RUNNING game server on this machine (so the ban works at once and
// the player is thrown out of their games), using ADMIN_TOKEN from .env.

'use strict';

try { require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') }); } catch (e) { /* optional */ }

const PORT = Number(process.env.PORT) || 3000;
const TOKEN = process.env.ADMIN_TOKEN;
const BASE = 'http://127.0.0.1:' + PORT;

function usage() {
  console.log([
    'Usage:',
    '  npm run ban -- <username> [reason...]',
    '  npm run unban -- <username>',
    '  npm run bans',
    '  npm run suspects',
    '  npm run reset-elo -- yes',
  ].join('\n'));
  process.exit(1);
}

async function call(method, url, body) {
  let res;
  try {
    res = await fetch(BASE + url, {
      method,
      headers: { 'x-admin-token': TOKEN, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    console.error('Cannot reach the game server on port ' + PORT + '. Is it running? (pm2 list)');
    process.exit(1);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error('Error: ' + (data.error || res.status));
    process.exit(1);
  }
  return data;
}

function when(value) {
  const d = new Date(value);
  return isNaN(d.getTime()) ? '-' : d.toISOString().slice(0, 16).replace('T', ' ');
}

async function main() {
  const [command, name, ...rest] = process.argv.slice(2);
  if (!command) usage();
  if (!TOKEN) {
    console.error('ADMIN_TOKEN is not set in .env. Make one with:');
    console.error('  node -e "console.log(require(\'crypto\').randomBytes(24).toString(\'hex\'))"');
    console.error('then add ADMIN_TOKEN=<that text> to .env and run: pm2 restart gomoku');
    process.exit(1);
  }

  if (command === 'reset-elo') {
    if (name !== 'yes') {
      console.log('This puts EVERY player back to the start Elo and clears their wins and losses.');
      console.log('If you are sure, run:  npm run reset-elo -- yes');
      process.exit(1);
    }
    const data = await call('POST', '/api/admin/ratings/reset');
    console.log('Done: ' + data.players + ' players are back at ' + data.elo + ' Elo.');
    return;
  }
  if (command === 'ban') {
    if (!name) usage();
    const data = await call('POST', '/api/moderation/ban', { username: name, reason: rest.join(' ') });
    console.log('Banned ' + data.user.username + (data.user.ban && data.user.ban.reason ? ' (' + data.user.ban.reason + ')' : '') + '.');
    return;
  }
  if (command === 'unban') {
    if (!name) usage();
    const data = await call('POST', '/api/moderation/unban', { username: name });
    console.log('Unbanned ' + data.user.username + '.');
    return;
  }
  if (command === 'bans') {
    const data = await call('GET', '/api/moderation/users');
    const banned = data.users.filter((u) => u.banned);
    if (!banned.length) { console.log('Nobody is banned.'); return; }
    for (const u of banned) {
      console.log(u.username.padEnd(22) + when(u.ban && u.ban.at) + '  by ' + ((u.ban && u.ban.by) || '-') +
        (u.ban && u.ban.reason ? '  - ' + u.ban.reason : ''));
    }
    return;
  }
  if (command === 'suspects') {
    const data = await call('GET', '/api/anticheat/overview');
    if (!data.players.length) { console.log('No suspicious players. (' + data.checkedGames + ' games checked.)'); return; }
    console.log('Score  Player                 Elo   Signs');
    for (const p of data.players) {
      const signs = Object.entries(p.counts).filter(([, n]) => n > 0).map(([k, n]) => k + ' x' + n).join(', ');
      console.log(String(p.score).padStart(5) + '  ' + (p.username + (p.banned ? ' (banned)' : '')).padEnd(22) + ' ' +
        String(p.elo).padStart(4) + '  ' + signs);
    }
    console.log('\nOpen reports: ' + data.openReports + '. See the details on the Admin page of the website.');
    return;
  }
  usage();
}

main();
