// Accounts: the campus voucher book (debit, credit and on-account vouchers), account heads, blocks, vendors with their
// agreements and ledger, the cash book and the reports. It replaces the separate St. Mary's Voucher System that ran on
// Cloudflare (stmarys-accounts): the same vouchers, printed on the same paper layout, now signed in with ONE Desk.
// A super admin turns Accounts on for a campus (Tenants → Features) and gives people a role in Accounts → People:
// Admin, Accountant, Clerk or Viewer. Each role is a set of permissions; single permissions can be added to or taken
// from one person. Everything is kept per campus (tenant). Self-contained: own tables, own routes; wired from server.js.
import type { Member, Settings, Tenant, Type, Vendor, Voucher } from './types.ts';
import { knex, now } from './db.ts';

await knex.raw(`
CREATE TABLE IF NOT EXISTS accounts_members (tenant_id TEXT NOT NULL REFERENCES tenants(id), user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL CHECK (role IN ('admin','accountant','clerk','viewer')), add_perms TEXT DEFAULT '[]', remove_perms TEXT DEFAULT '[]',
  created_at TEXT, created_by TEXT, updated_at TEXT, PRIMARY KEY (tenant_id, user_id));
CREATE INDEX IF NOT EXISTS acm_user ON accounts_members(user_id);
CREATE TABLE IF NOT EXISTS accounts_settings (tenant_id TEXT PRIMARY KEY REFERENCES tenants(id), voucher_code TEXT, inst_name TEXT, inst_lines TEXT,
  logo TEXT, sign_place TEXT, last_no INT NOT NULL DEFAULT 0, last_vendor_no INT NOT NULL DEFAULT 0, updated_at TEXT);
CREATE TABLE IF NOT EXISTS accounts_vouchers (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), voucher_no TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('debit','onaccount','credit')), date TEXT NOT NULL, head TEXT NOT NULL DEFAULT '', ac_name TEXT,
  received_from TEXT, paid_to TEXT, vendor_code TEXT, recipient_phone TEXT, cleared_on TEXT, towards TEXT NOT NULL DEFAULT '', block TEXT,
  amount NUMERIC(14,2) NOT NULL CHECK (amount > 0), amt_words TEXT, mode TEXT NOT NULL DEFAULT 'Cash', cheque TEXT, prep_by TEXT, checked_by TEXT, remarks TEXT,
  created_by TEXT, created_by_name TEXT, created_at TEXT NOT NULL, updated_by_name TEXT, updated_at TEXT,
  deleted_at TEXT, deleted_by_name TEXT, legacy_id BIGINT, legacy_college TEXT, UNIQUE (tenant_id, voucher_no));
CREATE INDEX IF NOT EXISTS acv_date ON accounts_vouchers(tenant_id, date) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS acv_by ON accounts_vouchers(tenant_id, created_by);
CREATE INDEX IF NOT EXISTS acv_vendor ON accounts_vouchers(tenant_id, vendor_code) WHERE vendor_code IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS acv_legacy ON accounts_vouchers(tenant_id, legacy_id) WHERE legacy_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS accounts_heads (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), name TEXT NOT NULL, name_norm TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'common' CHECK (type IN ('debit','onaccount','credit','common')), active INT NOT NULL DEFAULT 1,
  created_by_name TEXT, created_at TEXT, UNIQUE (tenant_id, name_norm));
CREATE TABLE IF NOT EXISTS accounts_blocks (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), name TEXT NOT NULL, name_norm TEXT NOT NULL,
  active INT NOT NULL DEFAULT 1, created_by_name TEXT, created_at TEXT, UNIQUE (tenant_id, name_norm));
CREATE TABLE IF NOT EXISTS accounts_vendors (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), vendor_code TEXT NOT NULL,
  company_name TEXT, contact_name TEXT, phone TEXT, pan TEXT, aadhaar TEXT, email TEXT, address TEXT, gst_number TEXT, bank_details TEXT,
  work TEXT, agreed NUMERIC(14,2) NOT NULL DEFAULT 0, amt_words TEXT, period_start TEXT, period_end TEXT, auth_by TEXT, auth_role TEXT, auth_place TEXT,
  remarks TEXT, closed TEXT CHECK (closed IN ('completed','terminated')), extra TEXT,
  created_by_name TEXT, created_at TEXT NOT NULL, updated_by_name TEXT, updated_at TEXT, deleted_at TEXT, deleted_by_name TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS acvn_code ON accounts_vendors(tenant_id, lower(vendor_code)) WHERE deleted_at IS NULL;
CREATE TABLE IF NOT EXISTS accounts_vendor_files (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, vendor_id TEXT NOT NULL REFERENCES accounts_vendors(id),
  file_name TEXT, mime_type TEXT, size_bytes INT, storage_key TEXT UNIQUE, created_at TEXT);
`);

