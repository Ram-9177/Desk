import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshOffice, type Office } from './support.js';

let o: Office;
let T: Record<string, string>;
const base = { date: '2026-12-01', head: 'Salaries', towards: 'December advance', amount: 2500, mode: 'Cash' };
const ids: Record<string, string> = {};
beforeAll(async () => {
  o = await freshOffice();
  T = Object.fromEntries(await Promise.all(['sa', 'asha', 'bina', 'kavya', 'mohan', 'xavi'].map(async (k) => [k, await o.login(k)])));
});
afterAll(async () => o.close());
const err = (r: { status: number; body: { error?: { message: string } } }) => [r.status, r.body.error?.message ?? ''];

describe('switched on per campus, the staff, and what each may do', () => {
  it('Accounts is off at first, for everyone', async () => {
    expect((await o.as(T.asha!).get('/accounts/access')).body.data.on).toBe(false);
    expect(err(await o.as(T.asha!).get('/accounts/vouchers'))[0]).toBe(403);
  });
  it('turned on, the campus admin can do everything; a provider not on the staff, nothing', async () => {
    await o.turnOnAccounts('t-a');
    const a = (await o.as(T.asha!).get('/accounts/access')).body.data;
    expect(a.on && a.admin && Object.values(a.can).every(Boolean)).toBe(true);
    expect((await o.as(T.kavya!).get('/accounts/access')).body.data.use).toBe(false);
    expect(err(await o.as(T.kavya!).get('/accounts/vouchers'))).toEqual([403, expect.stringContaining('not on the Accounts staff')]);
    expect((await o.as(T.kavya!).get('/accounts/staff')).status).toBe(403);
  });
  it('the admin sets the number start and the staff', async () => {
    expect((await o.as(T.asha!).put('/accounts/code', { code: 'a b' })).status).toBe(400);
    expect((await o.as(T.asha!).put('/accounts/code', { code: 'smgg' })).body.data.code).toBe('SMGG');
    await o.as(T.asha!).put('/accounts/staff/kavya', {});
    await o.as(T.asha!).put('/accounts/staff/mohan', { perms: ['create_voucher', 'edit_voucher', 'delete_voucher', 'cash_book', 'account_heads', 'export_excel', 'view_dashboard'] });
    expect((await o.as(T.asha!).put('/accounts/staff/xavi', {})).status).toBe(400);
    const st = (await o.as(T.asha!).get('/accounts/staff')).body.data;
    expect(st.people.find((p: { id: string }) => p.id === 'kavya').perms).toEqual(['create_voucher', 'print_voucher', 'view_vendor_ledger']);
  });
});

