// Leads on the new stack, tested with Vitest + Supertest: reading what bots send (pure), and the routes on a small
// Express app with ONE Desk's real helpers and a throwaway Postgres database.
//   TEST_DATABASE_URL=postgres://postgres:pg@localhost/postgres npm run test:unit
import express from 'express';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ADMIN_URL = process.env.TEST_DATABASE_URL || 'postgres://localhost/postgres';
const NAME = `leads_unit_${process.pid}_${Date.now()}`;
const admin = new pg.Client({ connectionString: ADMIN_URL });
await admin.connect();
await admin.query(`CREATE DATABASE ${NAME}`);
process.env.DATABASE_URL = Object.assign(new URL(ADMIN_URL), { pathname: '/' + NAME }).href;
process.env.UPLOAD_DIR = `/tmp/${NAME}`;

// imported only now: ONE Desk's database module connects (and makes its tables) as it loads
const { pool } = await import('../../../src/db.js');
const http = await import('../../../src/core/http.js');
const { knex } = await import('../../../src/lib/knex.ts');
const core = await import('../../../src/modules/leads/core.ts');
const { leads } = await import('../../../src/modules/leads/leads.ts');

const T = { A: 'tn-a', B: 'tn-b' };
const U = { asha: 'u-asha', ravi: 'u-ravi', sita: 'u-sita', pavan: 'u-pavan', other: 'u-other' };
const KEY = 'test-leads-key-0123456789';
let app: express.Express;
const as = (user: string, tenant: string = T.A) => ({ 'x-test-user': user, 'x-tenant-id': tenant });
const bot = (body: unknown, key = KEY) =>
  request(app)
    .post('/api/leads/in/alpha')
    .set('x-leads-key', key)
    .send(body as object);

