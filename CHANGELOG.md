# Changelog

What changed for the people using ONE Desk, newest first. Dates are when it went live.

## Unreleased (on staging)

- **The whole server is TypeScript** (run as it is by Node; `npm run typecheck` checks all of it, and the new-stack parts
  with every strict check). The database is reached through one pool that Knex also runs on (`db()` for the query
  builder inside transactions). The type check found and removed a dead duplicate field in the canteen order answer.
- **Sign-in on JWT RS256 and bcrypt.** Nobody is signed out and no password needs resetting: old passwords are saved
  again as bcrypt at the next sign-in, and old sessions run out on their own within 13 hours.
- **Leads** moves to the new stack: the server in TypeScript with Knex and Zod, the screens in React. Everything works
  and looks as before. Fixed on the way: the leads CSV download had its columns shifted (Course, City, Email, Source,
  Status, Tele-caller and Calls were missing from every row); every row now has all 18 columns.
- The header shows **St.Mary's ONE** (no logo tile).
- **Accounts**: the St. Mary's Voucher System moves into ONE Desk. Debit, credit and on-account vouchers (same numbers,
  same printed layout), account heads and blocks, vendors with agreement files and their ledger, dashboard, cash book
  and Excel download, signed in with ONE Desk. Roles (Admin, Accountant, Clerk, Viewer) with single permissions added
  or taken away per person. Off until the super admin turns it on for a campus; `tools/import-accounts.ts` brings in
  the old vouchers. Accounts is the first part on the new stack (TypeScript, Knex, Zod, Redis; React screens).
- Code reorganised so no file holds a whole feature: the server (`src/core`, `src/desk`, `src/admin`, one folder per
  feature with a file per area), the browser app (`public/ui`, `public/screens`, `public/canteen`, `public/mail`), the
  styles (`public/styles`, 27 files, sent to browsers joined as one `styles.css`) and the tests (`test/e2e`, 34 parts). Nothing changes for users; every test passes.
- Staging: a Demo Campus with a sign-in for every role, and a one-command refresh from live.

## 2026-12-03

- Canteen: an **Available / Unavailable** switch for each menu item (Menu, and Stock on the counter and kitchen). An
  unavailable item stays on the menu, greyed, and cannot be ordered online or at the counter until switched back.
- Staging site at https://staging.desk.smru.edu.in, with a cleaned copy of live data.
- Canteen: online orders (pickup or delivery) are paid by UPI; cash is only at the counter.
- Nightly backups to S3 and a weekly disk snapshot.
- Security: admin-typed addresses can no longer reach the server's own network; iPhone photo conversion runs in a
  separate worker with a time limit.