describe('heads, vouchers and their numbers', () => {
  it('heads and blocks: only with that access, never twice', async () => {
    expect((await o.as(T.kavya!).post('/accounts/heads', { name: 'Salaries' })).status).toBe(403);
    expect((await o.as(T.mohan!).post('/accounts/heads', { name: 'Salaries', type: 'debit' })).status).toBe(200);
    expect(err(await o.as(T.mohan!).post('/accounts/heads', { name: ' salaries ' }))).toEqual([400, expect.stringContaining('already')]);
    expect((await o.as(T.mohan!).post('/accounts/blocks', { name: 'A Block' })).status).toBe(200);
  });
  it('what a voucher needs is checked, with a sentence', async () => {
    expect(err(await o.as(T.kavya!).post('/accounts/vouchers', base))).toEqual([400, expect.stringContaining('type')]);
    expect(err(await o.as(T.kavya!).post('/accounts/vouchers', { ...base, type: 'debit', amount: 0 }))).toEqual([400, expect.stringContaining('amount')]);
    expect(err(await o.as(T.kavya!).post('/accounts/vouchers', { ...base, type: 'debit', date: '01/12/2026' }))).toEqual([400, expect.stringContaining('date')]);
    expect(err(await o.as(T.kavya!).post('/accounts/vouchers', { ...base, type: 'onaccount' }))).toEqual([400, expect.stringContaining('phone')]);
  });
  it('numbers per campus, type and year; the amount in words', async () => {
    const d1 = (await o.as(T.kavya!).post('/accounts/vouchers', { ...base, type: 'debit', paid_to: 'Ramu', block: 'A Block' })).body.data;
    expect(d1.voucher_no).toBe('SMGG-DV-2026-00001');
    expect(d1.amt_words).toBe('Two Thousand Five Hundred Rupees Only');
    const d2 = (await o.as(T.mohan!).post('/accounts/vouchers', { ...base, type: 'debit', paid_to: 'Sita', amount: 1000, mode: 'Cheque', cheque: '000123' })).body.data;
    const c1 = (await o.as(T.mohan!).post('/accounts/vouchers', { ...base, type: 'credit', received_from: 'Student fees', amount: 50000 })).body.data;
    const o1 = (await o.as(T.mohan!).post('/accounts/vouchers', { ...base, type: 'onaccount', paid_to: 'Raju', recipient_phone: '9876543210', amount: 700 })).body.data;
    expect([d2.voucher_no, c1.voucher_no, o1.voucher_no]).toEqual(['SMGG-DV-2026-00002', 'SMGG-CV-2026-00001', 'SMGG-OA-2026-00001']);
    Object.assign(ids, { d1: d1.id, d2: d2.id, c1: c1.id, o1: o1.id });
  });
  it('vouchers made at the same moment never share a number', async () => {
    const made = await Promise.all(Array.from({ length: 6 }, (_, i) => o.as(T.mohan!).post('/accounts/vouchers', { ...base, type: 'credit', received_from: 'R' + i, amount: 10 + i })));
    const nos = made.map((r) => r.body.data?.voucher_no);
    expect(new Set(nos).size).toBe(6);
  });
});

describe('who sees and changes which voucher', () => {
  it('without "See every voucher": own and on-account only', async () => {
    const k = (await o.as(T.kavya!).get('/accounts/vouchers')).body.data.rows.map((v: { id: string }) => v.id);
    expect(k).toContain(ids.d1);
    expect(k).toContain(ids.o1);
    expect(k).not.toContain(ids.d2);
    expect((await o.as(T.kavya!).get(`/accounts/vouchers/${ids.d2}`)).status).toBe(404);
  });
  it('the admin sees all, with the totals', async () => {
    const a = (await o.as(T.asha!).get('/accounts/vouchers?size=100')).body.data;
    expect([a.total, a.sums.debit, a.sums.pending]).toEqual([10, 3500, 1]);
  });
  it('edits: only with that access; anyone may clear an on-account voucher; types never change', async () => {
    expect((await o.as(T.kavya!).put(`/accounts/vouchers/${ids.d1}`, { ...base, type: 'debit', amount: 9999 })).status).toBe(403);
    const oa = { ...base, type: 'onaccount', paid_to: 'Raju', recipient_phone: '9876543210', amount: 700 };
    expect((await o.as(T.kavya!).put(`/accounts/vouchers/${ids.o1}`, { ...oa, reversal_date: '2026-12-03' })).status).toBe(200);
    expect(err(await o.as(T.mohan!).put(`/accounts/vouchers/${ids.o1}`, { ...oa, reversal_date: '2026-11-01' }))).toEqual([400, expect.stringContaining('before')]);
    expect((await o.as(T.mohan!).put(`/accounts/vouchers/${ids.d1}`, { ...base, type: 'debit' })).status).toBe(404);
    expect(err(await o.as(T.mohan!).put(`/accounts/vouchers/${ids.d2}`, { ...base, type: 'credit' }))).toEqual([400, expect.stringContaining('type')]);
    expect((await o.as(T.mohan!).put(`/accounts/vouchers/${ids.d2}`, { ...base, type: 'debit', paid_to: 'Sita', amount: 1200, mode: 'Cheque' })).status).toBe(200);
  });
  it('deleting: only with that access; kept, marked, and in the audit log', async () => {
    expect((await o.as(T.kavya!).del(`/accounts/vouchers/${ids.d1}`)).status).toBe(403);
    expect((await o.as(T.asha!).del(`/accounts/vouchers/${ids.d1}`)).status).toBe(200);
    expect((await o.db('acc_vouchers').where({ id: ids.d1 }).first()).deleted_at).toBeTruthy();
    expect(await o.db('audit_logs').where({ action: 'accounts.voucher.delete', entity_id: ids.d1 })).toHaveLength(1);
  });
});

