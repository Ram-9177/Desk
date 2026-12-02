// Tenants and campuses test: a tenant (organisation) with campuses, people shared across a tenant's campuses,
// departments reused between campuses, a provider's "All my campuses" Home, and the tenant / department reports.
// Starts ONE Desk on a throwaway Postgres database. Run with: npm run test:campuses   (TEST_DATABASE_URL as for npm test)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4399,
  API = `http://localhost:${PORT}/api`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'onedesk-campus-'));
const ADMIN_URL = process.env.TEST_DATABASE_URL || 'postgres://localhost/postgres',
  DB_NAME = `onedesk_campus_${process.pid}`;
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
async function api(p, { method = 'GET', body, token, tenant } = {}) {
  const r = await fetch(API + p, {
    method,
    body: body ? JSON.stringify(body) : undefined,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}), ...(tenant ? { 'x-tenant-id': tenant } : {}) },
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
      JWT_SECRET: 'campus-' + 'x'.repeat(40),
      OWNER_EMAIL: '',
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
const own = async (email, temp) => {
  await q('UPDATE users SET must_change_pw=0 WHERE email=?', email);
  return login(email, temp);
};

try {
  await start();
  await q('UPDATE users SET must_change_pw=0 WHERE email=?', SUPER.email);
  const SA = await login(SUPER.email, SUPER.password);
  check('super admin signs in', !!SA);

  sec('1. Tenants and campuses');
  const org = await ok('create tenant St Marys', '/orgs', { method: 'POST', token: SA, body: { code: 'smr', name: "St Mary's" } });
  check('tenant code upper-cased', org?.code === 'SMR');
  await fails('duplicate tenant code is 409', '/orgs', { method: 'POST', token: SA, body: { code: 'SMR', name: 'Again' } }, 409);
  const c1 = await ok('campus HYD in the tenant', '/tenants', {
    method: 'POST',
    token: SA,
    body: { code: 'HYD', name: 'Hyderabad', slug: 'hyd', org_id: org.id },
  });
  const c2 = await ok('campus CHE in the tenant', '/tenants', {
    method: 'POST',
    token: SA,
    body: { code: 'CHE', name: 'Chebrolu', slug: 'che', org_id: org.id },
  });
  const x1 = await ok('campus OTH without a tenant', '/tenants', { method: 'POST', token: SA, body: { code: 'OTH', name: 'Other Uni', slug: 'oth' } });
  check('campuses keep the tenant given', c1.org_id === org.id && c2.org_id === org.id);
  check('a campus made without a tenant gets a tenant of its own', !!x1.org_id && x1.org_id !== org.id);
  const orgs = await ok('list tenants', '/orgs', { token: SA });
  check('tenant list has both tenants with their campuses', orgs.length === 2 && orgs.find(o => o.id === org.id)?.campuses.length === 2, JSON.stringify(orgs));
  await fails(
    'unknown tenant for a campus is 400',
    '/tenants',
    { method: 'POST', token: SA, body: { code: 'BAD', name: 'B', slug: 'bad', org_id: 'nope' } },
    400,
  );
  const H = { token: SA, tenant: c1.id },
    C = { token: SA, tenant: c2.id },
    X = { token: SA, tenant: x1.id };

  sec('2. People of the tenant');
  const mk = async (t, name, email, role) => {
    const r = await ok(`add ${role} ${name}`, '/users', { ...t, method: 'POST', body: { name, email, role } });
    return { id: r?.id, temp: r?.temp_password };
  };
  const hAdmin = await mk(H, 'Hari Admin', 'hari@example.com', 'tenant_admin');
  const cAdmin = await mk(C, 'Chitra Admin', 'chitra@example.com', 'tenant_admin');
  const ravi = await mk(H, 'Ravi Provider', 'ravi@example.com', 'provider');
  const xp = await mk(X, 'Xavier Other', 'xavier@example.com', 'provider');
  const RAVI = await own('ravi@example.com', ravi.temp),
    CHI = await own('chitra@example.com', cAdmin.temp),
    HARI = await own('hari@example.com', hAdmin.temp);
  const elecH = await ok('ELEC on HYD', '/services', { ...H, method: 'POST', body: { code: 'ELEC', name: 'Electrical' } });
  await ok('Ravi on HYD ELEC', `/services/${elecH.id}/members`, { ...H, method: 'PUT', body: { user_ids: [ravi.id] } });
  const itC = await ok('IT on CHE', '/services', { ...C, method: 'POST', body: { code: 'IT', name: 'IT support' } });
  await ok('Ravi (home HYD, same tenant) on CHE IT', `/services/${itC.id}/members`, { ...C, method: 'PUT', body: { user_ids: [ravi.id] } });
  check('Ravi is on the CHE team', (await q('SELECT 1 FROM service_members WHERE user_id=? AND tenant_id=?', ravi.id, c2.id)).length === 1);
  await fails('Xavier (other tenant) cannot be put on a CHE team', `/services/${itC.id}/members`, { ...C, method: 'PUT', body: { user_ids: [xp.id] } }, 404);
  const usersC = await ok('CHE People lists the whole tenant', '/users', { token: CHI });
  const rv = usersC.find(u => u.id === ravi.id);
  check('…Ravi is there, with both campuses he works in', !!rv && rv.campuses?.includes('HYD') && rv.campuses?.includes('CHE'), JSON.stringify(rv));
  check('…Xavier (other tenant) is not', !usersC.some(u => u.id === xp.id));
  await fails(
    'CHE admin cannot deactivate Ravi (works on HYD too)',
    `/users/${ravi.id}`,
    { token: CHI, method: 'PATCH', body: { is_active: 0 } },
    403,
    'super admin',
  );
  await fails("CHE admin cannot reset Ravi's password", `/users/${ravi.id}/reset-password`, { token: CHI, method: 'POST', body: {} }, 403, 'super admin');

  sec('3. Which campus a request is for');
  const me = await ok('Ravi /me', '/me', { token: RAVI });
  check('/me: Ravi works on HYD (home, first) and CHE', me.work?.[0] === c1.id && me.work?.includes(c2.id), JSON.stringify(me.work));
  check('/me: campuses of his tenant, not the other one', me.tenants.some(t => t.id === c2.id) && !me.tenants.some(t => t.id === x1.id));
  check('/me: his tenant', me.org?.id === org.id);
  await ok('Ravi may open CHE', '/tickets', { token: RAVI, tenant: c2.id });
  await fails('Ravi may not open OTH (other tenant)', '/tickets', { token: RAVI, tenant: x1.id }, 403);
  await fails('HYD admin may not open CHE', '/tickets', { token: HARI, tenant: c2.id }, 403);
  await ok('CHE admin still opens CHE', '/tickets', { token: CHI });

  sec('4. All my campuses');
  const raise = async (slug, service_id, subject) =>
    api(`/public/${slug}/tickets`, {
      method: 'POST',
      body: {
        service_id,
        subject,
        description: 'Please fix this soon',
        name: 'Stu Dent',
        email: `stu${slug}@example.com`,
        phone: '9000012345',
        requestor_type: 'student',
        identifier: 'S1',
        department: 'Physio',
        location: 'Room 1',
      },
    });
  const tH = await raise('hyd', elecH.id, 'Fan not working in room 1'),
    tC = await raise('che', itC.id, 'Wifi down in lab 2');
  check('tickets raised on both campuses', tH.status < 400 && tC.status < 400, `${tH.status} ${tH.error?.message} / ${tC.status} ${tC.error?.message}`);
  const onlyC = await ok('CHE list', '/tickets?status=all', { token: RAVI, tenant: c2.id });
  check('…CHE alone: only the CHE ticket', onlyC.length === 1 && onlyC[0].subject.startsWith('Wifi'));
  const all = await ok('All my campuses', '/tickets?status=all&campus=all', { token: RAVI });
  check(
    '…both tickets, each with its campus',
    all.length === 2 && all.every(t => t.campus_code && t.tenant_id),
    JSON.stringify(all.map(t => [t.subject, t.campus_code])),
  );
  const cTicket = all.find(t => t.campus_code === 'CHE');
  await ok('…the CHE ticket opens on CHE', `/tickets/${cTicket.id}`, { token: RAVI, tenant: c2.id });
  const itKey = (await q('SELECT coalesce(dept_key, id) k FROM services WHERE id=?', itC.id))[0].k;
  const deps = await ok("Ravi's departments across his campuses", '/depts?campus=all', { token: RAVI });
  check(
    '…Electrical and IT support, each once',
    deps.length === 2 && deps.some(d => d.name === 'Electrical') && deps.some(d => d.key === itKey),
    JSON.stringify(deps),
  );
  const byDept = await ok('All my campuses, IT only', `/tickets?status=all&campus=all&dept=${itKey}`, { token: RAVI });
  check('…only the CHE IT ticket', byDept.length === 1 && byDept[0].campus_code === 'CHE');
  const rAll = await ok('Reports on all my campuses', '/reports?days=30&campus=all', { token: RAVI });
  check(
    '…counts add up both campuses',
    Number(rAll.counts.open) === 2 && rAll.by_service.length === 2,
    JSON.stringify([rAll.counts.open, rAll.by_service.map(x => x.name)]),
  );
  const rIt = await ok('Reports, IT only', `/reports?days=30&campus=all&dept=${itKey}`, { token: RAVI });
  check('…IT alone', Number(rIt.counts.open) === 1 && rIt.by_service.length === 1 && rIt.by_service[0].name === 'IT support', JSON.stringify(rIt.by_service));
  const rC = await ok('Reports on CHE only', '/reports?days=30', { token: RAVI, tenant: c2.id });
  check('…one campus', Number(rC.counts.open) === 1);
  check('a campus admin cannot use campus=all', (await api('/tickets?campus=all', { token: CHI })).data?.every?.(t => t.campus_code === 'CHE') ?? true);

  sec('5. Reusing departments');
  const copied = await ok('copy ELEC from HYD to CHE', '/services/copy', { ...C, method: 'POST', body: { from_tenant: c1.id, service_ids: [elecH.id] } });
  const elecC = (await q("SELECT * FROM services WHERE tenant_id=? AND code='ELEC'", c2.id))[0],
    src = (await q('SELECT * FROM services WHERE id=?', elecH.id))[0];
  check(
    '…CHE has ELEC with the same form and department key',
    !!elecC && elecC.form_schema === src.form_schema && elecC.dept_key === (src.dept_key || src.id) && copied?.length === 1,
  );
  check('…without the HYD people', (await q('SELECT 1 FROM service_members WHERE service_id=?', elecC.id)).length === 0);
  check(
    '…with its own SLA targets',
    (await q('SELECT 1 FROM sla_policies WHERE service_id=?', elecC.id)).length === (await q('SELECT 1 FROM sla_policies WHERE service_id=?', src.id)).length,
  );
  await fails(
    'copying it again is 409, nothing doubled',
    '/services/copy',
    { ...C, method: 'POST', body: { from_tenant: c1.id, service_ids: [elecH.id] } },
    409,
  );
  check('…still one ELEC on CHE', (await q("SELECT count(*)::int n FROM services WHERE tenant_id=? AND code='ELEC'", c2.id))[0].n === 1);
  await fails(
    "copying from another tenant's campus is 400",
    '/services/copy',
    { ...X, method: 'POST', body: { from_tenant: c1.id, service_ids: [elecH.id] } },
    400,
  );
  await fails(
    'a campus admin cannot copy departments',
    '/services/copy',
    { token: CHI, method: 'POST', body: { from_tenant: c1.id, service_ids: [elecH.id] } },
    403,
  );
  await ok('rename ELEC on HYD and update the linked copies', `/services/${elecH.id}`, {
    ...H,
    method: 'PATCH',
    body: { name: 'Electrical & power', sync_linked: true },
  });
  check('…the CHE copy has the new name', (await q('SELECT name FROM services WHERE id=?', elecC.id))[0].name === 'Electrical & power');
  const c3 = await ok('new campus BUD reusing HYD departments', '/tenants', {
    method: 'POST',
    token: SA,
    body: { code: 'BUD', name: 'Budampadu', slug: 'bud', org_id: org.id, copy_from: c1.id, service_ids: [elecH.id] },
  });
  check('…BUD starts with ELEC', (await q("SELECT 1 FROM services WHERE tenant_id=? AND code='ELEC'", c3.id)).length === 1);

  sec('6. Reports');
  // every ticket raised in the period is accounted for: where each one is now (none goes missing between Raised and Closed)
  const rh = await ok('HYD report, last 30 days', '/reports?days=30', H);
  const now_ = rh?.raised_now || {},
    parts = ['open', 'in_progress', 'hold', 'queued', 'closed', 'rejected'].reduce((a, k) => a + (now_[k] || 0), 0);
  check(
    '…the raised tickets split by where they are now add up to Raised',
    Number(rh?.counts?.created_period) === parts && parts >= 1,
    JSON.stringify({ raised: rh?.counts?.created_period, now_ }),
  );
  check('…same-day duplicates joined into another ticket are counted apart (not in Raised)', typeof now_.joined === 'number', JSON.stringify(now_));
  const rep = await ok('tenant report', `/group/report?org=${org.id}`, { token: SA });
  check("…only this tenant's campuses", rep.length === 3 && !rep.some(r => r.code === 'OTH'), JSON.stringify(rep.map(r => r.code)));
  const dep = await ok('by department', `/group/report/departments?org=${org.id}`, { token: SA });
  const e = dep.find(d => d.code === 'ELEC'),
    it = dep.find(d => d.code === 'IT');
  check('…ELEC adds up its campuses (HYD 1 open, CHE 0, BUD 0)', e?.open === 1 && e.campuses.length === 3, JSON.stringify(e));
  check("…IT has CHE's ticket", it?.open === 1 && it.campuses.length === 1, JSON.stringify(it));
  await fails('campus admins cannot see the tenant report', `/group/report/departments?org=${org.id}`, { token: CHI }, 403);
  // the tables match the cards: same period, same counts. HYD's row is HYD's cards; the departments add up to the campuses
  const K = ['raised', 'closed', 'open', 'in_progress', 'hold', 'queued', 'overdue'],
    card = c => ({
      raised: +c.created_period,
      closed: +c.closed_period,
      open: +c.open,
      in_progress: +c.in_progress,
      hold: +c.hold,
      queued: +c.queued,
      overdue: +c.overdue,
    }),
    pick = r => Object.fromEntries(K.map(k => [k, r?.[k]])),
    sum = rows => Object.fromEntries(K.map(k => [k, rows.reduce((a, r) => a + (r[k] || 0), 0)]));
  const rep30 = await ok('tenant report, last 30 days', `/group/report?org=${org.id}&days=30`, { token: SA });
  check(
    "…HYD's row equals HYD's report cards (Raised, Closed, Open, In progress, On hold, In queue, Overdue)",
    JSON.stringify(pick(rep30.find(r => r.code === 'HYD'))) === JSON.stringify(card(rh.counts)),
    JSON.stringify([pick(rep30.find(r => r.code === 'HYD')), card(rh.counts)]),
  );
  const dep30 = await ok('by department, last 30 days', `/group/report/departments?org=${org.id}&days=30`, { token: SA });
  check('…the departments add up to the campuses', JSON.stringify(sum(dep30)) === JSON.stringify(sum(rep30)), JSON.stringify([sum(dep30), sum(rep30)]));
  check(
    "…each department's campuses add up to it",
    dep30.every(d => JSON.stringify(sum(d.campuses)) === JSON.stringify(pick(d))),
    JSON.stringify(dep30),
  );
  const rhE = await ok('HYD report, ELEC only', `/reports?days=30&dept=${encodeURIComponent(dep30.find(d => d.code === 'ELEC').key)}`, H);
  const repE = await ok('tenant report, ELEC only', `/group/report?org=${org.id}&days=30&dept=${encodeURIComponent(dep30.find(d => d.code === 'ELEC').key)}`, {
    token: SA,
  });
  check(
    "…with a department picked, HYD's row equals HYD's cards for that department",
    JSON.stringify(pick(repE.find(r => r.code === 'HYD'))) === JSON.stringify(card(rhE.counts)),
    JSON.stringify([pick(repE.find(r => r.code === 'HYD')), card(rhE.counts)]),
  );
  const old = await ok('tenant report, a period with no tickets', `/group/report?org=${org.id}&from=2020-01-01&to=2020-01-31`, { token: SA });
  check(
    '…Raised and Closed follow the period (none in Jan 2020)',
    old.every(r => r.raised === 0 && r.closed === 0),
    JSON.stringify(old),
  );

  sec('6b. Security: a campus row sent to the browser carries no keys');
  // the leads webhook key, the Meta app secret and the print key's hash live on the campus row: no screen needs them from /me
  await q(
    `UPDATE tenants SET leads_key='lk-SECRET-0001', leads_cfg='{"app_secret":"meta-SECRET-0002","verify_token":"vt-SECRET-0004"}', canteen_print_key_hash='hash-SECRET-0003' WHERE id=?`,
    c1.id,
  );
  const leak = v => ['lk-SECRET-0001', 'meta-SECRET-0002', 'hash-SECRET-0003', 'vt-SECRET-0004'].filter(x => JSON.stringify(v).includes(x));
  for (const [who, t] of [
    ['a provider', RAVI],
    ['a campus admin', HARI],
    ['the super admin', SA],
  ]) {
    const me = await ok(`/me for ${who}`, '/me', { token: t });
    check(`…${who}'s campus rows carry no keys`, me.tenants.length >= 1 && !leak(me).length, leak(me).join(', '));
  }
  const orgsOut = await ok('the tenants list (super admin)', '/orgs', { token: SA });
  check('…carries no keys either', !leak(orgsOut).length, leak(orgsOut).join(', '));
  const patched = await api(`/tenants/${c1.id}`, { token: SA, method: 'PATCH', body: { name: 'Hyderabad' } });
  check('…nor does the answer to a campus change', patched.status === 200 && !leak(patched.data).length, `${patched.status} ${leak(patched.data).join(', ')}`);
  await q('UPDATE tenants SET leads_key=NULL, leads_cfg=NULL, canteen_print_key_hash=NULL WHERE id=?', c1.id);

  sec('7. Review fixes');
  // a mail-desk manager is manager on their home campus only (mail.user_roles has no campus)
  for (const t of [c1, c2]) await ok(`mail desk on for ${t.code}`, `/tenants/${t.id}`, { method: 'PATCH', token: SA, body: { features_on: ['mail'] } });
  await q("INSERT INTO mail.user_roles (user_id, role) VALUES (?, 'manager')", ravi.id);
  const mh = await ok('Ravi mail access on HYD (home)', '/maildesk/me', { token: RAVI }),
    mc = await ok('Ravi mail access on CHE', '/maildesk/me', { token: RAVI, tenant: c2.id });
  check('…manager on HYD, not on CHE', mh?.role === 'manager' && mc?.role !== 'manager' && mc?.role !== 'admin', JSON.stringify([mh?.role, mc?.role]));
  // a mailbox on CHE with Ravi (home HYD) as nodal officer: his mail shows on All my campuses, and opens on CHE
  const chId = 'ch-che-1',
    thId = 'th-che-1',
    T0 = new Date().toISOString();
  await q("INSERT INTO mail.channels (id, tenant_id, address, mode, created_at) VALUES (?, ?, 'reach@che.example.com', 'live', ?)", chId, c2.id, T0);
  await q("INSERT INTO mail.mailbox_officers (channel_id, user_id, role, created_at) VALUES (?, ?, 'nodal', ?)", chId, ravi.id, T0);
  await q(
    "INSERT INTO mail.threads (id, channel_id, ref, subject, requester_email, lane, status, created_at, updated_at) VALUES (?, ?, 'CHE-0001', 'Fee receipt', 'parent@example.com', 'needs_reply', 'open', ?, ?)",
    thId,
    chId,
    T0,
    T0,
  );
  check('my mail on HYD alone: none', (await ok('my-work on HYD', '/maildesk/my-work', { token: RAVI })).length === 0);
  const mwAll = await ok('my-work on all my campuses', '/maildesk/my-work?campus=all', { token: RAVI });
  check('…the CHE mail, with its campus', mwAll.length === 1 && mwAll[0].ref === 'CHE-0001' && mwAll[0].campus_code === 'CHE', JSON.stringify(mwAll));
  await ok('the CHE mail opens on CHE', '/maildesk/threads/CHE-0001', { token: RAVI, tenant: c2.id });
  await fails('…and not on HYD', '/maildesk/threads/CHE-0001', { token: RAVI }, 404);
  await fails('Xavier (other tenant) cannot open it', '/maildesk/threads/CHE-0001', { token: await own('xavier@example.com', xp.temp) }, 404);
  // an officer from another campus of the tenant, switched off, stays on the mailbox until removed (their backup covers)
  const deepa = await mk(H, 'Deepa Escalation', 'deepa@example.com', 'provider');
  await q("INSERT INTO mail.mailbox_officers (channel_id, user_id, role, created_at) VALUES (?, ?, 'escalation', ?)", chId, deepa.id, T0);
  await q('UPDATE users SET is_active=0 WHERE id=?', deepa.id);
  await ok('CHE admin saves the officers with the switched-off HYD officer still on', `/maildesk/channels/${chId}/officers`, {
    token: CHI,
    method: 'PUT',
    body: {
      officers: [
        { user_id: ravi.id, role: 'nodal' },
        { user_id: deepa.id, role: 'escalation' },
      ],
    },
  });
  // a new campus that reuses departments it may not reuse is not created at all
  await fails(
    'new campus copying from another tenant is refused',
    '/tenants',
    { method: 'POST', token: SA, body: { code: 'ZZZ', name: 'Zed', slug: 'zzz', org_id: org.id, copy_from: x1.id, service_ids: [elecH.id] } },
    400,
  );
  check('…and the campus was not made', (await q("SELECT 1 FROM tenants WHERE code='ZZZ'")).length === 0);
  // moving a campus to another tenant: refused while people of the old tenant work there
  await fails('moving CHE (Ravi of HYD works there) is refused', `/tenants/${c2.id}`, { method: 'PATCH', token: SA, body: { org_id: x1.org_id } }, 409, 'Ravi');
  check('…CHE stays in its tenant', (await q('SELECT org_id FROM tenants WHERE id=?', c2.id))[0].org_id === org.id);
  await ok('moving BUD (nobody from other campuses) is fine', `/tenants/${c3.id}`, { method: 'PATCH', token: SA, body: { org_id: x1.org_id } });
  check(
    "…its reused ELEC is no longer linked to HYD's",
    (await q("SELECT dept_key FROM services WHERE tenant_id=? AND code='ELEC'", c3.id))[0].dept_key !==
      (await q('SELECT dept_key FROM services WHERE id=?', elecH.id))[0].dept_key,
  );
  // upgrade: campuses with no tenant yet are put in one before provision/ files assign people
  await ok('empty LIB team on CHE', '/services', { ...C, method: 'POST', body: { code: 'LIB', name: 'Library' } });
  await stop();
  await q('UPDATE tenants SET org_id=NULL WHERE id IN (?, ?)', c1.id, c2.id);
  fs.mkdirSync(path.join(TMP, 'provision'), { recursive: true });
  fs.writeFileSync(
    path.join(TMP, 'provision', 'up.private.json'),
    JSON.stringify({
      campus: { code: 'CHE' },
      people: [{ name: 'Uma New', email: 'uma@example.com' }],
      assign: { LIB: { providers: ['uma@example.com', 'ravi@example.com'] } },
    }),
  );
  await start();
  const itm = await q(
    "SELECT u.email FROM service_members m JOIN users u ON u.id=m.user_id JOIN services s ON s.id=m.service_id WHERE s.tenant_id=? AND s.code='LIB'",
    c2.id,
  );
  check(
    'upgrade boot: provision assigns people on campuses that had no tenant yet',
    itm.some(r => r.email === 'uma@example.com') && itm.some(r => r.email === 'ravi@example.com'),
    JSON.stringify(itm),
  );
} catch (e) {
  failed++;
  failures.push('crashed: ' + e.stack);
  console.error(e);
} finally {
  await stop();
  await db.end();
  await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME}`).catch(() => {});
  await admin.end();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failures.length) console.log(failures.map(f => '  - ' + f).join('\n'));
  process.exit(failed ? 1 : 0);
}
