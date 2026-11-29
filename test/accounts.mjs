// Accounts (the voucher system at /accounts/) on ONE Desk. Starts the server on a throwaway Postgres database (set
// TEST_DATABASE_URL to a server you can CREATE DATABASE on, default postgres://localhost/postgres) and runs the voucher
// system's own API checks (stmarys-accounts tests/api-smoke.cjs) over HTTP, then opens the screens in headless Chrome when
// Playwright is installed. Also checks that with ACCOUNTS_ON unset nothing of it is there and the desk answers as before.
// Run with: npm run test:accounts
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import pg from 'pg';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ADMIN_URL = process.env.TEST_DATABASE_URL || 'postgres://localhost/postgres', DB_NAME = `onedesk_accounts_${process.pid}`;
const DB_URL = Object.assign(new URL(ADMIN_URL), { pathname: '/' + DB_NAME }).href;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'onedesk-accounts-'));
const admin = new pg.Client({ connectionString: ADMIN_URL }); await admin.connect();
await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME}`); await admin.query(`CREATE DATABASE ${DB_NAME}`);
const db = new pg.Pool({ connectionString: DB_URL, max: 2 });

let server = null;
async function start(port, extra) {
  server = spawn(process.execPath, ['--no-warnings', 'server.js'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, DATABASE_URL: DB_URL, PORT: String(port), NODE_ENV: 'production', JWT_SECRET: 'acc-' + 'x'.repeat(40), OWNER_EMAIL: '',
      UPLOAD_DIR: path.join(TMP, 'uploads'), ACCOUNTS_ON: '', ACCOUNTS_ADMIN1_PASSWORD: '', ...extra } });
  let log = ''; server.stdout.on('data', d => log += d); server.stderr.on('data', d => log += d);
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`http://localhost:${port}/api/health`)).ok) return () => log; } catch {}
    if (server.exitCode != null) break;
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('server did not start:\n' + log);
}
const stop = async () => { if (!server) return; server.kill(); await new Promise(r => server.once('exit', r)); server = null; };

