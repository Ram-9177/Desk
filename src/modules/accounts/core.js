// Accounts: the St. Mary's voucher system (debit, credit and on-account vouchers, the cash book, account heads, blocks
// and the vendor ledger), brought into ONE Desk from the Cloudflare app (Ram-9177/stmarys-accounts). Each campus keeps
// its own books. A campus admin (or the super admin) switches Accounts on for the campus (Tenants → Features), then
// picks the people who work in it and what each may do (Accounts → Staff). Campus and super admins can do everything.
// Old data comes in once from the Cloudflare database's backup (tools/accounts-import.mjs).
// Self-contained: own tables, own routes; wired from server.js with one call.
import { pool, one } from '../../db.js';

await pool.query(`
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS accounts_code TEXT; -- the start of a voucher number (SMGG-DV-2026-00042); the campus code when empty
CREATE TABLE IF NOT EXISTS acc_staff (tenant_id TEXT NOT NULL REFERENCES tenants(id), user_id TEXT NOT NULL REFERENCES users(id), perms TEXT NOT NULL DEFAULT '[]',
  created_at TEXT, updated_at TEXT, PRIMARY KEY (tenant_id, user_id));
CREATE TABLE IF NOT EXISTS acc_counters (tenant_id TEXT NOT NULL, k TEXT NOT NULL, last INT NOT NULL, PRIMARY KEY (tenant_id, k));
CREATE TABLE IF NOT EXISTS acc_vouchers (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), voucher_no TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('debit','credit','onaccount')), date TEXT NOT NULL, head TEXT NOT NULL, ac_name TEXT, received_from TEXT, paid_to TEXT,
  vendor_id TEXT, recipient_phone TEXT, reversal_date TEXT, towards TEXT NOT NULL, block TEXT, amount BIGINT NOT NULL CHECK (amount > 0), amt_words TEXT,
  mode TEXT NOT NULL DEFAULT 'Cash', cheque TEXT, prep_by TEXT, checked_by TEXT, remarks TEXT,
  created_by TEXT, created_by_name TEXT, created_at TEXT NOT NULL, updated_by TEXT, updated_at TEXT NOT NULL, deleted_at TEXT, deleted_by TEXT,
  legacy_id INT, UNIQUE (tenant_id, voucher_no));
CREATE INDEX IF NOT EXISTS accv_date ON acc_vouchers(tenant_id, date) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS accv_by ON acc_vouchers(tenant_id, created_by) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS accv_legacy ON acc_vouchers(tenant_id, legacy_id) WHERE legacy_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS acc_heads (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), name TEXT NOT NULL, name_norm TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'common' CHECK (type IN ('debit','credit','onaccount','common')), active INT NOT NULL DEFAULT 1, created_by TEXT, created_at TEXT,
  UNIQUE (tenant_id, name_norm));
CREATE TABLE IF NOT EXISTS acc_blocks (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), name TEXT NOT NULL, name_norm TEXT NOT NULL,
  active INT NOT NULL DEFAULT 1, created_by TEXT, created_at TEXT, UNIQUE (tenant_id, name_norm));
CREATE TABLE IF NOT EXISTS acc_vendors (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), vendor_id TEXT NOT NULL,
  company_name TEXT, vendor_name TEXT, phone TEXT, pan TEXT, aadhaar TEXT, email TEXT, gst_number TEXT, bank_account_details TEXT, work_description TEXT,
  agreed_amount NUMERIC(14,2) NOT NULL DEFAULT 0, amount_in_words TEXT, period_start TEXT, period_end TEXT, auth_by TEXT, auth_role TEXT, auth_place TEXT,
  remarks TEXT, data TEXT NOT NULL DEFAULT '{}', created_by TEXT, created_at TEXT NOT NULL, updated_by TEXT, updated_at TEXT NOT NULL, deleted_at TEXT, deleted_by TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS accven_id ON acc_vendors(tenant_id, lower(vendor_id)) WHERE deleted_at IS NULL;
`);

