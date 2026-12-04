// Canteen kitchen sections, network (IP) printers and combos. Starts ONE Desk on a throwaway Postgres database, two stand-in
// network printers (TCP servers, like a thermal printer's port 9100) and the print helper (tools/print-agent.mjs) as the
// kitchen computer would run it. Run with: npm run test:print   (TEST_DATABASE_URL as for npm test)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg from 'pg';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4401,
  APP = `http://localhost:${PORT}`,
  API = APP + '/api';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'onedesk-print-'));
const ADMIN_URL = process.env.TEST_DATABASE_URL || 'postgres://localhost/postgres',
  DB_NAME = `onedesk_print_${process.pid}`;
const DB_URL = Object.assign(new URL(ADMIN_URL), { pathname: '/' + DB_NAME }).href;
const SUPER = { email: 'super@example.com', password: 'SuperSecret123' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
let passed = 0,
  failed = 0;
const failures = [];
const sec = s => console.log(`\n== ${s}`);
function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    failures.push(`${name}${detail ? ' — ' + detail : ''}`);
    console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`);
  }
}
async function api(p, { method = 'GET', body, token, tenant, headers = {} } = {}) {
  const r = await fetch(API + p, {
    method,
    body: body ? JSON.stringify(body) : undefined,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: 'Bearer ' + token } : {}),
      ...(tenant ? { 'x-tenant-id': tenant } : {}),
      ...headers,
    },
  });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, data: j.data, error: j.error };
}
const ok = async (name, p, opts) => {
  const r = await api(p, opts);
  check(name, r.status < 400, `${r.status} ${r.error?.message || ''}`);
  return r.data;
};
const fails = async (name, p, opts, status, msg) => {
  const r = await api(p, opts);
  check(
    name,
    r.status === status && (!msg || (r.error?.message || '').toLowerCase().includes(msg.toLowerCase())),
    `got ${r.status} ${r.error?.message || JSON.stringify(r.data) || ''}`,
  );
  return r;
};
const waitFor = async (fn, ms = 8000) => {
  const t0 = Date.now();
  let v;
  while (Date.now() - t0 < ms) {
    v = await fn();
    if (v) return v;
    await sleep(150);
  }
  return fn();
};

// a stand-in network printer: keeps every print it receives (one TCP connection = one print); can be switched off
const printer = async () => {
  const p = { got: [], sock: null, port: 0 };
  p.server = net.createServer(s => {
    let b = Buffer.alloc(0);
    s.on('data', d => {
      b = Buffer.concat([b, d]);
    });
    s.on('end', () => {
      p.got.push(b);
    });
    s.on('error', () => {});
  });
  await new Promise(r => p.server.listen(0, '127.0.0.1', r));
  p.port = p.server.address().port;
  p.text = () => p.got.map(b => b.toString('latin1'));
  p.off = () => new Promise(r => p.server.close(r));
  p.on = () =>
    new Promise(r => {
      p.server.listen(p.port, '127.0.0.1', r);
    });
  return p;
};

const admin = new pg.Client({ connectionString: ADMIN_URL });
await admin.connect();
await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME}`);
await admin.query(`CREATE DATABASE ${DB_NAME}`);
const db = new pg.Pool({ connectionString: DB_URL, max: 2 });
const q = async (sql, ...a) => {
  let i = 0;
  return (
    await db.query(
      sql.replace(/\?/g, () => '$' + ++i),
      a,
    )
  ).rows;
};
const pgEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('PG')));
let server = null;
const agents = [];
const start = async () => {
  server = spawn(process.execPath, ['--no-warnings', path.join(ROOT, 'server.js')], {
    cwd: TMP,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      ...pgEnv,
      DATABASE_URL: DB_URL,
      UPLOAD_DIR: path.join(TMP, 'up'),
      PROVISION_DIR: path.join(TMP, 'provision'),
      PORT: String(PORT),
      NODE_ENV: 'production',
      JWT_SECRET: 'print-' + 'x'.repeat(40),
      OWNER_EMAIL: '',
      PRINT_RETRY_MS: '300',
      PRINT_CLAIM_MS: '1500',
      SUPER_ADMIN_EMAIL: SUPER.email,
      SUPER_ADMIN_PASSWORD: SUPER.password,
    },
  });
  let out = '';
  server.stdout.on('data', d => (out += d));
  server.stderr.on('data', d => (out += d));
  for (let i = 0; i < 80; i++) {
    await sleep(100);
    try {
      if ((await fetch(API + '/health')).ok) return;
    } catch {
      /* not up yet */
    }
  }
  throw new Error('server did not start\n' + out);
};
// the print helper, as the kitchen computer runs it
const agent = key => {
  const a = spawn(process.execPath, ['--no-warnings', path.join(ROOT, 'tools/print-agent.mjs')], {
    env: { PATH: process.env.PATH, DESK_URL: APP, PRINT_KEY: key, POLL_MS: '200', RETRY_MS: '300' },
  });
  a.out = '';
  a.stdout.on('data', d => (a.out += d));
  a.stderr.on('data', d => (a.out += d));
  agents.push(a);
  return a;
};
const stopAgents = () =>
  Promise.all(
    agents.splice(0).map(
      a =>
        new Promise(r => {
          if (a.exitCode !== null) return r();
          a.on('exit', r);
          a.kill();
        }),
    ),
  );
const stop = () =>
  new Promise(r => {
    if (!server) return r();
    const p = server;
    server = null;
    if (p.exitCode !== null || p.signalCode) return r();
    p.on('exit', () => r());
    p.kill();
  });
const login = async (email, password) => (await api('/auth/login', { method: 'POST', body: { email, password } })).data?.token;

const A = await printer(),
  B = await printer();
