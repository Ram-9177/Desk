// Accounts on the new stack, tested with Vitest + Supertest: the rules (words, permissions, ledger) on their own, and
// the routes on a small Express app with ONE Desk's real helpers and a throwaway Postgres database.
//   TEST_DATABASE_URL=postgres://postgres:pg@localhost/postgres npm run test:unit
import express from 'express';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ADMIN_URL = process.env.TEST_DATABASE_URL || 'postgres://localhost/postgres';
const NAME = `acc_unit_${process.pid}_${Date.now()}`;
const admin = new pg.Client({ connectionString: ADMIN_URL });
await admin.connect();
await admin.query(`CREATE DATABASE ${NAME}`);
process.env.DATABASE_URL = Object.assign(new URL(ADMIN_URL), { pathname: '/' + NAME }).href;
process.env.UPLOAD_DIR = `/tmp/${NAME}`;

// imported only now: ONE Desk's database module connects (and makes its tables) as it loads
const { pool } = await import('../../../src/db.ts');
const http = await import('../../../src/core/http.ts');
const { knex } = await import('../../../src/modules/accounts/db.ts');
const core = await import('../../../src/modules/accounts/core.ts');
const { accounts } = await import('../../../src/modules/accounts/accounts.ts');
const { voucherIn, read } = await import('../../../src/modules/accounts/schemas.ts');

const T = { A: 'tn-a', B: 'tn-b' };
const U = { sa: 'u-sa', adi: 'u-adi', anil: 'u-anil', chitra: 'u-chitra', vani: 'u-vani', asha: 'u-asha', other: 'u-other' };
let app: express.Express;
const as = (user: string, tenant: string = T.A) => ({ 'x-test-user': user, 'x-tenant-id': tenant });

