// server/restore.js
// Puts a backup back (ratings + ranked games), in the data file AND in PostgreSQL.
// Stop the server first, then:
//
//   npm run restore -- data/backups/ratings-20261207-120000.json
//
// A safety backup of the current data is written first (name ends in -prerestore).

'use strict';

try { require('dotenv').config(); } catch (e) { /* dotenv is optional */ }

const fs = require('fs');
const ratings = require('./ratings');
const backup = require('./backup');

(async () => {
  const file = process.argv[2];
  if (!file) {
    console.log('Usage: npm run restore -- <backup file>\n');
    const found = backup.list();
    console.log(found.length ? 'Backups in data/backups:' : 'There are no backups in data/backups yet.');
    for (const b of found) console.log('  ' + b.file + '   ' + b.modified);
    process.exit(1);
  }
  const snap = JSON.parse(fs.readFileSync(file, 'utf8'));
  await ratings.init();
  const safety = await backup.create('prerestore');
  console.log('Safety backup of the current data: data/backups/' + safety);
  await ratings.restore(snap);
  await ratings.flush();
  console.log('Restored ' + Object.keys(snap.players).length + ' players and ' + (snap.games || []).length + ' games from ' + file + '.');
  process.exit(0);
})().catch((e) => { console.error('Restore failed:', e.message); process.exit(1); });
