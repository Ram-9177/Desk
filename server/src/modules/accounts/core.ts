import type { Knex } from 'knex';

/**
 * Accounts: the St. Mary's voucher system (debit, credit and on-account vouchers, the cash book, account heads, blocks
 * and the vendor ledger), from the Cloudflare app Ram-9177/stmarys-accounts. Each campus keeps its own books. The super
 * admin turns Accounts on for a campus (Tenants → Features); the campus admin picks the staff and what each may do.
 */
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
] as const;
export type Perm = (typeof PERMS)[number][0];
export const PKEYS: Perm[] = PERMS.map((p) => p[0]);
export const DEFAULT_PERMS: Perm[] = ['create_voucher', 'print_voucher', 'view_vendor_ledger'];
export const TYPES = { debit: 'Debit voucher', credit: 'Credit voucher', onaccount: 'On account' } as const;
export type VType = keyof typeof TYPES;
export const PREFIX: Record<VType, string> = { debit: 'DV', credit: 'CV', onaccount: 'OA' };
export const MODES = ['Cash', 'Cheque', 'Online', 'UPI', 'DD', 'NEFT', 'RTGS'] as const;

export const permsOf = (row?: { perms?: string | null }): Perm[] => {
  try {
    const p: unknown = JSON.parse(row?.perms ?? '[]');
    return Array.isArray(p) ? (p.filter((k) => PKEYS.includes(k as Perm)) as Perm[]) : [];
  } catch {
    return [];
  }
};
export const clean = (v: unknown, max = 500) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, max);
export const norm = (v: unknown) => clean(v, 250).toLowerCase();
export const isDay = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
export const json = (v: unknown): Record<string, unknown> => {
  try {
    const x: unknown = JSON.parse(String(v ?? '{}'));
    return x && typeof x === 'object' ? (x as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/** Amount in words, Indian numbering, as the old app wrote it on the voucher. */
export function inWords(amount: number): string {
  const n = Math.round(Number(amount) || 0);
  if (!n) return '';
  const a = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const t = (x: number): string =>
    x < 20
      ? a[x]!
      : x < 100
        ? b[Math.floor(x / 10)]! + (x % 10 ? ' ' + a[x % 10] : '')
        : x < 1000
          ? a[Math.floor(x / 100)] + ' Hundred' + (x % 100 ? ' ' + t(x % 100) : '')
          : x < 100000
            ? t(Math.floor(x / 1000)) + ' Thousand' + (x % 1000 ? ' ' + t(x % 1000) : '')
            : x < 10000000
              ? t(Math.floor(x / 100000)) + ' Lakh' + (x % 100000 ? ' ' + t(x % 100000) : '')
              : t(Math.floor(x / 10000000)) + ' Crore' + (x % 10000000 ? ' ' + t(x % 10000000) : '');
  return t(n) + ' Rupees Only';
}

/**
 * The next voucher number of a campus: CODE-DV-2026-00042, one counter per campus, type and year, taken inside the
 * voucher's own transaction. It starts after the highest number already in the books (imported vouchers keep theirs).
 */
export async function nextNo(trx: Knex.Transaction, tn: { id: string; code: string; accounts_code?: string | null }, type: VType, day: string): Promise<string> {
  const code = String(tn.accounts_code || tn.code || 'ACC').toUpperCase(),
    start = `${code}-${PREFIX[type]}-${day.slice(0, 4)}-`,
    k = `${PREFIX[type]}-${day.slice(0, 4)}`;
  const top = await trx('acc_vouchers')
    .where({ tenant_id: tn.id })
    .andWhere('voucher_no', 'like', start + '%')
    .andWhereRaw('substr(voucher_no, ?) ~ ?', [start.length + 1, '^[0-9]+$'])
    .first(trx.raw('COALESCE(MAX(CAST(substr(voucher_no, ?) AS INT)), 0)::int AS n', [start.length + 1]));
  const n = Number(top?.n ?? 0);
  const r = await trx.raw(
    `INSERT INTO acc_counters (tenant_id, k, last) VALUES (?, ?, ?) ON CONFLICT (tenant_id, k) DO UPDATE SET last = GREATEST(acc_counters.last, ?) + 1 RETURNING last`,
    [tn.id, k, n + 1, n],
  );
  return start + String(r.rows[0].last).padStart(5, '0');
}