beforeAll(async () => {
  await knex('orgs').insert({ id: 'org1', code: 'SM', name: 'St Mary', created_at: new Date().toISOString() });
  await knex('tenants').insert([
    {
      id: T.A,
      code: 'ALP',
      name: 'Alpha',
      slug: 'alpha',
      org_id: 'org1',
      is_active: 1,
      leads_key: KEY,
      work_start: '00:00',
      work_end: '23:59',
      work_days: '0,1,2,3,4,5,6',
    },
    { id: T.B, code: 'BET', name: 'Beta', slug: 'beta', org_id: 'org1', is_active: 1 },
  ]);
  const user = (id: string, name: string, role: string, tenant_id: string = T.A) => ({ id, name, email: `${id}@example.com`, role, tenant_id, is_active: 1 });
  await knex('users').insert([
    user(U.asha, 'Asha', 'tenant_admin'),
    user(U.ravi, 'Ravi', 'provider'),
    user(U.sita, 'Sita', 'provider'),
    user(U.pavan, 'Pavan', 'provider'),
    user(U.other, 'Other admin', 'tenant_admin', T.B),
  ]);
  app = express();
  app.use(express.json({ limit: '10mb' }));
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
  const hits = new Map<string, number>();
  leads({
    app,
    S,
    wrap: http.wrap,
    bad: http.bad,
    notFound: http.notFound,
    HttpErr: http.HttpErr,
    limit: (k: string, max: number) => {
      hits.set(k, (hits.get(k) || 0) + 1);
      if (hits.get(k)! > max) throw new http.HttpErr(429, 'RATE_LIMITED', 'Too many');
    },
    tenantRow: (id: string) => knex('tenants').where('id', id).first(),
    base: () => 'https://desk.example.com',
  });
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

describe('reading what comes in', () => {
  it('reads phone numbers with or without the country code', () => {
    expect(core.normPhone('98765 43210')).toBe('919876543210');
    expect(core.normPhone('09876543210')).toBe('919876543210');
    expect(core.normPhone('+44 7700 900123')).toBe('447700900123');
    expect(core.normPhone('whatsapp:+919876543210')).toBe('919876543210');
    expect(core.normPhone('12')).toBeNull();
    expect(core.phoneText('919876543210')).toBe('+91 98765 43210');
  });
  it('finds the answers whatever the bot calls them, and keeps the rest', () => {
    const it1 = core.parseItem({
      waId: '919811111111',
      senderName: 'Ravi',
      text: 'Fees?',
      customParams: [{ name: 'Course', value: 'BPT' }],
      api_key: 'secret',
    });
    expect(it1).toMatchObject({ phone: '919811111111', name: 'Ravi', message: 'Fees?', course: 'BPT' });
    expect(it1.extra).toEqual({}); // the secret is never kept
    const it2 = core.parseItem({
      customer: { id: 'c-1', phone: '9811111112' },
      message: { id: 'm-9', text: 'Hi' },
      first_name: 'A',
      last_name: 'B',
      Hostel: 'yes',
    });
    expect(it2).toMatchObject({ phone: '9811111112', id: 'm-9', name: 'A B', message: 'Hi', extra: { Hostel: 'yes' } });
  });
  it("reads Meta's WhatsApp Cloud API deliveries", () => {
    const meta = {
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              value: {
                contacts: [{ wa_id: '919822222222', profile: { name: 'Meta Lead' } }],
                messages: [{ from: '919822222222', id: 'wamid.1', timestamp: '1764000000', type: 'text', text: { body: 'BBA?' } }],
              },
            },
          ],
        },
      ],
    };
    expect(core.isMeta(meta)).toBe(true);
    expect(core.itemsOf(meta)).toMatchObject([{ phone: '919822222222', name: 'Meta Lead', message: 'BBA?', id: 'wamid.1' }]);
  });
  it('reads a CSV with semicolons, quotes and an Indian day-first date', () => {
    const { head, rows } = core.parseCsv('﻿Mobile;Name;Date\n9876500030;"Rao; K";28/11/2025 2:05 pm\n\n');
    expect(head).toEqual(['Mobile', 'Name', 'Date']);
    expect(rows).toEqual([{ Mobile: '9876500030', Name: 'Rao; K', Date: '28/11/2025 2:05 pm' }]);
    expect(core.parseAt('28/11/2025 2:05 pm')).toBe('2025-11-28T08:35:00.000Z');
    expect(core.parseAt('not a date')).toBeNull();
  });
  it('calls a lead late an hour after its call was due', () => {
    const t = '2026-01-01T12:00:00.000Z';
    expect(core.lateOf({ status: 'new', due_at: '2026-01-01T11:59:00.000Z', next_call_at: null }, t)).toBe(true);
    expect(core.lateOf({ status: 'callback', due_at: null, next_call_at: '2026-01-01T11:30:00.000Z' }, t)).toBe(false);
    expect(core.lateOf({ status: 'callback', due_at: null, next_call_at: '2026-01-01T10:30:00.000Z' }, t)).toBe(true);
    expect(core.lateOf({ status: 'won', due_at: '2025-01-01T00:00:00.000Z', next_call_at: null }, t)).toBe(false);
  });
});