// ---------- roles and permissions ----------
// [key, what it lets a person do]. The order is the order of the matrix on the People tab.
export const PERMS = [
  ['dashboard', 'Dashboard and charts'],
  ['create', 'Create vouchers'],
  ['view_all', 'See every voucher of the campus (else only their own and on-account ones)'],
  ['edit_own', 'Edit their own vouchers, and clear on-account vouchers'],
  ['edit_all', 'Edit anyone’s vouchers'],
  ['delete', 'Delete vouchers'],
  ['print', 'Print vouchers'],
  ['export', 'Download vouchers (Excel)'],
  ['cash_book', 'Cash book'],
  ['masters', 'Add account heads and blocks'],
  ['vendors_view', 'See vendors and the vendor ledger'],
  ['vendors_manage', 'Add and edit vendors and their agreements'],
  ['audit', 'See the accounts history (who did what)'],
  ['people', 'Give people Accounts roles and permissions'],
  ['setup', 'Campus set up: the voucher header and numbering'],
] as const;
export type Perm = (typeof PERMS)[number][0];
export const PERM_KEYS: Perm[] = PERMS.map(p => p[0]);
export const ROLES: Record<Member['role'], { name: string; perms: Perm[] }> = {
  admin: { name: 'Admin', perms: PERM_KEYS },
  accountant: {
    name: 'Accountant',
    perms: ['dashboard', 'create', 'view_all', 'edit_own', 'edit_all', 'print', 'export', 'cash_book', 'masters', 'vendors_view', 'vendors_manage'],
  },
  clerk: { name: 'Clerk', perms: ['create', 'edit_own', 'print'] },
  viewer: { name: 'Viewer', perms: ['dashboard', 'view_all', 'print', 'export', 'cash_book', 'vendors_view', 'audit'] },
};
export const ROLE_KEYS = Object.keys(ROLES) as Member['role'][];
export const json = <T = string[]>(v: string | null | undefined, d: T = [] as T): T => {
  try {
    const x = JSON.parse(v || 'null');
    return (x ?? d) as T;
  } catch {
    return d;
  }
};
// the permissions a member has: the role's, plus the ones added for them, minus the ones taken away
export const permsOf = (m: Pick<Member, 'role' | 'add_perms' | 'remove_perms'> | null | undefined): Perm[] => {
  if (!m || !ROLES[m.role]) return [];
  const add = json<string[]>(m.add_perms).filter(k => (PERM_KEYS as string[]).includes(k)),
    remove = new Set(json<string[]>(m.remove_perms));
  return PERM_KEYS.filter(k => (ROLES[m.role].perms.includes(k) || add.includes(k)) && !remove.has(k));
};

// ---------- vouchers ----------
export const TYPES: Record<Type, string> = { debit: 'Debit', credit: 'Credit', onaccount: 'On account' };
export const TYPE_CODE: Record<Type, string> = { debit: 'DV', onaccount: 'OA', credit: 'CV' };
export const MODES = ['Cash', 'Cheque', 'NEFT', 'RTGS', 'UPI', 'DD', 'PhonePe'] as const;
export const BANK_MODES = MODES.filter(m => m !== 'Cash'); // the cash book's "Bank / Cheque" column
export const MAX_AMOUNT = 1e10;
export const str = (v: unknown, max = 250) =>
  String(v ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, max);