try {
  await start();
  await q('UPDATE users SET must_change_pw=0 WHERE email=?', SUPER.email);
  const SA = await login(SUPER.email, SUPER.password);
  check('super admin signs in', !!SA);
  const hyd = await ok('campus HYD', '/tenants', { method: 'POST', token: SA, body: { code: 'HYD', name: 'Hyderabad', slug: 'hyd' } });
  await q('UPDATE tenants SET canteen_on=1 WHERE id=?', hyd.id);
  const H = { token: SA, tenant: hyd.id };
  await ok('canteen open for the day', '/canteen/open', { ...H, method: 'POST' });
  const catTea = await ok('category Tea & snacks', '/canteen/categories', { ...H, method: 'POST', body: { name: 'Tea & snacks' } });
  const catBir = await ok('category Biryani', '/canteen/categories', { ...H, method: 'POST', body: { name: 'Biryani' } });
  const catSweet = await ok('category Sweets', '/canteen/categories', { ...H, method: 'POST', body: { name: 'Sweets' } });
  const tea = await ok('item Tea', '/canteen/items', { ...H, method: 'POST', body: { name: 'Tea', price: '15', category_id: catTea.id } });
  const bir = await ok('item Veg biryani', '/canteen/items', { ...H, method: 'POST', body: { name: 'Veg biryani', price: '90', category_id: catBir.id } });
  const jam = await ok('item Gulab jamun', '/canteen/items', { ...H, method: 'POST', body: { name: 'Gulab jamun', price: '30', category_id: catSweet.id } });

  sec('1. Sections, printers and the print key');
  const { escpos } = await import(pathToFileURL(path.join(ROOT, 'tools/print-agent.mjs')).href);
  const slip = escpos([{ t: 'KOT #001', big: true, center: true }, { t: '2 x Tea' }], '58');
  check(
    'the helper writes ESC/POS: starts with ESC @, ends with a paper cut',
    slip[0] === 0x1b && slip[1] === 0x40 && slip.includes(Buffer.from([0x1d, 0x56])) && slip.includes(Buffer.from('2 x Tea')),
  );
  check(
    '…58 mm paper keeps lines to 32 characters',
    escpos([{ t: 'x'.repeat(50) }], '58')
      .toString('latin1')
      .split('\n')
      .every(l => l.replace(/[\x00-\x1f]/g, '').length <= 32 + 4),
  );
  const sBir = await ok('section Biryani (first: the default)', '/canteen/sections', { ...H, method: 'POST', body: { name: 'Biryani', paper: '80' } });
  const sTea = await ok('section Tea with printer A', '/canteen/sections', {
    ...H,
    method: 'POST',
    body: { name: 'Tea', printer_ip: '127.0.0.1', printer_port: A.port, paper: '58' },
  });
  await fails(
    'a printer address must be an IP or a host name',
    '/canteen/sections',
    { ...H, method: 'POST', body: { name: 'Bad', printer_ip: 'http://x y', printer_port: 9100 } },
    400,
  );
  await ok('Tea & snacks → Tea section', `/canteen/categories/${catTea.id}/section`, { ...H, method: 'PUT', body: { section_id: sTea.id } });
  await ok('Biryani → Biryani section', `/canteen/categories/${catBir.id}/section`, { ...H, method: 'PUT', body: { section_id: sBir.id } });
  let pr = await ok('the Printers page', '/canteen/printers', H);
  check(
    '…the first section is the default, Sweets has no section',
    pr.sections.find(s => s.id === sBir.id)?.is_default && !pr.categories.find(c => c.id === catSweet.id).section_id,
  );
  await fails(
    'section printers cannot go on while the default section has no printer',
    '/canteen/printers',
    { ...H, method: 'PUT', body: { on: true } },
    400,
    'default',
  );
  await ok('give the Biryani section printer B', `/canteen/sections/${sBir.id}`, {
    ...H,
    method: 'PATCH',
    body: { printer_ip: '127.0.0.1', printer_port: B.port },
  });
  await ok('section printers on', '/canteen/printers', { ...H, method: 'PUT', body: { on: true } });
  const { key } = await ok('make the print key', '/canteen/printers/key', { ...H, method: 'POST' });
  check('…a long key, stored only as a hash', key?.length >= 30 && !(await q('SELECT 1 FROM tenants WHERE canteen_print_key_hash=?', key)).length);
  await fails('the helper with a wrong key gets nothing', '/canteen-print/jobs', { headers: { 'x-print-key': 'nope-' + key } }, 401);
  await fails('…nor with no key', '/canteen-print/jobs', {}, 401);
  agent(key);
  await ok('test print on the Tea section', `/canteen/sections/${sTea.id}/test`, { ...H, method: 'POST' });
  check('…printer A prints it', await waitFor(() => A.text().some(t => t.includes('Test print'))), A.text().join('|'));
  check('…printer B does not', !B.text().some(t => t.includes('Test print')));
  // the helper reports each job's result just after the printer takes it: wait for that report
  await waitFor(async () => (await api('/canteen/printers', H)).data?.sections?.find(s => s.id === sTea.id)?.last_status === 'ok');
  pr = await ok('Printers page after', '/canteen/printers', H);
  check(
    '…the helper shows online and the Tea section printed',
    pr.helper.online && pr.sections.find(s => s.id === sTea.id).last_status === 'ok',
    JSON.stringify([pr.helper, pr.sections.map(s => s.last_status)]),
  );
  const { key: key2 } = await ok('replace the key', '/canteen/printers/key', { ...H, method: 'POST' });
  await fails('…the old key stops working', '/canteen-print/jobs', { headers: { 'x-print-key': key } }, 401);
  await stopAgents();
  agent(key2);

  sec('2. A paid order prints one KOT slip per section');
  const sSweet = await ok('section Sweets without a printer', '/canteen/sections', { ...H, method: 'POST', body: { name: 'Sweets' } });
  await ok('Sweets → Sweets section', `/canteen/categories/${catSweet.id}/section`, { ...H, method: 'PUT', body: { section_id: sSweet.id } });
  const sell = (items, extra = {}) =>
    ok('counter sale', '/canteen/pos', { ...H, method: 'POST', body: { items, pay_mode: 'cash', service: 'takeaway', ...extra } });
  const nA = A.got.length,
    nB = B.got.length;
  const o1 = await sell([
    { id: tea.id, qty: 2 },
    { id: bir.id, qty: 1 },
    { id: jam.id, qty: 1 },
  ]);
  await waitFor(() => A.got.length > nA && B.got.length >= nB + 2);
  const a1 = A.text().slice(nA).join('\n'),
    b1 = B.text().slice(nB);
  check('Tea printer: only the tea', a1.includes('2 x Tea') && !/biryani|jamun/i.test(a1) && a1.includes(o1.token.replace('#', '')), a1);
  check(
    'Biryani printer: the biryani slip',
    b1.some(t => t.includes('1 x Veg biryani') && !/Tea|jamun/.test(t)),
    b1.join('|'),
  );
  check(
    '…and the Sweets slip (Sweets has no printer: it prints on the default, under its name)',
    b1.some(t => t.includes('Sweets') && t.includes('1 x Gulab jamun') && !/biryani/i.test(t)),
    b1.join('|'),
  );
  const jobs1 = await q('SELECT status FROM canteen_print_jobs WHERE order_id=?', o1.id);
  check('…three jobs, all printed', jobs1.length === 3 && jobs1.every(j => j.status === 'printed'), JSON.stringify(jobs1));
  const sq = await ok('the counter print station', '/canteen/print/queue?role=counter&since=2000-01-01T00:00:00Z', H),
    kq = await ok('the kitchen print station', '/canteen/print/queue?role=kitchen&since=2000-01-01T00:00:00Z', H);
  check(
    '…print stations get no KOT while section printers are on (the bill still prints at the counter)',
    ![...sq.jobs, ...kq.jobs].some(j => j.kind === 'kot') && sq.jobs.some(j => j.kind === 'bill'),
    JSON.stringify([...sq.jobs, ...kq.jobs].map(j => j.kind)),
  );

  // a printer that is off: retried, then failed and shown on the Kitchen screen, then reprinted
  await A.off();
  const nA2 = A.got.length;
  const o2 = await sell([{ id: tea.id, qty: 1 }]);
  const failedJob = await waitFor(async () => (await q("SELECT * FROM canteen_print_jobs WHERE order_id=? AND status='failed'", o2.id))[0], 12000);
  check(
    'a printer that is off: tried 4 times, then failed with the reason',
    failedJob?.tries === 4 && /refused|answer/i.test(failedJob.error || ''),
    JSON.stringify(failedJob),
  );
  const kit = await ok('the Kitchen screen', '/canteen/kitchen', H),
    kc = kit.kots.find(k => k.id === o2.id);
  check(
    '…shows the failed Tea slip on that KOT',
    kc?.print?.some(p => p.section === 'Tea' && p.status === 'failed'),
    JSON.stringify(kc?.print),
  );
  await A.on();
  await ok('Reprint the KOT', `/canteen/orders/${o2.id}/kot`, { ...H, method: 'POST' });
  check(
    '…printer A prints it, marked REPRINT',
    await waitFor(
      () =>
        A.got.length > nA2 &&
        A.text()
          .slice(nA2)
          .some(t => t.includes('REPRINT') && t.includes('1 x Tea')),
    ),
    A.text().slice(nA2).join('|'),
  );

  // two helpers on the same key: each slip prints once
  agent((globalThis.__key2 = key2));
  const nA3 = A.got.length;
  const o3 = await sell([{ id: tea.id, qty: 3 }]);
  await waitFor(() => A.got.length > nA3);
  await sleep(1200);
  check(
    'two helpers running: the slip prints once',
    A.text()
      .slice(nA3)
      .filter(t => t.includes('3 x Tea')).length === 1,
    A.text().slice(nA3).join('|'),
  );

  // a slip keeps the section it was made for, even if the category moves before it prints
  await stopAgents();
  const nA4 = A.got.length;
  const o4 = await sell([{ id: tea.id, qty: 4 }]);
  await ok('move Tea & snacks to the Biryani section', `/canteen/categories/${catTea.id}/section`, { ...H, method: 'PUT', body: { section_id: sBir.id } });
  agent(key2);
  check(
    '…the waiting slip still prints on the Tea printer',
    await waitFor(() =>
      A.text()
        .slice(nA4)
        .some(t => t.includes('4 x Tea')),
    ),
    A.text().slice(nA4).join('|'),
  );
  await ok('Tea & snacks back to Tea', `/canteen/categories/${catTea.id}/section`, { ...H, method: 'PUT', body: { section_id: sTea.id } });

  // section printers off: KOTs go back to the print stations, no slips are made
  await ok('section printers off', '/canteen/printers', { ...H, method: 'PUT', body: { on: false } });
  const o5 = await sell([{ id: tea.id, qty: 1 }]);
  check('…no section slips for the order', (await q('SELECT 1 FROM canteen_print_jobs WHERE order_id=?', o5.id)).length === 0);
  const sq2 = await ok('the counter print station again', '/canteen/print/queue?role=counter&since=2000-01-01T00:00:00Z', H);
  check(
    '…and the KOT is back at the print station',
    sq2.jobs.some(j => j.kind === 'kot' && j.order.id === o5.id),
    JSON.stringify(sq2.jobs.map(j => j.kind)),
  );
  await ok('section printers on again', '/canteen/printers', { ...H, method: 'PUT', body: { on: true } });
  globalThis.__ctx = { SA, H, hyd, sTea, sBir, sSweet, catTea, catBir, catSweet, tea, bir, jam, key: key2, sell, o3, o4 };

  sec('3. A UPI reference (UTR) is used once, on any campus');
  const che = await ok('campus CHE', '/tenants', { method: 'POST', token: SA, body: { code: 'CHE', name: 'Chebrolu', slug: 'che' } });
  await q('UPDATE tenants SET canteen_on=1 WHERE id=?', che.id);
  const C = { token: SA, tenant: che.id };
  await ok('CHE canteen open', '/canteen/open', { ...C, method: 'POST' });
  const cTea = await ok('CHE item Tea', '/canteen/items', { ...C, method: 'POST', body: { name: 'Tea', price: '15' } });
  await ok('a UPI sale on HYD with UTR 412345678901', '/canteen/pos', {
    ...H,
    method: 'POST',
    body: { items: [{ id: tea.id, qty: 1 }], pay_mode: 'upi', upi_ref: '412345678901', service: 'takeaway' },
  });
  await fails(
    '…the same UTR on CHE is refused',
    '/canteen/pos',
    { ...C, method: 'POST', body: { items: [{ id: cTea.id, qty: 1 }], pay_mode: 'upi', upi_ref: '412345678901', service: 'takeaway' } },
    400,
    'already',
  );
  const sc = await ok('staff check while typing (CHE)', '/canteen/utr-check?ref=412345678901', C),
    sc2 = await ok('…a new number', '/canteen/utr-check?ref=412345678902', C);
  check('…taken / free', sc?.taken === true && sc2?.taken === false, JSON.stringify([sc, sc2]));
  // a student's UPI order on CHE: the page checks the number as it is typed, and refuses it on Send
  const oid = 'stu-order-1',
    vk = 'viewkey-stu-1',
    T0 = new Date().toISOString(),
    day = T0.slice(0, 10);
  await q(
    `INSERT INTO canteen_orders (id, tenant_id, day, token_no, view_key, email, name, items, total_paise, status, created_at, pay_mode, pay_status, fulfil, channel)
    VALUES (?, ?, ?, 901, ?, 'stu@example.com', 'Stu', '[]', 1500, 'placed', ?, 'upi', 'unpaid', 'pickup', 'online')`,
    oid,
    che.id,
    day,
    vk,
    T0,
  );
  const pc = await api(`/public/che/canteen/orders/${oid}/utr-check?k=${vk}&ref=412345678901`);
  check('student check while typing: taken', pc.status === 200 && pc.data?.taken === true, JSON.stringify(pc));
  check('…a new number is free', (await api(`/public/che/canteen/orders/${oid}/utr-check?k=${vk}&ref=412345678903`)).data?.taken === false);
  check('…not without the order key', (await api(`/public/che/canteen/orders/${oid}/utr-check?k=wrong&ref=412345678901`)).status === 404);
  await fails(
    'student sends a UTR already used on HYD: refused',
    `/public/che/canteen/orders/${oid}/upi-ref`,
    { method: 'POST', body: { k: vk, ref: '412345678901' } },
    400,
    'already',
  );
  await ok('…a new UTR is taken', `/public/che/canteen/orders/${oid}/upi-ref`, { method: 'POST', body: { k: vk, ref: '412345678904' } });
  await fails(
    '…and now nobody can use that one, not even at the HYD counter',
    '/canteen/pos',
    { ...H, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }], pay_mode: 'upi', upi_ref: '412345678904', service: 'takeaway' } },
    400,
    'already',
  );
  check(
    'the database itself refuses a second order with the same UTR on any campus',
    await q(
      `INSERT INTO canteen_orders (id, tenant_id, day, token_no, view_key, email, name, items, total_paise, status, created_at, upi_ref)
    VALUES ('dup-x', ?, ?, 902, 'vk2', '', 'X', '[]', 0, 'placed', ?, '412345678904')`,
      hyd.id,
      day,
      T0,
    ).then(
      () => false,
      e => e.code === '23505',
    ),
  );

  sec('4. Combos');
  const posMenu = async () => {
    const m = await ok('the counter menu', '/canteen/pos', H);
    return [...m.categories.flatMap(c => c.items), ...m.uncategorised];
  };
  const combo = await ok('combo Tea & Biryani at ₹100', '/canteen/combos', {
    ...H,
    method: 'POST',
    body: {
      name: 'Tea & Biryani',
      price: '100',
      category_id: catBir.id,
      emoji: '🍱',
      parts: [
        { item_id: tea.id, qty: 1 },
        { item_id: bir.id, qty: 1 },
      ],
    },
  });
  let cm = (await posMenu()).find(i => i.id === combo?.id);
  check(
    '…on the menu as a combo with its parts, saving ₹5',
    cm?.is_combo && cm.parts.map(p => `${p.qty} ${p.name}`).join() === '1 Tea,1 Veg biryani' && cm.saves_paise === 500 && cm.emoji === '🍱',
    JSON.stringify(cm),
  );
  await fails('a combo needs its parts', '/canteen/combos', { ...H, method: 'POST', body: { name: 'Empty', price: '10', parts: [] } }, 400);
  await fails(
    '…a combo cannot be a part of a combo',
    '/canteen/combos',
    {
      ...H,
      method: 'POST',
      body: {
        name: 'Mega',
        price: '150',
        parts: [
          { item_id: combo.id, qty: 1 },
          { item_id: tea.id, qty: 1 },
        ],
      },
    },
    400,
  );
  await fails(
    '…nor an item of another campus',
    '/canteen/combos',
    { ...H, method: 'POST', body: { name: 'Odd', price: '20', parts: [{ item_id: cTea.id, qty: 1 }] } },
    400,
  );
  await fails('…a combo takes no deal', `/canteen/items/${combo.id}`, { ...H, method: 'PATCH', body: { deal_pct: 10, deal_kind: 'discount' } }, 400, 'combo');
  const nA5 = A.got.length,
    nB5 = B.got.length;
  const oc = await ok('the combo sold at the counter', '/canteen/pos', {
    ...H,
    method: 'POST',
    body: { items: [{ id: combo.id, qty: 2 }], pay_mode: 'cash', service: 'takeaway' },
  });
  check('…the bill has the combo at ₹100 each', oc?.total_paise === 20000 && oc.items[0].parts?.length === 2, JSON.stringify(oc?.items));
  // the combo's tickets come after any still on their way from the orders before: wait for the combo's own
  await waitFor(
    () =>
      A.text()
        .slice(nA5)
        .some(t => t.includes('(Tea & Biryani)')) && B.got.length > nB5,
  );
  check(
    "…Tea printer: the combo's tea",
    A.text()
      .slice(nA5)
      .some(t => t.includes('2 x Tea (Tea & Biryani)')),
    A.text().slice(nA5).join('|'),
  );
  check(
    "…Biryani printer: the combo's biryani",
    B.text()
      .slice(nB5)
      .some(t => t.includes('2 x Veg biryani (Tea & Biryani)')),
    B.text().slice(nB5).join('|'),
  );
  // stock: a combo takes its parts' recipes
  const milk = await ok('stock item Milk', '/canteen/inventory', { ...H, method: 'POST', body: { name: 'Milk', unit: 'litre', qty: 10 } });
  await ok('Tea takes 0.1 litre milk', `/canteen/items/${tea.id}/recipe`, { ...H, method: 'PUT', body: { lines: [{ inv_id: milk.id, qty: 0.1 }] } });
  await ok('one more combo sold', '/canteen/pos', { ...H, method: 'POST', body: { items: [{ id: combo.id, qty: 1 }], pay_mode: 'cash', service: 'takeaway' } });
  check("…its tea's milk left the store", Math.abs((await q('SELECT qty FROM canteen_inv_items WHERE id=?', milk.id))[0].qty - 9.9) < 1e-6);
  // sold out with a part
  await ok('Veg biryani sold out', `/canteen/items/${bir.id}/stock`, { ...H, method: 'POST', body: { sold_out: true } });
  check('…the combo is sold out too', (await posMenu()).find(i => i.id === combo.id)?.sold_out);
  await fails(
    '…and the counter cannot sell it',
    '/canteen/pos',
    { ...H, method: 'POST', body: { items: [{ id: combo.id, qty: 1 }], pay_mode: 'cash', service: 'takeaway' } },
    400,
    'sold out',
  );
  await ok('Veg biryani back', `/canteen/items/${bir.id}/stock`, { ...H, method: 'POST', body: { sold_out: false } });
  await ok('Tea taken off the menu', `/canteen/items/${tea.id}`, { ...H, method: 'PATCH', body: { active: false } });
  check('…a combo with a part off the menu is sold out', (await posMenu()).find(i => i.id === combo.id)?.sold_out);
  await ok('Tea back on the menu', `/canteen/items/${tea.id}`, { ...H, method: 'PATCH', body: { active: true } });
  // unavailable with a part
  await ok('Veg biryani switched to unavailable', `/canteen/items/${bir.id}`, { ...H, method: 'PATCH', body: { available: false } });
  cm = (await posMenu()).find(i => i.id === combo.id);
  check('…the combo is unavailable too (and not sold out)', cm?.available === 0 && cm.unavailable_by === 'part' && !cm.sold_out, JSON.stringify(cm));
  await fails(
    '…and the counter cannot sell it',
    '/canteen/pos',
    { ...H, method: 'POST', body: { items: [{ id: combo.id, qty: 1 }], pay_mode: 'cash', service: 'takeaway' } },
    400,
    'unavailable',
  );
  await ok('Veg biryani available again', `/canteen/items/${bir.id}`, { ...H, method: 'PATCH', body: { available: true } });
  check('…the combo with it', (await posMenu()).find(i => i.id === combo.id)?.available === 1);
  // deals
  await ok('sale on everything, 20%', '/canteen/deals/all', { ...H, method: 'POST', body: { pct: 20, minutes: 30, kind: 'eod' } });
  cm = (await posMenu()).find(i => i.id === combo.id);
  check(
    "…the combo keeps its own price, and its saving counts the parts' sale prices",
    cm.price_now === 10000 && !cm.deal && !cm.saves_paise,
    JSON.stringify(cm),
  );
  await ok('end every deal', '/canteen/deals', { ...H, method: 'DELETE' });
  await ok('change the combo: 2 teas', `/canteen/combos/${combo.id}`, {
    ...H,
    method: 'PATCH',
    body: {
      price: '110',
      parts: [
        { item_id: tea.id, qty: 2 },
        { item_id: bir.id, qty: 1 },
      ],
    },
  });
  cm = (await posMenu()).find(i => i.id === combo.id);
  check(
    '…new parts and price (saves ₹10)',
    cm.parts.find(p => p.id === tea.id)?.qty === 2 && cm.price_paise === 11000 && cm.saves_paise === 1000,
    JSON.stringify(cm),
  );

  sec('5. Photo or emoji, and who may change them');
  const mk = async (name, email) => {
    const r = await ok(`add ${name}`, '/users', { ...H, method: 'POST', body: { name, email, role: 'provider' } });
    await q('UPDATE users SET must_change_pw=0 WHERE id=?', r.id);
    return { id: r.id, tok: await login(email, r.temp_password) };
  };
  const mgr = await mk('Mona Manager', 'mona@example.com'),
    pia = await mk('Pia Photos', 'pia@example.com');
  await ok('canteen staff: Mona manages, Pia (kitchen) gets only Item photos & emoji', '/canteen/setup', {
    ...H,
    method: 'PUT',
    body: { on: true, managers: [mgr.id], kitchen: [pia.id], perms: { [pia.id]: ['kitchen', 'menu_photos'] } },
  });
  const P = { token: pia.tok, tenant: hyd.id };
  await ok('Pia picks the emoji', `/canteen/items/${tea.id}`, { ...P, method: 'PATCH', body: { emoji: '🍵' } });
  await ok('…and shows the emoji instead of the photo', `/canteen/items/${tea.id}`, { ...P, method: 'PATCH', body: { show_photo: false } });
  await fails('…but cannot change the price', `/canteen/items/${tea.id}`, { ...P, method: 'PATCH', body: { price: '1' } }, 403);
  await fails('…nor the emoji together with the price', `/canteen/items/${tea.id}`, { ...P, method: 'PATCH', body: { emoji: '☕', price: '1' } }, 403);
  const tm = (await posMenu()).find(i => i.id === tea.id);
  check('the menu carries the emoji and the choice', tm.emoji === '🍵' && tm.show_photo === 0, JSON.stringify({ e: tm.emoji, sp: tm.show_photo }));
  await ok('Mona (menu items) can set it back to the photo', `/canteen/items/${tea.id}`, {
    token: mgr.tok,
    tenant: hyd.id,
    method: 'PATCH',
    body: { show_photo: true },
  });
  check('…photo again', (await posMenu()).find(i => i.id === tea.id).show_photo === 1);
  const feats = (await ok('canteen features list', '/canteen/setup', H)).features;
  check(
    'the permission reads "Item photos & emoji"',
    feats.some(f => f[0] === 'menu_photos' && f[1] === 'Item photos & emoji'),
    JSON.stringify(feats.find(f => f[0] === 'menu_photos')),
  );

  sec('6. Review fixes');
  // the helper polls all day: a good key is never slowed down; only wrong keys are
  let last = 0;
  for (let n = 0; n < 3100; n++) last = (await api('/canteen-print/jobs', { headers: { 'x-print-key': key2 } })).status;
  check('a helper polling 3100 times in an hour is still served', last === 200, String(last));
  let bad = 0;
  for (let n = 0; n < 70; n++) bad = (await api('/canteen-print/jobs', { headers: { 'x-print-key': 'wrong-key-' + n + 'x'.repeat(20) } })).status;
  check('…but 70 wrong keys from one address are stopped', bad === 429, String(bad));
  // the default section cannot become one without a printer while section printers are on
  const sJuice = await ok('section Juice without a printer', '/canteen/sections', { ...H, method: 'POST', body: { name: 'Juice' } });
  await fails(
    '…cannot be made the default while section printers are on',
    `/canteen/sections/${sJuice.id}`,
    { ...H, method: 'PATCH', body: { is_default: true } },
    400,
    'printer',
  );
  check(
    '…and nothing changed: Biryani is still the default',
    (await q('SELECT is_default FROM canteen_sections WHERE id=?', sBir.id))[0].is_default === 1 &&
      (await q('SELECT is_default FROM canteen_sections WHERE id=?', sJuice.id))[0].is_default === 0,
  );
  // a late report does not undo a newer state
  await stopAgents();
  await sell([{ id: tea.id, qty: 5 }]);
  const got = (await api('/canteen-print/jobs', { headers: { 'x-print-key': key2 } })).data,
    j6 = got.find(j => j.title.includes('Tea'));
  await api(`/canteen-print/jobs/${j6.id}`, { method: 'POST', headers: { 'x-print-key': key2 }, body: { ok: true } });
  await api(`/canteen-print/jobs/${j6.id}`, { method: 'POST', headers: { 'x-print-key': key2 }, body: { ok: false, error: 'late' } });
  check(
    'a late "failed" report after "printed" leaves it printed',
    (await q('SELECT status FROM canteen_print_jobs WHERE id=?', j6.id))[0].status === 'printed',
  );
  for (const j of got.filter(x => x.id !== j6.id))
    await api(`/canteen-print/jobs/${j.id}`, { method: 'POST', headers: { 'x-print-key': key2 }, body: { ok: true } });
  // Reprint after a failure sends only the failed section's slip
  await A.off();
  agent(key2);
  const o7 = await sell([
    { id: tea.id, qty: 1 },
    { id: bir.id, qty: 1 },
  ]);
  await waitFor(
    async () =>
      (await q("SELECT 1 FROM canteen_print_jobs WHERE order_id=? AND status='failed'", o7.id)).length &&
      (await q("SELECT 1 FROM canteen_print_jobs WHERE order_id=? AND status='printed'", o7.id)).length,
    12000,
  );
  await A.on();
  const before7 = (await q('SELECT count(*)::int n FROM canteen_print_jobs WHERE order_id=?', o7.id))[0].n;
  await ok('Reprint', `/canteen/orders/${o7.id}/kot`, { ...H, method: 'POST' });
  const new7 = await q(
    'SELECT s.name FROM canteen_print_jobs j JOIN canteen_sections s ON s.id=j.section_id WHERE j.order_id=? ORDER BY j.created_at DESC LIMIT 5',
    o7.id,
  );
  check(
    '…only the Tea slip is sent again (the Biryani one printed)',
    (await q('SELECT count(*)::int n FROM canteen_print_jobs WHERE order_id=?', o7.id))[0].n === before7 + 1 && new7[0].name === 'Tea',
    JSON.stringify(new7),
  );
  // a UTR on an order that was never paid (rejected / cancelled) is free again; a paid one stays used even if the order is refunded
  const vk8 = 'vk-8',
    oid8 = 'stu-order-8',
    T8 = new Date().toISOString();
  await q(
    `INSERT INTO canteen_orders (id, tenant_id, day, token_no, view_key, email, name, items, total_paise, status, created_at, pay_mode, pay_status, fulfil, channel)
    VALUES (?, ?, ?, 908, ?, 's8@example.com', 'S8', '[]', 1500, 'placed', ?, 'upi', 'unpaid', 'pickup', 'online')`,
    oid8,
    che.id,
    T8.slice(0, 10),
    vk8,
    T8,
  );
  await ok('a student claims UTR 500000000001', `/public/che/canteen/orders/${oid8}/upi-ref`, { method: 'POST', body: { k: vk8, ref: '500000000001' } });
  await ok('…staff reject it (the money never came)', `/canteen/orders/${oid8}/rejected`, {
    ...C,
    method: 'POST',
    body: { reason: 'No such payment in the UPI app' },
  });
  await ok('…the real payer can use 500000000001 on another campus', '/canteen/pos', {
    ...H,
    method: 'POST',
    body: { items: [{ id: tea.id, qty: 1 }], pay_mode: 'upi', upi_ref: '500000000001', service: 'takeaway' },
  });
  const paidRej = await ok('a paid UPI sale with 500000000002', '/canteen/pos', {
    ...H,
    method: 'POST',
    body: { items: [{ id: tea.id, qty: 1 }], pay_mode: 'upi', upi_ref: '500000000002', service: 'takeaway' },
  });
  await ok('…refunded (rejected after payment)', `/canteen/orders/${paidRej.id}/rejected`, { ...H, method: 'POST', body: { reason: 'Customer left' } });
  await fails(
    '…its UTR stays used',
    '/canteen/pos',
    { ...C, method: 'POST', body: { items: [{ id: cTea.id, qty: 1 }], pay_mode: 'upi', upi_ref: '500000000002', service: 'takeaway' } },
    400,
    'already',
  );

  sec('7. Deferred fixes');
  // the menu upload cannot put a deal on a combo
  const up = await ok('upload a menu row giving the combo a 20% deal', '/canteen/menu/import', {
    ...H,
    method: 'POST',
    body: { dry_run: false, rows: [{ row: 2, category: 'Biryani', name: 'Tea & Biryani', price: '110', deal_pct: '20', deal_kind: 'discount' }] },
  });
  check(
    '…the row is refused, saying it is a combo',
    (up?.rejected || []).some(r => /combo/i.test(r.reason)),
    JSON.stringify(up?.rejected),
  );
  check('…and the combo has no deal', !(await q('SELECT deal_pct FROM canteen_items WHERE id=?', combo.id))[0].deal_pct);
  // the failed count: only slips still failed (a reprinted one that printed is not counted)
  const pf = (await ok('Printers page', '/canteen/printers', H)).sections.find(x => x.id === sTea.id);
  check('Tea section: no slip still failed (the failed ones were reprinted and printed)', pf.failed === 0, JSON.stringify({ failed: pf.failed }));
  // a switched-off default section is not used as the fallback printer
  await ok('section printers off', '/canteen/printers', { ...H, method: 'PUT', body: { on: false } });
  await ok('Biryani (the default) switched off', `/canteen/sections/${sBir.id}`, { ...H, method: 'PATCH', body: { active: false } });
  await fails('…a section without a printer has nowhere to print now', `/canteen/sections/${sJuice.id}/test`, { ...H, method: 'POST' }, 400, 'printer');
  await fails('…and section printers cannot go on', '/canteen/printers', { ...H, method: 'PUT', body: { on: true } }, 400, 'default');
  await ok('Biryani on again', `/canteen/sections/${sBir.id}`, { ...H, method: 'PATCH', body: { active: true } });
  await ok('section printers on again', '/canteen/printers', { ...H, method: 'PUT', body: { on: true } });
  // a printer is on the campus network: a public internet address is refused
  for (const ip of ['8.8.8.8', 'example.com', '203.0.113.9'])
    await fails(
      `printer address ${ip} (on the internet) is refused`,
      `/canteen/sections/${sJuice.id}`,
      { ...H, method: 'PATCH', body: { printer_ip: ip } },
      400,
      'network',
    );
  for (const ip of ['192.168.1.50', '10.0.0.7', '172.16.4.2', 'kitchen-printer', 'epson.local'])
    await ok(`printer address ${ip} is taken`, `/canteen/sections/${sJuice.id}`, { ...H, method: 'PATCH', body: { printer_ip: ip } });

  sec('8. Time menus: Morning and Night switch on and off by the clock');
  const tmc = await ok('campus TMN', '/tenants', { method: 'POST', token: SA, body: { code: 'TMN', name: 'Timed', slug: 'tmn' } });
  await q('UPDATE tenants SET canteen_on=1 WHERE id=?', tmc.id);
  const TM = { token: SA, tenant: tmc.id };
  await ok('TMN canteen open for the day', '/canteen/open', { ...TM, method: 'POST' });
  const idli = await ok('item Idli', '/canteen/items', { ...TM, method: 'POST', body: { name: 'Idli', price: '30' } });
  const dosa = await ok('item Dosa', '/canteen/items', { ...TM, method: 'POST', body: { name: 'Dosa', price: '40' } });
  const meals = await ok('item Night meals', '/canteen/items', { ...TM, method: 'POST', body: { name: 'Night meals', price: '80' } });
  const water = await ok('item Water', '/canteen/items', { ...TM, method: 'POST', body: { name: 'Water', price: '10' } });
  // the campus clock (Asia/Kolkata): "Morning" runs now, "Night" starts in two hours
  const hhmm = d => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d),
    at = mins => hhmm(new Date(Date.now() + mins * 60e3));
  await fails(
    'a time menu with no items is refused',
    '/canteen/time-menus',
    { ...TM, method: 'PUT', body: { menus: [{ name: 'Morning', from: at(-60), to: at(60), items: [] }] } },
    400,
    'Pick at least one item',
  );
  await fails(
    'two menus with one name are refused',
    '/canteen/time-menus',
    {
      ...TM,
      method: 'PUT',
      body: {
        menus: [
          { name: 'Morning', from: at(-60), to: at(60), items: [idli.id] },
          { name: 'morning', from: at(120), to: at(180), items: [meals.id] },
        ],
      },
    },
    400,
    'Two time menus',
  );
  const saved = await ok('Morning (now) and Night (later) saved', '/canteen/time-menus', {
    ...TM,
    method: 'PUT',
    body: {
      menus: [
        { name: 'Morning', from: at(-60), to: at(60), items: [idli.id, dosa.id] },
        { name: 'Night', from: at(120), to: at(180), items: [meals.id, dosa.id] },
      ],
    },
  });
  check('…Morning is running now', saved.now.length === 1 && saved.now[0].name === 'Morning', JSON.stringify(saved.now));
  const pm = (await api('/public/tmn/canteen')).data,
    names = [...pm.categories.flatMap(c => c.items), ...pm.uncategorised].map(i => i.name).sort();
  check(
    'students see Morning items and items on no time menu, not Night meals',
    JSON.stringify(names) === JSON.stringify(['Dosa', 'Idli', 'Water']),
    JSON.stringify(names),
  );
  check(
    '…and which menu is on now and which is next',
    pm.time_menus?.now?.[0]?.name === 'Morning' && pm.time_menus?.next?.name === 'Night',
    JSON.stringify(pm.time_menus),
  );
  const pos = await ok('the counter menu on TMN', '/canteen/pos', TM);
  check('the counter does not list Night meals now', ![...pos.categories.flatMap(c => c.items), ...pos.uncategorised].some(i => i.id === meals.id));
  await fails(
    'the counter cannot sell a Night item in the morning',
    '/canteen/pos',
    { ...TM, method: 'POST', body: { items: [{ id: meals.id, qty: 1 }], pay_mode: 'cash', service: 'takeaway' } },
    400,
    'Night menu',
  );
  await ok('the counter sells a Morning item and water', '/canteen/pos', {
    ...TM,
    method: 'POST',
    body: {
      items: [
        { id: idli.id, qty: 2 },
        { id: water.id, qty: 1 },
      ],
      pay_mode: 'cash',
      service: 'takeaway',
    },
  });
  const mm = await ok("the managers' menu", '/canteen/menu', TM),
    mItems = [...mm.categories.flatMap(c => c.items), ...mm.uncategorised];
  check(
    'managers see every item, with its time menus and whether it is off now',
    mItems.find(i => i.id === meals.id)?.off_now === true &&
      JSON.stringify(mItems.find(i => i.id === dosa.id)?.menus) === JSON.stringify(['Morning', 'Night']) &&
      !mItems.find(i => i.id === idli.id)?.off_now,
    JSON.stringify(mItems.map(i => [i.name, i.menus, i.off_now])),
  );
  check('…and the time menus to edit', mm.time_menus?.length === 2);
  // sold out stops it; the next run of its menu puts it back
  await ok('Idli sold out', `/canteen/items/${idli.id}`, { ...TM, method: 'PATCH', body: { sold_out: true } });
  await fails(
    'a sold-out Morning item stops at the counter',
    '/canteen/pos',
    { ...TM, method: 'POST', body: { items: [{ id: idli.id, qty: 1 }], pay_mode: 'cash', service: 'takeaway' } },
    400,
    'sold out',
  );
  await api('/public/tmn/canteen');
  check('…and stays sold out while the same Morning run goes on', (await q('SELECT sold_out FROM canteen_items WHERE id=?', idli.id))[0].sold_out === 1);
  await q("UPDATE tenants SET canteen_menu_marks='[]' WHERE id=?", tmc.id); // as if this is the next run of Morning
  await api('/public/tmn/canteen');
  check(
    'a new run of Morning puts Idli back on sale',
    (await q('SELECT sold_out FROM canteen_items WHERE id=?', idli.id))[0].sold_out === 0,
    JSON.stringify([
      await q('SELECT sold_out, sold_out_by FROM canteen_items WHERE id=?', idli.id),
      await q('SELECT canteen_menu_marks, canteen_menus FROM tenants WHERE id=?', tmc.id),
    ]),
  );
  const oldMarks = (await q('SELECT canteen_menu_marks m FROM tenants WHERE id=?', tmc.id))[0].m;
  await Promise.all([api('/public/tmn/canteen'), api('/public/tmn/canteen'), api('/canteen/pos', TM)]);
  check('…once per run, even with several screens at once', (await q('SELECT canteen_menu_marks m FROM tenants WHERE id=?', tmc.id))[0].m === oldMarks);
  // a menu running past midnight (22:00–02:00 style): Night now, across the day line
  await ok('Night moved to run now, across midnight style', '/canteen/time-menus', {
    ...TM,
    method: 'PUT',
    body: { menus: [{ id: saved.menus[1].id, name: 'Night', from: at(-30), to: at(-60), items: [meals.id] }] },
  });
  const pm2 = (await api('/public/tmn/canteen')).data;
  check(
    'a menu that wraps round the clock is on now; Idli, on no time menu any more, sells too',
    ['Night meals', 'Idli'].every(n => [...pm2.categories.flatMap(c => c.items), ...pm2.uncategorised].some(i => i.name === n)),
    JSON.stringify(pm2.time_menus),
  );
  // switches by hand: Night off stops its items now, On runs it whatever the time, Auto goes back to its times
  const nightId = saved.menus[1].id,
    sold = async () =>
      [...(await api('/public/tmn/canteen')).data.categories.flatMap(c => c.items), ...(await api('/public/tmn/canteen')).data.uncategorised].map(i => i.name);
  const off = await ok('Night switched off by hand', `/canteen/time-menus/${nightId}`, { ...TM, method: 'PATCH', body: { mode: 'off' } });
  check('…no menu is on now', off.now.length === 0, JSON.stringify(off.now));
  check('…students no longer see Night meals', !(await sold()).includes('Night meals'));
  await q("UPDATE canteen_items SET sold_out=1, sold_out_by='hand' WHERE id=?", meals.id);
  const on = await ok('Night switched on by hand', `/canteen/time-menus/${nightId}`, { ...TM, method: 'PATCH', body: { mode: 'on' } });
  check('…it is on now, marked as on by hand', on.now.length === 1 && on.now[0].mode === 'on', JSON.stringify(on.now));
  check('…and switching it on puts Night meals back in stock', (await q('SELECT sold_out FROM canteen_items WHERE id=?', meals.id))[0].sold_out === 0);
  check('…students see Night meals', (await sold()).includes('Night meals'));
  check('the mode is kept with the menu', (await ok("the managers' menu", '/canteen/menu', TM)).time_menus[0].mode === 'on');
  await fails('a made-up mode is refused', `/canteen/time-menus/${nightId}`, { ...TM, method: 'PATCH', body: { mode: 'later' } }, 400, 'auto, on or off');
  await fails('an unknown menu is refused', '/canteen/time-menus/nope', { ...TM, method: 'PATCH', body: { mode: 'on' } }, 404);
  await ok('Night back to auto', `/canteen/time-menus/${nightId}`, { ...TM, method: 'PATCH', body: { mode: 'auto' } });
  check('…and the mode is gone from the saved menu', !(await ok("the managers' menu", '/canteen/menu', TM)).time_menus[0].mode);
  const kept = await ok('a full save keeps a mode sent with the menu', '/canteen/time-menus', {
    ...TM,
    method: 'PUT',
    body: { menus: [{ id: nightId, name: 'Night', from: at(120), to: at(180), items: [meals.id], mode: 'on' }] },
  });
  check('…Night is on though its time is later', kept.now.length === 1 && kept.menus[0].mode === 'on', JSON.stringify(kept));
  await ok('no time menus: back to the whole menu', '/canteen/time-menus', { ...TM, method: 'PUT', body: { menus: [] } });
  const pm3 = (await api('/public/tmn/canteen')).data;
  check('…every item shows again', [...pm3.categories.flatMap(c => c.items), ...pm3.uncategorised].length === 4);
  const cook = await ok('a cook on TMN (no canteen jobs)', '/users', {
    ...TM,
    method: 'POST',
    body: { name: 'Cook', email: 'cook-tmn@example.com', role: 'provider' },
  });
  await q('UPDATE users SET must_change_pw=0 WHERE id=?', cook.id);
  const ct = await login('cook-tmn@example.com', cook.temp_password);
  await fails(
    'someone without the menu or timings job cannot set time menus',
    '/canteen/time-menus',
    { token: ct, tenant: tmc.id, method: 'PUT', body: { menus: [] } },
    403,
    'canteen job',
  );

  sec('9. Security: one-time codes, oversized requests, photo size');
  {
    // a one-time code allows 5 wrong tries, however fast they come (30 at once used to all be checked before the count moved)
    await ok('a student asks for a code', '/public/tmn/canteen/otp', { method: 'POST', body: { email: 'race@example.com' } });
    const tries = await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        api('/public/tmn/canteen/verify', { method: 'POST', body: { email: 'race@example.com', code: String(100000 + i) } }),
      ),
    );
    const checked = tries.filter(r => /not right/.test(r.error?.message || '')).length,
      refused = tries.filter(r => /Too many wrong tries/.test(r.error?.message || '')).length;
    check(
      '30 wrong codes at once: at most 5 are checked, the rest are refused',
      checked <= 5 && checked + refused === 30,
      `checked ${checked}, refused ${refused}`,
    );
    check('…the count on the code never passes 5', (await q("SELECT max(attempts) m FROM canteen_otps WHERE email='race@example.com'"))[0].m <= 5);
  }
  {
    // a large body is for signed-in people and the public photo forms: a made-up "Bearer" does not buy 40 MB
    const big = JSON.stringify({ email: 'a@b.co', password: 'x', pad: 'p'.repeat(2 * 1024 * 1024) }),
      post = (p, auth, body = big) =>
        fetch(`http://127.0.0.1:${PORT}/api${p}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) },
          body,
        }).then(r => r.status);
    check('2 MB to the sign-in address with a made-up Bearer is refused as too large', (await post('/auth/login', 'Bearer made.up.token')) === 413);
    check('…and without any Bearer, as before', (await post('/auth/login', '')) === 413);
    check('…a signed-in person may still send a large body', (await post('/canteen/open', 'Bearer ' + SA)) !== 413);
  }
  {
    const { heicToJpeg } = await import(pathToFileURL(path.join(ROOT, 'src', 'lib', 'images.js')).href),
      heic = fs.readFileSync(path.join(ROOT, 'test/fixtures/photo.heic'));
    check('a phone HEIC photo still converts', (await heicToJpeg(heic)).length > 1000);
    const tooBig = await heicToJpeg(heic, 1920, 1000).then(
      () => null,
      e => e.message,
    );
    check('a HEIC that declares more pixels than allowed is refused before it is decoded', /too large/i.test(tooBig || ''), String(tooBig));
  }
} catch (e) {
  failed++;
  failures.push('crashed: ' + e.stack);
  console.error(e);
} finally {
  await stopAgents();
  await stop();
  await A.off().catch(() => {});
  await B.off().catch(() => {});
  await db.end();
  await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME}`).catch(() => {});
  await admin.end();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failures.length) console.log(failures.map(f => '  - ' + f).join('\n'));
  process.exit(failed ? 1 : 0);
}