// What a person in Accounts may do. Campus and super admins have all of them; the admin gives each staff member theirs.
// From the old app: view_dashboard, create/edit/delete/print voucher, view_all_vouchers (else only their own and on-account
// ones), export_excel, cash_book, account_heads (heads and blocks), view_vendor_ledger, manage_vendors. People, passwords and
// blocking are Desk's own (People), and the USB printer set-up is gone: vouchers print from the browser.
export const PERMS = [
  ['view_dashboard', 'Dashboard', 'Totals by type, month and head'],
  ['create_voucher', 'Create vouchers', 'Make a debit, credit or on-account voucher'],
  ['view_all_vouchers', 'See every voucher', 'Without it: only their own vouchers and the on-account ones'],
  ['edit_voucher', 'Edit vouchers', 'Change a voucher (anyone may still mark an on-account voucher cleared)'],
  ['delete_voucher', 'Delete vouchers', 'Remove a voucher; it is kept, marked deleted, in the audit log'],
  ['print_voucher', 'Print vouchers', 'Print on the voucher paper (A5)'],
  ['export_excel', 'Export', 'Download vouchers as a spreadsheet'],
  ['cash_book', 'Cash book', 'Receipts and payments side by side, cash and cheque'],
  ['account_heads', 'Heads & blocks', 'Add or remove account heads and blocks'],
  ['view_vendor_ledger', 'Vendor ledger', 'See vendors and what was paid to each'],
  ['manage_vendors', 'Manage vendors', 'Add, change or remove vendors'],
];
export const PKEYS = PERMS.map(p => p[0]);
// a new staff member starts with what the old app gave a plain user
export const DEFAULT_PERMS = ['create_voucher', 'print_voucher', 'view_vendor_ledger'];
export const TYPES = { debit: 'Debit voucher', credit: 'Credit voucher', onaccount: 'On account' };
export const PREFIX = { debit: 'DV', credit: 'CV', onaccount: 'OA' };
export const MODES = ['Cash', 'Cheque', 'Online', 'UPI', 'DD', 'NEFT', 'RTGS'];

export const permsOf = row => {
  try {
    const p = JSON.parse(row?.perms || '[]');
    return Array.isArray(p) ? p.filter(k => PKEYS.includes(k)) : [];
  } catch {
    return [];
  }
};
export const clean = (v, max = 500) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, max);
export const norm = v => clean(v, 250).toLowerCase();
export const isDay = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !Number.isNaN(Date.parse(s));
export const json = v => {
  try {
    return JSON.parse(v || '{}');
  } catch {
    return {};
  }
};

// Amount in words, Indian numbering (lakh, crore), as the old app wrote it on the voucher.
export function inWords(n) {
  n = Math.round(Number(n) || 0);
  if (!n) return '';
  const a = [
    '',
    'One',
    'Two',
    'Three',
    'Four',
    'Five',
    'Six',
    'Seven',
    'Eight',
    'Nine',
    'Ten',
    'Eleven',
    'Twelve',
    'Thirteen',
    'Fourteen',
    'Fifteen',
    'Sixteen',
    'Seventeen',
    'Eighteen',
    'Nineteen',
  ];
  const b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const t = x =>
    x < 20
      ? a[x]
      : x < 100
        ? b[Math.floor(x / 10)] + (x % 10 ? ' ' + a[x % 10] : '')
        : x < 1000
          ? a[Math.floor(x / 100)] + ' Hundred' + (x % 100 ? ' ' + t(x % 100) : '')
          : x < 100000
            ? t(Math.floor(x / 1000)) + ' Thousand' + (x % 1000 ? ' ' + t(x % 1000) : '')
            : x < 10000000
              ? t(Math.floor(x / 100000)) + ' Lakh' + (x % 100000 ? ' ' + t(x % 100000) : '')
              : t(Math.floor(x / 10000000)) + ' Crore' + (x % 10000000 ? ' ' + t(x % 10000000) : '');
  return t(n) + ' Rupees Only';
}

// The next number for a campus: one counter per campus, voucher type and year, inside the voucher's own transaction.
// It starts after the highest number already in the books (imported vouchers keep their own numbers).
export async function nextNo(tn, type, day) {
  const year = day.slice(0, 4),
    code = String(tn.accounts_code || tn.code || 'ACC').toUpperCase(),
    k = `${PREFIX[type]}-${year}`;
  const start = `${code}-${PREFIX[type]}-${year}-`;
  const top = await one(
    `SELECT COALESCE(MAX(CAST(substr(voucher_no, ?) AS INT)), 0)::int n FROM acc_vouchers WHERE tenant_id=? AND voucher_no LIKE ? AND substr(voucher_no, ?) ~ '^[0-9]+$'`,
    start.length + 1,
    tn.id,
    start + '%',
    start.length + 1,
  );
  const r = await one(
    `INSERT INTO acc_counters (tenant_id, k, last) VALUES (?, ?, ?) ON CONFLICT (tenant_id, k) DO UPDATE SET last = GREATEST(acc_counters.last, ?) + 1 RETURNING last`,
    tn.id,
    k,
    top.n + 1,
    top.n,
  );
  return start + String(r.last).padStart(5, '0');
}
export const tenantCode = async id => (await one('SELECT accounts_code, code FROM tenants WHERE id=?', id)) || {};