export const norm = (v: unknown) => str(v).toLowerCase();
export const isDay = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z'));
export const money = (v: unknown) => Math.round(Number(v || 0) * 100) / 100;

// Amount in words, the Indian way (lakh, crore), as on the paper vouchers: "Five Thousand Rupees Only"
const ONES = [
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
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const words = (n: number): string =>
  n < 20
    ? ONES[n]
    : n < 100
      ? TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + ONES[n % 10] : '')
      : n < 1000
        ? ONES[Math.floor(n / 100)] + ' Hundred' + (n % 100 ? ' ' + words(n % 100) : '')
        : n < 1e5
          ? words(Math.floor(n / 1000)) + ' Thousand' + (n % 1000 ? ' ' + words(n % 1000) : '')
          : n < 1e7
            ? words(Math.floor(n / 1e5)) + ' Lakh' + (n % 1e5 ? ' ' + words(n % 1e5) : '')
            : words(Math.floor(n / 1e7)) + ' Crore' + (n % 1e7 ? ' ' + words(n % 1e7) : '');
export const inWords = (amount: unknown) => {
  const a = money(amount);
  if (!(a > 0)) return '';
  const rs = Math.floor(a),
    ps = Math.round((a - rs) * 100);
  return `${rs ? words(rs) + ' Rupees' : ''}${rs && ps ? ' and ' : ''}${ps ? words(ps) + ' Paise' : ''} Only`.trim();
};

// The campus's Accounts settings (made on first use). The voucher code starts each voucher number: SMGG-DV-2026-00042.
export const codeOf = (c: unknown) =>
  String(c || 'ACC')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 10) || 'ACC';
export const settingsOf = async (tn: Tenant, db = knex): Promise<Settings> => {
  await db('accounts_settings')
    .insert({ tenant_id: tn.id, voucher_code: codeOf(tn.code), inst_name: tn.name, updated_at: now() })
    .onConflict('tenant_id')
    .ignore();
  return db('accounts_settings').where({ tenant_id: tn.id }).first();
};
// the next voucher number: one running count per campus (as the old system's), the year it is made in, the type's letters
export const nextVoucherNo = async (tn: Tenant, type: Type, date: string, db = knex) => {
  const s = await settingsOf(tn, db);
  const [r] = await db('accounts_settings').where({ tenant_id: tn.id }).increment('last_no', 1).returning('last_no');
  return `${codeOf(s.voucher_code || tn.code)}-${TYPE_CODE[type]}-${String(date || now()).slice(0, 4)}-${String(r.last_no).padStart(5, '0')}`;
};
export const nextVendorCode = async (tn: Tenant, db = knex) => {
  await settingsOf(tn, db);
  for (;;) {
    const [r] = await db('accounts_settings').where({ tenant_id: tn.id }).increment('last_vendor_no', 1).returning('last_vendor_no');
    const code = 'V' + String(r.last_vendor_no).padStart(5, '0');
    if (!(await db('accounts_vendors').where({ tenant_id: tn.id }).whereRaw('lower(vendor_code)=lower(?)', [code]).whereNull('deleted_at').first()))
      return code;
  }
};

// how a voucher goes out to the screens
export const voucherOut = (v: Voucher) => ({
  id: v.id,
  voucher_no: v.voucher_no,
  type: v.type,
  type_text: TYPES[v.type],
  date: v.date,
  head: v.head || '',
  ac_name: v.ac_name || '',
  received_from: v.received_from || '',
  paid_to: v.paid_to || '',
  party: (v.type === 'credit' ? v.received_from : v.paid_to) || v.ac_name || '',
  vendor_code: v.vendor_code || '',
  recipient_phone: v.recipient_phone || '',
  cleared_on: v.cleared_on || '',
  oa_status: v.type === 'onaccount' ? (v.cleared_on ? 'cleared' : 'pending') : '',
  towards: v.towards || '',
  block: v.block || '',
  amount: Number(v.amount),
  amt_words: v.amt_words || inWords(v.amount),
  mode: v.mode || 'Cash',
  cheque: v.cheque || '',
  prep_by: v.prep_by || '',
  checked_by: v.checked_by || '',
  remarks: v.remarks || '',
  created_by: v.created_by || null,
  created_by_name: v.created_by_name || '',
  created_at: v.created_at,
  updated_by_name: v.updated_by_name || '',
  updated_at: v.updated_at || v.created_at,
});

