# Moving ONE Desk to the new stack: where it stands

The new stack: **server** Node.js + TypeScript, Express 4, PostgreSQL 16 through Knex, Redis 7, Zod, Vitest + Supertest;
**screens** React 19 + TypeScript, Vite, Tailwind CSS 4, TanStack Query, React Router 7, our own components, Vitest +
Testing Library. Sign-in (JWT RS256 + bcrypt) moves last. Each part moves in its own pull request, and the whole
end-to-end suite (`npm test`, 2342 checks, including the headless-Chrome screen test) passes before and after.

## Status (lines of code still in plain JavaScript)

| Part                                                             | Server           | Screens                | State                                      |
| ---------------------------------------------------------------- | ---------------- | ---------------------- | ------------------------------------------ |
| Accounts (voucher system)                                        | TypeScript, 1.5k | React (`web/accounts`) | **Done** (#6, plus the parity fixes below) |
| Leads (tele-callers)                                             | TypeScript, 1.6k | React (`web/leads`)    | **Done** (#8)                              |
| Food (ratings, complaints, kitchen scores, reports)              | JS 1.1k          | JS ~1.0k               | Next                                       |
| Canteen                                                          | JS 5.9k          | JS 4.6k                | After Food                                 |
| Mail desk                                                        | JS 4.5k          | JS 1.8k                | After Canteen                              |
| Ticket desk (`src/desk`), admin (`src/admin`), core, shared libs | JS 10.2k         | JS 5.9k                | After Mail                                 |
| Sign-in (JWT RS256 + bcrypt, rehash on next sign-in)             | in core          | in screens             | Last                                       |

## Accounts: every action of the old voucher system, and where it is now

Checked against `stmarys-accounts` (`functions/api/public/voucher/x.js` and `app.old.js`).

| Old                                                                                      | Now in ONE Desk                                                                                                                                                           |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| login, logout, signup, validateSession, bootstrapAdmin, changeOwnPassword, resetPassword | ONE Desk sign-in and People (one account for everything)                                                                                                                  |
| createUser, listUsers, listAdmins, deleteUser, setUserStatus, updateUserPermissions      | Accounts → People: a role per person (Admin, Accountant, Clerk, Viewer) and single permissions added or taken away; accounts are made and switched off in ONE Desk People |
| College picker, switch college                                                           | ONE Desk's campus picker                                                                                                                                                  |
| saveVoucher, listVouchers, deleteVoucher, edit, filters, "my vouchers"                   | Vouchers, New voucher (the paper form), edit (refused if someone else changed it first), soft delete                                                                      |
| On-account clearing (handleOAStatusChange)                                               | Cleared on date on the voucher, Clear button in the list                                                                                                                  |
| Amount in words, voucher numbers                                                         | Same words, same numbers (`CODE-DV-YYYY-00001`), old numbers kept on import                                                                                               |
| Print A4 / A5, preview, quick print                                                      | Print and Preview, A4 or A5                                                                                                                                               |
| Thermal (ESC/POS) printer, Excel file link (auto-save)                                   | Dropped, as agreed: Excel download instead                                                                                                                                |
| doExcel / doExcelMine                                                                    | **Excel**: a real .xlsx with every old column (fixed in this round: it was a CSV with fewer columns)                                                                      |
| exportLedger (head-wise ledger)                                                          | **Ledger**: All Heads with cash and cheque totals, then a sheet per head (added in this round)                                                                            |
| Phone suggestions on the receiver's phone                                                | Added in this round (phones of earlier advances)                                                                                                                          |
| renderDash / renderAnalytics / renderMyDash                                              | Dashboard (months, heads, modes, advances still out); list totals for everyone                                                                                            |
| Cash book, quick dates, print                                                            | Cash book with dates and print                                                                                                                                            |
| addHead, addBlock, listHeads, listBlocks                                                 | Heads & blocks                                                                                                                                                            |
| saveVendor, deleteVendor, listVendors, ledger, agreement files                           | Vendors: agreement, files (PDF, Word, photos, up to 3), ledger and ledger print                                                                                           |
| saveVendorsBulk, syncData                                                                | Not needed: they pushed the browser's local copy to the cloud; everything is on the server now                                                                            |
| listAudit                                                                                | History (ONE Desk audit log)                                                                                                                                              |
| "Colour print" tick                                                                      | Not carried: in the old code the setting was saved but never used by the print                                                                                            |
| Old data in Cloudflare D1                                                                | `tools/import-accounts.ts` (dry run first, then `--apply`), waiting for the backup file                                                                                   |

## How a part is checked when it moves

1. Every route and screen action of the old code is listed and found in the new code (as above).
2. The end-to-end suite runs unchanged: the React screens keep ONE Desk's ids and classes, so the screen test proves
   them; `UI_SHOTS=dir npm test` saves a picture of every screen it visits.
3. New unit tests: Supertest on the routes, Testing Library on the screens.
4. Lint, Prettier, both typechecks, and the committed build matching `npm run build:web`.