try {
  // ---- off (the default): not mounted, the desk as before ----
  await start(4398, {});
  {
    const A = 'http://localhost:4398';
    assert.doesNotMatch(await (await fetch(A + '/accounts/')).text(), /live-adapter|Voucher System/i, '/accounts/ must not be served while off');
    const r = await fetch(A + '/api/public/voucher/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"action":"health"}' });
    assert.notEqual(r.status, 200, 'the voucher API must not answer while off');
    assert.equal((await fetch(A + '/api/health')).status, 200);
    assert.equal((await fetch(A + '/api/accounts/on')).ok, false, 'the desk shows no Accounts link while off');
    const t = await db.query("SELECT 1 FROM information_schema.schemata WHERE schema_name='accounts'");
    assert.equal(t.rowCount, 0, 'no accounts tables while off');
  }
  await stop();
  console.log('off: /accounts and its API are not there; the desk answers');

  // ---- on ----
  const PORT = 4399, A = `http://localhost:${PORT}`, API = A + '/api/public/voucher/x', CAPI = A + '/api/public/colleges/x';
  const DESK = { email: 'desk-admin@example.com', password: 'Desk-Admin-Pw-123' }; // a desk super admin, to see the Accounts link
  const logOf = await start(PORT, { ACCOUNTS_ON: '1', SUPER_ADMIN_EMAIL: DESK.email, SUPER_ADMIN_PASSWORD: DESK.password });
  let token = '';
  const call = async (url, action, payload = {}, expected = 200, headers = {}) => {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ action, token, ...payload }) });
    const data = await r.json();
    assert.equal(r.status, expected, `${action}: ${data.error || 'unexpected status'}`);
    return data;
  };
  const V = (a, p, s, h) => call(API, a, p, s, h), C = (a, p, s) => call(CAPI, a, p, s);

  const health = await V('health'); assert.equal(health.ok, true); assert.equal(health.db, true);
  await C('health');

  const password = crypto.randomBytes(24).toString('base64url');
  assert.equal((await V('bootstrapAdmin', { username: 'admin1', college: 'smgg', password })).ok, true);
  await V('bootstrapAdmin', { username: 'admin1', college: 'smgg', password }, 403); // only the first time

  // the session cookie is set as on Cloudflare
  const lr = await fetch(API, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'login', username: 'superadmin', college: 'smgg', password }) });
  assert.equal(lr.status, 200); assert.match(lr.headers.get('set-cookie') || '', /^SMV_SESSION=[0-9a-f]{64}; Path=\/; Max-Age=\d+; HttpOnly; Secure; SameSite=Lax/);
  const login = await lr.json(); token = login.token;
  assert.equal((await V('validateSession')).user.username, 'admin1');
  // …and works as a cookie, without the token in the body
  token = '';
  const byCookie = await fetch(API, { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'SMV_SESSION=' + login.token }, body: '{"action":"validateSession"}' });
  assert.equal(byCookie.status, 200);
  token = login.token;

  await V('createUser', { username: 'hyd_user', password: 'Hyd-user-123', role: 'user', college: 'smhyd', college_access: 'smhyd' });
  await db.query("UPDATE accounts.users SET must_change_password=0 WHERE username='hyd_user'");
  token = '';
  const hyd = await V('login', { username: 'hyd_user', password: 'Hyd-user-123' }); token = hyd.token;
  assert.equal(hyd.user.collegeAccess, 'smhyd');
  await V('syncData', { college: 'smhyd' }); await V('syncData', { college: 'smgg' }, 403);
  token = login.token;

  const saved = await V('saveVoucher', { voucher: { college: 'smgg', type: 'debit', dateISO: '2026-10-29', head: 'Office supplies', paidTo: 'Test payee', towards: 'API smoke check', block: 'Test block', amount: 1250, mode: 'Cash' } });
  assert.ok(saved.id > 0); assert.equal(typeof saved.id, 'number'); assert.match(saved.voucher_no, /^SMGG-DV-\d{4}-00001$/);
  const oa = await V('saveVoucher', { voucher: { college: 'smgg', type: 'onaccount', dateISO: '2026-10-30', head: 'On Account', paidTo: 'Ravi', recipientPhone: '9876543210', towards: 'Petty cash', amount: 500 } });
  assert.match(oa.voucher_no, /^SMGG-OA-/);
  await V('saveVoucher', { voucher: { college: 'smgg', type: 'onaccount', dateISO: '2026-10-30', head: 'On Account', towards: 'x', amount: 5 } }, 400); // phone required
  await V('saveVoucher', { voucher: { id: oa.id, college: 'smgg', type: 'onaccount', dateISO: '2026-10-30', reversalDateISO: '2026-11-02', head: 'On Account', paidTo: 'Ravi', recipientPhone: '9876543210', towards: 'Petty cash', amount: 450 } });
  const listed = await V('listVouchers', { college: 'smgg' });
  assert.equal(listed.vouchers.length, 2);
  const d = listed.vouchers.find(v => v.id === saved.id), o = listed.vouchers.find(v => v.id === oa.id);
  assert.equal(d.block, 'Test block'); assert.equal(d.amount, 1250); assert.equal(d.date, '29/10/2026');
  assert.equal(o.amount, 450); assert.equal(o.reversalDate, '02/11/2026');

  const sync1 = await V('syncData', { college: 'smgg' }); assert.equal(sync1.vouchers.length, 2); assert.ok(sync1.newVouchersHash);
  const sync2 = await V('syncData', { college: 'smgg', vouchersHash: sync1.newVouchersHash });
  assert.equal(sync2.vouchersNotModified, true); assert.equal(sync2.vouchers, null);

  // heads and blocks: adding the same one twice keeps one
  await V('addHead', { name: 'Office supplies', type: 'debit', college: 'smgg' });
  const heads = await V('addHead', { name: 'office  supplies', type: 'debit', college: 'smgg' });
  assert.equal(heads.heads.filter(h => h.name_norm === 'office supplies').length, 1);
  await V('addBlock', { name: 'Block A', college: 'smgg' }); assert.equal((await V('addBlock', { name: 'Block A', college: 'smgg' })).blocks.length, 1);

  await V('deleteVoucher', { id: saved.id });
  assert.equal((await V('listVouchers', { college: 'smgg' })).vouchers.length, 1);

  const colleges = await C('listColleges');
  assert.deepEqual(colleges.colleges.map(c => c.code).sort(), ['smgg', 'smhyd', 'smwec']);
  await C('createCollege', { name: 'Test College', code: 'tst', location: 'X' });
  await C('createCollege', { name: 'Test College', code: 'tst' }, 409);
  assert.equal((await C('setCollegeStatus', { code: 'tst', status: 'inactive' })).colleges.find(c => c.code === 'tst').status, 'inactive');

  const audit = await V('listAudit');
  assert.ok(audit.logs.some(l => l.action === 'create_voucher'));
  assert.ok(audit.logs.every((l, i, rows) => i === 0 || rows[i - 1].created_at >= l.created_at));

  // security checks from the voucher system's own tests
  assert.match((await V('createUser', { username: 'baji', password: 'Reserved-check-123', role: 'user' }, 400)).error, /reserved/i);
  await V('createUser', { username: 'nopass', role: 'user' }, 400);
  const strong = crypto.randomBytes(12).toString('base64url');
  await V('createUser', { username: 'clerk_admin', password: strong, role: 'admin', college: 'smgg', permissions: 'view_dashboard,reset_passwords,create_users' });
  await V('createUser', { username: 'boss_admin', password: strong, role: 'admin', college: 'smgg', permissions: 'view_dashboard,manage_colleges,create_admin,reset_passwords' });
  await db.query("UPDATE accounts.users SET must_change_password=0 WHERE username IN ('clerk_admin','boss_admin')");
  token = '';
  token = (await V('login', { username: 'clerk_admin', college: 'smgg', password: strong })).token;
  await V('resetPassword', { username: 'boss_admin', password: 'Takeover-attempt-1' }, 403);
  token = '';
  await V('listAdmins', {}, 403, { origin: 'https://evil.example' });
  const unknown = await V('login', { username: 'ghost', password: 'whatever-123' }, 401);
  const wrong = await V('login', { username: 'clerk_admin', password: 'wrong-password' }, 401);
  assert.equal(unknown.error, wrong.error);
  for (let i = 1; i < 10; i++) await V('login', { username: 'clerk_admin', password: 'wrong-password' }, 401);
  await V('login', { username: 'clerk_admin', password: strong }, 429);
  token = login.token;

  // vendors: only allowed file types; a ~1.1 MB vendor goes through (the desk's own 1 MB limit does not apply here)
  await V('saveVendor', { college: 'smgg', vendor: { vendorId: 'V-1', companyName: 'Acme', agreement: { files: [{ name: 'x.html', type: 'text/html', dataUrl: 'data:text/html;base64,PHNjcmlwdD4=' }] } } }, 400);
  await V('saveVendor', { college: 'smgg', vendor: { vendorId: 'V-1', companyName: 'Acme', agreement: { files: [{ name: 'deal.pdf', size: 3, type: 'application/pdf', dataUrl: 'data:application/pdf;base64,JVBE' }] } } });
  const big = 'data:application/pdf;base64,' + Buffer.alloc(600_000, 1).toString('base64');
  await V('saveVendor', { college: 'smgg', vendor: { vendorId: 'V-2', companyName: 'Big Docs', agreement: { files: [{ name: 'big.pdf', size: 600_000, type: 'application/pdf', dataUrl: big }] } } });
  const vendors = await V('listVendors', { college: 'smgg' });
  assert.equal(vendors.vendors.find(v => v.vendorId === 'V-1').files[0].type, 'application/pdf');
  assert.ok(vendors.vendors.some(v => v.vendorId === 'V-2'));

  token = '';
  await V('listVouchers', { college: 'smgg' }, 401);
  const logout = await fetch(API, { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'SMV_SESSION=' + login.token }, body: '{"action":"logout"}' });
  assert.match(logout.headers.get('set-cookie') || '', /Max-Age=0/);

  // nothing of it in the desk's own tables
  assert.equal((await db.query("SELECT count(*)::int c FROM public.users WHERE (email LIKE '%admin%' AND lower(email)<>lower($1)) OR name='hyd_user'", [DESK.email])).rows[0].c, 0);
  assert.equal((await db.query("SELECT count(*)::int c FROM public.audit_logs WHERE action IN ('create_voucher','login','bootstrap_admin','create_user')")).rows[0].c, 0);

  // the pages: served with their own (looser) page rules, the desk's are left as they were
  const page = await fetch(A + '/accounts/');
  assert.equal(page.status, 200); assert.match(await page.text(), /St\. Mary/);
  assert.equal(page.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.doesNotMatch(page.headers.get('content-security-policy'), /script-src/);
  assert.equal((await fetch(A + '/accounts', { redirect: 'manual' })).status, 301);
  for (const f of ['app.js', 'app.old.js', 'live-adapter.js', 'live-save-override.js', 'admin1-users.js', 'vendor.js', 'style.css', 'assets/logo_smgg.png'])
    assert.equal((await fetch(A + '/accounts/' + f)).status, 200, f);
  const desk = await fetch(A + '/');
  assert.equal(desk.headers.get('x-frame-options'), 'DENY'); assert.match(desk.headers.get('content-security-policy'), /script-src 'self';/);
  console.log('on: the voucher system\'s API checks pass over HTTP on PostgreSQL; pages served; the desk\'s headers unchanged');

  // ---- Settings → Accounts access: RBAC (roles, permissions) and ABAC (who may give what, where) ----
  const dapi = async (path, { method = 'GET', body, tok, tenant } = {}) => {
    if (!tenant && tok && tok === dapi.saTok) tenant = dapi.campus; // the desk app always sends the super admin's chosen campus
    const r = await fetch(A + '/api' + path, { method, headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}), ...(tenant ? { 'x-tenant-id': tenant } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({})); return { status: r.status, data: j.data, error: j.error?.message };
  };
  const deskLogin = async (email, pw) => (await dapi('/auth/login', { method: 'POST', body: { email, password: pw } })).data?.token;
  await db.query('UPDATE public.users SET must_change_pw=0 WHERE lower(email)=lower($1)', [DESK.email]);
  const saTok = await deskLogin(DESK.email, DESK.password); assert.ok(saTok, 'desk super admin signs in');
  const tenants = (await dapi('/me', { tok: saTok })).data.tenants, cheb = tenants.find(t => /chebrolu/i.test(t.name + t.code)), bud = tenants.find(t => /budampadu/i.test(t.name + t.code));
  const mkUser = async (tenant, name, email, role) => { const r = await dapi('/users', { method: 'POST', tok: saTok, tenant: tenant.id, body: { name, email, role } }); assert.equal(r.status, 200, r.error);
    await db.query('UPDATE public.users SET must_change_pw=0 WHERE id=$1', [r.data.id]); return { id: r.data.id, tok: await deskLogin(email, r.data.temp_password) }; };
  dapi.saTok = saTok; dapi.campus = cheb.id;
  const ca = await mkUser(cheb, 'Campus Admin', 'ca@example.com', 'tenant_admin'), p1 = await mkUser(cheb, 'Priya Clerk', 'priya@example.com', 'provider'), p2 = await mkUser(bud, 'Other Campus', 'other@example.com', 'provider');
  const put = (who, id, body) => dapi('/accounts/access/' + id, { method: 'PUT', tok: who, body });

  const saView = (await dapi('/accounts/access', { tok: saTok, tenant: cheb.id })).data;
  assert.deepEqual(saView.roles.map(r => r.key), ['user', 'admin', 'head']); assert.equal(saView.permissions.length, 23);
  assert.equal(saView.campuses.find(c => c.id === cheb.id).college, 'smgg', 'Chebrolu is matched to SMGG'); assert.equal(saView.campuses.find(c => c.id === bud.id).college, 'smwec');
  const caView = (await dapi('/accounts/access', { tok: ca.tok })).data;
  assert.deepEqual(caView.limits.colleges, ['smgg'], 'a campus admin gives their own college only');
  assert.ok(!caView.limits.roles.includes('head') && !caView.limits.permissions.includes('manage_colleges'));
  assert.ok(caView.people.every(p => p.tenant_id === cheb.id), 'a campus admin sees their own campus only');
  assert.equal(caView.people.find(p => p.id === ca.id).canEdit, false, 'not their own access');

  assert.equal((await put(ca.tok, p1.id, { on: true, role: 'user', permissions: ['create_voucher', 'print_voucher', 'cash_book'], colleges: ['smgg'] })).status, 200);
  assert.equal((await put(ca.tok, p1.id, { on: true, role: 'head', colleges: ['smgg'] })).status, 403, 'Head: super admin only');
  assert.equal((await put(ca.tok, p1.id, { on: true, role: 'admin', permissions: ['manage_colleges'], colleges: ['smgg'] })).status, 403, 'Administration permissions: super admin only');
  assert.equal((await put(ca.tok, p1.id, { on: true, role: 'user', permissions: [], colleges: ['smwec'] })).status, 403, 'another college');
  assert.equal((await put(ca.tok, p2.id, { on: true, role: 'user', permissions: [], colleges: ['smgg'] })).status, 403, 'another campus');
  assert.equal((await put(ca.tok, ca.id, { on: true, role: 'admin', permissions: [], colleges: ['smgg'] })).status, 403, 'themselves');
  assert.equal((await put(p1.tok, p1.id, { on: true, role: 'admin', permissions: [], colleges: ['smgg'] })).status, 403, 'a provider gives nothing');
  // turned off for this campus admin (People → Features): no access screen at all
  await db.query(`UPDATE public.users SET perm_off='["accounts"]' WHERE id=$1`, [ca.id]);
  assert.equal((await dapi('/accounts/access', { tok: ca.tok })).status, 403);
  await db.query('UPDATE public.users SET perm_off=NULL WHERE id=$1', [ca.id]);

  // the person opens Accounts from the desk: signed in with exactly that role, those permissions and that college
  const me = (await dapi('/accounts/me', { tok: p1.tok })).data.access;
  assert.equal(me.role, 'user'); assert.deepEqual(me.colleges, ['smgg']); assert.deepEqual(me.permissions, ['create_voucher', 'view_own_vouchers', 'print_voucher', 'cash_book']);
  const sso = (await dapi('/accounts/sso', { method: 'POST', tok: p1.tok })).data;
  assert.equal(sso.user.username, 'priya@example.com'); assert.equal(sso.user.collegeAccess, 'smgg'); assert.equal(sso.user.fullName, 'Priya Clerk');
  token = sso.token;
  await V('syncData', { college: 'smgg' }); await V('syncData', { college: 'smwec' }, 403); // Accounts itself keeps them to their college
  const pv = await V('saveVoucher', { voucher: { college: 'smgg', type: 'debit', dateISO: '2026-11-03', head: 'Stationery', paidTo: 'Shop', towards: 'Pens', amount: 90 } });
  await V('deleteVoucher', { id: pv.id }, 403); // no delete_voucher
  await V('listUsers', {}, 403);
  token = '';
  assert.equal((await V('login', { username: 'priya@example.com', password: 'anything-at-all' }, 401)).error, 'Invalid username or password'); // no password of its own
  assert.equal((await dapi('/accounts/sso', { method: 'POST', tok: p2.tok })).status, 403, 'no access, no Accounts');

  // a campus admin cannot change someone who holds more than they can give
  { const r = await put(saTok, p1.id, { on: true, role: 'admin', permissions: ['view_audit', 'create_voucher'], colleges: ['smgg', 'smwec'] }); assert.equal(r.status, 200, r.error); }
  assert.equal((await put(ca.tok, p1.id, { on: false })).status, 403);
  assert.equal((await put(saTok, p1.id, { on: true, role: 'user', permissions: ['create_voucher'], colleges: ['smgg'] })).status, 200);
  token = sso.token; await V('validateSession', {}, 401); token = ''; // access changed: open it again
  // switched off: blocked in Accounts and signed out
  const sso2 = (await dapi('/accounts/sso', { method: 'POST', tok: p1.tok })).data;
  assert.equal((await put(ca.tok, p1.id, { on: false })).status, 200);
  token = sso2.token; await V('validateSession', {}, 401); token = '';
  assert.equal((await dapi('/accounts/sso', { method: 'POST', tok: p1.tok })).status, 403);
  // deactivated on the desk: their open Accounts session ends at once
  assert.equal((await put(ca.tok, p1.id, { on: true, role: 'user', permissions: ['create_voucher'], colleges: ['smgg'] })).status, 200);
  const sso3 = (await dapi('/accounts/sso', { method: 'POST', tok: p1.tok })).data;
  token = sso3.token; await V('validateSession');
  assert.equal((await dapi('/users/' + p1.id, { method: 'PATCH', tok: ca.tok, body: { is_active: 0 } })).status, 200);
  await V('validateSession', {}, 401); token = '';
  // the super admin maps a campus to a college; a campus admin cannot
  assert.equal((await dapi('/accounts/campus-college', { method: 'PUT', tok: ca.tok, body: { tenant_id: cheb.id, college: 'smwec' } })).status, 403);
  assert.equal((await dapi('/accounts/campus-college', { method: 'PUT', tok: saTok, body: { tenant_id: cheb.id, college: 'smhyd' } })).status, 200);
  assert.deepEqual((await dapi('/accounts/access', { tok: ca.tok })).data.limits.colleges, ['smhyd']);
  await dapi('/accounts/campus-college', { method: 'PUT', tok: saTok, body: { tenant_id: cheb.id, college: 'smgg' } });
  // both logs
  assert.ok((await db.query("SELECT 1 FROM public.audit_logs WHERE action='accounts_access'")).rowCount >= 3);
  assert.ok((await db.query("SELECT 1 FROM accounts.audit_logs WHERE action IN ('desk_access_given','desk_access_off')")).rowCount >= 2);
  console.log('access: RBAC roles and permissions, ABAC campus/college limits, Open Accounts, switch off and deactivation work');

  // ---- Settings → Roles & access: every app's access in one place, read from the rules each app enforces ----
  {
    const cook = await mkUser(cheb, 'Suresh Cook', 'suresh@example.com', 'provider'), caller = await mkUser(cheb, 'Divya Caller', 'divya@example.com', 'provider');
    await db.query("INSERT INTO public.canteen_managers (tenant_id, user_id, kind, created_at) VALUES ($1,$2,'kitchen',now()::text)", [cheb.id, cook.id]);
    await db.query('UPDATE public.tenants SET leads_on=1 WHERE id=$1', [cheb.id]);
    await db.query('INSERT INTO public.lead_callers (tenant_id, user_id, created_at) VALUES ($1,$2,now()::text)', [cheb.id, caller.id]);
    await db.query(`UPDATE public.users SET perm_off='["audit"]' WHERE id=$1`, [ca.id]);
    await put(saTok, p2.id, { on: true, role: 'user', permissions: ['create_voucher'], colleges: ['smwec'] }); // another campus: not on Chebrolu's list
    await dapi('/users/' + p1.id, { method: 'PATCH', tok: saTok, body: { is_active: 1 } });
    await put(saTok, p1.id, { on: true, role: 'admin', permissions: ['create_voucher', 'cash_book'], colleges: ['smgg'] });
    const ov = (await dapi('/access/overview', { tok: saTok })).data, who = n => ov.people.find(p => p.name === n).cells;
    assert.deepEqual(ov.columns.map(c => c.key), ['desk', 'canteen', 'food', 'leads', 'mail', 'accounts']);
    assert.equal(who('Campus Admin').desk.label, 'Admin · 10 of 11'); assert.match(who('Campus Admin').desk.detail, /Audit log/);
    assert.equal(who('Suresh Cook').canteen.label, 'Kitchen'); assert.equal(who('Suresh Cook').leads, null);
    assert.equal(who('Divya Caller').leads.label, 'Tele-caller'); assert.equal(who('Divya Caller').canteen, null);
    assert.equal(who('Priya Clerk').accounts.label, 'Admin'); assert.match(who('Priya Clerk').accounts.detail, /SMGG/);
    assert.ok(!ov.people.some(p => p.name === 'Other Campus'), 'another campus\'s people are not listed');
    assert.equal(ov.apps.find(a => a.key === 'accounts').why, 'Voucher system · this campus is SMGG');
    assert.equal(ov.apps.find(a => a.key === 'leads').on, true); assert.equal(ov.apps.find(a => a.key === 'mail').on, false);
    // the role matrix is the apps' own rules (the canteen's jobs, Accounts' roles)
    const cm = ov.roles.find(r => r.app === 'canteen'), row = l => cm.rows.find(r => r[0].startsWith(l))[1];
    assert.deepEqual(cm.cols, ['Manager', 'Counter', 'Kitchen', 'Owner', 'Store']); assert.deepEqual(row('Kitchen KOT screen'), [1, 0, 1, 0, 0]); assert.deepEqual(row('Counter POS'), [1, 1, 0, 0, 0]);
    assert.equal(ov.roles.find(r => r.app === 'accounts').rows.length, 23);
    // who may see it: admins with People; not a provider, not a campus admin with People turned off
    assert.equal((await dapi('/access/overview', { tok: ca.tok })).status, 200);
    assert.equal((await dapi('/access/overview', { tok: cook.tok })).status, 403);
    await db.query(`UPDATE public.users SET perm_off='["people"]' WHERE id=$1`, [ca.id]);
    assert.equal((await dapi('/access/overview', { tok: ca.tok })).status, 403);
    await db.query('UPDATE public.users SET perm_off=NULL WHERE id=$1', [ca.id]);
    // a campus admin's view is their own campus, whatever campus they ask for
    assert.ok((await dapi('/access/overview', { tok: ca.tok, tenant: bud.id })).status === 403);
    console.log('roles & access: people × apps, role matrices and campus apps match what each app enforces');
  }

  // ---- end to end in a browser: the desk's Accounts link, then every main Accounts screen as a person uses it ----
  assert.equal((await fetch(A + '/api/accounts/on')).status, 200);
  let chromium = null; try { ({ chromium } = await import('playwright')); } catch { try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch {} }
  if (!chromium) console.log('browser: skipped (Playwright not installed)');
  else {
    const browser = await chromium.launch();
    try {
      const ctx = await browser.newContext({ viewport: { width: 1300, height: 850 } }), p = await ctx.newPage(), errors = [], dialogs = [];
      p.on('pageerror', e => errors.push(e.message));
      // SheetJS (cdnjs) and QZ Tray load from outside: a test machine without internet only loses Excel export and the thermal printer
      p.on('console', m => { if (m.type() === 'error' && !/cdnjs|qz|net::ERR|Failed to load resource/i.test(m.text())) errors.push(m.text()); });
      p.on('dialog', d => { dialogs.push(d.message()); d.type() === 'prompt' ? d.accept('Lab Equipment') : d.accept(); });
      const step = (name, ok, extra = '') => { assert.ok(ok, name + (extra ? ': ' + extra : '')); console.log('  ✓ ' + name); };
      const toast = async () => (await p.$$eval('#toast, .toast', els => els.map(e => e.textContent.trim()).filter(Boolean))).join(' | ');
      const vapi = (action, b = {}) => p.evaluate(([a, bd]) => fetch('/api/public/voucher/x', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: a, ...bd }) }).then(r => r.json()), [action, b]);

      // the desk: a super admin finds Accounts in the side rail; it opens a page with the way in
      await db.query('UPDATE public.users SET must_change_pw=0 WHERE lower(email)=lower($1)', [DESK.email]);
      await p.goto(A + '/#/login'); await p.fill('input[name=email]', DESK.email); await p.fill('input[name=password]', DESK.password); await p.keyboard.press('Enter');
      await p.waitForSelector('.snrail a[href="#/c/accounts"]', { timeout: 15000 });
      await p.selectOption('#tsw', { label: cheb.code }); await p.waitForTimeout(500); // the campus the checks below look at
      step('desk: sign in → Accounts in the side rail', true);
      // Settings → Accounts access: the role matrix, the campuses, the people; the super admin gives themselves Head
      await p.goto(A + '/#/c/acc-access'); await p.waitForSelector('table.accmx', { timeout: 15000 });
      step('Settings → Accounts access shows the role matrix (23 permissions × User / Admin / Head)', (await p.$$('table.accmx tr:not(.grp)')).length === 24);
      const saId = (await db.query('SELECT id FROM public.users WHERE lower(email)=lower($1)', [DESK.email])).rows[0].id;
      await p.click(`[data-acc="${saId}"]`);
      await p.check('dialog input[name=role][value=head]');
      step('Head ticks every permission and college', await p.$$eval('dialog [name=perm], dialog [name=col]', b => b.every(x => x.checked && x.disabled)));
      await p.click('dialog button[value=ok]'); await p.waitForSelector('dialog', { state: 'detached' });
      await p.waitForTimeout(800);
      step('saved: the people list shows Head', /Head/.test(await p.textContent('#main')));
      // Open Accounts: a new tab, already signed in (no college picker, no password)
      await p.goto(A + '/#/c/accounts'); await p.reload(); await p.waitForSelector('#accOpen', { timeout: 15000 });
      const [tab] = await Promise.all([ctx.waitForEvent('page'), p.click('#accOpen')]);
      await tab.waitForSelector('#APP', { state: 'visible', timeout: 15000 });
      step('Open Accounts opens the voucher system already signed in', !(await tab.isVisible('#CP')) && !(await tab.isVisible('#LS')));
      // Settings → Roles & access: the three tabs, every app's matrix, and a campus switch both ways
      await p.goto(A + '/#/c/access'); await p.waitForSelector('.axgrid', { timeout: 15000 });
      step('Roles & access: People × apps lists each person\'s role in every app', /Tele-caller/.test(await p.textContent('.axgrid')) && /Kitchen/.test(await p.textContent('.axgrid')));
      await p.click('[data-tab=roles]');
      for (const app of ['desk', 'canteen', 'leads', 'food', 'mail', 'accounts']) { await p.click(`[data-app=${app}]`); await p.waitForSelector('table.accmx'); }
      step('Roles & access: a role matrix for each app', true);
      await p.click('[data-tab=apps]'); await p.click('[data-sw=notices] + span'); await p.waitForTimeout(1200);
      const offNow = (await db.query('SELECT features_off FROM public.tenants WHERE id=$1', [cheb.id])).rows[0].features_off;
      await p.waitForSelector('[data-sw=notices]', { state: 'attached' }); await p.click('[data-sw=notices] + span'); await p.waitForTimeout(1200);
      step('Roles & access: a campus app switched off and on again', /notices/.test(offNow || '') && !/notices/.test((await db.query('SELECT features_off FROM public.tenants WHERE id=$1', [cheb.id])).rows[0].features_off || ''));
      await tab.close();
      await p.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('smv_')) localStorage.removeItem(k); }); // the rest signs in with an Accounts login, as before

      // Accounts: college → sign in
      await p.goto(A + '/accounts/'); await p.click('.cpc >> nth=0');
      await p.fill('#LU', 'SuperAdmin'); await p.fill('#LP', password); await p.click('#PANEL_LOGIN .lbtn');
      await p.waitForSelector('#APP', { state: 'visible', timeout: 15000 });
      const before = (await vapi('listVouchers', { college: 'smgg' })).vouchers.length;
      step('accounts: college picker → SuperAdmin signs in → dashboard', true);

      // an On-Account voucher through the form
      await p.evaluate(() => { show('create'); selVT('onaccount'); });
      await p.fill('#fo_paidto', 'Ravi Kumar'); await p.fill('#fo_amt', '2500'); await p.fill('#fo_towards', 'Petty cash for lab'); await p.fill('#fo_phone', '9876543210'); await p.fill('#f_prep', 'Clerk');
      step('the amount in words fills itself', /two thousand five hundred/i.test(await p.inputValue('#fo_words')));
      await p.evaluate(() => saveV()); await p.waitForTimeout(1500);
      step('an On-Account voucher is saved from the form', /saved/i.test(await toast()), await toast());

      // a Debit voucher through the form
      await p.evaluate(() => { show('create'); selVT('debit'); });
      if (await p.$eval('#fd_head', e => e.tagName) === 'SELECT') { await p.evaluate(() => addNewHead('debit')); await p.waitForTimeout(1200); await p.selectOption('#fd_head', { label: 'Lab Equipment' }).catch(() => {}); }
      else await p.fill('#fd_head', 'Lab Equipment');
      await p.fill('#fd_paidto', 'Acme Scientific'); await p.fill('#fd_amt', '12000'); await p.fill('#fd_towards', 'Microscopes');
      await p.evaluate(() => saveV()); await p.waitForTimeout(1500);
      step('a Debit voucher is saved from the form', /saved/i.test(await toast()), await toast());

      const all1 = (await vapi('listVouchers', { college: 'smgg' })).vouchers;
      const oa = all1.find(v => v.paidTo === 'Ravi Kumar'), dv = all1.find(v => v.paidTo === 'Acme Scientific');
      step('both reach PostgreSQL, numbered', all1.length === before + 2 && /^SMGG-OA-/.test(oa?.voucherNo) && /^SMGG-DV-/.test(dv?.voucherNo), `${oa?.voucherNo}, ${dv?.voucherNo}`);
      step('the On-Account voucher keeps the receiver\'s phone and amount', oa.recipientPhone === '9876543210' && oa.amount === 2500);

      await p.evaluate(() => show('vouchers')); await p.waitForTimeout(800);
      const rows = await p.$$eval('#VTB tr', t => t.map(r => r.textContent));
      step('All Vouchers lists them', rows.some(r => /Ravi Kumar/.test(r)) && rows.some(r => /Acme Scientific/.test(r)));

      await p.evaluate(id => editV(id), oa.id); await p.fill('#fo_amt', '2400'); await p.evaluate(() => saveV()); await p.waitForTimeout(1500);
      const all2 = (await vapi('listVouchers', { college: 'smgg' })).vouchers;
      step('editing a voucher changes it (no new voucher)', all2.length === all1.length && all2.find(v => v.id === oa.id).amount === 2400);

      await p.evaluate(() => openCashBookModal('all')); await p.waitForTimeout(1000);
      step('the Cash Book opens with them', /2,?400/.test(await p.textContent('#CB_M_PAYMENTS')) || /2,?400/.test(await p.evaluate(() => document.body.innerText)));
      await p.evaluate(() => document.querySelectorAll('.mo.open, .modal.open, .mo.show').forEach(m => m.classList.remove('open', 'show')));

      await p.evaluate(() => show('vendor')); await p.waitForTimeout(600);
      for (const [id, v] of [['f_v_company', 'Acme Scientific Pvt Ltd'], ['f_v_name', 'Suresh'], ['f_v_phone', '9000000001'], ['f_v_pan', 'ABCDE1234F'], ['f_v_work_desc', 'Lab equipment supply'], ['f_v_amount', '50000']]) await p.fill('#' + id, v);
      await p.evaluate(() => { for (const [id, v] of [['f_v_period_start', '2026-11-01'], ['f_v_period_end', '2027-10-31']]) { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })); } });
      await p.evaluate(() => saveVendor()); await p.waitForTimeout(2000);
      const vendors = (await vapi('listVendors', { college: 'smgg' })).vendors || [];
      step('a vendor is saved from the Vendor Form', vendors.some(v => /Acme Scientific Pvt/.test(v.companyName || v.company_name || '')), dialogs.slice(-1)[0] || '');

      await p.evaluate(() => show('users')); await p.waitForTimeout(1200);
      await p.fill('#LIVE_NEW_FULLNAME', 'Lakshmi'); await p.fill('#LIVE_NEW_USER', 'lakshmi'); await p.fill('#LIVE_NEW_PASS', 'Lakshmi-Pw-2026');
      await p.evaluate(() => createUserLive()); await p.waitForTimeout(1500);
      step('User Management creates a user', ((await vapi('listUsers')).users || []).some(u => u.username === 'lakshmi'));

      await p.evaluate(() => show('vouchers')); await p.evaluate(id => delV(id), dv.id); await p.waitForTimeout(1500);
      step('deleting a voucher asks first, then removes it', dialogs.some(d => /Delete this voucher/.test(d)) && (await vapi('listVouchers', { college: 'smgg' })).vouchers.length === all1.length - 1);

      await p.evaluate(() => logout()); await p.waitForTimeout(1500);
      step('Sign Out ends the session on the server', !!(await vapi('validateSession')).error);

      await p.goto(A + '/accounts/'); await p.click('.cpc >> nth=0');
      await p.fill('#LU', 'lakshmi'); await p.fill('#LP', 'Lakshmi-Pw-2026'); await p.click('#PANEL_LOGIN .lbtn'); await p.waitForTimeout(2500);
      step('the new user signs in (and is asked to choose a password, as on Cloudflare)', (await vapi('validateSession')).user?.mustChangePassword === true);

      assert.deepEqual(errors, [], 'no script errors on the Accounts screens');
      console.log('browser: end to end, desk link → Accounts → vouchers, cash book, vendor, users, sign out: no script errors');
    } finally { await browser.close(); }
  }
  void logOf;
  console.log('Accounts tests passed');
} catch (e) { console.error(e); process.exitCode = 1; }
finally {
  await stop(); await db.end();
  await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME}`).catch(() => {}); await admin.end();
  fs.rmSync(TMP, { recursive: true, force: true });
}