// ---------- vendors ----------
export const AGREEMENT = {
  active: 'Active',
  expiring: 'Expiring soon',
  expired: 'Expired',
  not_started: 'Not started',
  completed: 'Completed',
  terminated: 'Terminated',
};
// Agreement status from its dates (Completed / Terminated are set by hand): not started, active, expiring within 30 days, expired
export const agreementStatus = (v: Pick<Vendor, 'closed' | 'period_start' | 'period_end'>, today: string): keyof typeof AGREEMENT => {
  if (v.closed) return v.closed;
  if (v.period_start && today < v.period_start) return 'not_started';
  if (v.period_end) {
    if (today > v.period_end) return 'expired';
    if (Date.parse(v.period_end) - Date.parse(today) <= 30 * 864e5) return 'expiring';
  }
  return 'active';
};
export interface Payment {
  id: string;
  voucher_no: string;
  date: string;
  amount: string | number;
  vendor_code: string;
  paid_to: string | null;
  towards: string;
  mode: string;
  cheque: string | null;
}
// What has been paid to a vendor: the debit vouchers that name it, from the agreement's start date (payments before the
// agreement are not counted against it, as in the old ledger)
export const financials = (v: Vendor, pays: Payment[], today: string) => {
  const start = v.period_start || String(v.created_at || '').slice(0, 10);
  const mine = pays.filter(r => r.vendor_code.toLowerCase() === v.vendor_code.toLowerCase() && (!start || r.date >= start));
  const paid = money(mine.reduce((s, r) => s + Number(r.amount), 0)),
    agreed = Number(v.agreed || 0);
  return {
    paid,
    balance: money(agreed - paid),
    paid_pct: agreed > 0 ? Math.min(100, Math.round((paid / agreed) * 100)) : 0,
    payments: mine.length,
    pay_status: agreed > 0 && paid >= agreed ? 'paid' : paid > 0 ? 'partial' : 'unpaid',
    agreement: agreementStatus(v, today),
  };
};
export const vendorOut = (v: Vendor, fin?: ReturnType<typeof financials>) => ({
  id: v.id,
  vendor_code: v.vendor_code,
  company_name: v.company_name || '',
  contact_name: v.contact_name || '',
  name: v.company_name || v.contact_name || v.vendor_code,
  phone: v.phone || '',
  pan: v.pan || '',
  aadhaar: v.aadhaar || '',
  email: v.email || '',
  address: v.address || '',
  gst_number: v.gst_number || '',
  bank_details: v.bank_details || '',
  work: v.work || '',
  agreed: Number(v.agreed || 0),
  amt_words: v.amt_words || inWords(v.agreed),
  period_start: v.period_start || '',
  period_end: v.period_end || '',
  auth_by: v.auth_by || '',
  auth_role: v.auth_role || '',
  auth_place: v.auth_place || '',
  remarks: v.remarks || '',
  closed: v.closed || '',
  created_by_name: v.created_by_name || '',
  created_at: v.created_at,
  updated_at: v.updated_at || v.created_at,
  ...(fin || {}),
});
export const vendorsOf = (tenantId: string): Promise<Vendor[]> =>
  knex('accounts_vendors').where({ tenant_id: tenantId }).whereNull('deleted_at').orderBy('vendor_code');
export const vendorPayments = (tenantId: string): Promise<Payment[]> =>
  knex('accounts_vouchers')
    .select('id', 'voucher_no', 'date', 'amount', 'vendor_code', 'paid_to', 'towards', 'mode', 'cheque')
    .where({ tenant_id: tenantId, type: 'debit' })
    .whereNull('deleted_at')
    .whereNotNull('vendor_code')
    .orderBy(['date', 'voucher_no']);

// India time, as the old system's dates were
export const today = (tz = 'Asia/Kolkata') => new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'Asia/Kolkata' }).format(new Date());
