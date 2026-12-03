// Canteen under a lunch rush: students verify and order at once while the counter, kitchen, printer stations and store work;
// then tokens, bills, stock, prints and errors are checked.
// Run: TEST_DATABASE_URL=postgres://user:pass@localhost/postgres npm run test:load [students]   (default 300)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url))),
  TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'onedesk-load-')),
  BASE = process.env.TEST_DATABASE_URL || 'postgres://postgres:pg@localhost/postgres';
let failed = 0;
const N = +(process.argv[2] || 300),
  PORT = 4390,
  API = `http://localhost:${PORT}/api`,
  DB = 'onedesk_load';
const admin = new pg.Client({ connectionString: BASE });
await admin.connect();
await admin.query(`DROP DATABASE IF EXISTS ${DB}`);
await admin.query(`CREATE DATABASE ${DB}`);
const db = new pg.Pool({ connectionString: BASE.replace(/\/[^/]*$/, '/' + DB) }),
  sleep = ms => new Promise(r => setTimeout(r, ms));
let serr = '';
const srv = spawn(process.execPath, ['--no-warnings', path.join(ROOT, 'server.js')], {
  cwd: TMP,
  env: {
    ...process.env,
    DATABASE_URL: BASE.replace(/\/[^/]*$/, '/' + DB),
    PORT: String(PORT),
    UPLOAD_DIR: path.join(TMP, 'upload'),
    PROVISION_DIR: path.join(TMP, 'prov'),
    JWT_SECRET: 'x'.repeat(40),
    SUPER_ADMIN_EMAIL: 'super@example.com',
    SUPER_ADMIN_PASSWORD: 'SuperSecret123',
    OWNER_EMAIL: '',
  },
  stdio: ['ignore', 'ignore', 'pipe'],
});
srv.stderr.on('data', d => {
  serr += d;
});
for (let i = 0; i < 100; i++) {
  await sleep(150);
  try {
    if ((await fetch(API + '/health')).ok) break;
  } catch {}
}
const stats = {},
  bad = [],
  lat = [];
const api = async (p, o = {}) => {
  const t0 = performance.now();
  let r, j;
  try {
    r = await fetch(API + p, {
      method: o.method || 'GET',
      body: o.body ? JSON.stringify(o.body) : undefined,
      headers: {
        'content-type': 'application/json',
        ...(o.token ? { authorization: 'Bearer ' + o.token } : {}),
        ...(o.tenant ? { 'x-tenant-id': o.tenant } : {}),
      },
    });
    j = await r.json().catch(() => ({}));
  } catch (e) {
    bad.push(`${p}: network ${e.message}`);
    return { status: 0 };
  }
  lat.push(performance.now() - t0);
  const k = `${o.method || 'GET'} ${p
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27}|[0-9a-f]{16,}/g, ':id')
    .replace(/\/\d+/g, '/:n')
    .replace(/\?.*/, '')} ${r.status}`;
  stats[k] = (stats[k] || 0) + 1;
  if (r.status >= 500) bad.push(`${p} ${r.status} ${j.error?.message}`);
  return { status: r.status, data: j.data, error: j.error };
};
const must = async (p, o) => {
  const r = await api(p, o);
  if (r.status >= 400) throw new Error(`${p} ${r.status} ${r.error?.message}`);
  return r.data;
};
const login = async (e, p) => (await must('/auth/login', { method: 'POST', body: { email: e, password: p } })).token;
const pool = async (list, n, fn) => {
  let i = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (i < list.length) {
        const k = i++;
        await fn(list[k], k);
      }
    }),
  );
};

await db.query('UPDATE users SET must_change_pw=0');
const sa = await login('super@example.com', 'SuperSecret123');
const t = await must('/tenants', { method: 'POST', token: sa, body: { code: 'HYD', name: 'Hyderabad', slug: 'hyd' } }),
  A = { token: sa, tenant: t.id };
const mk = async (name, email) => {
  const u = await must('/users', { ...A, method: 'POST', body: { name, email, role: 'provider' } });
  return u;
};
const [pv, cs1, cs2, ck] = [await mk('Pavan', 'pavan@x.com'), await mk('Kavya', 'kavya@x.com'), await mk('Ravi', 'ravi@x.com'), await mk('Lata', 'lata@x.com')];
const svc = await must('/services', { ...A, method: 'POST', body: { code: 'GEN', name: 'General', form_schema: { form_type: 'general', fields: [] } } });
await must(`/services/${svc.id}/members`, { ...A, method: 'PUT', body: { user_ids: [pv.id, cs1.id, cs2.id, ck.id] } });
await must('/canteen/setup', { ...A, method: 'PUT', body: { on: true, managers: [pv.id], counter: [cs1.id, cs2.id], kitchen: [ck.id] } });
const tok = {};
for (const [k, u, e] of [
  ['pv', pv, 'pavan@x.com'],
  ['c1', cs1, 'kavya@x.com'],
  ['c2', cs2, 'ravi@x.com'],
  ['k', ck, 'lata@x.com'],
])
  tok[k] = await login(e, u.temp_password);