describe('the routes', () => {
  it('switches Leads on only with tele-callers who are providers of the campus', async () => {
    await request(app).put('/api/leads/setup').set(as(U.ravi)).send({ on: true }).expect(403);
    const none = await request(app).put('/api/leads/setup').set(as(U.asha)).send({ on: true, callers: [] }).expect(400);
    expect(none.body.error.message).toBe('Pick at least one tele-caller');
    await request(app)
      .put('/api/leads/setup')
      .set(as(U.asha))
      .send({ on: true, callers: [U.asha] })
      .expect(400);
    const bad = await request(app).put('/api/leads/setup').set(as(U.asha)).send({ first_call_min: 2 }).expect(400);
    expect(bad.body.error.message).toBe('First call within: 5 to 2880 minutes');
    await request(app)
      .put('/api/leads/setup')
      .set(as(U.asha))
      .send({ on: true, callers: [U.ravi, U.sita], first_call_min: 60 })
      .expect(200);
    const s = (await request(app).get('/api/leads/setup').set(as(U.asha)).expect(200)).body.data;
    expect(s).toMatchObject({ on: true, link: 'https://desk.example.com/api/leads/in/alpha', key: KEY, callers: expect.arrayContaining([U.ravi, U.sita]) });
    const acc = (await request(app).get('/api/leads/access').set(as(U.ravi)).expect(200)).body.data;
    expect(acc).toMatchObject({ on: true, caller: true, use: true, admin: false, desk: false });
    expect((await request(app).get('/api/leads/access').set(as(U.pavan)).expect(200)).body.data.use).toBe(false);
  });
  it('takes leads from the bot with the key, shares them out and saves a message sent twice once', async () => {
    await bot({ phone: '9876500001' }, 'wrong').expect(401);
    const r = (
      await bot({ leads: [{ phone: '9876500001', name: 'One', id: 'm1' }, { phone: '9876500002', name: 'Two', id: 'm2' }, { name: 'No phone' }] }).expect(200)
    ).body.data;
    expect(r).toMatchObject({ received: 3, created: 2, skipped: 1 });
    expect((await bot({ phone: '9876500001', id: 'm1', message: 'again' }).expect(200)).body.data.duplicate).toBe(1);
    expect((await bot({ phone: '9876500001', id: 'm3', message: 'Also hostel?' }).expect(200)).body.data.added).toBe(1);
    const rows = await knex('leads').where({ tenant_id: T.A }).orderBy('lead_no');
    expect(rows.map(l => l.phone)).toEqual(['919876500001', '919876500002']);
    expect(new Set(rows.map(l => l.assigned_to))).toEqual(new Set([U.ravi, U.sita])); // one each: the fewest open leads first
    expect(rows[0].unread).toBe(1);
    expect((await request(app).get('/api/leads/in/alpha?hub.verify_token=' + KEY + '&hub.challenge=42')).text).toBe('42');
  });
  it('lets a tele-caller see their own leads only, and log a call that sets the next one', async () => {
    const mine = (await request(app).get('/api/leads?view=tocall').set(as(U.ravi)).expect(200)).body.data;
    expect(mine.rows.every((l: any) => l.assigned_to === U.ravi)).toBe(true);
    const l = mine.rows[0],
      theirs = await knex('leads').where({ tenant_id: T.A }).whereNot({ assigned_to: U.ravi }).first();
    await request(app).get(`/api/leads/${theirs.id}`).set(as(U.ravi)).expect(403);
    const nope = await request(app).post(`/api/leads/${l.id}/call`).set(as(U.ravi)).send({ outcome: 'callback' }).expect(400);
    expect(nope.body.error.message).toBe('Pick when to call back');
    await request(app).post(`/api/leads/${l.id}/call`).set(as(U.ravi)).send({ outcome: 'maybe' }).expect(400);
    const next = new Date(Date.now() + 2 * 864e5).toISOString();
    const after = (
      await request(app).post(`/api/leads/${l.id}/call`).set(as(U.ravi)).send({ outcome: 'callback', next_call_at: next, note: 'Father decides' }).expect(200)
    ).body.data;
    expect(after).toMatchObject({ status: 'callback', next_call_at: next, attempts: 1, unread: false });
    const lost = (await request(app).post(`/api/leads/${l.id}/call`).set(as(U.ravi)).send({ outcome: 'lost', reason: 'Fees too high' }).expect(200)).body.data;
    expect(lost).toMatchObject({ status: 'lost', open: false, close_reason: 'Fees too high', next_call_at: null });
    const ev = (await request(app).get(`/api/leads/${l.id}`).set(as(U.ravi)).expect(200)).body.data.events;
    expect(ev.filter((e: any) => e.kind === 'call').map((e: any) => e.body)).toEqual(['Father decides', 'Fees too high']);
  });
  it('checks the details and lets only admins move a lead', async () => {
    const l = await knex('leads').where({ tenant_id: T.A, assigned_to: U.sita }).first();
    await request(app).patch(`/api/leads/${l.id}`).set(as(U.sita)).send({ email: 'not-an-email' }).expect(400);
    await request(app).patch(`/api/leads/${l.id}`).set(as(U.sita)).send({}).expect(400);
    expect((await request(app).patch(`/api/leads/${l.id}`).set(as(U.sita)).send({ course: 'BPT' }).expect(200)).body.data.course).toBe('BPT');
    await request(app).post(`/api/leads/${l.id}/assign`).set(as(U.sita)).send({ user_id: U.ravi }).expect(403);
    await request(app).post(`/api/leads/${l.id}/assign`).set(as(U.asha)).send({ user_id: U.pavan }).expect(400); // not a tele-caller
    await request(app).post(`/api/leads/${l.id}/assign`).set(as(U.asha)).send({ user_id: null }).expect(200);
    const pool = (await request(app).get('/api/leads?view=tocall').set(as(U.ravi)).expect(200)).body.data.pool;
    expect(pool.map((x: any) => x.id)).toContain(l.id);
    await request(app).post(`/api/leads/${l.id}/assign`).set(as(U.ravi)).send({ user_id: 'me' }).expect(200);
    expect((await knex('leads').where({ id: l.id }).first()).assigned_to).toBe(U.ravi);
  });
  it('imports a CSV all or nothing, and the download has every column on every row', async () => {
    await request(app).post('/api/leads/import').set(as(U.asha)).send({ csv: '' }).expect(400);
    const noPhone = await request(app).post('/api/leads/import').set(as(U.asha)).send({ csv: 'Name,Course\nA,B\n' }).expect(400);
    expect(noPhone.body.error.message).toMatch(/Phone/);
    const r = (
      await request(app)
        .post('/api/leads/import')
        .set(as(U.asha))
        .send({ csv: 'Phone,Name,Course\n9876500010,"Rao, K",BBA\n9876500001,One,\nxx,Bad,\n', mode: 'pool' })
        .expect(200)
    ).body.data;
    expect(r).toMatchObject({ rows: 3, created: 1, merged: 1, skipped: 1, skipped_rows: [{ row: 4 }] });
    const res = await request(app).get('/api/leads.csv').set(as(U.asha)).expect(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    const lines = res.text.replace(/^﻿/, '').split('\r\n');
    const cols = (line: string) => line.replace(/"([^"]|"")*"/g, 'x').split(',').length; // commas outside quotes, plus one
    expect(lines.length).toBe(4); // the headings and the three leads
    for (const line of lines) expect(cols(line)).toBe(18);
    expect(lines.find(x => x.includes('Rao'))).toContain('"Rao, K"');
  });
  it('drops a tele-caller and gives their open leads to the others', async () => {
    const open = await knex('leads').where({ tenant_id: T.A, assigned_to: U.ravi }).whereIn('status', core.OPEN);
    expect(open.length).toBeGreaterThan(0);
    await core.dropCaller(U.ravi, 'account switched off');
    expect(await knex('lead_callers').where({ user_id: U.ravi })).toEqual([]);
    for (const l of open) expect((await knex('leads').where({ id: l.id }).first()).assigned_to).toBe(U.sita);
  });
  it('keeps campuses apart', async () => {
    await request(app).get('/api/leads?view=all').set(as(U.other, T.B)).expect(403); // Leads are off there
    const l = await knex('leads').where({ tenant_id: T.A }).first();
    await request(app).put('/api/leads/setup').set(as(U.other, T.B)).send({ on: false }).expect(200);
    await request(app).get(`/api/leads/${l.id}`).set(as(U.other, T.B)).expect(403);
  });
});