describe('cash book, dashboard, export, vendors', () => {
  it('the cash book: credit on the left, debit and on-account on the right, cash and cheque apart', async () => {
    expect((await o.as(T.kavya!).get('/accounts/cashbook')).status).toBe(403);
    const cb = (await o.as(T.asha!).get('/accounts/cashbook?from=2026-12-01&to=2026-12-31')).body.data;
    expect([cb.receipts.length, cb.payments.length, cb.totals.payments_cheque, cb.totals.payments_cash]).toEqual([7, 2, 1200, 700]);
    expect(cb.receipts[0].particulars).toContain(' t/w ');
  });
  it('the dashboard and the export', async () => {
    const d = (await o.as(T.asha!).get('/accounts/dashboard')).body.data;
    expect(d.byType.find((t: { type: string }) => t.type === 'debit').total).toBe(1200);
    const csv = await o.as(T.asha!).get('/accounts/export.csv');
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('SMGG-CV-2026-00001');
    expect(csv.text).not.toContain('SMGG-DV-2026-00001');
  });
  it('vendors: the ledger shows what was paid, with the Aadhaar masked except for the admin', async () => {
    expect(err(await o.as(T.asha!).post('/accounts/vendors', { company_name: 'ABC' }))).toEqual([400, expect.stringContaining('ID')]);
    const v = (await o.as(T.asha!).post('/accounts/vendors', { vendor_id: 'V001', company_name: 'ABC Traders', aadhaar: '1234 5678 9012', agreed_amount: 120000 })).body.data;
    expect((await o.as(T.asha!).post('/accounts/vendors', { vendor_id: 'v001', company_name: 'X' })).status).toBe(400);
    await o.as(T.asha!).post('/accounts/vouchers', { ...base, type: 'debit', vendor_id: 'V001', paid_to: 'ABC Traders', amount: 40000 });
    const k = (await o.as(T.kavya!).get('/accounts/vendors')).body.data[0];
    expect([k.paid, k.aadhaar]).toEqual([40000, 'XXXX XXXX 9012']);
    const one = (await o.as(T.asha!).get(`/accounts/vendors/${v.id}`)).body.data;
    expect([one.aadhaar, one.vouchers.length]).toEqual(['1234 5678 9012', 1]);
    expect((await o.as(T.kavya!).del(`/accounts/vendors/${v.id}`)).status).toBe(403);
  });
});

describe('taken off the staff, and other campuses', () => {
  it('a person taken off loses access at once', async () => {
    await o.as(T.asha!).put('/accounts/staff/kavya', { perms: null });
    expect((await o.as(T.kavya!).get('/accounts/vouchers')).status).toBe(403);
  });
  it('another campus has its own books: off there, and none of these vouchers', async () => {
    expect((await o.as(T.bina!).get('/accounts/access')).body.data.on).toBe(false);
    await o.turnOnAccounts('t-b');
    expect((await o.as(T.bina!).get('/accounts/vouchers')).body.data.total).toBe(0);
    expect((await o.as(T.sa!, 't-b').get('/accounts/vouchers')).body.data.total).toBe(0);
    expect((await o.as(T.sa!, 't-a').get('/accounts/vouchers')).body.data.total).toBeGreaterThan(0);
  });
});