await db.query('UPDATE users SET must_change_pw=0');
const P = { token: tok.pv };
await must('/canteen/payments', { ...P, method: 'PUT', body: { cash: true, upi_id: 'canteen@okicici', upi_name: 'Canteen', pay_window_min: 60 } });
const cat = await must('/canteen/categories', { ...P, method: 'POST', body: { name: 'Lunch' } });
const items = [];
for (const [n, p] of [
  ['Dosa', 45],
  ['Idli', 30],
  ['Thali', 90],
  ['Tea', 12],
  ['Coffee', 20],
  ['Samosa', 15],
])
  items.push(await must('/canteen/items', { ...P, method: 'POST', body: { name: n, price: String(p), category_id: cat.id } }));
const batter = await must('/canteen/inventory', { ...P, method: 'POST', body: { name: 'Batter', unit: 'kg', qty: '1000', min_qty: '5' } });
const milk = await must('/canteen/inventory', { ...P, method: 'POST', body: { name: 'Milk', unit: 'litre', qty: '1000', min_qty: '5' } });
await must(`/canteen/items/${items[0].id}/recipe`, { ...P, method: 'PUT', body: { lines: [{ inv_id: batter.id, qty: 0.15 }] } });
await must(`/canteen/items/${items[1].id}/recipe`, { ...P, method: 'PUT', body: { lines: [{ inv_id: batter.id, qty: 0.1 }] } });
await must(`/canteen/items/${items[3].id}/recipe`, { ...P, method: 'PUT', body: { lines: [{ inv_id: milk.id, qty: 0.1 }] } });
await must(`/canteen/items/${items[4].id}/recipe`, { ...P, method: 'PUT', body: { lines: [{ inv_id: milk.id, qty: 0.12 }] } });
await must('/canteen/open', { ...P, method: 'POST' });
console.log('seeded; students:', N);

// 1) every student verifies a phone at once (one campus Wi-Fi address)
let T0 = Date.now();
const devs = [];
await pool([...Array(N).keys()], 60, async k => {
  const em = `s${k}@uni.edu`;
  const r = await api('/public/hyd/canteen/otp', { method: 'POST', body: { email: em } });
  if (r.status >= 400) {
    bad.push('otp ' + r.status + ' ' + r.error?.message);
    return;
  }
});
const codes = Object.fromEntries(
  (await db.query("SELECT recipient, subject FROM notifications WHERE template_key='canteen_otp'")).rows.map(r => [r.recipient, r.subject.match(/\d{6}/)?.[0]]),
);
await pool([...Array(N).keys()], 60, async k => {
  const em = `s${k}@uni.edu`,
    r = await api('/public/hyd/canteen/verify', { method: 'POST', body: { email: em, code: codes[em] } });
  if (r.data?.device) devs[k] = r.data.device;
  else bad.push('verify ' + r.status + ' ' + r.error?.message);
});
console.log(`verify: ${devs.filter(Boolean).length}/${N} phones in ${Date.now() - T0} ms`);

// 2) the rush: every student orders (half cash, half UPI with a UTR), while 2 counters sell walk-ins, accept and hand over; the kitchen cooks;
//    two counter printer stations and a kitchen station claim prints; the store takes stock in
T0 = Date.now();
const orders = [],
  since = new Date().toISOString(),
  printed = { bill: [], kot: [] };
