# Accounts (the voucher system) on ONE Desk

The St. Mary's Voucher System (`stmarys-accounts`: debit, credit and on-account vouchers, cash book, vendor form and vendor
ledger, Excel export, printing, its own users and colleges) also runs inside ONE Desk, at **/accounts/**
(e.g. https://stmarys-desk.supercxo.ai/accounts/). It runs on the desk's stack, Node + Express + PostgreSQL, instead of Cloudflare Pages + D1.

## Same as it is

- **Screens**: `accounts/public/` is a copy of the voucher system's own files (`index.html`, `style.css`, `app.js`,
  `app.old.js`, `live-adapter.js`, `live-save-override.js`, `admin1-users.js`, `vendor.js`, `assets/`). They are not changed.
  They look, read and work as they do on Cloudflare.
- **Server**: `accounts/voucher.js` and `accounts/colleges.js` are copies of `functions/api/public/voucher/x.js` and
  `functions/api/public/colleges/x.js`. They answer the same addresses (`/api/public/voucher/x`, `/api/public/colleges/x`).
  The only changes are the table set-up lines, which moved to `accounts/d1.js`, and one `UPDATE OR IGNORE` written for PostgreSQL.
- **Database**: `accounts/d1.js` answers the part of Cloudflare D1's API that this code uses (`prepare`/`bind`/`first`/`all`/`run`)
  from PostgreSQL. The tables sit in their own schema, `accounts`.
- **Sign-in, users, permissions, colleges, audit log**: the voucher system's own (`SMV_SESSION` cookie, `superadmin` / `admin2` …).

## Nothing of the desk is disturbed

- It stays **off** until `ACCOUNTS_ON=1` is in `.env`. While off, nothing is added: no route, no table, and the desk behaves exactly as before.
- When on, the desk's own tables, sign-in, pages and security headers are untouched (the service worker leaves /accounts/ to the network). Accounts has its own
  schema (`accounts`) and its own page rules (its pages use inline handlers, SheetJS from cdnjs and QZ Tray), applied only under `/accounts/`.
- The Cloudflare app in `stmarys-accounts` is not changed. Both can run side by side.

## In the desk

When it is on, super admins and campus admins see **Accounts** in the desk's side rail (on phones, under More). It opens a page
with **Open Accounts**, which opens the voucher system in a new tab. Accounts keeps its own sign-in. While Accounts is off, the link does not show.

## Turn it on

```bash
# .env
ACCOUNTS_ON=1
ACCOUNTS_ADMIN1_PASSWORD=choose-a-long-password   # first start only: creates the main administrators (sign in as SuperAdmin). Remove afterwards.
pm2 restart all
```

Without `ACCOUNTS_ADMIN1_PASSWORD`, an empty Accounts lets the first visitor create admin1 (Sign Up tab), as on Cloudflare.
So set the password, or import the data first (below).

## Move the data from Cloudflare D1

```bash
npx wrangler d1 export st-marys-vouchers --remote --output accounts.sql   # on a computer with wrangler, in stmarys-accounts
sqlite3 accounts.sqlite < accounts.sql
node --env-file=.env tools/accounts-import.mjs accounts.sqlite            # on the server
```

Users, colleges, heads, blocks, vendors, vouchers and the audit log are copied as they are. Passwords keep working, because the
hashes are the same. Voucher numbers carry on after the highest one. Rows already present are left alone, so the import can be run again.
Sessions are not copied, so everyone signs in once more.

## When the voucher system changes

Copy the changed front-end files into `accounts/public/`. Copy `x.js` changes into `accounts/voucher.js` or `accounts/colleges.js`.
Put a new `CREATE TABLE` or `ALTER TABLE … ADD COLUMN` in `accounts/d1.js` (`createSchema`) as `ADD COLUMN IF NOT EXISTS`, not in the copied file.
Then run `npm run test:accounts`.

## Turn it off / remove it

Remove `ACCOUNTS_ON` from `.env` and restart. The data stays in the `accounts` schema.
To remove the data too: `psql onedesk -c 'DROP SCHEMA accounts CASCADE'`.

## Tests

`npm run test:accounts` covers three things:

- **API:** it runs the voucher system's own API checks (`tests/api-smoke.cjs`) over HTTP against PostgreSQL. That covers first run, sign-in and
  cookie, college access, debit and on-account vouchers, sync, heads and blocks, colleges, audit, reserved names, privilege checks, cross-origin
  requests, login throttling and vendor files.
- **Off and on:** while off, nothing is there and the desk shows no link. While on, the desk's headers are unchanged.
- **End to end in Chrome** (Playwright): sign in to the desk → Accounts in the side rail → Open Accounts → choose the college → SuperAdmin signs in →
  an On-Account and a Debit voucher saved from the forms (amount in words, numbering, receiver phone) → All Vouchers → edit → Cash Book →
  Vendor Form → User Management creates a user → delete (asks first) → Sign Out ends the session → the new user signs in → no script errors.
