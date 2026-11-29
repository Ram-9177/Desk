// Moves the voucher system's data from Cloudflare D1 into ONE Desk's Accounts (PostgreSQL schema "accounts").
// 1. Export D1 on a computer with wrangler:   npx wrangler d1 export st-marys-vouchers --remote --output accounts.sql
// 2. Turn it into a SQLite file:              sqlite3 accounts.sqlite < accounts.sql
// 3. Copy it to the server and run:           node --env-file=.env tools/accounts-import.mjs accounts.sqlite
// Rows are copied as they are (passwords keep working: same hashes). Rows already here with the same key are left alone,
// so it can be run again. Sign-in sessions and rate limits are not copied: everyone signs in once more.
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';
import { createSchema, closeAccountsDb, SCHEMA } from '../accounts/d1.js';

const file = process.argv[2];
if (!file) { console.error('Usage: node --env-file=.env tools/accounts-import.mjs accounts.sqlite'); process.exit(1); }
const src = new DatabaseSync(file, { readOnly: true });
await createSchema(); await closeAccountsDb();
const db = new pg.Client({ connectionString: process.env.DATABASE_URL || 'postgres://localhost/onedesk' }); await db.connect();

const TABLES = ['users', 'colleges', 'account_heads', 'blocks', 'vendors', 'vouchers', 'audit_logs']; // keys: see accounts/d1.js
const has = t => src.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
try {
  await db.query('BEGIN');
  for (const t of TABLES) {
    if (!has(t)) { console.log(`${t}: not in the file, skipped`); continue; }
    const cols = new Set((await db.query('SELECT column_name FROM information_schema.columns WHERE table_schema=$1 AND table_name=$2', [SCHEMA, t])).rows.map(r => r.column_name));
    const rows = src.prepare(`SELECT * FROM "${t}"`).all();
    let added = 0;
    for (const r of rows) {
      const k = Object.keys(r).filter(c => cols.has(c));
      const v = k.map(c => typeof r[c] === 'bigint' ? Number(r[c]) : r[c]);
      const res = await db.query(`INSERT INTO ${SCHEMA}.${t} (${k.join(',')}) VALUES (${k.map((_, i) => '$' + (i + 1)).join(',')}) ON CONFLICT DO NOTHING`, v);
      added += res.rowCount;
    }
    // numbered tables: new rows carry on after the highest number copied
    if (cols.has('id') && t !== 'vendors') await db.query(`SELECT setval(pg_get_serial_sequence('${SCHEMA}.${t}', 'id'), greatest((SELECT max(id) FROM ${SCHEMA}.${t}), 1))`);
    console.log(`${t}: ${added} of ${rows.length} rows added${rows.length - added ? ` (${rows.length - added} were already here)` : ''}`);
  }
  await db.query('COMMIT');
  console.log('Done. Turn Accounts on with ACCOUNTS_ON=1 in .env and restart (pm2 restart all).');
} catch (e) { await db.query('ROLLBACK'); console.error('Nothing was imported:', e.message); process.exitCode = 1; }
finally { await db.end(); src.close(); }
