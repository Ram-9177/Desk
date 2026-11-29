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
    const t = await db.query("SELECT 1 FROM information_schema.schemata WHERE schema_name='accounts'");
    assert.equal(t.rowCount, 0, 'no accounts tables while off');
  }
  await stop();
  console.log('off: /accounts and its API are not there; the desk answers');

  // ---- on ----
  const PORT = 4399, A = `http://localhost:${PORT}`, API = A + '/api/public/voucher/x', CAPI = A + '/api/public/colleges/x';
  const logOf = await start(PORT, { ACCOUNTS_ON: '1' });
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
  assert.equal((await db.query("SELECT count(*)::int c FROM public.users WHERE email LIKE '%admin%' OR name='hyd_user'")).rows[0].c, 0);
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

  // ---- the screens in a browser ----
  let chromium = null; try { ({ chromium } = await import('playwright')); } catch { try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch {} }
  if (!chromium) console.log('browser: skipped (Playwright not installed)');
  else {
    const browser = await chromium.launch();
    try {
      const p = await browser.newPage(), errors = [];
      p.on('pageerror', e => errors.push(e.message));
      p.on('console', m => { if (m.type() === 'error' && !/cdnjs|qz|net::ERR|Failed to load resource/i.test(m.text())) errors.push(m.text()); });
      await p.goto(A + '/accounts/', { waitUntil: 'load' });
      await p.waitForFunction(() => typeof window.selVT === 'function' || typeof window.show === 'function', null, { timeout: 15000 });
      const signedIn = await p.evaluate(async pw => {
        const r = await fetch('/api/public/voucher/x', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'login', username: 'superadmin', college: 'smgg', password: pw }) });
        return r.status;
      }, password);
      assert.equal(signedIn, 200);
      await p.reload({ waitUntil: 'load' }); await p.waitForTimeout(1500);
      assert.deepEqual(errors, [], 'no script errors on the Accounts screens');
      console.log('browser: the Accounts screens load and run without script errors');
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