beforeAll(async () => {
  await knex('orgs').insert({ id: 'org1', code: 'SM', name: 'St Mary', created_at: core.today() });
  await knex('tenants').insert([
    { id: T.A, code: 'SMGG', name: 'St. Mary’s Guntur', slug: 'guntur', org_id: 'org1', features_on: '["accounts"]' },
    { id: T.B, code: 'SMWEC', name: 'Women’s College', slug: 'wec', org_id: 'org1' },
  ]);
  const user = (id: string, name: string, role: string, tenant_id: string | null = T.A) => ({
    id,
    name,
    email: `${id}@example.com`,
    role,
    tenant_id,
    is_active: 1,
  });
  await knex('users').insert([
    user(U.sa, 'Super', 'super_admin', null),
    user(U.adi, 'Adi', 'provider'),
    user(U.anil, 'Anil', 'provider'),
    user(U.chitra, 'Chitra', 'provider'),
    user(U.vani, 'Vani', 'provider'),
    user(U.asha, 'Asha', 'tenant_admin'),
    user(U.other, 'Other campus admin', 'tenant_admin', T.B),
  ]);
  await knex('accounts_members').insert([
    { tenant_id: T.A, user_id: U.adi, role: 'admin' },
    { tenant_id: T.A, user_id: U.anil, role: 'accountant' },
    { tenant_id: T.A, user_id: U.chitra, role: 'clerk' },
    { tenant_id: T.A, user_id: U.vani, role: 'viewer' },
  ]);
  app = express();
  app.use(express.json({ limit: '20mb' }));
  const S = express.Router();
  // stands in for ONE Desk's sign-in: the person and the campus come from the test's headers
  S.use(
    http.mw(async (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      const u = await knex('users').where('id', String(req.headers['x-test-user'])).first();
      if (!u) throw new http.HttpErr(401, 'UNAUTHORIZED', 'Please sign in');
      req.user = u;
      req.tenantId = (req.headers['x-tenant-id'] as string) || u.tenant_id;
      next();
    }),
  );
  accounts({
    S,
    wrap: http.wrap,
    mw: http.mw,
    bad: http.bad,
    notFound: http.notFound,
    HttpErr: http.HttpErr,
    tenantRow: (id: string) => knex('tenants').where('id', id).first(),
    UPLOAD_DIR: process.env.UPLOAD_DIR!,
  } as any);
  app.use('/api', S);
  app.use((e: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = e.status || 500;
    if (status === 500) console.error(e);
    res.status(status).json({ error: { code: e.code || 'INTERNAL', message: status === 500 ? 'Something went wrong' : e.message } });
  });
});
afterAll(async () => {
  await knex.destroy();
  await pool.end();
  await admin.query(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
  await admin.end();
});

describe('the rules', () => {
  it('writes amounts in words the Indian way, with paise', () => {
    expect(core.inWords(5250)).toBe('Five Thousand Two Hundred Fifty Rupees Only');
    expect(core.inWords(1234567.5)).toBe('Twelve Lakh Thirty Four Thousand Five Hundred Sixty Seven Rupees and Fifty Paise Only');
    expect(core.inWords(3_25_00_000)).toBe('Three Crore Twenty Five Lakh Rupees Only');
    expect(core.inWords(0)).toBe('');
  });
  it('gives a role its permissions, plus those added, minus those taken away', () => {
    expect(core.permsOf({ role: 'clerk', add_perms: '["export","nonsense"]', remove_perms: '["print"]' })).toEqual(['create', 'edit_own', 'export']);
    expect(core.permsOf({ role: 'admin', add_perms: null, remove_perms: null })).toEqual(core.PERM_KEYS);
    expect(core.permsOf(null)).toEqual([]);
  });
  it('says where an agreement stands from its dates', () => {
    const v = { closed: null, period_start: '2026-01-01', period_end: '2026-12-31' };
    expect(core.agreementStatus(v, '2025-12-01')).toBe('not_started');
    expect(core.agreementStatus(v, '2026-06-01')).toBe('active');
    expect(core.agreementStatus(v, '2026-12-10')).toBe('expiring');
    expect(core.agreementStatus(v, '2027-01-02')).toBe('expired');
    expect(core.agreementStatus({ ...v, closed: 'terminated' }, '2026-06-01')).toBe('terminated');
  });
  it('counts a vendor’s payments only from the agreement’s start', () => {
    const v = { vendor_code: 'V00001', agreed: 1000, period_start: '2026-02-01', period_end: null, closed: null, created_at: '2026-01-01' } as any;
    const pay = (date: string, amount: number) => ({
      id: date,
      voucher_no: date,
      date,
      amount,
      vendor_code: 'v00001',
      paid_to: '',
      towards: '',
      mode: 'Cash',
      cheque: '',
    });
    const f = core.financials(v, [pay('2026-01-15', 500), pay('2026-02-10', 400), pay('2026-03-01', 100)], '2026-04-01');
    expect(f).toMatchObject({ paid: 500, balance: 500, paid_pct: 50, payments: 2, pay_status: 'partial' });
  });
  it('checks the voucher form with Zod and says what to fix', () => {
    const bad = (m: string) => new Error(m);
    expect(() => read(voucherIn, { date: '2026-01-01', amount: 5 }, bad)).toThrow(/voucher type/);
    expect(() => read(voucherIn, { type: 'debit', date: '1/1/2026' }, bad)).toThrow(/voucher date/);
    const v = read(voucherIn, { type: 'debit', date: '2026-01-01', amount: '12.345', mode: 'Barter', towards: '  two   spaces  ' }, bad);
    expect(v).toMatchObject({ amount: 12.35, mode: 'Cash', towards: 'two spaces' });
  });
});

describe('the routes', () => {
  const debit = { type: 'debit', date: '2026-01-10', head: 'Electrical', paid_to: 'Ramu', towards: 'Fans', amount: 5250 };
  let clerkVoucher: any;
  it('refuses a campus with Accounts off, and people with no role', async () => {
    await request(app).get('/api/accounts/boot').set(as(U.sa, T.B)).expect(403);
    const r = await request(app).get('/api/accounts/vouchers').set(as(U.asha)).expect(403);
    expect(r.body.error.message).toMatch(/no Accounts role/);
  });
  it('numbers a clerk’s voucher by campus, type and year', async () => {
    const r = await request(app).post('/api/accounts/vouchers').set(as(U.chitra)).send(debit).expect(200);
    clerkVoucher = r.body.data;
    expect(clerkVoucher.voucher_no).toBe('SMGG-DV-2026-00001');
    expect(clerkVoucher.amt_words).toBe('Five Thousand Two Hundred Fifty Rupees Only');
  });
  it('shows a clerk only their own vouchers (and on-account ones)', async () => {
    await request(app)
      .post('/api/accounts/vouchers')
      .set(as(U.anil))
      .send({ ...debit, paid_to: 'Sai' })
      .expect(200);
    await request(app)
      .post('/api/accounts/vouchers')
      .set(as(U.anil))
      .send({ ...debit, type: 'onaccount', recipient_phone: '9876500000' })
      .expect(200);
    const clerk = (await request(app).get('/api/accounts/vouchers').set(as(U.chitra))).body.data;
    const viewer = (await request(app).get('/api/accounts/vouchers').set(as(U.vani))).body.data;
    expect(clerk.vouchers.map((v: any) => v.type).sort()).toEqual(['debit', 'onaccount']);
    expect(viewer.totals).toMatchObject({ n: 3, debit: 10500, onaccount: 5250, oa_pending: 1 });
  });
  it('refuses an edit made on an old copy', async () => {
    await request(app)
      .put(`/api/accounts/vouchers/${clerkVoucher.id}`)
      .set(as(U.chitra))
      .send({ ...debit, amount: 6000, updated_at: clerkVoucher.updated_at })
      .expect(200);
    const r = await request(app)
      .put(`/api/accounts/vouchers/${clerkVoucher.id}`)
      .set(as(U.anil))
      .send({ ...debit, amount: 1, updated_at: clerkVoucher.updated_at })
      .expect(409);
    expect(r.body.error.message).toMatch(/changed this voucher/);
  });
  it('lets only those with Delete delete, and keeps the number from being reused', async () => {
    await request(app).delete(`/api/accounts/vouchers/${clerkVoucher.id}`).set(as(U.chitra)).expect(403);
    await request(app).delete(`/api/accounts/vouchers/${clerkVoucher.id}`).set(as(U.adi)).send({ reason: 'Twice' }).expect(200);
    const next = (await request(app).post('/api/accounts/vouchers').set(as(U.anil)).send(debit).expect(200)).body.data;
    expect(next.voucher_no).toBe('SMGG-DV-2026-00004');
  });
  it('updates the cached dashboard as soon as a voucher is saved', async () => {
    const before = (await request(app).get('/api/accounts/dashboard').set(as(U.vani)).expect(200)).body.data.totals.debit;
    await request(app)
      .post('/api/accounts/vouchers')
      .set(as(U.anil))
      .send({ ...debit, amount: 100 })
      .expect(200);
    const after = (await request(app).get('/api/accounts/dashboard').set(as(U.vani)).expect(200)).body.data.totals.debit;
    expect(after - before).toBe(100);
  });
  it('lets people give only the permissions they have, never their own role', async () => {
    await request(app)
      .put(`/api/accounts/people/${U.anil}`)
      .set(as(U.adi))
      .send({ role: 'accountant', add: ['people'] })
      .expect(200);
    const r = await request(app).put(`/api/accounts/people/${U.vani}`).set(as(U.anil)).send({ role: 'admin' }).expect(403);
    expect(r.body.error.message).toMatch(/do not have/);
    await request(app).put(`/api/accounts/people/${U.anil}`).set(as(U.anil)).send({ role: 'admin' }).expect(403);
    await request(app).put(`/api/accounts/people/${U.other}`).set(as(U.adi)).send({ role: 'viewer' }).expect(400);
  });
  it('offers the phones of earlier advances on the voucher form', async () => {
    const b = (await request(app).get('/api/accounts/boot').set(as(U.chitra)).expect(200)).body.data;
    expect(b.phones).toEqual([{ phone: '9876500000', name: 'Ramu' }]);
    expect((await request(app).get('/api/accounts/boot').set(as(U.vani)).expect(200)).body.data.phones).toEqual([]); // a viewer makes no vouchers
  });
  it('keeps a vendor ledger and refuses files that are not PDF, Word or photos', async () => {
    const ven = { company_name: 'Ramu Electricals', phone: '9876500020', agreed: 10000, period_start: '2026-01-01', period_end: '2027-12-31' };
    const html = 'data:text/html;base64,' + Buffer.from('<script>x</script>').toString('base64');
    await request(app)
      .post('/api/accounts/vendors')
      .set(as(U.anil))
      .send({ ...ven, files: [{ name: 'x.html', data: html }] })
      .expect(400);
    const v = (await request(app).post('/api/accounts/vendors').set(as(U.anil)).send(ven).expect(200)).body.data;
    expect(v.vendor_code).toBe('V00001'); // the refused one used no number
    await request(app)
      .post('/api/accounts/vouchers')
      .set(as(U.chitra))
      .send({ ...debit, vendor_code: 'v00001', amount: 2500 })
      .expect(200);
    const l = (await request(app).get(`/api/accounts/vendors/${v.id}`).set(as(U.vani)).expect(200)).body.data;
    expect(l).toMatchObject({ paid: 2500, balance: 7500, paid_pct: 25, pay_status: 'partial' });
    expect(l.ledger[0]).toMatchObject({ voucher_no: expect.stringMatching(/^SMGG-DV-/), balance: 7500, counted: true });
  });
});