let rushOn = true;
const station = async (token, role) => {
  while (rushOn) {
    const q = await api(`/canteen/print/queue?role=${role}&since=${since}`, { token });
    for (const j of q.data?.jobs || []) {
      const c = await api(`/canteen/orders/${j.order.id}/printed`, { token, method: 'POST', body: { kind: j.kind, claim: true } });
      if (c.data?.prints) printed[j.kind].push(j.order.id);
    }
    await sleep(300);
  }
};
const staff = async token => {
  while (rushOn) {
    const d = await api('/canteen/orders', { token });
    for (const o of d.data?.orders || []) {
      if (o.status === 'placed' && Math.random() < 0.5)
        await api(`/canteen/orders/${o.id}/accepted`, { token, method: 'POST', body: o.pay_mode === 'upi' ? { pay_mode: 'upi' } : { pay_mode: 'cash' } });
      else if (o.status === 'ready' && Math.random() < 0.5) await api(`/canteen/orders/${o.id}/collected`, { token, method: 'POST' });
    }
    await sleep(200);
  }
};
const kitchen = async () => {
  while (rushOn) {
    const k = await api('/canteen/kitchen', { token: tok.k });
    for (const o of k.data?.kots || [])
      await api(o.kot_started_at ? `/canteen/orders/${o.id}/ready` : `/canteen/kitchen/${o.id}/start`, { token: tok.k, method: 'POST' });
    await sleep(250);
  }
};
const bg = [station(tok.c1, 'counter'), station(tok.c2, 'counter'), station(tok.k, 'kitchen'), staff(tok.c1), staff(tok.c2), kitchen()];
const posSales = [];
await Promise.all([
  pool([...Array(N).keys()], 80, async k => {
    if (!devs[k]) return;
    const upi = true, // online orders are paid by UPI (cash is only for counter sales)
      its = [
        { id: items[k % 6].id, qty: 1 + (k % 3) },
        { id: items[(k + 3) % 6].id, qty: 1 },
      ];
    const r = await api('/public/hyd/canteen/orders', {
      method: 'POST',
      body: { device: devs[k], name: 'Student ' + k, pay_mode: 'upi', items: its },
    });
    if (!r.data?.id) {
      bad.push('order ' + r.status + ' ' + r.error?.message);
      return;
    }
    orders.push(r.data);
    if (upi) await api(`/public/hyd/canteen/orders/${r.data.id}/upi-ref`, { method: 'POST', body: { k: r.data.key, ref: String(400000000000 + k) } });
  }),
  pool([...Array(Math.round(N / 3)).keys()], 10, async k => {
    const r = await api('/canteen/pos', {
      token: k % 2 ? tok.c1 : tok.c2,
      method: 'POST',
      body: { items: [{ id: items[k % 6].id, qty: 1 }], pay_mode: k % 4 === 0 ? 'upi' : 'cash', upi_ref: k % 4 === 0 ? 'POS' + (100000 + k) : '' },
    });
    if (r.data?.id) posSales.push(r.data);
    else bad.push('pos ' + r.status + ' ' + r.error?.message);
  }),
  pool([...Array(20).keys()], 4, async () => {
    await api(`/canteen/inventory/${milk.id}/move`, { token: tok.pv, method: 'POST', body: { kind: 'in', qty: '1' } });
  }),
]);
// the rest of the waiting orders are paid, a few rejected; then everything is cooked and handed over
const left = (await db.query("SELECT id, pay_mode FROM canteen_orders WHERE status='placed'")).rows;
await pool(left, 8, async (o, i) => {
  await api(`/canteen/orders/${o.id}/${i % 10 === 0 ? 'rejected' : 'accepted'}`, {
    token: tok.c1,
    method: 'POST',
    body: i % 10 === 0 ? { reason: 'Not paid' } : { pay_mode: o.pay_mode },
  });
});
for (let i = 0; i < 240 && (await db.query("SELECT count(*)::int n FROM canteen_orders WHERE status='accepted'")).rows[0].n; i++) await sleep(250);
const backlog = async () =>
  (
    await db.query(
      "SELECT count(*)::int n FROM canteen_orders WHERE pay_status='paid' AND paid_at >= $1 AND status NOT IN ('rejected','cancelled') AND coalesce(bill_prints,0)=0",
      [since],
    )
  ).rows[0].n;
const tDrain = Date.now();
for (let i = 0; i < 240 && (await backlog()); i++) await sleep(250);
console.log(`stations cleared the print queue in ${Date.now() - tDrain} ms after the rush`);
rushOn = false;
await Promise.all(bg);
console.log(`rush: ${orders.length} online + ${posSales.length} counter orders in ${Date.now() - T0} ms`);

// 3) the checks
const ok = (name, c, d = '') => {
  if (!c) failed++;
  console.log(`${c ? '  ✓' : '  ✗'} ${name}${c ? '' : ' — ' + d}`);
};
const all = (await db.query('SELECT * FROM canteen_orders')).rows;
ok('no server errors (5xx) and no lost connections', !bad.filter(b => / 5\d\d |network/.test(b)).length, bad.slice(0, 5).join(' | '));
ok(
  'every student who verified could order',
  orders.length === devs.filter(Boolean).length,
  `${orders.length} of ${devs.filter(Boolean).length}; ${bad
    .filter(b => b.startsWith('order'))
    .slice(0, 3)
    .join(' | ')}`,
);
ok(
  'every counter sale went through',
  posSales.length === Math.round(N / 3),
  bad
    .filter(b => b.startsWith('pos'))
    .slice(0, 3)
    .join(' | '),
);
const toks = all.map(o => o.day + ':' + o.token_no);
ok(
  'tokens unique and without gaps',
  new Set(toks).size === all.length && Math.max(...all.map(o => o.token_no)) === all.length,
  `${new Set(toks).size}/${all.length}, max ${Math.max(...all.map(o => o.token_no))}`,
);
const bills = all
  .filter(o => o.bill_no != null)
  .map(o => o.bill_no)
  .sort((a, b) => a - b);
ok(
  'bill numbers unique and without gaps',
  new Set(bills).size === bills.length && bills[bills.length - 1] === bills.length,
  `${bills.length} bills, max ${bills[bills.length - 1]}`,
);
ok('every paid order has a bill number', all.filter(o => o.pay_status === 'paid' && o.bill_no == null).length === 0);
const sent = all.filter(o => o.stock_out === 1 || o.stock_out === 2).length,
  paidRecipe = all.filter(
    o => o.pay_status === 'paid' && JSON.parse(o.items).some(i => [items[0].id, items[1].id, items[3].id, items[4].id].includes(i.id)),
  ).length;
ok(
  'every paid order with a recipe took its stock exactly once',
  sent === paidRecipe &&
    !(await db.query("SELECT order_id FROM canteen_inv_moves WHERE kind='use' AND order_id IS NOT NULL GROUP BY order_id, item_id HAVING count(*) > 1")).rows
      .length,
  `${sent} vs ${paidRecipe}`,
);
for (const inv of [batter, milk]) {
  const r = (
    await db.query(
      `SELECT i.qty, coalesce(sum(CASE m.kind WHEN 'in' THEN m.qty WHEN 'return' THEN m.qty WHEN 'count' THEN m.qty ELSE -m.qty END),0) net FROM canteen_inv_items i LEFT JOIN canteen_inv_moves m ON m.item_id=i.id WHERE i.id=$1 GROUP BY i.qty`,
      [inv.id],
    )
  ).rows[0];
  ok(`${inv.name}: stock = opening + every change (no lost updates)`, Math.abs(r.qty - r.net) < 1e-6, `${r.qty} vs ${r.net}`);
}
const need = {};
for (const o of all.filter(o => o.stock_out === 1))
  for (const i of JSON.parse(o.items)) {
    const per = { [items[0].id]: ['b', 0.15], [items[1].id]: ['b', 0.1], [items[3].id]: ['m', 0.1], [items[4].id]: ['m', 0.12] }[i.id];
    if (per) need[per[0]] = (need[per[0]] || 0) + per[1] * i.qty;
  }
const bq = (await db.query('SELECT qty FROM canteen_inv_items WHERE id=$1', [batter.id])).rows[0].qty;
ok('batter used = the recipes of the orders cooked', Math.abs(1000 - bq - need.b) < 1e-6, `${1000 - bq} vs ${need.b}`);
ok(
  'no bill printed twice by the two counter stations',
  new Set(printed.bill).size === printed.bill.length,
  `${printed.bill.length} prints, ${new Set(printed.bill).size} orders`,
);
ok('no KOT printed twice', new Set(printed.kot).size === printed.kot.length);
const paidSince = all.filter(o => o.pay_status === 'paid' && o.paid_at >= since && !['rejected', 'cancelled'].includes(o.status));
ok(
  'every bill paid in the rush came out at a counter station',
  paidSince.every(o => (o.bill_prints || 0) >= 1),
  `${paidSince.filter(o => !o.bill_prints).length} not printed`,
);
ok(
  'a UPI order keeps its UTR',
  all.filter(o => o.pay_mode === 'upi' && o.channel !== 'counter' && o.pay_status === 'paid').every(o => /^\d{12}$/.test(o.upi_ref || '')),
);
ok('nothing left half-done in the kitchen', !all.some(o => o.status === 'accepted'));
lat.sort((a, b) => a - b);
console.log(
  `requests ${lat.length} · p50 ${lat[Math.floor(lat.length * 0.5)].toFixed(0)} ms · p95 ${lat[Math.floor(lat.length * 0.95)].toFixed(0)} ms · p99 ${lat[Math.floor(lat.length * 0.99)].toFixed(0)} ms · max ${lat[lat.length - 1].toFixed(0)} ms`,
);
console.log(
  '4xx by kind (two staff tapping the same order: one wins, the other is told it was just updated):',
  Object.entries(stats)
    .filter(([k]) => / 4\d\d$/.test(k))
    .map(([k, v]) => `${k}×${v}`)
    .join(', ') || 'none',
);
if (serr.trim()) console.log('server stderr:', serr.split('\n').filter(Boolean).slice(0, 6).join(' | '));
srv.kill();
await db.end();
await admin.query(`DROP DATABASE IF EXISTS ${DB}`).catch(() => {});
await admin.end();
fs.rmSync(TMP, { recursive: true, force: true });
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
