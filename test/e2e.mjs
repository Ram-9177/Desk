// End-to-end test. Starts ONE Desk on a throwaway Postgres database (created and dropped here; set TEST_DATABASE_URL
// to a server you can CREATE DATABASE on, default postgres://localhost/postgres) and a temp uploads folder (no email flow connected, so
// nothing is sent), runs every role's flow through the API, then loads each screen in headless Chrome
// when one is installed. Run with: npm test
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import pg from 'pg';
import jpeg from 'jpeg-js';
import { polish, SHORT } from '../src/lib/polish.js';
import { jpegClean } from '../src/lib/images.js';
import { zipSync, strToU8, Zip, ZipDeflate } from 'fflate'; // builds .xlsx files for the menu upload limits

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4397,
  APP = `http://localhost:${PORT}`,
  API = APP + '/api';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'onedesk-e2e-'));
const UPLOADS = path.join(TMP, 'uploads');
const ADMIN_URL = process.env.TEST_DATABASE_URL || 'postgres://localhost/postgres',
  DB_NAME = `onedesk_e2e_${process.pid}`;
const DB_URL = Object.assign(new URL(ADMIN_URL), { pathname: '/' + DB_NAME }).href;
const admin = new pg.Client({ connectionString: ADMIN_URL });
await admin.connect();
await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME}`);
await admin.query(`CREATE DATABASE ${DB_NAME}`);
pg.types.setTypeParser(20, Number);
const testDb = new pg.Pool({ connectionString: DB_URL, max: 2 });
const ENV = { NODE_ENV: 'production', JWT_SECRET: 'e2e-' + 'x'.repeat(40), OWNER_EMAIL: '' }; // the built-in owner is tested on its own below
const SUPER = { email: 'super@example.com', password: 'SuperSecret123' };
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const sleep = ms => new Promise(r => setTimeout(r, ms));
// A real zip (stored, not compressed), as Word and Excel files are inside: [[name, text], …]
const zipOf = files => {
  const parts = [],
    dir = [];
  let at = 0;
  for (const [name, text] of files) {
    const n = Buffer.from(name),
      d = Buffer.from(text),
      crc = zlib.crc32(d),
      h = Buffer.alloc(30),
      c = Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(d.length, 18);
    h.writeUInt32LE(d.length, 22);
    h.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(d.length, 20);
    c.writeUInt32LE(d.length, 24);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(at, 42);
    parts.push(h, n, d);
    dir.push(c, n);
    at += 30 + n.length + d.length;
  }
  const cd = Buffer.concat(dir),
    e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0);
  e.writeUInt16LE(files.length, 8);
  e.writeUInt16LE(files.length, 10);
  e.writeUInt32LE(cd.length, 12);
  e.writeUInt32LE(at, 16);
  return 'data:application/octet-stream;base64,' + Buffer.concat([...parts, cd, e]).toString('base64');
};
const officeTypes = main =>
  `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/main" ContentType="${main}"/></Types>`;
const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
  XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml';
const docxOf = (extra = [], type = DOCX_TYPE) =>
  zipOf([['[Content_Types].xml', officeTypes(type)], ['_rels/.rels', '<Relationships/>'], ['word/document.xml', '<w:document/>'], ...extra]);
const xlsxOf = (extra = []) => zipOf([['[Content_Types].xml', officeTypes(XLSX_TYPE)], ['xl/workbook.xml', '<workbook/>'], ...extra]);
// A phone camera's JPEG: the picture, and what the phone hides in it: Exif with the orientation (turned), the phone's make
// and a GPS position, a Photoshop/IPTC block, a comment, and a video clip stuck on after the end (a "motion photo")
const cameraJpeg = (turn = 6) => {
  const pic = Buffer.from(jpeg.encode({ data: Buffer.alloc(16 * 8 * 4, 180), width: 16, height: 8 }, 90).data);
  const tiff = Buffer.alloc(80);
  tiff.write('MM', 0, 'latin1');
  tiff.writeUInt16BE(42, 2);
  tiff.writeUInt32BE(8, 4);
  tiff.writeUInt16BE(3, 8);
  const ent = (at, tag, type, count, val) => {
    tiff.writeUInt16BE(tag, at);
    tiff.writeUInt16BE(type, at + 2);
    tiff.writeUInt32BE(count, at + 4);
    tiff.writeUInt32BE(val, at + 8);
  };
  ent(10, 0x010f, 2, 12, 50);
  ent(22, 0x0112, 3, 1, turn << 16);
  ent(34, 0x8825, 4, 1, 62);
  tiff.writeUInt32BE(0, 46);
  tiff.write('SECRETPHONE\0', 50, 'latin1');
  tiff.writeUInt16BE(1, 62);
  ent(64, 0x0002, 2, 4, 0x31375300);
  tiff.writeUInt32BE(0, 76); // GPSLatitude "17S"
  const seg = (m, body) => {
    const h = Buffer.from([0xff, m, 0, 0]);
    h.writeUInt16BE(body.length + 2, 2);
    return Buffer.concat([h, body]);
  };
  return Buffer.concat([
    pic.subarray(0, 2),
    seg(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff])),
    seg(0xed, Buffer.from('Photoshop 3.0\x008BIM GPS-PLACE', 'latin1')),
    seg(0xfe, Buffer.from('taken-at-home', 'latin1')),
    pic.subarray(2),
    Buffer.from('ftypmp42MOTIONCLIP', 'latin1'),
  ]);
};
const HIDDEN = ['SECRETPHONE', 'Photoshop', 'GPS-PLACE', 'taken-at-home', 'MOTIONCLIP'],
  hides = b => HIDDEN.some(x => b.includes(Buffer.from(x, 'latin1')));
const jpgData = b => 'data:image/jpeg;base64,' + b.toString('base64');
const HEIC_FILE = path.join(ROOT, 'test/fixtures/photo.heic'); // a real HEIC photo, as phone cameras save them

// ---------- tiny harness ----------
let passed = 0,
  failed = 0,
  section = '';
const failures = [];
const sec = s => {
  section = s;
  console.log(`\n== ${s}`);
};
function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    failures.push(`${section}: ${name}${detail ? ' — ' + detail : ''}`);
    console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`);
  }
}
// A ticket's public page opens with its key (the link in the emails carries it), or its number plus the email or phone it was
// raised with. These tests act as the person holding the link: the key is added for them, unless a call says bare (or gives its own proof).
const PUB_TICKET = /^\/public\/([^/]+)\/tickets\/([^/?]+)(\/(?:notes|reopen))?(\?.*)?$/;
const keyOf = async (slug, no) => {
  const n = /^\d+$/.test(no) ? no.padStart(4, '0') : no.toUpperCase(),
    r = await q(
      `SELECT coalesce((SELECT t.tracking_token FROM tickets t JOIN tenants n ON n.id=t.tenant_id WHERE n.slug=? AND t.ticket_no=?),
        (SELECT r.tracking_token FROM ticket_requestors r JOIN tenants n ON n.id=r.tenant_id WHERE n.slug=? AND r.ticket_no=? AND r.detached_at IS NULL LIMIT 1)) k`,
      slug,
      n,
      slug,
      n,
    );
  return r[0]?.k || null;
};
async function api(p, { method = 'GET', body, token, tenant, raw, bare, ip } = {}) {
  const pt = !bare && PUB_TICKET.exec(p);
  if (pt && !/[?&][kc]=/.test(p) && !(body && (body.k || body.c))) {
    const k = await keyOf(pt[1], decodeURIComponent(pt[2]));
    if (k) p += (p.includes('?') ? '&' : '?') + 'k=' + k;
  }
  const r = await fetch(API + p, {
    method,
    body: body ? JSON.stringify(body) : undefined,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: 'Bearer ' + token } : {}),
      ...(tenant ? { 'x-tenant-id': tenant } : {}),
      ...(ip ? { 'x-forwarded-for': ip } : {}), // the server trusts this from the same machine (as from nginx): a test can be another visitor
    },
  });
  if (raw) return r;
  const j = await r.json().catch(() => ({}));
  return { status: r.status, data: j.data, error: j.error };
}
// expect success; returns data
const ok = async (name, p, opts) => {
  const r = await api(p, opts);
  check(name, r.status < 400, `${r.status} ${r.error?.message || ''}`);
  return r.data;
};
// expect a specific failure
const fails = async (name, p, opts, status, msg) => {
  const r = await api(p, opts);
  const good = r.status === status && (!msg || (r.error?.message || '').toLowerCase().includes(msg.toLowerCase()));
  check(name, good, `got ${r.status} ${r.error?.message || JSON.stringify(r.data) || ''}`);
  return r;
};
const login = async (email, password) => (await api('/auth/login', { method: 'POST', body: { email, password } })).data?.token;
const toPg = sql => {
  let i = 0;
  return sql.replace(/\?/g, () => '$' + ++i);
};
const q = async (sql, ...a) => (await testDb.query(toPg(sql), a)).rows;
const run = (sql, ...a) => testDb.query(toPg(sql), a);
const mailsFor = no =>
  q(`SELECT template_key k, recipient, status, subject, last_error FROM notifications WHERE subject LIKE ? ORDER BY created_at`, `%[${no}]%`);
const waitFor = async (fn, ms = 4000) => {
  const t0 = Date.now();
  let v;
  while (Date.now() - t0 < ms) {
    v = await fn();
    if (v) return v;
    await sleep(250);
  }
  return fn();
};

// ---------- server control ----------
const pgEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('PG'))); // libpq-style settings (PGUSER, PGPASSWORD …)
let server = null;
async function start(extra = {}, { expectExit } = {}) {
  const proc = spawn(process.execPath, ['--no-warnings', path.join(ROOT, 'server.js')], {
    cwd: TMP,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      USER: process.env.USER,
      ...pgEnv,
      DATABASE_URL: DB_URL,
      ALLOW_PRIVATE_URLS: '1', // the flow and app stubs run on this machine
      UPLOAD_DIR: UPLOADS,
      PROVISION_DIR: path.join(TMP, 'provision'),
      PORT: String(PORT),
      ...ENV,
      ...extra,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  proc.stdout.on('data', d => (out += d));
  proc.stderr.on('data', d => (out += d));
  if (expectExit) return { code: await new Promise(r => proc.on('exit', r)), out };
  for (let i = 0; i < 60; i++) {
    await sleep(100);
    try {
      if ((await fetch(API + '/health')).ok) break;
    } catch {
      /* not up yet */
    }
  }
  server = proc;
  return { out: () => out };
}
const stop = () =>
  new Promise(r => {
    if (!server) return r();
    const p = server;
    server = null;
    if (p.exitCode !== null || p.signalCode) return r();
    p.on('exit', () => r());
    p.kill();
  });

// ---------- a stand-in for the Power Automate flow ----------
const flow = { key: 'test-secret-key-0123456789abcdef', received: [] };
const flowServer = http.createServer((req, res) => {
  let b = '';
  req.on('data', c => (b += c));
  req.on('end', () => {
    if (req.method === 'GET' && req.url.startsWith('/url?')) {
      // like Gmail's google.com/url?q=… : the link travels encoded, then a redirect opens it
      res.writeHead(302, { location: new URL(req.url, 'http://x').searchParams.get('q') });
      return res.end();
    }
    if (req.headers['x-desk-key'] !== flow.key) {
      res.writeHead(401, { 'content-type': 'application/json' });
      return res.end('{"error":"bad key"}');
    }
    flow.received.push(JSON.parse(b));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
});
await new Promise(r => flowServer.listen(0, '127.0.0.1', r));
const FLOW_URL = `http://localhost:${flowServer.address().port}/flow`;
const GMAIL = href => `http://localhost:${flowServer.address().port}/url?q=${encodeURIComponent(href)}&source=gmail`;
// A stand-in device voice for the guide: each sentence takes 40 ms, and it refuses ('not-allowed') like a browser that wants
// a tap first. ?tts=ok stands for arriving from the app with a tap (Chrome counts that); a real tap on the page counts too.
const FAKE_TTS = `(() => {
  const allowed = () => /[?&]tts=ok/.test(location.search) || navigator.userActivation?.hasBeenActive;
  let cur = null, timer = 0; const queue = []; window.__said = [];
  const say = () => { cur = queue.shift(); if (!cur) { synth.speaking = false; return; } synth.speaking = true; const u = cur;
    timer = setTimeout(() => { u.onstart?.({}); window.__said.push({ t: u.text, at: location.hash, sub: document.querySelector('.card:not([hidden]) .subtitle .t')?.textContent || '' });
      timer = setTimeout(() => { cur = null; u.onend?.({}); if (!cur) say(); }, 30); }, 10); }; // onend may already have started the next one
  const synth = { speaking: false, pending: false, paused: false, getVoices: () => [{ name: 'Stand-in Natural English', lang: 'en-IN', localService: false }, ...(/[?&]te=none/.test(location.search) ? [] : [{ name: 'Stand-in Telugu', lang: 'te-IN', localService: false }])],
    speak(u) { if (!u.text) return; if (!allowed()) { setTimeout(() => u.onerror?.({ error: 'not-allowed' }), 5); return; } queue.push(u); if (!cur) say(); },
    cancel() { queue.length = 0; clearTimeout(timer); const u = cur; cur = null; synth.speaking = false; if (u) setTimeout(() => u.onerror?.({ error: 'interrupted' }), 0); },
    pause() {}, resume() {}, addEventListener() {}, removeEventListener() {} };
  Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
  window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } }; })();`;

const T = {},
  ids = {}; // tokens and ids shared across sections
try {
  // ======================= A. start-up =======================
  sec('Start-up and first run');
  const guard = await start({ JWT_SECRET: '' }, { expectExit: true });
  check('production refuses to start without JWT_SECRET', guard.code === 1 && /JWT_SECRET/.test(guard.out), `exit ${guard.code}`);
  let s = await start();
  check('empty database: no users, server explains what to set', /No users yet/.test(s.out()) && !(await login(SUPER.email, SUPER.password)));
  check('public campus list is empty', (await api('/public')).data?.length === 0);
  await stop();
  s = await start({ SUPER_ADMIN_EMAIL: SUPER.email, SUPER_ADMIN_PASSWORD: SUPER.password });
  check('super admin created from SUPER_ADMIN_* on first start', /created/.test(s.out()));
  const saRow = (await q('SELECT must_change_pw m FROM users WHERE email=?', SUPER.email))[0],
    saMail = await q("SELECT 1 FROM notifications WHERE template_key='invite' AND recipient=?", SUPER.email);
  check('…as a temporary password: sign-in details emailed, new password asked at first sign-in', saRow?.m === 1 && saMail.length === 1);
  await q('UPDATE users SET must_change_pw=0 WHERE email=?', SUPER.email); // (the rest of the run uses this password as the own one)
  {
    // a development start needs no JWT_SECRET, but its key must not be one anyone can read in the source
    await stop();
    s = await start({ NODE_ENV: '', JWT_SECRET: '' });
    const u = (await q('SELECT id, token_v FROM users WHERE email=?', SUPER.email))[0],
      b64u = o => Buffer.from(JSON.stringify(o)).toString('base64url'),
      forged = secret => {
        const h = b64u({ alg: 'HS256', typ: 'JWT' }),
          b = b64u({ sub: u.id, role: 'super_admin', tid: null, v: u.token_v || 0, exp: Date.now() / 1000 + 3600 });
        return `${h}.${b}.${crypto.createHmac('sha256', secret).update(`${h}.${b}`).digest('base64url')}`;
      };
    check(
      'with no JWT_SECRET, a session signed with the old built-in key is refused',
      (await api('/me', { token: forged('dev-secret-change-me') })).status === 401,
    );
    check('…the server says it made a key for this run', /JWT_SECRET/.test(s.out()), s.out().slice(0, 300));
    check('…and a real sign-in still works', (await api('/me', { token: await login(SUPER.email, SUPER.password) })).status === 200);
    await stop();
    s = await start();
  }
  T.sa = await login(SUPER.email, SUPER.password);
  check('super admin can sign in', !!T.sa);
  const ver = await (await fetch(API + '/version')).json(),
    head = execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  check(
    '/api/version: running commit = checked-out commit, no restart needed',
    ver.commit === head && ver.on_disk === head && ver.restart_needed === false && !!ver.started_at,
    JSON.stringify(ver),
  );
  check('root serves the app', /<title>ONE Desk/.test(await (await fetch(APP + '/')).text()));
  check('/desk/ also serves the app', (await fetch(APP + '/desk/')).status === 200);
  check('API without a sign-in is refused', (await api('/nope')).status === 401);

  // ======================= B. super admin: campuses, people, services, rules =======================
  sec('Super admin sets up campuses');
  const me = await ok('GET /me', '/me', { token: T.sa });
  check('super admin has no campus yet', me.user.role === 'super_admin' && me.tenants.length === 0);
  await fails('tenant-scoped call without a campus is refused', '/tickets', { token: T.sa }, 400, 'Pick a campus');
  const alpha = await ok('create campus ALPHA', '/tenants', { method: 'POST', token: T.sa, body: { code: 'alpha', name: 'Alpha Campus', slug: 'Alpha' } });
  check('code upper-cased and slug lower-cased', alpha.code === 'ALPHA' && alpha.slug === 'alpha');
  await fails('duplicate campus code is 409', '/tenants', { method: 'POST', token: T.sa, body: { code: 'ALPHA', name: 'Again', slug: 'again' } }, 409);
  await fails('bad slug is 400', '/tenants', { method: 'POST', token: T.sa, body: { code: 'GAMMA', name: 'G', slug: 'has space' } }, 400);
  const beta = await ok('create campus BETA', '/tenants', { method: 'POST', token: T.sa, body: { code: 'BETA', name: 'Beta Campus', slug: 'beta' } });
  ids.alpha = alpha.id;
  ids.beta = beta.id;
  const A = { token: T.sa, tenant: alpha.id },
    Bt = { token: T.sa, tenant: beta.id };
  check('unknown API route is 404', (await api('/nope', A)).status === 404);
  const mkUser = async (t, name, email, role) => {
    const r = await ok(`add ${role} ${name}`, '/users', { ...t, method: 'POST', body: { name, email, role } });
    return { id: r.id, email, temp: r.temp_password, name };
  };
  const asha = await mkUser(A, 'Asha Admin', 'asha@example.com', 'tenant_admin');
  const pavan = await mkUser(A, 'Pavan Provider', 'pavan@example.com', 'provider');
  const lata = await mkUser(A, 'Lata Lead', 'lata@example.com', 'provider');
  const bina = await mkUser(Bt, 'Bina Admin', 'bina@example.com', 'tenant_admin');
  check(
    'temporary passwords are issued',
    [asha, pavan, lata, bina].every(u => u.temp?.length >= 8),
  );
  await fails('duplicate staff email is 409', '/users', { ...A, method: 'POST', body: { name: 'Dup', email: 'pavan@example.com', role: 'provider' } }, 409);
  check('invite emails were queued', (await q("SELECT count(*) n FROM notifications WHERE template_key='invite' AND recipient<>?", SUPER.email))[0].n === 4);
  const welcome = (await q("SELECT subject, body FROM notifications WHERE template_key='invite' AND recipient='pavan@example.com'"))[0];
  check(
    'welcome email has role, services, sign-in link and password',
    /Welcome/.test(welcome.subject) &&
      welcome.body.includes('Service provider') &&
      welcome.body.includes('Not assigned yet') &&
      welcome.body.includes('pavan@example.com') &&
      welcome.body.includes(pavan.temp) &&
      welcome.body.includes('/#/login'),
  );
  const inviteTo = async to => (await q("SELECT html, text_body FROM notifications WHERE template_key='invite' AND recipient=?", to))[0];
  check(
    'every welcome email links the provider guide',
    (await inviteTo('pavan@example.com')).html.includes('https://claude.ai/artifact/XwZ2wYi78wQ7t8PcCMpHhv') &&
      (await inviteTo('asha@example.com')).html.includes('Open the provider guide') &&
      (await inviteTo('pavan@example.com')).text_body.includes('https://claude.ai/artifact/XwZ2wYi78wQ7t8PcCMpHhv'),
  );
  const gp = await fetch(APP + '/guide/requestor.html');
  check(
    'the app serves only the requestor guide (/guide/ opens it; no staff guides)',
    gp.ok &&
      (await gp.text()).includes("key: 'requestor'") &&
      (await fetch(APP + '/guide/provider.html')).status === 404 &&
      (await fetch(APP + '/guide/admin.html')).status === 404 &&
      (await (await fetch(APP + '/guide/')).text()).includes('requestor.html') &&
      (await fetch(APP + '/guide/img/r1-portal.jpg')).ok,
  );

  sec('Services and form types');
  const mkSvc = async (t, body) => ok(`create service ${body.code}`, '/services', { ...t, method: 'POST', body });
  const elec = await mkSvc(A, {
    code: 'ELEC',
    name: 'Electrical',
    description: 'Power, fans, lights',
    escalation_user_id: lata.id,
    form_schema: {
      icon: 'bolt',
      form_type: 'location',
      lists: { block: ['Main block', 'Hostel block', 'Science block'] },
      fields: [{ key: 'issue', label: 'Issue', type: 'select', required: true, options: ['Fan', 'Light', 'Switch'] }],
    },
  });
  const exam = await mkSvc(A, {
    code: 'EXAM',
    name: 'Examinations',
    form_schema: {
      icon: 'book',
      form_type: 'student',
      fields: [{ label: 'What do you need?', type: 'select', required: true, options: ['Hall ticket', 'Results'] }],
    },
  });
  const hostel = await mkSvc(A, { code: 'HOSTEL', name: 'Hostel', form_schema: { form_type: 'both', fields: [] } });
  const trans = await mkSvc(A, { code: 'TRANS', name: 'Transport', form_schema: { form_type: 'general', fields: [] } });
  const gen = await mkSvc(Bt, { code: 'GEN', name: 'General help', form_schema: { form_type: 'general', fields: [] } });
  ids.elec = elec.id;
  ids.exam = exam.id;
  ids.hostel = hostel.id;
  ids.trans = trans.id;
  ids.gen = gen.id;
  await fails('duplicate service code is 409', '/services', { ...A, method: 'POST', body: { code: 'ELEC', name: 'Again' } }, 409);
  await fails(
    'a dropdown with one choice is rejected',
    '/services',
    { ...A, method: 'POST', body: { code: 'BADQ', name: 'x', form_schema: { fields: [{ label: 'Pick', type: 'select', options: ['only'] }] } } },
    400,
    'two choices',
  );
  await fails(
    'reserved question keys are rejected',
    '/services',
    { ...A, method: 'POST', body: { code: 'BADK', name: 'x', form_schema: { fields: [{ key: 'loc_block', label: 'Block', type: 'short_text' }] } } },
    400,
    'reserved',
  );
  await fails(
    'escalation person must belong to this campus',
    '/services',
    { ...A, method: 'POST', body: { code: 'BADE', name: 'x', escalation_user_id: bina.id } },
    400,
  );
  await ok('ELEC → Pavan', `/services/${elec.id}/members`, { ...A, method: 'PUT', body: { user_ids: [pavan.id] } });
  await ok('EXAM → Lata', `/services/${exam.id}/members`, { ...A, method: 'PUT', body: { user_ids: [lata.id] } });
  await ok('HOSTEL → Asha (an admin can be a provider)', `/services/${hostel.id}/members`, { ...A, method: 'PUT', body: { user_ids: [asha.id] } });
  await ok('GEN (Beta) → Bina', `/services/${gen.id}/members`, { ...Bt, method: 'PUT', body: { user_ids: [bina.id] } });
  await ok('any number of providers can serve one team', `/services/${elec.id}/members`, {
    ...A,
    method: 'PUT',
    body: { user_ids: [pavan.id, lata.id, asha.id] },
  });
  await ok('back to Pavan alone', `/services/${elec.id}/members`, { ...A, method: 'PUT', body: { user_ids: [pavan.id] } });
  await fails('a provider from another campus is rejected', `/services/${elec.id}/members`, { ...A, method: 'PUT', body: { user_ids: [bina.id] } }, 404);
  const svcs = await ok('list services', '/services', A);
  check(
    'service list shows members, form type and escalation person',
    svcs.find(x => x.code === 'ELEC')?.members[0]?.name === 'Pavan Provider' &&
      svcs.find(x => x.code === 'ELEC')?.form_schema.form_type === 'location' &&
      svcs.find(x => x.code === 'ELEC')?.escalation_user?.name === 'Lata Lead',
  );
  const pub = await ok('public campus page', '/public/alpha');
  check(
    'portal lists active services without provider names (shown after raising)',
    pub.services.length === 4 && !('providers' in pub.services.find(x => x.code === 'ELEC')),
  );

  sec('SLA and escalation rules');
  await fails(
    'end before start is rejected',
    '/sla',
    { ...A, method: 'PUT', body: { work_start: '17:00', work_end: '09:00', work_days: [1], hold_reasons: [{ label: 'x', hours: 1 }] } },
    400,
  );
  await ok('save SLA: 9–5, Mon–Sat, escalate after 0 days', '/sla', {
    ...A,
    method: 'PUT',
    body: {
      work_start: '09:00',
      work_end: '17:00',
      work_days: [1, 2, 3, 4, 5, 6],
      targets: { critical: 3, high: 5, medium: 8, low: 24 },
      hold_reasons: [
        { key: 'parts', label: 'Waiting for parts', hours: 16 },
        { label: 'Waiting for exam cell', hours: 4 },
      ],
      escalate_after_days: 0,
      escalate_holds: true,
    },
  });
  const sla = await ok('read SLA', '/sla', A);
  check(
    'SLA saved as sent',
    sla.targets.critical === 3 &&
      sla.hold_reasons.length === 2 &&
      sla.hold_reasons[1].key === 'waiting_for_exam_cell' &&
      sla.escalate_after_days === 0 &&
      sla.escalate_holds === true,
  );
  // a department's own settings, then back to the campus's
  await fails(
    'department: end before start is rejected',
    `/sla/service/${elec.id}`,
    { ...A, method: 'PUT', body: { own_hours: true, work_start: '18:00', work_end: '08:00', work_days: [1] } },
    400,
  );
  await ok('department: own hours 08:00–20:00 every day, Critical 2 h, escalate after 4 h', `/sla/service/${elec.id}`, {
    ...A,
    method: 'PUT',
    body: {
      own_hours: true,
      work_start: '08:00',
      work_end: '20:00',
      work_days: [0, 1, 2, 3, 4, 5, 6],
      targets: { critical: 2 },
      escalate_after_hours: 4,
      escalate_holds: false,
    },
  });
  let ds = await ok('department: read its settings', `/sla/service/${elec.id}`, A);
  check(
    'department settings saved, other priorities follow the campus',
    ds.own_hours &&
      ds.work_start === '08:00' &&
      ds.work_days.length === 7 &&
      ds.targets.critical === 2 &&
      !ds.targets.high &&
      ds.base_targets.high === 5 &&
      ds.escalate_after_hours === 4 &&
      ds.escalate_holds === 0,
    JSON.stringify(ds),
  );
  await ok('department: back to the campus settings', `/sla/service/${elec.id}`, {
    ...A,
    method: 'PUT',
    body: { own_hours: false, targets: {}, escalate_after_hours: '', escalate_holds: null },
  });
  ds = await ok('department: read again', `/sla/service/${elec.id}`, A);
  check(
    'department follows the campus again',
    !ds.own_hours && ds.work_start === '09:00' && !Object.keys(ds.targets).length && ds.escalate_after_hours === null && ds.escalate_holds === null,
    JSON.stringify(ds),
  );

  // ======================= C. requestor =======================
  sec('Requestor raises tickets');
  let phoneNo = 9000000100; // a different phone per request, so requestors are not matched to each other by phone
  const raise = (slug, body) =>
    api(`/public/${slug}/tickets`, {
      method: 'POST',
      body: { phone: String(phoneNo++), description: 'Details of the problem', identifier: 'ID-1', department: 'General', ...body },
    });
  const elecBody = (n, email, extra = {}) => ({
    service_id: elec.id,
    name: n,
    email,
    subject: `Ticket from ${n}`,
    description: 'Something is broken.',
    form_data: { loc_block: 'Main block', loc_floor: '2nd floor', loc_room: n === 'Ria' ? 'Room 214' : `Room ${n}`, issue: 'Fan' },
    ...extra,
  }); // own room each: same-day reports of one spot merge
  let r = await raise('alpha', { ...elecBody('Ria', ''), phone: '9000000001' });
  check('email is required', r.status === 400 && /email/i.test(r.error.message), r.error?.message);
  r = await raise('alpha', { ...elecBody('Spam', 'spam@example.com'), website: 'http://spam' });
  check('honeypot rejects bots', r.status === 400);
  r = await raise('alpha', { ...elecBody('Ph', 'ph@example.com'), phone: '' });
  check('public form: phone is required', r.status === 400 && /phone/i.test(r.error.message), r.error?.message);
  r = await raise('alpha', { ...elecBody('Id', 'id@example.com', { requestor_type: 'faculty' }), identifier: '' });
  check('public form: the ID question is required for everyone', r.status === 400 && /faculty ID/.test(r.error.message), r.error?.message);
  r = await raise('alpha', {
    service_id: exam.id,
    name: 'Sam',
    email: 's1@example.com',
    subject: 'Hall ticket',
    form_data: { what_do_you_need: 'Hall ticket' },
  });
  check(
    'student service needs Branch, Student ID, Department',
    r.status === 400 && /Student ID/.test(Object.values(r.error.details || {}).join(' ')),
    JSON.stringify(r.error),
  );
  r = await raise('alpha', elecBody('Ria', 'r1@example.com', { form_data: { loc_block: 'Main block', loc_floor: 'Mezzanine', loc_room: '1', issue: 'Fan' } }));
  check('floor must be one of the campus list', r.status === 400, r.error?.message);
  r = await raise('alpha', {
    ...elecBody('Ria', 'r1@example.com'),
    idempotency_key: 'idem-1',
    files: [{ name: 'fan.png', type: 'image/png', source: 'camera', data: PNG }],
  });
  check('ticket 0001 raised with a camera photo', r.status === 200 && r.data.ticket_no === '0001', JSON.stringify(r.error || r.data));
  r = await raise('alpha', { ...elecBody('Ria', 'r1@example.com'), idempotency_key: 'idem-1' });
  check('double submit returns the same ticket', r.data?.ticket_no === '0001');
  r = await raise('alpha', { ...elecBody('Bad', 'r9@example.com'), files: [{ name: 'notes.txt', type: 'text/plain', data: 'data:text/plain;base64,aGk=' }] });
  check('only images and PDFs are accepted', r.status === 400);
  r = await raise('alpha', {
    ...elecBody('Five', 'five@example.com'),
    files: Array.from({ length: 5 }, (_, i) => ({ name: `p${i}.png`, type: 'image/png', source: 'gallery', data: PNG })),
  });
  check('at most 4 photos per ticket', r.status === 400 && /at most 4/.test(r.error.message), r.error?.message);
  r = await raise('alpha', {
    service_id: exam.id,
    name: 'Sam',
    email: 's1@example.com',
    subject: 'Hall ticket missing',
    form_data: { stu_branch: 'BPT', stu_id: '23BPT014', stu_dept: 'Physio', what_do_you_need: 'Hall ticket' },
  });
  check('student ticket 0002 raised', r.data?.ticket_no === '0002', r.error?.message);
  r = await raise('alpha', { service_id: trans.id, name: 'Tom', email: 't1@example.com', subject: 'Bus late' });
  check('general service needs a location', r.status === 400 && /location/i.test(r.error.message));
  r = await raise('alpha', { service_id: trans.id, name: 'Tom', email: 't1@example.com', subject: 'Bus late', location: 'Gate 2' });
  check('general ticket 0003 raised', r.data?.ticket_no === '0003');
  r = await raise('beta', { service_id: gen.id, name: 'Ben', email: 'b1@example.com', subject: 'Beta ticket', location: 'Office' });
  check('each campus numbers from 0001', r.data?.ticket_no === '0001');
  const p1 = await ok('the link from the email opens ticket 0001', `/public/alpha/tickets/1`);
  // privacy: numbers run 0001, 0002, …, so a number alone must open nothing
  const key1 = await keyOf('alpha', '0001'),
    V = { bare: true, ip: '10.77.0.1' }; // another visitor, with no link
  check('…the ticket has a long random key', (key1 || '').length >= 30);
  await fails('a ticket number alone opens nothing', '/public/alpha/tickets/0001', V, 404);
  await fails('…nor with a wrong key', `/public/alpha/tickets/0001?k=${'x'.repeat(key1.length)}`, V, 404);
  await fails("…nor with another ticket's key", `/public/alpha/tickets/0002?k=${key1}`, V, 404);
  await fails("…nor with someone else's email", '/public/alpha/tickets/0001?c=r9@example.com', V, 404);
  await fails('…nor with an empty email', '/public/alpha/tickets/0001?c=', V, 404);
  const byMail = await api('/public/alpha/tickets/0001?c=R1@Example.com%20', V);
  check(
    'the number with the email it was raised with opens it, and gives the key to go on with',
    byMail.status === 200 && byMail.data.ticket_no === '0001' && byMail.data.key === key1,
    `${byMail.status} ${byMail.error?.message || ''}`,
  );
  await fails('a note needs the key too', '/public/alpha/tickets/0001/notes', { ...V, method: 'POST', body: { body: 'Not mine' } }, 404);
  await fails('…and so does a reopen request', '/public/alpha/tickets/0001/reopen', { ...V, method: 'POST', body: { reason: 'Not mine' } }, 404);
  check(
    '…nothing was written by those tries',
    (await q("SELECT count(*)::int n FROM ticket_events WHERE body IN ('Not mine') OR to_value='Not mine'"))[0].n === 0,
  );
  {
    // trying numbers or contacts one after another is cut off, per visitor
    const G = { bare: true, ip: '10.77.0.2' };
    let last;
    for (let i = 0; i < 45; i++) last = await api(`/public/alpha/tickets/${String(i + 1).padStart(4, '0')}`, G);
    check('guessing is cut off after 40 wrong tries in an hour', last.status === 429, String(last.status));
    check('…even a right guess is then refused, for that visitor', (await api(`/public/alpha/tickets/0001?k=${key1}`, G)).status === 429);
    check('…while the person with the link still opens it', (await api('/public/alpha/tickets/0001')).status === 200);
  }
  check(
    'ticket page shows provider, location and the stamped photo',
    p1.providers[0].name === 'Pavan Provider' &&
      p1.location === 'Main block · 2nd floor · Room 214' &&
      p1.events[0].files?.length === 1 &&
      !!p1.events[0].files[0].stamped_at,
  );
  const img = await fetch(`${APP}/api/files/${p1.events[0].files[0].storage_key}`);
  check('photo is served', img.status === 200 && img.headers.get('content-type')?.includes('image/png'));
  check(
    'student answers saved on the requestor',
    (
      await q(
        "SELECT r.identifier, r.department, r.requestor_type FROM tickets t JOIN requestors r ON r.id=t.requestor_id WHERE t.ticket_no='0002' AND t.tenant_id=?",
        alpha.id,
      )
    )[0]?.identifier === '23BPT014',
  );
  await fails('unknown number is 404', '/public/alpha/tickets/0099', {}, 404);
  await fails(
    'a file that is not a file answers plainly (it used to answer 500)',
    '/public/beta/tickets/0001/notes',
    { method: 'POST', body: { body: 'x', files: [null] } },
    400,
    'photos',
  );
  const tif = 'data:image/tiff;base64,' + Buffer.from('II*\0<script>alert(1)</script>' + 'x'.repeat(40), 'latin1').toString('base64');
  await fails(
    'a file that only starts like a TIFF is not taken (it was kept and offered as “evil.html”)',
    '/public/beta/tickets/0001/notes',
    { method: 'POST', body: { body: 'see file', files: [{ name: 'evil.html', data: tif }] } },
    400,
    'photos',
  );
  await ok('a photo sent under a misleading name', '/public/beta/tickets/0001/notes', {
    method: 'POST',
    body: { body: 'photo of the gate', files: [{ name: 'invoice.pdf.exe', type: 'image/png', source: 'gallery', data: PNG }] },
  });
  check(
    '…is kept under a name that ends the way the file really is',
    (
      await q(
        "SELECT file_name FROM attachments WHERE ticket_id=(SELECT id FROM tickets WHERE ticket_no='0001' AND tenant_id=(SELECT id FROM tenants WHERE slug='beta')) ORDER BY created_at DESC LIMIT 1",
      )
    )[0]?.file_name === 'invoice.pdf.png',
  );
  const pn = await ok('requestor adds a note', '/public/alpha/tickets/0001/notes', { method: 'POST', body: { body: 'It sparks when switched on.' } });
  check(
    'note appears on the public timeline',
    pn.events.some(e => e.event_type === 'note'),
  );
  await fails('an open ticket cannot be reopened', '/public/alpha/tickets/0001/reopen', { method: 'POST', body: { reason: 'x' } }, 409);
  const m1 = await mailsFor('0001');
  check(
    'emails: received → requestor, new ticket → provider, note → provider',
    ['created', 'new_ticket', 'requestor_note'].every(k => m1.some(m => m.k === k)) && m1.find(m => m.k === 'new_ticket').recipient === 'pavan@example.com',
  );
  check(
    'with no flow connected, emails are logged, not sent',
    !!(await waitFor(async () => (await mailsFor('0001')).every(m => m.status === 'logged'))),
    JSON.stringify((await mailsFor('0001')).map(m => m.status)),
  );

  // ======================= D. provider =======================
  sec('Provider signs in');
  let tok = await login(pavan.email, pavan.temp);
  check('temporary password works', !!tok);
  check('must set a new password first', (await api('/me', { token: tok })).data.user.must_change_pw === 1);
  await fails('first change needs the temporary password', '/me/password', { token: tok, method: 'POST', body: { password: 'Pavan2026ok' } }, 400, 'Temporary');
  await fails('weak password rejected', '/me/password', { token: tok, method: 'POST', body: { current: pavan.temp, password: 'abcdefgh' } }, 400);
  await ok('sets own password', '/me/password', { token: tok, method: 'POST', body: { current: pavan.temp, password: 'Pavan2026ok' } });
  const pwMail = (await q("SELECT subject, body FROM notifications WHERE template_key='password_changed' AND recipient='pavan@example.com'"))[0];
  check(
    'new sign-in details are emailed after the change',
    !!pwMail && pwMail.body.includes('Pavan2026ok') && pwMail.body.includes('pavan@example.com') && pwMail.body.includes('/#/login'),
  );
  T.pavan = await login(pavan.email, 'Pavan2026ok');
  check('new password works', !!T.pavan);
  check('old temporary password no longer works', !(await login(pavan.email, pavan.temp)));
  await fails('later changes need the current password', '/me/password', { token: T.pavan, method: 'POST', body: { password: 'Another2026' } }, 400, 'current');
  for (const [u, pw] of [
    [lata, 'Lata2026ok'],
    [asha, 'Asha2026ok'],
    [bina, 'Bina2026ok'],
  ]) {
    const t0 = await login(u.email, u.temp);
    await api('/me/password', { token: t0, method: 'POST', body: { current: u.temp, password: pw } });
    T[u.name.split(' ')[0].toLowerCase()] = await login(u.email, pw);
  }
  check('all staff signed in', !!T.lata && !!T.asha && !!T.bina);

  sec('Provider works tickets');
  const mine = await ok('Pavan’s queue', '/tickets?status=all', { token: T.pavan });
  check('provider sees only his service’s tickets', mine.length === 1 && mine[0].ticket_no === '0001');
  ids.t1 = mine[0].id;
  ids.t2 = (await q("SELECT id FROM tickets WHERE ticket_no='0002' AND tenant_id=?", alpha.id))[0].id;
  await fails('cannot open another service’s ticket', `/tickets/${ids.t2}`, { token: T.pavan }, 404);
  const d1 = await ok('open ticket 0001', `/tickets/${ids.t1}`, { token: T.pavan });
  check(
    'workspace has details, requestor, providers, SLA minutes',
    d1.form_data.issue === 'Fan' &&
      d1.requestor.email === 'r1@example.com' &&
      d1.providers[0].id === pavan.id &&
      typeof d1.sla_left_min === 'number' &&
      d1.attachments.length === 1,
  );
  const act = (id, body, token = T.pavan) => api(`/tickets/${id}/status`, { method: 'POST', token, body });
  r = await act(ids.t1, { to: 'in_progress', note: 'On it' });
  check(
    'start work → in progress, requestor told',
    r.status === 200 &&
      (await api('/public/alpha/tickets/0001')).data.status === 'in_progress' &&
      (await mailsFor('0001')).some(m => m.k === 'status_in_progress'),
    r.error?.message,
  );
  check('status change needs a note', (await act(ids.t1, { to: 'hold' })).status === 400);
  check('hold needs a reason', (await act(ids.t1, { to: 'hold', note: 'wait' })).status === 400);
  check('invalid transition is 409', (await act(ids.t1, { to: 'open', note: 'x' })).status === 409);
  r = await act(ids.t1, { to: 'hold', note: 'Motor ordered', hold_reason: 'parts' });
  check('put on hold', r.status === 200, r.error?.message);
  const ph = (await api('/public/alpha/tickets/0001')).data;
  check('requestor sees the hold reason and resume time', ph.status === 'hold' && ph.hold_label === 'Waiting for parts' && !!ph.hold_due_at);
  r = await act(ids.t1, { to: 'in_progress', note: 'Motor arrived' });
  check(
    'resumed → in progress, “work resumed” email',
    r.status === 200 && (await api('/public/alpha/tickets/0001')).data.status === 'in_progress' && (await mailsFor('0001')).some(m => m.k === 'status_open'),
    r.error?.message,
  );
  const dueBefore = (await api(`/tickets/${ids.t1}`, { token: T.pavan })).data.due_at;
  await ok('priority → critical', `/tickets/${ids.t1}/priority`, { token: T.pavan, method: 'POST', body: { priority: 'critical' } });
  check('due time moved earlier', (await api(`/tickets/${ids.t1}`, { token: T.pavan })).data.due_at < dueBefore);
  await ok('internal note', `/tickets/${ids.t1}/notes`, { token: T.pavan, method: 'POST', body: { body: 'Secret: check the wiring', is_internal: true } });
  await ok('public note', `/tickets/${ids.t1}/notes`, { token: T.pavan, method: 'POST', body: { body: 'Electrician visits at 3 pm' } });
  const pe = (await api('/public/alpha/tickets/0001')).data.events;
  check('internal note hidden from the requestor, public note shown', !pe.some(e => /Secret/.test(e.body || '')) && pe.some(e => /3 pm/.test(e.body || '')));
  r = await act(ids.t1, { to: 'hold', note: 'Secret: the supplier is slow', hold_reason: 'parts', is_internal: true });
  const ih = (await api('/public/alpha/tickets/0001')).data;
  check(
    'an internal status change shows the requester the step, never its note',
    r.status === 200 &&
      ih.status === 'hold' &&
      ih.events.some(e => e.event_type === 'status_changed' && e.to_value === 'hold' && !e.body) &&
      !JSON.stringify(ih).includes('supplier'),
    JSON.stringify(r.error || ih.events.slice(-2)),
  );
  check(
    '…the note stays with the team',
    (await q("SELECT 1 FROM ticket_events WHERE ticket_id=? AND event_type='note' AND is_internal=1 AND body LIKE '%supplier is slow%'", ids.t1)).length === 1,
  );
  r = await act(ids.t1, { to: 'in_progress', note: 'Secret: resumed quietly', is_internal: true });
  check('(resumed again)', r.status === 200 && !JSON.stringify((await api('/public/alpha/tickets/0001')).data).includes('quietly'), r.error?.message);
  await fails('extend due is admin-only', `/tickets/${ids.t1}/extend`, { token: T.pavan, method: 'POST', body: { hours: 2, reason: 'x' } }, 403);
  const dueA = (await api(`/tickets/${ids.t1}`, { token: T.asha })).data.due_at;
  await ok('admin extends the due time', `/tickets/${ids.t1}/extend`, { token: T.asha, method: 'POST', body: { hours: 2, reason: 'Parts delayed' } });
  check('due time moved later', (await api(`/tickets/${ids.t1}`, { token: T.asha })).data.due_at > dueA);
  await ok('transfer 0001 to Hostel', `/tickets/${ids.t1}/transfer`, {
    token: T.pavan,
    method: 'POST',
    body: { service_id: hostel.id, note: 'Hostel wiring' },
  });
  await fails('after transfer the old provider no longer sees it', `/tickets/${ids.t1}`, { token: T.pavan }, 404);
  check('hostel provider (Asha) sees it', (await api(`/tickets/${ids.t1}`, { token: T.asha })).status === 200);
  check(
    'transfer emails: old + new providers and the requestor',
    (await mailsFor('0001')).some(m => m.k === 'transferred' && m.recipient === 'pavan@example.com') &&
      (await mailsFor('0001')).some(m => m.k === 'transferred' && m.recipient === 'asha@example.com') &&
      (await mailsFor('0001')).some(m => m.k === 'transferred_requestor'),
  );
  await ok('admin transfers it back to Electrical', `/tickets/${ids.t1}/transfer`, {
    token: T.asha,
    method: 'POST',
    body: { service_id: elec.id, note: 'Back to Electrical' },
  });
  r = await act(ids.t1, { to: 'closed', note: 'Fan motor replaced', files: [{ name: 'proof.png', type: 'image/png', source: 'camera', data: PNG }] });
  check('closed fast: +10 points', r.status === 200 && r.data.points === 10, JSON.stringify(r.data || r.error));
  check('points total 10', (await api('/points', { token: T.pavan })).data.me === 10);
  check(
    'close email has the reopen offer',
    /reopen/i.test(
      (await mailsFor('0001')).find(m => m.k === 'status_closed')?.subject +
        (await q("SELECT body FROM notifications WHERE template_key='status_closed' AND subject LIKE '%[0001]%'"))[0]?.body,
    ),
  );
  check('closed → hold is refused', (await act(ids.t1, { to: 'hold', note: 'x', hold_reason: 'parts' })).status === 409);
  const rp = await ok('requestor asks to reopen within the window', '/public/alpha/tickets/0001/reopen', { method: 'POST', body: { reason: 'Noisy again' } });
  check(
    'a reopen is a request: still closed, waiting for the provider who closed it',
    rp.status === 'closed' && !!rp.reopen_request && /Pavan/.test(rp.reopen_request.with) && rp.events.some(e => e.event_type === 'reopen_requested'),
  );
  check('asking twice is refused', (await api('/public/alpha/tickets/0001/reopen', { method: 'POST', body: { reason: 'Again' } })).status === 409);
  check(
    'the provider who closed it is emailed to accept or decline',
    (await mailsFor('0001')).some(m => m.k === 'reopen_requested' && m.recipient === 'pavan@example.com'),
  );
  check(
    'it shows in their Reopen requests list',
    (await api('/tickets?status=reopen', { token: T.pavan })).data.some(t => t.ticket_no === '0001') &&
      (await api('/reports?days=7', { token: T.pavan })).data.counts.reopen_requests === 1,
  );
  await ok('they talk first: the provider replies with a note', `/tickets/${ids.t1}/notes`, {
    token: T.pavan,
    method: 'POST',
    body: { body: 'Is it the regulator or the motor?' },
  });
  await ok('the requester answers on the ticket page', '/public/alpha/tickets/0001/notes', { method: 'POST', body: { body: 'The motor hums.' } });
  check(
    'the note conversation is on the closed ticket',
    (await api('/public/alpha/tickets/0001')).data.events.filter(e => e.event_type === 'note').length >= 2,
  );
  const dWho = (await api(`/tickets/${ids.t1}`, { token: T.pavan })).data.reopen_request;
  check('the ticket page tells the closer they decide', dWho?.can_decide === true && dWho.note === 'Noisy again');
  check(
    'decline needs a note',
    (await api(`/tickets/${ids.t1}/reopen-request`, { token: T.pavan, method: 'POST', body: { decision: 'accept' } })).status === 400,
  );
  await ok('the closer accepts', `/tickets/${ids.t1}/reopen-request`, {
    token: T.pavan,
    method: 'POST',
    body: { decision: 'accept', note: 'Sending the electrician again' },
  });
  const rp2 = (await api('/public/alpha/tickets/0001')).data;
  check('ticket is open again, request cleared', rp2.status === 'open' && rp2.reopen_count === 1 && !rp2.reopen_request);
  check('reopen costs the closer 5 points', (await api('/points', { token: T.pavan })).data.me === 5);
  check(
    'providers emailed about the reopen, the requester told it was accepted',
    (await mailsFor('0001')).some(m => m.k === 'reopened' && m.recipient === 'pavan@example.com') &&
      (await mailsFor('0001')).some(m => m.k === 'reopen_accepted' && m.recipient === 'r1@example.com'),
  );
  r = await raise('alpha', elecBody('Raj', 'r4@example.com'));
  ids.t4 = (await q("SELECT id FROM tickets WHERE ticket_no='0004' AND tenant_id=?", alpha.id))[0].id;
  r = await act(ids.t4, { to: 'rejected', note: 'Duplicate of 0001' });
  check('reject with reason', r.status === 200);
  check(
    'requestor sees rejected and cannot reopen',
    (await api('/public/alpha/tickets/0004')).data.status === 'rejected' &&
      (await api('/public/alpha/tickets/0004/reopen', { method: 'POST', body: { reason: 'x' } })).status === 409,
  );
  r = await raise('alpha', elecBody('Rao', 'r5@example.com'));
  ids.t5 = (await q("SELECT id FROM tickets WHERE ticket_no='0005' AND tenant_id=?", alpha.id))[0].id;
  await act(ids.t5, { to: 'hold', note: 'Waiting', hold_reason: 'parts' });
  await run('UPDATE tickets SET hold_due_at=? WHERE id=?', new Date(Date.now() - 3600e3).toISOString(), ids.t5);
  await act(ids.t5, { to: 'in_progress', note: 'Resumed late' });
  check('hold past its limit costs 3 points', (await api('/points', { token: T.pavan })).data.me === 2);
  await run('UPDATE tickets SET due_at=? WHERE id=?', new Date(Date.now() - 7 * 864e5).toISOString(), ids.t5);
  r = await act(ids.t5, { to: 'closed', note: 'Done, very late' });
  check('closing very late: −5 points', r.data?.points === -5 && (await api('/points', { token: T.pavan })).data.me === -3, JSON.stringify(r.data));
  const hist = (await api('/points', { token: T.pavan })).data.history.map(h => h.points);
  check('points history recorded', hist.length === 4);
  const wi = await ok('walk-in ticket on behalf of a requestor', '/tickets', {
    token: T.pavan,
    method: 'POST',
    body: {
      channel: 'walk_in',
      service_id: elec.id,
      name: 'Walk In',
      email: 'w1@example.com',
      subject: 'Walked in',
      form_data: { loc_block: 'Main block', loc_floor: 'Ground floor', loc_room: 'Lobby', issue: 'Light' },
    },
  });
  check('walk-in recorded with its channel', wi.channel === 'walk_in' && wi.ticket_no === '0006');
  await fails(
    'walk-in also needs the requestor’s email',
    '/tickets',
    {
      token: T.pavan,
      method: 'POST',
      body: {
        channel: 'walk_in',
        service_id: elec.id,
        name: 'No Mail',
        subject: 'x',
        form_data: { loc_block: 'a', loc_floor: 'Ground floor', loc_room: 'b', issue: 'Fan' },
      },
    },
    400,
  );
  const it = await ok('internal ticket to another service', '/tickets', {
    token: T.pavan,
    method: 'POST',
    body: { channel: 'internal', service_id: trans.id, subject: 'Need a van for the generator', description: 'Tomorrow 10 am' },
  });
  check(
    'internal ticket uses the staff member as requestor',
    it.is_internal === 1 &&
      (await q('SELECT r.email FROM tickets t JOIN requestors r ON r.id=t.requestor_id WHERE t.id=?', it.id))[0].email === 'pavan@example.com',
  );
  const csv = await api('/tickets.csv?status=all', { token: T.asha, raw: true });
  const csvText = (await csv.text()).replace(/^\ufeff/, ''),
    csvHead = csvText.split('\r\n')[0];
  check(
    'CSV export: every detail (requester, contact, form answers, times, SLA, latest update)',
    csv.headers.get('content-type')?.includes('text/csv') &&
      [
        '"Ticket"',
        '"Description"',
        '"Requester"',
        '"Email"',
        '"Phone"',
        '"People affected"',
        '"Raised on"',
        '"Target"',
        '"Within SLA"',
        '"Closed by"',
        '"Latest update"',
      ].every(h => csvHead.includes(h)),
    csvHead.slice(0, 300),
  );
  const csvRows = t => t.replace(/^\ufeff/, '').split('\r\n').length - 1;
  const listAll = (await api('/tickets?status=all', { token: T.asha })).data.length,
    listOpen = (await api('/tickets?status=open', { token: T.asha })).data.length;
  const csvOpen = await (await api('/tickets.csv?status=open', { token: T.asha, raw: true })).text();
  check(
    'CSV follows the filter: All tab = all rows, Open tab = only open rows',
    csvRows(csvText) === listAll &&
      csvRows(csvOpen) === listOpen &&
      listOpen < listAll &&
      !/"Closed"/.test(
        csvOpen
          .split('\r\n')
          .slice(1)
          .map(l => l.split('","')[6])
          .join(),
      ),
    `${csvRows(csvText)}/${listAll} ${csvRows(csvOpen)}/${listOpen}`,
  );
  const csvSearch = await (await api('/tickets.csv?status=all&q=generator', { token: T.asha, raw: true })).text();
  check('CSV follows the search too', csvRows(csvSearch) === 1 && csvSearch.includes('Need a van for the generator'));

  // ======================= E. escalation =======================
  sec('Escalation');
  r = await raise('alpha', elecBody('Esc', 'r6@example.com'));
  const noA = r.data.ticket_no;
  ids.tA = (await q('SELECT id FROM tickets WHERE ticket_no=? AND tenant_id=?', noA, alpha.id))[0].id;
  r = await raise('alpha', elecBody('Esh', 'r7@example.com'));
  const noB = r.data.ticket_no;
  ids.tB = (await q('SELECT id FROM tickets WHERE ticket_no=? AND tenant_id=?', noB, alpha.id))[0].id;
  await act(ids.tB, { to: 'hold', note: 'Waiting', hold_reason: 'parts' });
  check('Lata does not see them before escalation', !(await api('/tickets?status=all', { token: T.lata })).data.some(t => [noA, noB].includes(t.ticket_no)));
  const past = new Date(Date.now() - 2 * 3600e3).toISOString();
  await run('UPDATE tickets SET due_at=? WHERE id=?', past, ids.tA);
  await run('UPDATE tickets SET hold_due_at=? WHERE id=?', past, ids.tB);
  await ok('rule: escalate 1 day after the target', '/sla', { ...A, method: 'PUT', body: { ...sla, work_days: sla.work_days, escalate_after_days: 1 } });
  await stop();
  await start();
  await sleep(4500); // the escalation check runs a few seconds after start
  check(
    '2 hours overdue with a 1-day rule: not escalated',
    (await q('SELECT escalated_at FROM tickets WHERE id IN (?,?)', ids.tA, ids.tB)).every(t => !t.escalated_at),
  );
  // a campus with no campus admin and no escalation person: escalation goes to the super admin
  const gamma = await ok('create campus GAMMA with no campus admin', '/tenants', {
    method: 'POST',
    token: T.sa,
    body: { code: 'GAMMA', name: 'Gamma Campus', slug: 'gamma' },
  });
  const G = { token: T.sa, tenant: gamma.id };
  const gu = await ok('add a provider', '/users', { ...G, method: 'POST', body: { name: 'Gita Provider', email: 'gita@example.com', role: 'provider' } });
  const gs = await ok('add a service without an escalation person', '/services', {
    ...G,
    method: 'POST',
    body: { code: 'GHELP', name: 'Help', form_schema: { form_type: 'general', fields: [] } },
  });
  await ok('assign the provider', `/services/${gs.id}/members`, { ...G, method: 'PUT', body: { user_ids: [gu.id] } });
  r = await raise('gamma', { service_id: gs.id, name: 'Gus', email: 'g1@example.com', subject: 'Need help', location: 'Office' });
  const idG = (await q('SELECT id FROM tickets WHERE tenant_id=? AND ticket_no=?', gamma.id, r.data.ticket_no))[0].id;
  await run('UPDATE tickets SET due_at=? WHERE id=?', past, idG);
  await ok('rule: escalate as soon as the target is missed', '/sla', { ...A, method: 'PUT', body: { ...sla, escalate_after_days: 0 } });
  await stop();
  await start();
  await sleep(4500);
  const esc = await q('SELECT escalated_at, escalated_to FROM tickets WHERE id IN (?,?)', ids.tA, ids.tB);
  check(
    'overdue ticket and overdue hold both escalated to Lata',
    esc.every(t => t.escalated_at && t.escalated_to === lata.id),
  );
  const superId = (await q("SELECT id FROM users WHERE role='super_admin'"))[0].id,
    eg = (await q('SELECT escalated_to FROM tickets WHERE id=?', idG))[0];
  check('no escalation person and no campus admin: escalated to the super admin', eg.escalated_to === superId);
  check(
    'super admin is emailed and sees it as escalated',
    (await q("SELECT count(*) n FROM notifications WHERE template_key='escalated' AND recipient=?", SUPER.email))[0].n >= 1 &&
      (await api('/tickets?status=escalated', { token: T.sa, tenant: gamma.id })).data.some(t => t.id === idG),
  );
  const lq = await ok('Lata’s Escalated tab', '/tickets?status=escalated', { token: T.lata });
  check('escalated tickets appear in her queue, marked', lq.length === 2 && lq.every(t => t.escalated_name === 'Lata Lead'));
  const ld = await ok('Lata opens the escalated ticket', `/tickets/${ids.tA}`, { token: T.lata });
  check('workspace shows the escalation and the timeline entry', ld.escalated_name === 'Lata Lead' && ld.events.some(e => e.event_type === 'escalated'));
  check('Lata’s home tiles count it', (await api('/reports?days=7', { token: T.lata })).data.counts.open >= 1);
  const mA = await mailsFor(noA);
  check(
    'escalation emails: only the escalation person (not the provider), and the requestor acknowledgement',
    mA.some(m => m.k === 'escalated' && m.recipient === 'lata@example.com') &&
      !mA.some(m => m.k === 'escalated' && m.recipient === 'pavan@example.com') &&
      mA.some(m => m.k === 'escalated_requestor' && m.recipient === 'r6@example.com'),
  );
  check(
    'requestor timeline says who it went to',
    (await api(`/public/alpha/tickets/${noA}`)).data.events.some(e => e.event_type === 'escalated' && e.to_value === 'Lata Lead'),
  );
  r = await act(ids.tA, { to: 'closed', note: 'Fixed by the lead' }, T.lata);
  check('escalation person can close it', r.status === 200);
  await ok('requestor asks to reopen it', `/public/alpha/tickets/${noA}/reopen`, { method: 'POST', body: { reason: 'Still broken' } });
  check(
    'only the provider who closed it (or an admin) decides',
    (await api(`/tickets/${ids.tA}/reopen-request`, { token: T.pavan, method: 'POST', body: { decision: 'accept', note: 'x' } })).status === 403,
  );
  await ok('the lead who closed it declines first', `/tickets/${ids.tA}/reopen-request`, {
    token: T.lata,
    method: 'POST',
    body: { decision: 'decline', note: 'Please check the switch first' },
  });
  const dec = (await api(`/public/alpha/tickets/${noA}`)).data;
  check(
    'declined: stays closed, the requester sees why and is emailed',
    dec.status === 'closed' &&
      !dec.reopen_request &&
      dec.events.some(e => e.event_type === 'reopen_declined' && /switch/.test(e.body)) &&
      (await mailsFor(noA)).some(m => m.k === 'reopen_declined'),
  );
  await ok('the requester asks again', `/public/alpha/tickets/${noA}/reopen`, { method: 'POST', body: { reason: 'Checked the switch, still broken' } });
  await ok('this time the lead accepts', `/tickets/${ids.tA}/reopen-request`, {
    token: T.lata,
    method: 'POST',
    body: { decision: 'accept', note: 'Reopening' },
  });
  check('reopen clears the escalation', !(await q('SELECT escalated_at FROM tickets WHERE id=?', ids.tA))[0].escalated_at);
  await run('UPDATE tickets SET due_at=? WHERE id=?', past, wi.id); // make the walk-in ticket overdue
  const att = await ok('attention list', '/attention', { token: T.asha });
  check(
    'attention: no-provider service, escalated and overdue lists',
    att.no_provider.some(s => s.code === 'TRANS') && att.escalated.some(t => t.ticket_no === noB) && att.overdue.length >= 1,
  );

  // ======================= F. emails =======================
  sec('Email connection, delivery, templates');
  T.sa = await login(SUPER.email, SUPER.password);
  const cfg0 = await ok('super admin reads mail config', '/mail/config', { token: T.sa });
  check('29 email steps listed, none connected yet', cfg0.events.length === 29 && !cfg0.url);
  await fails('campus admin cannot read the connection', '/mail/config', { token: T.asha }, 403);
  await fails('flow URL must be https', '/mail/config', { token: T.sa, method: 'PUT', body: { url: 'ftp://x' } }, 400);
  await fails('short key rejected', '/mail/config', { token: T.sa, method: 'PUT', body: { key: 'short' } }, 400);
  const tst = await ok('test send with a wrong key', '/mail/test', {
    token: T.sa,
    method: 'POST',
    body: { to: 'me@example.com', url: FLOW_URL, key: 'wrong-key-000000000000' },
  });
  check('reports the key mismatch', tst.ok === false && tst.status === 401 && /key/i.test(tst.hint));
  await ok('connect the flow', '/mail/config', { token: T.sa, method: 'PUT', body: { url: FLOW_URL, key: flow.key, base: APP, sending: true } });
  const cfg1 = (await api('/mail/config', { token: T.sa })).data;
  check('key stored masked, status connected', cfg1.has_key && cfg1.key_masked.endsWith(flow.key.slice(-4)) && cfg1.url === FLOW_URL);
  check('saved key can be copied by the super admin', (await api('/mail/key', { token: T.sa })).data.key === flow.key);
  const tst2 = await ok('test send with the right key', '/mail/test', { token: T.sa, method: 'POST', body: { to: 'me@example.com' } });
  // (found by its address, not "the last one received": an email queued a moment earlier may reach the flow right after it)
  const tmail = flow.received.filter(m => m.to === 'me@example.com' && /Test email/.test(m.subject)).at(-1);
  check('flow accepted it', tst2.ok === true && tst2.status === 200 && !!tmail);
  check(
    'the test email carries real buttons to try: Sign in and the guide',
    tmail?.html.includes(`href="${APP}/#/login"`) &&
      tmail?.html.includes(`href="${APP}/guide/requestor.html"`) &&
      tmail?.text.includes(`Sign in to ONE Desk: ${APP}/#/login`),
  );
  flow.received.length = 0;
  r = await raise('alpha', elecBody('Mail', 'r8@example.com'));
  const noM = r.data.ticket_no;
  const sent = await waitFor(async () => {
    const m = await mailsFor(noM);
    return m.length >= 2 && m.every(x => x.status === 'sent') ? m : null;
  });
  check('new ticket emails delivered through the flow', !!sent, JSON.stringify(await mailsFor(noM)));
  const got = flow.received.find(x => x.to === 'r8@example.com');
  check(
    'flow received to / subject / html / text with the designed sections',
    !!got && /\[.*\] Ticket received/.test(got.subject) && /Progress/.test(got.html) && /View your ticket/.test(got.html) && /Ticket details/.test(got.text),
  );
  await ok('switch off “update from the provider”', '/mail/config', { token: T.sa, method: 'PUT', body: { events: { note: false } } });
  const idM = (await q('SELECT id FROM tickets WHERE ticket_no=? AND tenant_id=?', noM, alpha.id))[0].id;
  await ok('provider adds a public note', `/tickets/${idM}/notes`, { token: T.pavan, method: 'POST', body: { body: 'Coming today' } });
  check('switched-off step is logged as skipped', (await mailsFor(noM)).find(m => m.k === 'note')?.status === 'skipped');
  await ok('switch it back on', '/mail/config', { token: T.sa, method: 'PUT', body: { events: { note: true } } });
  await fails(
    'template with a field this email lacks is rejected',
    '/mail/template/created',
    { token: T.sa, method: 'PUT', body: { subject: 'x {{temp_password}}', body: 'y' } },
    400,
  );
  await ok('customise the “received” template', '/mail/template/created', {
    token: T.sa,
    method: 'PUT',
    body: { subject: '[{{ticket_no}}] Got it, {{requestor_name}}', body: 'Hi {{requestor_name}}\n[[Open|{{ticket_link}}]]' },
  });
  r = await raise('alpha', elecBody('Tpl', 'r10@example.com'));
  const noT = r.data.ticket_no;
  check('custom template used', (await mailsFor(noT)).find(m => m.k === 'created')?.subject === `[${noT}] Got it, Tpl`);
  check('marked customised', (await api('/mail/config', { token: T.sa })).data.events.find(e => e.key === 'created').custom === true);
  await ok('reset to default', '/mail/template/created', { token: T.sa, method: 'PUT', body: { subject: '', body: '' } });
  check('back to default', (await api('/mail/config', { token: T.sa })).data.events.find(e => e.key === 'created').custom === false);
  const pv = await ok('preview with sample values', '/mail/preview', { token: T.sa, method: 'POST', body: { key: 'status_hold' } });
  const pvs = await Promise.all(
    (await api('/mail/config', { token: T.sa })).data.events.map(e =>
      api('/mail/preview', { token: T.sa, method: 'POST', body: { key: e.key, subject: e.default_subject, body: e.default_body } }).then(r => [
        e.key,
        r.data.html,
      ]),
    ),
  );
  const broken = pvs
    .filter(([, h]) => h.includes('[[') || !/href="/.test(h) || [...h.matchAll(/href="([^"]+)"/g)].some(m => !/^https?:\/\//.test(m[1])))
    .map(([k]) => k);
  check(`every email's button is a working link (all ${pvs.length} emails)`, pvs.length >= 18 && !broken.length, broken.join(', '));
  const inl = (
    await api('/mail/preview', {
      token: T.sa,
      method: 'POST',
      body: { key: 'created', body: 'Hi {{requestor_name}}, see [[your ticket|{{ticket_link}}]] any time.' },
    })
  ).data.html;
  check(
    '[[Text|link]] inside a sentence becomes a plain link',
    /Hi Meena, see <a href="http[^"]+"[^>]*>your ticket<\/a> any time\./.test(inl),
    inl.slice(-400),
  );
  check('preview renders subject and sections', /0042/.test(pv.subject) && /Progress/.test(pv.html) && /On hold/.test(pv.html));
  const logS = await ok('delivery log (sent)', '/mail/log?status=sent', { token: T.sa });
  check('log lists sent emails with campus', logS.length >= 2 && logS[0].campus);
  const logA = await ok('campus admin sees her campus’s log', '/mail/log?status=all', { token: T.asha });
  check(
    'campus admin log has no Beta emails',
    logA.every(m => m.campus !== 'BETA'),
  );
  const logged = (await q("SELECT id FROM notifications WHERE status='logged' LIMIT 1"))[0];
  await ok('resend a logged email', '/mail/resend', { token: T.sa, method: 'POST', body: { ids: [logged.id] } });
  check('resent through the flow', !!(await waitFor(async () => (await q('SELECT status FROM notifications WHERE id=?', logged.id))[0].status === 'sent')));
  await ok('pause sending', '/mail/config', { token: T.sa, method: 'PUT', body: { sending: false } });
  r = await raise('alpha', elecBody('Paused', 'r11@example.com'));
  await sleep(1500);
  check('paused: email logged with the reason', (await mailsFor(r.data.ticket_no)).find(m => m.k === 'created')?.last_error === 'Sending is paused');
  await ok('resume sending', '/mail/config', { token: T.sa, method: 'PUT', body: { sending: true } });

  // ======================= G. people, roles, isolation =======================
  sec('People management');
  const omarR = await ok('campus admin adds a provider', '/users', {
    token: T.asha,
    method: 'POST',
    body: { name: 'Omar Ops', email: 'omar@example.com', role: 'provider' },
  });
  await fails(
    'campus admin cannot create an admin',
    '/users',
    { token: T.asha, method: 'POST', body: { name: 'X', email: 'x@example.com', role: 'tenant_admin' } },
    403,
  );
  await ok('super admin promotes Omar to campus admin', `/users/${omarR.id}`, { ...A, method: 'PATCH', body: { role: 'tenant_admin' } });
  await fails('campus admin cannot change roles', `/users/${omarR.id}`, { token: T.asha, method: 'PATCH', body: { role: 'provider' } }, 403);
  await ok('super admin sets Omar back to provider', `/users/${omarR.id}`, { ...A, method: 'PATCH', body: { role: 'provider' } });
  await ok('edit Omar’s phone', `/users/${omarR.id}`, { token: T.asha, method: 'PATCH', body: { phone: '9000012345' } });
  {
    // the sign-in email moves only with the current password; the old address is told and a pending forgot-password stops
    const me_ = (await api('/me', { token: T.asha })).data.user;
    await fails(
      'changing your own email needs your current password',
      `/users/${me_.id}`,
      {
        token: T.asha,
        method: 'PATCH',
        body: { email: 'asha.new@example.com' },
      },
      400,
    );
    await fails(
      '…a wrong one is refused',
      `/users/${me_.id}`,
      {
        token: T.asha,
        method: 'PATCH',
        body: { email: 'asha.new@example.com', current_password: 'Wrong2026ok' },
      },
      400,
    );
    await api('/auth/forgot', { method: 'POST', body: { email: 'asha@example.com' } });
    await ok('…the right one moves it', `/users/${me_.id}`, {
      token: T.asha,
      method: 'PATCH',
      body: { email: 'asha.new@example.com', current_password: 'Asha2026ok' },
    });
    const told = (await q("SELECT body FROM notifications WHERE template_key='email_changed' AND recipient='asha@example.com'"))[0];
    check('…the old address is told, with the new one', !!told && told.body.includes('asha.new@example.com'));
    check('…a forgot-password sent before stops working', !(await q('SELECT temp_pw_hash FROM users WHERE id=?', me_.id))[0].temp_pw_hash);
    await q("DELETE FROM notifications WHERE template_key='password_forgot' AND recipient='asha@example.com'"); // the forgot-password test below counts its own
    check('…the password is not kept in the audit log', !(await q("SELECT 1 FROM audit_logs WHERE entity_id=? AND meta LIKE '%Asha2026ok%'", me_.id)).length);
    await ok('…and back', `/users/${me_.id}`, { token: T.asha, method: 'PATCH', body: { email: 'asha@example.com', current_password: 'Asha2026ok' } });
    await ok('an admin changes Omar’s email without a password of theirs', `/users/${omarR.id}`, {
      token: T.asha,
      method: 'PATCH',
      body: { email: 'omar.ops@example.com' },
    });
    check(
      '…Omar’s old address is told',
      (await q("SELECT 1 FROM notifications WHERE template_key='email_changed' AND recipient='omar@example.com'")).length === 1,
    );
    await ok('…and back', `/users/${omarR.id}`, { token: T.asha, method: 'PATCH', body: { email: 'omar@example.com' } });
  }
  const rs = await ok('reset Omar’s password', `/users/${omarR.id}/reset-password`, { token: T.asha, method: 'POST' });
  check(
    'old temporary password stops working, new one works and must be changed',
    !(await login('omar@example.com', omarR.temp_password)) &&
      (await api('/me', { token: await login('omar@example.com', rs.temp_password) })).data.user.must_change_pw === 1,
  );
  check('reset was emailed', (await q("SELECT count(*) n FROM notifications WHERE template_key='password_reset' AND recipient='omar@example.com'"))[0].n === 1);
  await fails('cannot deactivate yourself', `/users/${asha.id}`, { token: T.asha, method: 'PATCH', body: { is_active: 0 } }, 400);
  await fails('cannot reset your own password here', `/users/${asha.id}/reset-password`, { token: T.asha, method: 'POST' }, 400);
  await ok('add Omar to Electrical', `/services/${elec.id}/members`, { token: T.asha, method: 'PUT', body: { user_ids: [pavan.id, omarR.id] } });
  await ok('deactivate Omar', `/users/${omarR.id}`, { token: T.asha, method: 'PATCH', body: { is_active: 0 } });
  check(
    'deactivated: cannot sign in, removed from the service',
    !(await login('omar@example.com', rs.temp_password)) && (await api('/services', { token: T.asha })).data.find(x => x.code === 'ELEC').members.length === 1,
  );

  // a limited campus admin: the super admin turns features off; the server refuses them, not just the menus
  const lim = await ok('super admin adds a limited campus admin (no Email, People, Audit)', '/users', {
    ...A,
    method: 'POST',
    body: { name: 'Lina Limited', email: 'lina@example.com', role: 'tenant_admin', features_off: ['email', 'people', 'audit'] },
  });
  await api('/me/password', {
    token: await login('lina@example.com', lim.temp_password),
    method: 'POST',
    body: { current: lim.temp_password, password: 'Lina2026okay' },
  });
  const TL = await login('lina@example.com', 'Lina2026okay');
  check(
    'her account carries the features turned off',
    JSON.stringify((await api('/me', { token: TL })).data.user.perm_off && JSON.parse((await api('/me', { token: TL })).data.user.perm_off).sort()) ===
      JSON.stringify(['audit', 'email', 'people']),
  );
  for (const [what, path] of [
    ['People', '/users'],
    ['Audit', '/audit'],
    ['Email log', '/mail/log?status=all'],
  ])
    await fails(`limited admin: ${what} refused`, path, { token: TL }, 403, 'turned off');
  await fails('limited admin: cannot add people either', '/users', { token: TL, method: 'POST', body: { name: 'Y', email: 'y@example.com' } }, 403);
  await ok('limited admin: Attention still works', '/attention', { token: TL });
  await ok('limited admin: Reports still works', '/reports?days=30', { token: TL });
  await fails(
    'a campus admin cannot change features (not even their own)',
    `/users/${lim.id}`,
    { token: T.asha, method: 'PATCH', body: { features_off: [] } },
    403,
  );
  await fails('unknown feature names are refused', `/users/${lim.id}`, { ...A, method: 'PATCH', body: { features_off: ['launch_rockets'] } }, 400);
  await fails('features are only for campus admins', `/users/${pavan.id}`, { ...A, method: 'PATCH', body: { features_off: ['email'] } }, 400);
  await ok('super admin also turns off Reports, Notices, SLA and Services', `/users/${lim.id}`, {
    ...A,
    method: 'PATCH',
    body: { features_off: ['email', 'people', 'audit', 'reports', 'notices', 'sla', 'services'] },
  });
  await fails('limited admin: Reports page refused', '/reports?days=30', { token: TL }, 403);
  const homeOnly = await ok("…but Home's own counts still load", '/reports?days=7&for=home', { token: TL });
  check('…the counts only: not the report itself by another address', JSON.stringify(Object.keys(homeOnly)) === '["counts"]', Object.keys(homeOnly).join());
  await fails('limited admin: Notices refused', '/notices', { token: TL }, 403);
  await fails('limited admin: cannot post a campus notice', '/notices', { token: TL, method: 'POST', body: { title: 'x', status: 'published' } }, 403);
  await fails('limited admin: SLA settings refused', '/sla', { token: TL, method: 'PUT', body: {} }, 403);
  await fails('limited admin: cannot add a service', '/services', { token: TL, method: 'POST', body: { code: 'ZZ', name: 'Z' } }, 403);
  await ok('limited admin: still sees and works the campus tickets', '/tickets?status=all', { token: TL });
  check('a full admin is untouched', (await api('/users', { token: T.asha })).status === 200 && (await api('/audit', { token: T.asha })).status === 200);
  await ok('super admin ticks everything back on', `/users/${lim.id}`, { ...A, method: 'PATCH', body: { features_off: [] } });
  check(
    'all features again: People and Audit open',
    (await api('/users', { token: TL })).status === 200 &&
      (await api('/audit', { token: TL })).status === 200 &&
      (await api('/me', { token: TL })).data.user.perm_off === null,
  );
  await ok('deactivate Lina', `/users/${lim.id}`, { ...A, method: 'PATCH', body: { is_active: 0 } });
  await fails('providers cannot manage people', '/users', { token: T.pavan }, 403);
  const users = await ok('people list', '/users', { token: T.asha });
  check('list shows services per person', users.find(u => u.email === 'pavan@example.com')?.services?.includes('Electrical'));
  const audit = await ok('audit log', '/audit', { token: T.asha });
  check(
    'admin actions are audited',
    ['user.create', 'user.reset_password', 'service.create', 'sla.update'].every(a => audit.some(x => x.action === a)),
  );

  sec('Campus isolation');
  check(
    'Beta admin sees only Beta tickets',
    (await api('/tickets?status=all', { token: T.bina })).data.every(t => t.ticket_no === '0001' && t.service_code === 'GEN'),
  );
  await fails('Beta admin cannot open an Alpha ticket', `/tickets/${ids.t1}`, { token: T.bina }, 404);
  await fails('a provider cannot switch campus with the header', '/tickets', { token: T.pavan, tenant: beta.id }, 403);
  check('super admin can look into Beta', (await api('/services', { token: T.sa, tenant: beta.id })).data[0].code === 'GEN');
  const grp = await ok('group-wide report', '/group/report', { token: T.sa });
  check('group report has every campus', grp.length === 3 && ['ALPHA', 'BETA', 'GAMMA'].every(c => grp.some(g => g.code === c)));
  const repA = await ok('Alpha reports', '/reports?days=30', { token: T.asha });
  check('reports have counts and per-service rows', repA.counts.created_period >= 8 && repA.by_service.some(x => x.name === 'Electrical'));
  let last;
  for (let i = 0; i < 6; i++) last = await raise('beta', { service_id: gen.id, name: 'Lim', email: 'limit@example.com', subject: 'Many', location: 'x' });
  check('6th ticket in an hour from one email is rate-limited', last.status === 429);
  check(
    'deactivated campus hides its portal',
    (await api('/tenants/' + beta.id, { token: T.sa, method: 'PATCH', body: { is_active: 0 } })).status === 200 && (await api('/public/beta')).status === 404,
  );

  // ======================= G2. concurrent requests =======================
  sec('Concurrent requests');
  r = await raise('alpha', elecBody('Race', 'race@example.com'));
  const idR = (await q('SELECT id FROM tickets WHERE ticket_no=? AND tenant_id=?', r.data.ticket_no, alpha.id))[0].id;
  const before = (await api('/points', { token: T.pavan })).data.me;
  const both = await Promise.all(
    [1, 2].map(() => api(`/tickets/${idR}/status`, { method: 'POST', token: T.pavan, body: { to: 'closed', note: 'Double click' } })),
  );
  check(
    'two closes at once: one wins, the other gets 409',
    both
      .map(x => x.status)
      .sort()
      .join() === '200,409',
    both.map(x => x.status).join(),
  );
  check('…and points are awarded once', (await api('/points', { token: T.pavan })).data.me - before === both.find(x => x.status === 200)?.data.points);
  check(
    '…and one close event is recorded',
    (await q("SELECT count(*) n FROM ticket_events WHERE ticket_id=? AND event_type='status_changed'", idR))[0].n === 1,
  );

  // ======================= G3. start-up provisioning =======================
  sec('Start-up provisioning (provision/ files)');
  const PDIR = path.join(TMP, 'provision');
  fs.mkdirSync(PDIR, { recursive: true });
  fs.writeFileSync(
    path.join(PDIR, 'delta.json'),
    JSON.stringify({
      campus: { code: 'DELTA', name: 'Delta Campus', slug: 'delta' },
      services: [
        { code: 'DHELP', name: 'Delta help', form_schema: { form_type: 'general', fields: [] } },
        { code: 'DEXAM', name: 'Delta exams', form_schema: { form_type: 'student', fields: [] } },
        { code: 'bad code', name: 'Broken' },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(PDIR, 'delta.private.json'),
    JSON.stringify({
      campus: { code: 'DELTA' },
      people: [
        { name: 'Dev Provider', email: 'dev@example.com', phone: '9000000099' },
        { name: 'Esha Lead', email: 'esha@example.com' },
        { name: 'Pavan again', email: 'PAVAN@example.com' },
      ],
      assign: { DHELP: { providers: ['dev@example.com'], escalation: 'esha@example.com' }, DEXAM: { providers: ['dev@example.com', 'esha@example.com'] } },
      mail: { url: 'https://example.com/other-flow', key: 'another-key-0123456789', base: 'https://elsewhere.example.com' },
    }),
  );
  const mailBefore = (await api('/mail/config', { token: T.sa })).data;
  await stop();
  await start();
  const delta = (await q("SELECT id FROM tenants WHERE code='DELTA'"))[0];
  check('campus created from the file', !!delta && (await api('/public/delta')).data?.services.length === 2);
  const dsv = delta ? (await api('/services', { token: T.sa, tenant: delta.id })).data : [];
  check('services added; a bad one is skipped', dsv.length === 2 && !dsv.some(x => x.name === 'Broken'));
  check(
    'staff added as providers who must set a password',
    (await q("SELECT count(*) n FROM users WHERE email IN ('dev@example.com','esha@example.com') AND role='provider' AND must_change_pw=1"))[0].n === 2,
  );
  check(
    'an existing email is not duplicated or moved',
    (await q("SELECT count(*) n FROM users WHERE lower(email)='pavan@example.com'"))[0].n === 1 &&
      (await q("SELECT tenant_id FROM users WHERE lower(email)='pavan@example.com'"))[0].tenant_id === alpha.id,
  );
  check(
    'providers and escalation person assigned',
    dsv.find(x => x.code === 'DHELP')?.members[0]?.email === 'dev@example.com' &&
      dsv.find(x => x.code === 'DHELP')?.escalation_user?.name === 'Esha Lead' &&
      dsv.find(x => x.code === 'DEXAM')?.members.length === 2,
  );
  const mailAfter = (await api('/mail/config', { token: T.sa })).data;
  check(
    'an existing email connection is not overwritten by the file',
    mailAfter.url === mailBefore.url && mailAfter.base === mailBefore.base && mailAfter.key_masked === mailBefore.key_masked,
  );
  check(
    'invites are held, not sent',
    (await q("SELECT status FROM notifications WHERE template_key='invite' AND recipient IN ('dev@example.com','esha@example.com')")).every(
      n => n.status === 'logged',
    ),
  );
  const devWelcome = (await q("SELECT body FROM notifications WHERE template_key='invite' AND recipient='dev@example.com'"))[0];
  check('held welcome email lists the services the file assigned', devWelcome.body.includes(dsv.find(x => x.code === 'DHELP').name));
  const DT = { token: T.sa, tenant: delta.id },
    open1 = dsv.find(x => x.members.length < 2),
    full = dsv.find(x => x.members.length >= 2);
  const zed = await ok('add a provider with a service', '/users', {
    ...DT,
    method: 'POST',
    body: { name: 'Zed Provider', email: 'zed@example.com', role: 'provider', service_ids: [open1.id] },
  });
  check(
    'new provider is on the service and their welcome lists it',
    (await api('/services', DT)).data.find(x => x.id === open1.id).members.some(m => m.email === 'zed@example.com') &&
      (await q("SELECT body FROM notifications WHERE template_key='invite' AND recipient='zed@example.com'"))[0].body.includes(open1.name),
  );
  if (full)
    await ok('a third provider can join a team', '/users', {
      ...DT,
      method: 'POST',
      body: { name: 'Yan', email: 'yan@example.com', role: 'provider', service_ids: [full.id] },
    });
  await ok('deactivate the extra provider', `/users/${zed.id}`, { ...DT, method: 'PATCH', body: { is_active: 0 } });
  await ok('admin removes DEXAM’s providers', `/services/${dsv.find(x => x.code === 'DEXAM').id}/members`, {
    token: T.sa,
    tenant: delta.id,
    method: 'PUT',
    body: { user_ids: [] },
  });
  await ok('admin renames DHELP', `/services/${dsv.find(x => x.code === 'DHELP').id}`, {
    token: T.sa,
    tenant: delta.id,
    method: 'PATCH',
    body: { name: 'Delta helpdesk' },
  });
  await stop();
  await start();
  const dsv2 = (await api('/services', { token: T.sa, tenant: delta.id })).data;
  check(
    'restart: nothing duplicated, admin changes kept',
    dsv2.length === 2 &&
      dsv2.find(x => x.code === 'DHELP')?.name === 'Delta helpdesk' &&
      dsv2.find(x => x.code === 'DEXAM')?.members.length === 0 &&
      (await q("SELECT count(*) n FROM users WHERE email IN ('dev@example.com','esha@example.com')"))[0].n === 2,
  );
  check('provisioning is in the audit log', (await q("SELECT count(*) n FROM audit_logs WHERE action='provision'"))[0].n >= 1);
  fs.rmSync(PDIR, { recursive: true, force: true });

  sec('Daily ticket limit and report dates');
  await stop();
  await start(); // fresh hourly counters
  const day = async (email, type, n) => {
    let r;
    for (let i = 0; i < n; i++)
      r = await raise('alpha', { service_id: trans.id, name: 'Day', email, subject: 'Daily ' + i, location: 'Gate', requestor_type: type });
    return r;
  };
  check(
    'limits are on the SLA page: 5 a day, 9 for faculty',
    (await api('/sla', { token: T.asha })).data.daily_limits?.student === 5 && (await api('/sla', { token: T.asha })).data.daily_limits?.faculty === 9,
  );
  check('a student email raises 5 tickets today', (await day('stud@example.com', 'student', 5)).status === 200);
  const studMails = await q(
    "SELECT n.html FROM notifications n JOIN tickets t ON t.id=n.ticket_id WHERE n.template_key='created' AND n.recipient='stud@example.com' ORDER BY t.ticket_no",
  );
  check(
    'only the first ticket’s email links the requestor guide',
    studMails.length === 5 && studMails[0].html.includes('/guide/requestor.html') && studMails.slice(1).every(m => !m.html.includes('/guide/')),
    studMails.map(m => m.html.includes('/guide/')).join(','),
  );
  r = await day('stud@example.com', 'student', 1);
  check(
    '6th is refused with when they can raise again',
    r.status === 429 && r.error.code === 'DAILY_LIMIT' && /5 tickets a day/.test(r.error.message) && /after/.test(r.error.message),
    r.error?.message,
  );
  check('a faculty email raises 9 tickets today', (await day('fac@example.com', 'faculty', 9)).status === 200);
  r = await day('fac@example.com', 'faculty', 1);
  check('10th faculty ticket is refused', r.status === 429 && /9 tickets a day/.test(r.error.message), r.error?.message);
  const todayIST = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const repToday = await ok('report for a custom range (today)', `/reports?from=${todayIST}&to=${todayIST}`, { token: T.asha });
  check("custom range counts today's tickets", repToday.counts.created_period >= 14 && repToday.range.from < repToday.range.to);
  const repOld = await ok('report for an old range', '/reports?from=2020-01-01&to=2020-01-31', { token: T.asha });
  check('a range with no tickets shows zero', Number(repOld.counts.created_period) === 0 && repOld.daily.length === 0 && repOld.by_service.length === 0);
  await fails('From after To is refused', '/reports?from=2026-02-10&to=2026-02-01', { token: T.asha }, 400);

  sec('Raise form: who you are, questions to tick, Other');
  await stop();
  await start(); // fresh hourly counters
  const oth = await mkSvc(A, {
    code: 'HELP',
    name: 'Help desk',
    form_schema: {
      form_type: 'general',
      fields: [
        { label: 'What do you need help with?', type: 'select', required: true, options: ['Bus pass', 'Other'] },
        { label: 'Faculty name (if related)', type: 'short_text', required: false },
      ],
    },
  });
  const [qHelp, qFac] = (await api('/services', { token: T.asha })).data.find(x => x.code === 'HELP').form_schema.fields.map(f => f.key);
  const base = n => ({ service_id: oth.id, name: n, email: n.toLowerCase() + '@example.com', subject: 'Need help', location: 'Library' });
  r = await raise('alpha', { ...base('Opt'), description: '', form_data: { [qHelp]: 'Bus pass' } });
  check('description and unticked questions can be left empty', r.status === 200, r.error?.message);
  r = await raise('alpha', { ...base('Oth'), form_data: { [qHelp]: 'Other: Lost my ID card', [qFac]: '' } });
  check(
    '"Other" with typed words is accepted and saved',
    r.status === 200 && (await q("SELECT count(*) n FROM tickets WHERE service_id=? AND form_data LIKE '%Other: Lost my ID card%'", oth.id))[0].n === 1,
    r.error?.message,
  );
  r = await raise('alpha', { ...base('Bad'), form_data: { [qHelp]: 'Something else' } });
  check('an answer that is not an option is refused', r.status === 400);
  r = await raise('alpha', {
    service_id: exam.id,
    name: 'Prof Rao',
    email: 'prof.rao@example.com',
    subject: 'Exam duty',
    requestor_type: 'faculty',
    identifier: 'FAC9',
    department: 'Physio',
    form_data: { what_do_you_need: 'Results' },
  });
  check(
    'faculty on a student service give a faculty ID, not student details',
    r.status === 200 &&
      (await q("SELECT r.identifier, r.requestor_type FROM requestors r WHERE lower(r.email)='prof.rao@example.com'"))[0]?.identifier === 'FAC9',
    r.error?.message,
  );
  {
    // anyone can type Prof Rao's email: that report must not rename him or change his phone or ID on his older tickets
    const before = (await q("SELECT name, phone, identifier, requestor_type FROM requestors WHERE lower(email)='prof.rao@example.com'"))[0];
    const rr = await raise('alpha', {
      service_id: exam.id,
      name: 'Mallory Other',
      email: 'Prof.Rao@example.com',
      phone: '9111111111',
      subject: 'Exam duty again',
      requestor_type: 'faculty',
      identifier: 'FAC99',
      department: 'Other dept',
      form_data: { what_do_you_need: 'Results' },
    });
    const after = (await q("SELECT name, phone, identifier, requestor_type FROM requestors WHERE lower(email)='prof.rao@example.com'"))[0];
    check(
      "a report with someone's email keeps their name, phone, ID and type",
      rr.status === 200 && JSON.stringify(before) === JSON.stringify(after) && after.name === 'Prof Rao',
      JSON.stringify({ status: rr.status, err: rr.error, before, after }),
    );
    check(
      '…the new report keeps the name typed on it',
      (await q('SELECT name FROM ticket_requestors WHERE tenant_id=? AND ticket_no=?', alpha.id, rr.data?.ticket_no))[0]?.name === 'Mallory Other',
    );
  }
  r = await raise('alpha', {
    service_id: exam.id,
    name: 'Stu Dent',
    email: 'stu.dent@example.com',
    subject: 'Results',
    requestor_type: 'student',
    form_data: { what_do_you_need: 'Results' },
  });
  check(
    'a student on a student service still gives student details',
    r.status === 400 && /Student ID/.test(Object.values(r.error.details || {}).join(' ')),
    JSON.stringify(r.error),
  );
  check(
    'one plain line names every empty box, without the word required',
    /^Please fill in: .*Student ID.*Department/.test(r.error.message) && !/required|optional|mandatory/i.test(r.error.message),
    r.error.message,
  );
  r = await raise('alpha', { ...base('Nob'), subject: '' });
  check('a skipped subject is asked for in plain words', r.status === 400 && r.error.message === 'Please fill in the subject', r.error?.message);

  sec('Photos in every format');
  await stop();
  await start(); // fresh hourly counters
  const heicData = 'data:;base64,' + fs.readFileSync(HEIC_FILE).toString('base64'); // Chrome gives a HEIC file no type at all
  const attOf = async tok => q('SELECT * FROM attachments WHERE ticket_id=(SELECT id FROM tickets WHERE tracking_token=?) ORDER BY created_at', tok);
  r = await raise('alpha', {
    ...elecBody('Heic', 'heic@example.com'),
    files: [{ name: 'IMG20261029145618.heic', type: '', source: 'gallery', data: heicData }],
  });
  const hAtt = r.status === 200 ? (await attOf(r.data.tracking_token))[0] : null;
  check(
    'a HEIC photo is stored as a JPEG picture',
    hAtt?.mime_type === 'image/jpeg' && hAtt.file_name === 'IMG20261029145618.jpg' && hAtt.storage_key.endsWith('.jpg'),
    JSON.stringify(hAtt || r.error),
  );
  const hf = await fetch(`${APP}/api/files/${hAtt?.storage_key}`),
    hb = Buffer.from(await hf.arrayBuffer());
  check(
    'it is served as image/jpeg, never sniffed',
    hf.headers.get('content-type') === 'image/jpeg' && hf.headers.get('x-content-type-options') === 'nosniff' && hb[0] === 0xff && hb[1] === 0xd8,
  );
  r = await raise('alpha', {
    ...elecBody('Mislabel', 'mislabel@example.com'),
    files: [{ name: 'shot.heic', type: 'image/heic', source: 'gallery', data: PNG }],
  });
  check(
    'the bytes decide the type: a PNG named .heic stays a PNG',
    r.status === 200 && (await attOf(r.data.tracking_token))[0]?.mime_type === 'image/png',
    r.error?.message,
  );
  r = await raise('alpha', {
    ...elecBody('Fake', 'fake@example.com'),
    files: [
      {
        name: 'x.png',
        type: 'image/png',
        source: 'gallery',
        data: 'data:image/png;base64,' + Buffer.from('<html><script>alert(1)</script></html>').toString('base64'),
      },
    ],
  });
  check('a web page dressed up as a picture is refused', r.status === 400, r.error?.message);
  const pUrl = `${APP}/api/files/${hAtt?.storage_key}`,
    mailsOf = (key, id) => q('SELECT html, text_body FROM notifications WHERE template_key=? AND ticket_id=? ORDER BY created_at DESC', key, id);
  const hMail = (await mailsOf('created', hAtt?.ticket_id))[0];
  check(
    "the requestor's email shows the photo (and links it in the text version)",
    !!hMail && hMail.html.includes(`<img src="${pUrl}"`) && hMail.text_body.includes(pUrl),
  );
  check(
    "the providers' new-ticket email shows the photo",
    (await mailsOf('new_ticket', hAtt?.ticket_id)).some(m => m.html.includes(`<img src="${pUrl}"`)),
  );
  await ok('provider adds a note with a photo', `/tickets/${hAtt?.ticket_id}/notes`, {
    token: T.pavan,
    method: 'POST',
    body: { body: 'Fixed, see the photo', files: [{ name: 'after.heic', type: '', source: 'camera', data: heicData }] },
  });
  const after = (await q("SELECT storage_key FROM attachments WHERE ticket_id=? AND file_name='after.jpg'", hAtt?.ticket_id))[0];
  check(
    "the update email shows the provider's photo under that update",
    !!after && (await mailsOf('note', hAtt?.ticket_id))[0]?.html.includes(`<img src="${APP}/api/files/${after.storage_key}"`),
  );
  // a camera photo is stored without the place it was taken and the phone's details; the picture itself is untouched
  r = await raise('alpha', {
    ...elecBody('Gps', 'gps@example.com'),
    files: [{ name: 'IMG_2041.jpg', type: 'image/jpeg', source: 'camera', data: jpgData(cameraJpeg()) }],
  });
  const gAtt = r.status === 200 ? (await attOf(r.data.tracking_token))[0] : null,
    gb = gAtt ? fs.readFileSync(path.join(UPLOADS, gAtt.storage_key)) : Buffer.alloc(0);
  check(
    'a camera JPEG on a ticket loses its GPS, phone make, Photoshop block, comment and motion clip; it keeps its orientation and its picture',
    !!gAtt &&
      !hides(gb) &&
      gAtt.size_bytes === gb.length &&
      gb.includes(Buffer.from([0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 6])) &&
      Buffer.compare(jpeg.decode(gb).data, jpeg.decode(cameraJpeg()).data) === 0,
    JSON.stringify(gAtt || r.error),
  );
  const plainJ = Buffer.from(jpeg.encode({ data: Buffer.alloc(8 * 8 * 4, 90), width: 8, height: 8 }, 80).data),
    brokenJ = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff]), Buffer.alloc(20)]);
  check(
    'a JPEG with nothing hidden, a PNG and a brokenJ file come back exactly as they were; a photo the right way up keeps no Exif at all',
    jpegClean(plainJ) === plainJ &&
      jpegClean(Buffer.from(PNG.split(',')[1], 'base64')).equals(Buffer.from(PNG.split(',')[1], 'base64')) &&
      jpegClean(brokenJ) === brokenJ &&
      !jpegClean(cameraJpeg(1)).includes(Buffer.from('Exif', 'latin1')) &&
      jpegClean(jpegClean(cameraJpeg())).equals(jpegClean(cameraJpeg())),
  );
  // a HEIC photo stored before uploads were converted: turned into JPEG once, when the server starts
  const oldKey = crypto.randomBytes(18).toString('hex') + '.heic';
  fs.copyFileSync(HEIC_FILE, path.join(UPLOADS, oldKey));
  await q(
    "INSERT INTO attachments (id, tenant_id, ticket_id, uploaded_by_type, source, file_name, mime_type, size_bytes, storage_key, created_at) SELECT 'old-heic', tenant_id, id, 'requestor', 'gallery', 'IMG_OLD.heic', 'image/heic', 1, ?, created_at FROM tickets WHERE id=?",
    oldKey,
    hAtt?.ticket_id,
  );
  await stop();
  await start();
  let conv;
  for (let i = 0; i < 40 && conv?.mime_type !== 'image/jpeg'; i++) {
    await sleep(250);
    conv = (await q("SELECT * FROM attachments WHERE id='old-heic'"))[0];
  }
  check(
    'HEIC photos stored earlier become JPEG at start-up',
    conv?.mime_type === 'image/jpeg' &&
      conv.file_name === 'IMG_OLD.jpg' &&
      fs.existsSync(path.join(UPLOADS, conv.storage_key)) &&
      !fs.existsSync(path.join(UPLOADS, oldKey)),
    JSON.stringify(conv),
  );

  sec('ONE Desk Bot (answers from the app, by who is asking)');
  {
    const pb = q => api('/public/alpha/bot', { method: 'POST', body: { q } }),
      sb = (q, token) => api('/bot', { method: 'POST', token, body: { q } });
    let b = (await pb('hi')).data;
    check('requestor: a greeting with quick choices', /ONE Desk Bot/.test(b.text) && b.chips.includes('Track my ticket'));
    b = (await pb('status of ticket 0001')).data;
    check(
      'requestor: a ticket number gives its status, team and a link',
      /Ticket 0001 is/.test(b.text) && /Electrical/.test(b.text) && b.items[0].href === '#/d/alpha/track?no=0001' && !/r1@example\.com|Ria/.test(b.text),
      b.text,
    );
    check('requestor: no personal details of others (no requestor name or email)', !/@example\.com/.test(JSON.stringify(b)));
    check('requestor: by the number alone the bot gives no place and none of the replies', !/Room 214|Main block|Latest update/.test(b.text), b.text);
    b = (await pb('how do I raise a complaint?')).data;
    check('requestor: how to raise, with links to the form and the guide', /To raise a ticket/.test(b.text) && b.items.some(x => x.href === '#/d/alpha/raise'));
    b = (await pb('which teams can help')).data;
    check(
      'requestor: the campus teams, each linking to its form',
      b.items.some(x => x.href === '#/d/alpha/raise/ELEC'),
    );
    check('requestor: the daily limit from the campus settings', /5 tickets a day \(faculty 9/.test((await pb('daily limit')).data.text));
    check('requestor: an unknown ticket is said plainly', /couldn't find ticket 9999/.test((await pb('9999')).data.text));
    b = (await sb('overdue', T.pavan)).data;
    check(
      'provider: overdue lists only tickets in their services',
      b.items.every(x => /Electrical/.test(x.sub)),
      JSON.stringify(b.items.slice(0, 2)),
    );
    b = (await sb('my open tickets', T.pavan)).data;
    check('provider: open tickets, most urgent first, linking to each', /open ticket/.test(b.text) && b.items.every(x => x.href.startsWith('#/c/t/')));
    const examNo = (
      await q("SELECT t.ticket_no FROM tickets t JOIN services s ON s.id=t.service_id WHERE s.code='EXAM' AND t.tenant_id=? LIMIT 1", alpha.id)
    )[0]?.ticket_no;
    b = (await sb(`ticket ${examNo}`, T.pavan)).data;
    check("provider: another team's ticket is not shown", !!examNo && /not in your services/.test(b.text), b.text);
    check('provider: admin questions are for admins', /for admins/.test((await sb('services with no provider', T.pavan)).data.text));
    {
      const fp = (await api('/fair', { token: T.pavan })).data,
        fa = (await api('/fair', { token: T.asha })).data;
      check(
        'departments are ranked too, with points and the same four parts',
        Array.isArray(fp.departments) &&
          fp.departments.length > 0 &&
          fp.departments.every(d => typeof d.points === 'number' && ['pace', 'on_time', 'done_right', 'load'].every(k => typeof d.parts[k] === 'number')),
        JSON.stringify(fp.departments?.[0]),
      );
      check(
        'a provider sees the department ranking but not who is in each team',
        fp.departments.every(d => !('members' in d)),
      );
      check(
        "an admin sees each team's members and who is active",
        fa.departments.some(d => Array.isArray(d.members) && d.members.some(m => 'active' in m && 'closed' in m)),
      );
      check(
        'inside a team, people are ranked 1, 2, 3 … by Fair Score (unranked last)',
        fa.departments.every(d =>
          (d.members || []).every((m, i, a) =>
            m.rank == null ? a.slice(i).every(x => x.rank == null) : m.rank === i + 1 && (i === 0 || a[i - 1].score >= m.score),
          ),
        ),
      );
    }
    check(
      'provider: own Fair Score (or how many tickets are still needed)',
      /Fair Score is [\d.]+ \(rank \d+\)|closed tickets in \d+ days to be ranked/.test((await sb('my points', T.pavan)).data.text),
    );
    b = (await sb(`ticket ${examNo}`, T.asha)).data;
    check('admin: any ticket of the campus', new RegExp(`#${examNo}`).test(b.text) && /Raised by/.test(b.text), b.text);
    check("admin: today's summary for the campus", /Today at Alpha Campus: \d+ raised/.test((await sb("today's summary", T.asha)).data.text));
    check(
      'admin: provider workload',
      (await sb('provider workload', T.asha)).data.items.some(x => /Pavan/.test(x.title)),
    );
    check('the bot needs a sign-in for staff answers', (await api('/bot', { method: 'POST', body: { q: 'overdue' } })).status === 401);
  }

  sec('Same-day duplicate reports');
  {
    // its own block, so its names don't clash with the rest
    await stop();
    await start(); // fresh rate limits
    const { dayIn, normRoom } = await import('../src/lib/merge.js');
    const dup = (n, room = '203', extra = {}) =>
      raise('alpha', {
        ...elecBody(n, `${n.toLowerCase()}@dup.example.com`),
        ...extra,
        form_data: { loc_block: 'Hostel block', loc_floor: '2nd floor', loc_room: room, issue: 'Fan', ...extra.form_data },
      });
    const tk = async no => (await q('SELECT * FROM tickets WHERE tenant_id=? AND ticket_no=?', alpha.id, no))[0];
    check(
      'room numbers written any way are the same room',
      ['203', 'Room no. 203', '203 room', '#203'].every(x => normRoom(x) === '203'),
    );
    check(
      'the day turns at midnight IST: 11:58 pm and 12:02 am are different days',
      dayIn('Asia/Kolkata', '2026-10-30T18:28:00Z') === '2026-10-30' && dayIn('Asia/Kolkata', '2026-10-30T18:32:00Z') === '2026-10-31',
    );
    const d1 = (await dup('Dupa')).data;
    check(
      'the first report makes a ticket (1 affected, normal priority)',
      !d1.merged && d1.affected_count === 1 && (await tk(d1.ticket_no)).priority === 'medium',
      JSON.stringify(d1),
    );
    const d2 = (await dup('Dupb', 'Room no. 203')).data;
    const onT = async (x, no) =>
      (await q('SELECT ticket_id FROM ticket_requestors WHERE tenant_id=? AND ticket_no=?', alpha.id, x.ticket_no))[0]?.ticket_id === (await tk(no)).id; // a joiner's own number points at the shared ticket
    check(
      'a second report of the same spot and problem the same day joins it under its own number: 2 affected',
      d2.merged && d2.ticket_no !== d1.ticket_no && (await onT(d2, d1.ticket_no)) && d2.affected_count === 2 && (await tk(d1.ticket_no)).affected_count === 2,
      JSON.stringify(d2),
    );
    const d3 = (await dup('Dupc', '#203')).data,
      d4 = (await dup('Dupd', '203 room')).data;
    check(
      '"#203" and "203 room" join it too; 3+ affected makes it High',
      (await onT(d3, d1.ticket_no)) && (await onT(d4, d1.ticket_no)) && d4.affected_count === 4 && (await tk(d1.ticket_no)).priority === 'high',
    );
    const again = (await dup('Dupb', '203')).data;
    check(
      'the same person reporting twice is not counted twice (and keeps their number)',
      again.ticket_no === d2.ticket_no && (await onT(again, d1.ticket_no)) && (await tk(d1.ticket_no)).affected_count === 4,
      JSON.stringify(again),
    );
    check(
      "the joiner's email says how many others reported it",
      (await q("SELECT body FROM notifications WHERE template_key='created' AND recipient='dupb@dup.example.com'"))[0]?.body.includes(
        'Known issue: 1 other reported this too',
      ),
    );
    check('the ticket page shows how many reported it', (await api(`/public/alpha/tickets/${d1.ticket_no}`)).data.affected_count === 4);
    const other = (await dup('Dupe', '203', { form_data: { loc_block: 'Main block' } })).data;
    check('another building with the same room number is a new ticket', !other.merged && other.ticket_no !== d1.ticket_no);
    const light = (await dup('Dupf', '203', { form_data: { issue: 'Light' } })).data;
    check('same place, different problem is a new ticket', !light.merged && light.ticket_no !== d1.ticket_no);
    for (const n of ['Dupg', 'Duph', 'Dupi', 'Dupj', 'Dupk']) await dup(n);
    const t9 = await tk(d1.ticket_no);
    await dup('Dupl');
    const t10 = await tk(d1.ticket_no);
    check(
      'priority by people affected: 9 still High, 10 makes it Urgent',
      t9.affected_count === 9 && t9.priority === 'high' && t10.affected_count === 10 && t10.priority === 'critical',
      `${t9.affected_count}/${t9.priority} ${t10.affected_count}/${t10.priority}`,
    );
    const lt = await tk(light.ticket_no);
    await ok('provider sets a priority by hand', `/tickets/${lt.id}/priority`, { token: T.pavan, method: 'POST', body: { priority: 'low' } });
    for (const n of ['Dupm', 'Dupn', 'Dupo']) await dup(n, '203', { form_data: { issue: 'Light' } });
    check(
      'a priority the provider set is never changed by more reports',
      (await tk(light.ticket_no)).priority === 'low' && (await tk(light.ticket_no)).affected_count === 4,
    );
    // yesterday's ticket takes no reports after midnight
    const y = (await dup('Dupp', '404')).data;
    await q('UPDATE tickets SET created_date = created_date - 1 WHERE tenant_id=? AND ticket_no=?', alpha.id, y.ticket_no);
    const y2 = (await dup('Dupq', '404')).data;
    check("yesterday's ticket does not take today's report", !y2.merged && y2.ticket_no !== y.ticket_no);
    // a closed ticket takes no more reports
    const c1 = (await dup('Dupr', '505')).data;
    r = await act((await tk(c1.ticket_no)).id, { to: 'closed', note: 'Fixed' });
    const c2 = (await dup('Dups', '505')).data;
    check('a closed ticket does not take a new report', r.status === 200 && !c2.merged && c2.ticket_no !== c1.ticket_no, r.error?.message);
    // "Other": typed problems match when nearly identical (filler words dropped, pg_trgm similarity ≥ 0.85)
    const o1 = await raise('alpha', { ...base('Otha'), form_data: { [qHelp]: 'Other: Lost my ID card!!' } });
    const o2 = await raise('alpha', { ...base('Othb'), form_data: { [qHelp]: 'Other: water tap leaking' } });
    check(
      '"Other" problems: alike words join, different ones do not',
      o1.data?.merged && !o2.data?.merged,
      JSON.stringify([o1.data || o1.error, o2.data || o2.error]),
    );
    // 50 at once still make exactly one ticket
    const burst = await Promise.all(Array.from({ length: 50 }, (_, i) => dup(`Burst${i}`, '301')));
    const bt = await q("SELECT ticket_no, affected_count, priority FROM tickets WHERE tenant_id=? AND location_key='hostel block:301'", alpha.id);
    check(
      '50 reports at the same moment make exactly one ticket with 50 affected',
      burst.every(x => x.status === 200) && bt.length === 1 && bt[0].affected_count === 50 && bt[0].priority === 'critical',
      JSON.stringify({
        errors: burst
          .filter(x => x.status !== 200)
          .map(x => x.error?.message)
          .slice(0, 2),
        tickets: bt,
      }),
    );
    check(
      '…and 50 different numbers, each on that ticket',
      new Set(burst.map(x => x.data.ticket_no)).size === 50 &&
        (
          await q(
            'SELECT count(*)::int n FROM ticket_requestors WHERE ticket_id=(SELECT id FROM tickets WHERE tenant_id=? AND ticket_no=?) AND ticket_no IS NOT NULL',
            alpha.id,
            bt[0].ticket_no,
          )
        )[0].n === 50,
    );
    // one status change: one email to every requestor, each by name
    const big = await tk(d1.ticket_no);
    r = await act(big.id, { to: 'in_progress', note: 'Electrician on the way' });
    const sent = await q("SELECT recipient, body FROM notifications WHERE template_key='status_in_progress' AND ticket_id=?", big.id);
    check(
      'a status change emails all 10 requestors, each greeted by name',
      r.status === 200 &&
        sent.length === 10 &&
        new Set(sent.map(m => m.recipient)).size === 10 &&
        sent.some(m => m.recipient === 'dupb@dup.example.com' && /Hi Dupb/.test(m.body)),
      sent.length,
    );
    // closing can close the same problem's older tickets too
    const e1 = (await dup('Dupt', '606')).data;
    await q('UPDATE tickets SET created_date = created_date - 1 WHERE tenant_id=? AND ticket_no=?', alpha.id, e1.ticket_no);
    const e2 = (await dup('Dupu', '606')).data;
    r = await act((await tk(e2.ticket_no)).id, { to: 'closed', note: 'Rewired the room', close_earlier: true });
    const old = await tk(e1.ticket_no);
    check(
      'closing with "also close earlier" closes yesterday\'s ticket for the same spot and problem, and emails its requestor',
      r.status === 200 &&
        r.data.closed_earlier === 1 &&
        old.status === 'closed' &&
        (await q("SELECT 1 FROM notifications WHERE template_key='status_closed' AND ticket_id=? AND recipient='dupt@dup.example.com'", old.id)).length === 1,
      JSON.stringify(r.data || r.error),
    );
    // confirm mode: the person is asked first
    await ok('super admin switches to confirm mode', '/merge-mode', { token: T.sa, tenant: alpha.id, method: 'PUT', body: { mode: 'confirm' } });
    await fails('a tenant admin cannot switch it', '/merge-mode', { token: T.asha, method: 'PUT', body: { mode: 'silent' } }, 403);
    const ask = await dup('Dupv', '301');
    check(
      'confirm mode: a match is offered first ("Same issue?")',
      ask.status === 409 && ask.error.code === 'POSSIBLE_DUPLICATE' && ask.error.details.affected_count === 50,
      JSON.stringify(ask.error),
    );
    check(
      "I4: …naming how many reported it and the problem, never that ticket's number or subject",
      !('ticket_no' in ask.error.details) &&
        !('subject' in ask.error.details) &&
        ask.error.details.problem === 'Fan' &&
        !new RegExp(`\\b${bt[0].ticket_no}\\b`).test(JSON.stringify(ask.error)) &&
        /already reported here today \(50 people\)/.test(ask.error.message),
      JSON.stringify(ask.error),
    );
    const no = (await dup('Dupv', '301', { merge: 'no' })).data,
      yes = (await dup('Dupw', '301', { merge: 'yes' })).data;
    check(
      '"No, raise new" makes a separate ticket marked not merged; "Yes, add me" joins',
      !no.merged && (await tk(no.ticket_no)).not_merged === 1 && yes.merged && yes.ticket_no !== bt[0].ticket_no && (await onT(yes, bt[0].ticket_no)),
    );
    await ok('back to silent mode', '/merge-mode', { token: T.sa, tenant: alpha.id, method: 'PUT', body: { mode: 'silent' } });
    const rep = (await api('/reports?days=1', { token: T.asha })).data,
      row = rep.by_location.find(x => x.location === 'Hostel block · 2nd floor · 301');
    check(
      'reports: students affected in total and per place',
      rep.affected >= 70 && row?.affected === 52 && row.tickets === 2,
      JSON.stringify({ affected: rep.affected, row }),
    );
    check(
      'CSV export has the number affected',
      (await (await fetch(`${API}/tickets.csv`, { headers: { authorization: 'Bearer ' + T.asha } })).text()).split('\r\n')[0].includes('"People affected"'),
    );
  }

  sec('Own numbers on a shared ticket');
  {
    await stop();
    await start(); // fresh rate limits
    const { stripFiller, SIMILARITY_STRICT, similarity } = await import('../src/lib/merge.js');
    const oth = (await q("SELECT id FROM services WHERE code='HELP'"))[0],
      qHelp = (await api('/services', { token: T.asha })).data.find(x => x.code === 'HELP').form_schema.fields[0].key;
    const base = n => ({ service_id: oth.id, name: n, email: n.toLowerCase() + '@example.com', subject: 'Need help', location: 'Library' });
    check(
      'filler words go, "not" stays',
      stripFiller('The fan is not working, please') === 'fan not working' && stripFiller('fan not working') === 'fan not working',
    );
    check(
      '"fan not working" vs "fan is not working" is identical once stripped',
      similarity(stripFiller('fan not working'), stripFiller('fan is not working')) === 1,
    );
    check(
      '"fan not working" vs "fan making noise" is well under the bar',
      similarity(stripFiller('fan not working'), stripFiller('fan making noise')) < SIMILARITY_STRICT - 0.2,
    );
    const s1 = (await raise('alpha', { ...base('Stra'), form_data: { [qHelp]: 'Other: Projector is not turning on' } })).data;
    const s2 = (await raise('alpha', { ...base('Strb'), form_data: { [qHelp]: 'Other: projector not turning on!!' } })).data;
    const s3 = (await raise('alpha', { ...base('Strc'), form_data: { [qHelp]: 'Other: projector remote missing' } })).data;
    check('nearly identical "Other" text joins; a different problem in the same place does not', s2.merged && !s3.merged, JSON.stringify([s1, s2, s3]));
    const cols = (await q("SELECT column_name c FROM information_schema.columns WHERE table_name='ticket_requestors'")).map(x => x.c);
    check(
      'ticket_requestors carries number, token and complaint',
      ['tenant_id', 'ticket_no', 'tracking_token', 'subject', 'description', 'form_data', 'detached_at', 'detached_to'].every(c => cols.includes(c)),
    );
    const firstRows = await q(
      'SELECT count(*)::int n FROM ticket_requestors r JOIN tickets t ON t.id=r.ticket_id WHERE r.is_first=1 AND (r.ticket_no IS DISTINCT FROM t.ticket_no OR r.tenant_id IS NULL)',
    );
    check('every first requestor row carries its ticket number', firstRows[0].n === 0);
    const own = async (n, extra = {}) =>
      (
        await raise('alpha', {
          ...elecBody(n, `${n.toLowerCase()}@own.example.com`),
          form_data: { loc_block: 'Science block', loc_floor: '1st floor', loc_room: '101', issue: 'Fan' },
          ...extra,
        })
      ).data;
    const a1 = await own('Owna'),
      a2 = await own('Ownb'),
      a3 = await own('Ownc');
    check(
      'the first report keeps its number; each joiner gets the next number, not the shared one',
      !a1.merged &&
        a2.merged &&
        a3.merged &&
        a2.ticket_no !== a1.ticket_no &&
        a3.ticket_no !== a2.ticket_no &&
        a2.tracking_token &&
        a2.tracking_token !== a1.tracking_token,
      JSON.stringify([a1, a2, a3]),
    );
    const rows = await q(
      'SELECT ticket_no, is_first, description FROM ticket_requestors WHERE ticket_id=(SELECT id FROM tickets WHERE tenant_id=? AND ticket_no=?) ORDER BY raised_at',
      alpha.id,
      a1.ticket_no,
    );
    check(
      'three rows on one ticket, each with its own number and complaint',
      rows.length === 3 &&
        rows.map(r => r.ticket_no).join() === [a1, a2, a3].map(x => x.ticket_no).join() &&
        rows.every(r => r.description === 'Something is broken.'),
    );
    const again = await own('Ownb');
    check(
      'the same person reporting again gets the number they already have, no new one',
      again.ticket_no === a2.ticket_no &&
        (await q('SELECT last_number FROM ticket_counters WHERE tenant_id=?', alpha.id))[0].last_number === Number(a3.ticket_no),
    );
    check(
      "the joiner's email carries their own number and link",
      (await q("SELECT subject, body FROM notifications WHERE template_key='created' AND recipient='ownb@own.example.com'"))[0]?.subject.includes(
        `[${a2.ticket_no}]`,
      ) &&
        (await q("SELECT body FROM notifications WHERE template_key='created' AND recipient='ownb@own.example.com'"))[0].body.includes(
          `/t/${a2.ticket_no}?k=${a2.tracking_token}`,
        ),
    );
    const burst = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        own(`Many${i}`, { form_data: { loc_block: 'Science block', loc_floor: '1st floor', loc_room: '150', issue: 'Light' } }),
      ),
    );
    check(
      '50 at once: one ticket, 50 different numbers',
      new Set(burst.map(x => x.ticket_no)).size === 50 &&
        (await q("SELECT count(*)::int n FROM tickets WHERE tenant_id=? AND location_key='science block:150'", alpha.id))[0].n === 1,
    );
    const tk = async no => (await q('SELECT * FROM tickets WHERE tenant_id=? AND ticket_no=?', alpha.id, no))[0];
    const shared = await tk(a1.ticket_no);
    r = await act(shared.id, { to: 'in_progress', note: 'Electrician on the way' });
    const mails = await q(
      "SELECT recipient, subject, body FROM notifications WHERE template_key='status_in_progress' AND ticket_id=? ORDER BY recipient",
      shared.id,
    );
    check(
      'one status change: three emails, each under its own number',
      r.status === 200 &&
        mails.length === 3 &&
        mails.find(m => m.recipient === 'ownb@own.example.com')?.subject.includes(`[${a2.ticket_no}]`) &&
        mails.find(m => m.recipient === 'ownc@own.example.com')?.subject.includes(`[${a3.ticket_no}]`),
    );
    check("a joiner's email never carries the first student's name", !mails.find(m => m.recipient === 'ownb@own.example.com').body.includes('Owna'));
    const strMail = async to => (await q("SELECT text_body FROM notifications WHERE template_key='created' AND recipient=?", to))[0]?.text_body || '';
    const stra = await strMail('stra@example.com'),
      strb = await strMail('strb@example.com');
    check(
      "a joiner's email lists their own form answer, not the first student's",
      strb.includes('projector not turning on!!') && !strb.includes('Projector is not turning on') && stra.includes('Projector is not turning on'),
      strb,
    );
    await run("UPDATE ticket_requestors SET raised_at='2026-01-05T06:30:00.000Z' WHERE tenant_id=? AND ticket_no=?", alpha.id, a2.ticket_no);
    r = await act(shared.id, { to: 'closed', note: 'Rewired the fan' });
    const closedB =
      (await q("SELECT text_body FROM notifications WHERE template_key='status_closed' AND recipient='ownb@own.example.com'"))[0]?.text_body || '';
    check("a joiner's details say when they reported it", r.status === 200 && closedB.includes('Raised on: 5 Jan 2026, 12:00 pm'), closedB);
    r = await api(`/public/alpha/tickets/${a1.ticket_no}/reopen`, { method: 'POST', body: { reason: 'Still sparking near the switch' } });
    const acc = await api(`/tickets/${shared.id}/reopen-request`, {
      token: T.pavan,
      method: 'POST',
      body: { decision: 'accept', note: 'We will look again', approved: true },
    });
    const reo = async to => (await q("SELECT text_body FROM notifications WHERE template_key='reopen_accepted' AND recipient=?", to))[0]?.text_body || '';
    const reoA = await reo('owna@own.example.com'),
      reoB = await reo('ownb@own.example.com');
    check(
      "after the first student reopens, the joiner's timeline says Reopened, without their name or words",
      r.status === 200 && acc.status === 200 && reoB.includes('Reopened') && !reoB.includes('Owna') && !reoB.includes('Still sparking'),
      reoB,
    );
    check('the first student still sees their own reopen reason', reoA.includes('Still sparking near the switch'), reoA);
    r = await act(shared.id, { to: 'in_progress', note: 'Looking again' }); // the reopen above left it open
    const pageB = (await api(`/public/alpha/tickets/${a2.ticket_no}`)).data,
      pageA = (await api(`/public/alpha/tickets/${a1.ticket_no}`)).data;
    check(
      "a joiner's number opens the shared ticket under their own number, with their own complaint",
      pageB.ticket_no === a2.ticket_no &&
        pageB.status === 'in_progress' &&
        pageB.affected_count === 3 &&
        pageB.mine?.description === 'Something is broken.' &&
        pageA.mine == null,
    );
    await ok('the joiner adds a note from their page', `/public/alpha/tickets/${a2.ticket_no}/notes`, {
      method: 'POST',
      body: { body: 'Still not working at 2 pm' },
    });
    const pA = (await api(`/public/alpha/tickets/${a1.ticket_no}`)).data,
      pB = (await api(`/public/alpha/tickets/${a2.ticket_no}`)).data,
      pC = (await api(`/public/alpha/tickets/${a3.ticket_no}`)).data;
    check(
      'the note shows on their page only; staff updates show on all three',
      pB.events.some(e => e.body === 'Still not working at 2 pm') &&
        !pA.events.some(e => e.body === 'Still not working at 2 pm') &&
        !pC.events.some(e => e.body === 'Still not working at 2 pm') &&
        [pA, pB, pC].every(p => p.events.some(e => e.body?.startsWith('Electrician on the way'))),
    );
    check(
      'the provider sees the note with the student and their number',
      (await api(`/tickets/${shared.id}`, { token: T.pavan })).data.events.some(e => e.body === 'Still not working at 2 pm' && e.actor_name === 'Ownb'),
    );
    r = await act(shared.id, { to: 'closed', note: 'Fixed' });
    const closedMails = await q(
      "SELECT recipient, text_body body FROM notifications WHERE template_key='status_closed' AND ticket_id=? ORDER BY created_at DESC",
      shared.id,
    ); // newest first (it was closed once before); the text as sent, not the template
    check(
      "the closed email to the first student does not carry the joiner's note",
      !closedMails.find(m => m.recipient === 'owna@own.example.com').body.includes('Still not working') &&
        closedMails.find(m => m.recipient === 'ownb@own.example.com').body.includes('Still not working'),
    );
    check(
      'the bot answers a joiner number with that number',
      (await api('/public/alpha/bot', { method: 'POST', body: { q: a2.ticket_no } })).data.text.startsWith(`Ticket ${a2.ticket_no}`),
    );
    ids.joinerNo = a2.ticket_no;
    ids.closedId = shared.id; // for the Chrome screens (the shared ticket ends closed: no Split out there)
    // a joiner's page never carries the first student's name, complaint or photos
    const hopForm = { loc_block: 'Science block', loc_floor: '1st floor', loc_room: '170', issue: 'Fan' };
    const h1 = await own('Hopa', {
      form_data: hopForm,
      description: 'Sparks from the socket',
      files: [{ name: 'spark.png', type: 'image/png', source: 'camera', data: PNG }],
    });
    const h2 = await own('Hopb', { form_data: hopForm, description: 'Socket smells burnt' });
    const ph1 = (await api(`/public/alpha/tickets/${h1.ticket_no}`)).data,
      ph2 = (await api(`/public/alpha/tickets/${h2.ticket_no}`)).data,
      sph2 = JSON.stringify(ph2);
    check(
      "a joiner's page omits the first student's name, complaint and photos",
      h2.merged &&
        ph2.mine?.description === 'Socket smells burnt' &&
        !sph2.includes('Hopa') &&
        !sph2.includes('Sparks from the socket') &&
        ph2.events.find(e => e.event_type === 'created')?.files.length === 0 &&
        ph1.events.find(e => e.event_type === 'created')?.files.length === 1,
      sph2.slice(0, 600),
    );
    r = await api(`/public/alpha/tickets/${a2.ticket_no}/reopen`, { method: 'POST', body: { reason: 'Fan stopped again tonight' } });
    const reqEv = (await api(`/tickets/${shared.id}`, { token: T.pavan })).data.events.find(
      e => e.event_type === 'reopen_requested' && e.body === 'Fan stopped again tonight',
    );
    const rowB = (await q('SELECT id FROM ticket_requestors WHERE tenant_id=? AND ticket_no=?', alpha.id, a2.ticket_no))[0];
    const rA = (await api(`/public/alpha/tickets/${a1.ticket_no}`)).data,
      rB = (await api(`/public/alpha/tickets/${a2.ticket_no}`)).data;
    check(
      'a joiner asks to reopen from their page: under their own row, seen by the provider and on their page only',
      r.status === 200 &&
        reqEv?.actor_name === 'Ownb' &&
        JSON.parse(reqEv.meta).requestor_row === rowB.id &&
        rB.events.some(e => e.body === 'Fan stopped again tonight') &&
        !rA.events.some(e => e.body === 'Fan stopped again tonight') &&
        !!rA.reopen_request,
      r.error?.message || JSON.stringify(reqEv),
    );
    // a ticket joined into another (Task 7 will set joined_into; here it is set by hand): h → g → the shared ticket. Ownc is on g and on the shared ticket.
    const g = await own('Ownc', { form_data: { ...hopForm, loc_room: '171' } }),
      hT = await tk(h1.ticket_no),
      gT = await tk(g.ticket_no);
    await run('UPDATE tickets SET joined_into=? WHERE id=?', gT.id, hT.id);
    await run('UPDATE tickets SET joined_into=? WHERE id=?', shared.id, gT.id);
    const viaG = (await api(`/public/alpha/tickets/${g.ticket_no}`)).data,
      viaH1 = (await api(`/public/alpha/tickets/${h1.ticket_no}`)).data,
      viaH2 = (await api(`/public/alpha/tickets/${h2.ticket_no}`)).data;
    const others = /Still not working|Fan stopped again|Still sparking|Owna|Ownb|Hopa|Hopb/;
    check(
      'a joined-away number opens the ticket it went into, as the same person there, under the number opened',
      !g.merged &&
        viaG.ticket_no === g.ticket_no &&
        viaG.status === 'closed' &&
        viaG.mine?.description === 'Something is broken.' &&
        !others.test(JSON.stringify(viaG.events)),
      JSON.stringify(viaG).slice(0, 600),
    );
    check(
      "two hops on, someone not on that ticket sees the team's updates and their own complaint only, never another student's",
      [
        [viaH1, h1, 'Sparks from the socket'],
        [viaH2, h2, 'Socket smells burnt'],
      ].every(
        ([p, n, d]) =>
          p.ticket_no === n.ticket_no &&
          p.mine?.description === d &&
          !others.test(JSON.stringify(p.events)) &&
          !/Ownc/.test(JSON.stringify(p)) &&
          p.events.some(e => e.body?.startsWith('Electrician on the way')),
      ),
      JSON.stringify([viaH1, viaH2]).slice(0, 800),
    );
    await fails(
      'someone not on the ticket it went into cannot add a note there',
      `/public/alpha/tickets/${h2.ticket_no}/notes`,
      { method: 'POST', body: { body: 'Anyone?' } },
      409,
    );
    await run('UPDATE tickets SET joined_into=NULL WHERE id IN (?, ?)', hT.id, gT.id); // the rest of the suite sees ordinary tickets
    ids.sharedId = hT.id; // the Chrome screens' live shared ticket (Hopa first, Hopb joined): the Fan one above is closed, so it shows no Split out
    // a provider joins another ticket for the same room and service into this one: students keep their numbers, the joined ticket counts nowhere
    const j1 = await own('Joina', { form_data: { loc_block: 'Science block', loc_floor: '1st floor', loc_room: '202', issue: 'Fan' } }); // Fan and Light: two problems in one room, two tickets
    const j2 = await own('Joinb', {
      form_data: { loc_block: 'Science block', loc_floor: '1st floor', loc_room: '202', issue: 'Light' },
      files: [{ name: 'light.png', type: 'image/png', source: 'camera', data: PNG }],
    }); // Joinb stays on it: their photo goes under the summary
    const j3 = await own('Joinc', { form_data: { loc_block: 'Science block', loc_floor: '1st floor', loc_room: '202', issue: 'Light' } }); // joins j2
    const other = await own('Joind', { form_data: { loc_block: 'Science block', loc_floor: '1st floor', loc_room: '203', issue: 'Light' } });
    const t1 = await tk(j1.ticket_no),
      t2 = await tk(j2.ticket_no);
    await fails(
      'join refuses a different room',
      `/tickets/${t1.id}/join`,
      { token: T.pavan, method: 'POST', body: { ticket_no: other.ticket_no } },
      400,
      'Different room',
    );
    const help = (await raise('alpha', { ...base('Joinx'), form_data: { [qHelp]: 'Other: join test across teams' } })).data;
    await fails(
      'join refuses another service',
      `/tickets/${t1.id}/join`,
      { token: T.pavan, method: 'POST', body: { ticket_no: help.ticket_no } },
      400,
      'Different service',
    );
    const jg = await own('Joing', { form_data: { loc_block: 'Science block', loc_floor: '1st floor', loc_room: '204', issue: 'Light' } }),
      tg = await tk(jg.ticket_no);
    await run('UPDATE tickets SET location_key=NULL WHERE id=?', tg.id); // a ticket with no place (as a general form gives)
    await fails(
      'join refuses when this ticket has no place',
      `/tickets/${tg.id}/join`,
      { token: T.pavan, method: 'POST', body: { ticket_no: other.ticket_no } },
      400,
      'No place on this ticket',
    );
    await fails(
      'join refuses when that ticket has no place',
      `/tickets/${t1.id}/join`,
      { token: T.pavan, method: 'POST', body: { ticket_no: jg.ticket_no } },
      400,
      'No place on that ticket',
    );
    await fails('join refuses itself', `/tickets/${t1.id}/join`, { token: T.pavan, method: 'POST', body: { ticket_no: j1.ticket_no } }, 400);
    const both = await own('Joinb', { form_data: { loc_block: 'Science block', loc_floor: '1st floor', loc_room: '202', issue: 'Fan' } });
    check('Joinb reports on both tickets (already on the survivor)', both.merged);
    const closedBefore = (await api('/reports?days=1', { token: T.asha })).data.counts.closed_period;
    const jr = await ok('provider joins the Light ticket into the Fan ticket (same room, same service)', `/tickets/${t1.id}/join`, {
      token: T.pavan,
      method: 'POST',
      body: { ticket_no: j2.ticket_no },
    });
    const t1b = await tk(j1.ticket_no),
      t2b = await tk(j2.ticket_no);
    check(
      'people moved, one row per person, count and priority recomputed',
      jr.moved === 1 &&
        t1b.affected_count === 3 &&
        t1b.priority === 'high' &&
        (await q('SELECT count(*)::int n FROM ticket_requestors WHERE ticket_id=? AND contact=?', t1.id, 'joinb@own.example.com'))[0].n === 1,
    );
    check(
      'the joined ticket is closed with no closer, pointing at the survivor',
      t2b.status === 'closed' && t2b.closed_by === null && t2b.joined_into === t1.id,
    );
    check(
      '…through no close path: no closed email, no points',
      (await q("SELECT count(*)::int n FROM notifications WHERE ticket_id=? AND template_key='status_closed'", t2.id))[0].n === 0 &&
        (await q('SELECT count(*)::int n FROM provider_points WHERE ticket_id=?', t2.id))[0].n === 0,
    );
    const jev = (await q("SELECT id FROM ticket_events WHERE ticket_id=? AND event_type='joined' ORDER BY id DESC LIMIT 1", t1.id))[0],
      lp = (await q("SELECT ticket_id, event_id FROM attachments WHERE file_name='light.png' AND ticket_id IN (?, ?)", t1.id, t2.id))[0];
    check(
      "the joined ticket's other photos move to the survivor, under the summary event",
      lp?.ticket_id === t1.id && lp?.event_id === jev?.id,
      JSON.stringify([lp, jev]),
    );
    const jcMail = (await q("SELECT text_body FROM notifications WHERE template_key='joined_into' AND recipient='joinc@own.example.com'"))[0]?.text_body || '';
    const otherNos = [j1, j2, other, both].map(x => x.ticket_no).filter(n => n !== j3.ticket_no); // a number alone opens that ticket's page: a requestor's email carries their own only
    check(
      "the moved student's email carries their own number only and names no other student",
      jcMail.includes(`Your ticket ${j3.ticket_no} reports the same problem`) &&
        !otherNos.some(n => new RegExp(`\\b${n}\\b`).test(jcMail)) &&
        !/Joina|Joinb|Joind/.test(jcMail),
      jcMail,
    );
    check(
      'the moved student is emailed once, under their own number',
      (await q("SELECT count(*)::int n FROM notifications WHERE template_key='joined_into' AND recipient='joinc@own.example.com'"))[0].n === 1 &&
        (await q("SELECT subject FROM notifications WHERE template_key='joined_into' AND recipient='joinc@own.example.com'"))[0].subject.includes(
          `[${j3.ticket_no}]`,
        ),
    );
    const oldPage = (await api(`/public/alpha/tickets/${j2.ticket_no}`)).data;
    check(
      "the joined ticket's number opens the survivor under that number, with that person's own complaint",
      oldPage.ticket_no === j2.ticket_no &&
        oldPage.affected_count === 3 &&
        oldPage.subject === 'Ticket from Joinb' &&
        !JSON.stringify(oldPage).includes('Joina'),
      JSON.stringify(oldPage).slice(0, 600),
    );
    const j5 = await own('Joine', {
      form_data: { loc_block: 'Science block', loc_floor: '1st floor', loc_room: '202', issue: 'Light' },
      description: 'Tube light flickers',
      files: [{ name: 'tube.png', type: 'image/png', source: 'camera', data: PNG }],
    }); // a new Light ticket (the old one is closed)
    const jr5 = await ok('a ticket whose first student is not on the survivor joins too', `/tickets/${t1.id}/join`, {
      token: T.pavan,
      method: 'POST',
      body: { ticket_no: j5.ticket_no },
    });
    const p5 = (await api(`/public/alpha/tickets/${j5.ticket_no}`)).data;
    check(
      'its first student moves, and their number opens the survivor as them, with their own photo',
      !j5.merged &&
        jr5.moved === 1 &&
        p5.ticket_no === j5.ticket_no &&
        p5.affected_count === 4 &&
        p5.mine?.description === 'Tube light flickers' &&
        p5.mine?.files.length === 1,
      JSON.stringify(p5).slice(0, 600),
    );
    const j6 = await own('Joinf', { form_data: { loc_block: 'Science block', loc_floor: '1st floor', loc_room: '202', issue: 'Light' } }),
      t6 = await tk(j6.ticket_no);
    await run('UPDATE tickets SET created_date=created_date - 1 WHERE id=?', t6.id); // raised yesterday: a provider may join across days
    const jr6 = await ok('a ticket from another day joins too', `/tickets/${t1.id}/join`, {
      token: T.pavan,
      method: 'POST',
      body: { ticket_no: j6.ticket_no },
    });
    ids.joinedId = t2.id; // the Chrome screens' joined ticket: banner, no update form
    check('…its student moves', jr6.moved === 1 && (await tk(j6.ticket_no)).joined_into === t1.id);
    await fails(
      'a ticket already joined cannot be joined again',
      `/tickets/${t1.id}/join`,
      { token: T.pavan, method: 'POST', body: { ticket_no: j2.ticket_no } },
      400,
      `already joined into #${j1.ticket_no}`,
    );
    check(
      'the joined ticket is out of the list, the CSV and the reports',
      !(await api('/tickets?status=closed', { token: T.pavan })).data.some(x => x.id === t2.id) &&
        !(await (await fetch(`${API}/tickets.csv?status=all`, { headers: { authorization: 'Bearer ' + T.pavan } })).text()).includes(`"${j2.ticket_no}"`) &&
        (await api('/reports?days=1', { token: T.asha })).data.counts.closed_period === closedBefore,
    );
    check(
      'the provider sees every complaint on the survivor',
      (await api(`/tickets/${t1.id}`, { token: T.pavan })).data.events.some(e => e.event_type === 'joined' && e.body.includes(`#${j2.ticket_no}`)),
    );
    // a provider splits a student out: they keep their number and token and get a ticket of their own, its clock starting now.
    // t1 holds five people here (Joina first, Joinb and Joinc on numbers of their own, Joine and Joinf whose numbers were the tickets joined in) at High.
    const rowC = (await q('SELECT id FROM ticket_requestors WHERE ticket_no=?', j3.ticket_no))[0];
    await fails(
      'the first requester cannot be split out',
      `/tickets/${t1.id}/requestors/${(await q('SELECT id FROM ticket_requestors WHERE ticket_id=? AND is_first=1', t1.id))[0].id}/split`,
      { token: T.pavan, method: 'POST', body: {} },
      400,
      'first',
    );
    await fails(
      'a closed ticket cannot split anyone out',
      `/tickets/${shared.id}/requestors/${rowB.id}/split`,
      { token: T.pavan, method: 'POST', body: {} },
      400,
      'closed',
    );
    const sp = await ok('provider splits Joinc out', `/tickets/${t1.id}/requestors/${rowC.id}/split`, {
      token: T.pavan,
      method: 'POST',
      body: { note: 'Different fixture' },
    });
    const nt = await tk(j3.ticket_no),
      t1c = await tk(j1.ticket_no);
    check(
      'the new ticket keeps the number and token, starts its clock now, and the old one drops to 4',
      sp.ticket_no === j3.ticket_no &&
        nt.id === sp.ticket_id &&
        nt.tracking_token === j3.tracking_token &&
        nt.status === 'open' &&
        nt.created_at > t1.created_at &&
        nt.due_at > nt.created_at &&
        nt.affected_count === 1 &&
        t1c.affected_count === 4 &&
        t1c.priority === 'high',
      JSON.stringify([sp, nt?.tracking_token === j3.tracking_token, t1c.affected_count, t1c.priority]),
    );
    const spMail = (await q("SELECT text_body FROM notifications WHERE template_key='split_out' AND recipient='joinc@own.example.com'"))[0]?.text_body || '';
    check(
      'the student is emailed and their page now shows the new ticket',
      (await q("SELECT 1 FROM notifications WHERE template_key='split_out' AND recipient='joinc@own.example.com'")).length === 1 &&
        (await api(`/public/alpha/tickets/${j3.ticket_no}`)).data.affected_count === 1,
    );
    check(
      "the split student's email carries their own number only, never the old ticket's",
      new RegExp(`\\b${j3.ticket_no}\\b`).test(spMail) &&
        !otherNos.some(n => new RegExp(`\\b${n}\\b`).test(spMail)) &&
        spMail.includes('Different fixture') &&
        !/Joina|Joinb|Joind/.test(spMail),
      spMail,
    );
    check(
      'both tickets record the split, the photos follow, and no new-ticket email goes to the providers',
      (await q("SELECT 1 FROM ticket_events WHERE ticket_id=? AND event_type='split_out'", t1.id)).length === 1 &&
        (e =>
          JSON.parse(e?.meta || '{}').split_from === j1.ticket_no &&
          e.body.startsWith('Split out of a shared ticket; first reported') &&
          e.body.includes('Different fixture'))((await q("SELECT body, meta FROM ticket_events WHERE ticket_id=? AND event_type='created'", nt.id))[0]) &&
        (await q("SELECT 1 FROM notifications WHERE ticket_id=? AND template_key='new_ticket'", nt.id)).length === 0 &&
        (await q("SELECT 1 FROM audit_logs WHERE action='ticket.split' AND entity_id=?", t1.id)).length === 1,
    );
    check(
      "the student's page shows no other ticket's number either",
      (sp3 => !otherNos.some(n => new RegExp(`\\b${n}\\b`).test(sp3)))(JSON.stringify((await api(`/public/alpha/tickets/${j3.ticket_no}`)).data)),
    );
    await fails(
      'a split-out row cannot be split again',
      `/tickets/${t1.id}/requestors/${rowC.id}/split`,
      { token: T.pavan, method: 'POST', body: {} },
      400,
      'Already',
    );
    // the split ticket joined back: the student moves with their own number and token (never the survivor's), and can be split out again
    await ok('the split ticket is joined back into the shared one', `/tickets/${t1.id}/join`, {
      token: T.pavan,
      method: 'POST',
      body: { ticket_no: j3.ticket_no },
    });
    const backRow = (await q("SELECT * FROM ticket_requestors WHERE ticket_id=? AND contact='joinc@own.example.com' AND detached_at IS NULL", t1.id))[0];
    check(
      'the moved row carries their own number and token',
      backRow?.ticket_no === j3.ticket_no && backRow?.tracking_token === j3.tracking_token && !backRow.is_first,
      JSON.stringify(backRow),
    );
    const backMail =
      (
        await q("SELECT text_body FROM notifications WHERE template_key='joined_into' AND recipient='joinc@own.example.com' ORDER BY created_at DESC LIMIT 1")
      )[0]?.text_body || '';
    check(
      "their join email carries only their number and their own link, not the survivor's",
      backMail.includes(`k=${j3.tracking_token}`) &&
        !backMail.includes(`k=${t1.tracking_token}`) &&
        new RegExp(`\\b${j3.ticket_no}\\b`).test(backMail) &&
        !otherNos.some(n => new RegExp(`\\b${n}\\b`).test(backMail)),
      backMail,
    );
    const backPage = (await api(`/public/alpha/tickets/${j3.ticket_no}`)).data;
    check(
      'their number opens the shared ticket as them',
      backPage.ticket_no === j3.ticket_no && !!backPage.mine && !/Joina|Joinb|Joind|Joine|Joinf/.test(JSON.stringify(backPage)),
      JSON.stringify(backPage).slice(0, 600),
    );
    check(
      'M1: the Requesters card lists them once (their split-out copy is hidden while they are back on it)',
      (await api(`/tickets/${t1.id}`, { token: T.pavan })).data.requestors.filter(x => x.ticket_no === j3.ticket_no).length === 1,
    );
    const sp2 = await ok('…and they can be split out again', `/tickets/${t1.id}/requestors/${backRow.id}/split`, { token: T.pavan, method: 'POST', body: {} });
    check(
      '…back to their own ticket, open',
      sp2.revived &&
        sp2.ticket_id === nt.id &&
        (await tk(j3.ticket_no)).status === 'open' &&
        (await api(`/public/alpha/tickets/${j3.ticket_no}`)).data.affected_count === 1,
      JSON.stringify(sp2),
    );
    const csvT1 =
      (await (await fetch(`${API}/tickets.csv?status=all&q=${j1.ticket_no}`, { headers: { authorization: 'Bearer ' + T.pavan } })).text())
        .split('\r\n')
        .find(l => l.startsWith(`"${j1.ticket_no}"`)) || '';
    check('M1: the CSV "Also reported by" leaves out students split out of the ticket', csvT1.includes('Joinb') && !csvT1.includes('Joinc'), csvT1);
    // a wrong join undone: the first student of a ticket that was joined in gets that ticket back, open again under their own number
    const rf = { loc_block: 'Science block', loc_floor: '1st floor', loc_room: '206' };
    const m1 = await own('Revs', { form_data: { ...rf, issue: 'Fan' } }),
      m2 = await own('Reva', { form_data: { ...rf, issue: 'Light' }, files: [{ name: 'reva.png', type: 'image/png', source: 'camera', data: PNG }] }),
      m3 = await own('Revb', { form_data: { ...rf, issue: 'Light' } });
    const tS = await tk(m1.ticket_no),
      tO = await tk(m2.ticket_no),
      openBefore = (await api('/reports?days=1', { token: T.asha })).data.counts.open;
    await ok('provider joins a two-report ticket into another', `/tickets/${tS.id}/join`, {
      token: T.pavan,
      method: 'POST',
      body: { ticket_no: m2.ticket_no },
    });
    check(
      '…both its students move',
      m3.merged &&
        (await tk(m1.ticket_no)).affected_count === 3 &&
        (await tk(m1.ticket_no)).priority === 'high' &&
        (await tk(m2.ticket_no)).joined_into === tS.id,
    );
    const rowA = (await q('SELECT id FROM ticket_requestors WHERE tenant_id=? AND ticket_no=?', alpha.id, m2.ticket_no))[0],
      splitAt = new Date().toISOString();
    const sb = await ok('provider splits the moved first student out', `/tickets/${tS.id}/requestors/${rowA.id}/split`, {
      token: T.pavan,
      method: 'POST',
      body: { note: 'The light is a separate job' },
    });
    const pO = (await api(`/public/alpha/tickets/${m2.ticket_no}`)).data,
      tO2 = await tk(m2.ticket_no),
      tS2 = await tk(m1.ticket_no);
    check(
      'their old number opens as their own open ticket again, with a fresh target and their photo',
      sb.revived &&
        sb.ticket_id === tO.id &&
        sb.ticket_no === m2.ticket_no &&
        pO.ticket_no === m2.ticket_no &&
        pO.affected_count === 1 &&
        pO.status === 'open' &&
        tO2.joined_into === null &&
        tO2.closed_at === null &&
        tO2.due_at > splitAt &&
        pO.events.find(e => e.event_type === 'created')?.files.length === 1 &&
        pO.events.some(e => e.body?.startsWith('Split out of a shared ticket; handled separately again') && e.body.includes('separate job')),
      JSON.stringify([sb, tO2, pO]).slice(0, 900),
    );
    check(
      'the survivor counts one fewer and its priority follows the count down',
      tS2.affected_count === 2 &&
        tS2.priority === 'medium' &&
        (await q("SELECT 1 FROM ticket_events WHERE ticket_id=? AND event_type='split_back'", tS.id)).length === 1,
    );
    const revMail = (await q("SELECT text_body FROM notifications WHERE template_key='split_out' AND recipient='reva@own.example.com'"))[0]?.text_body || '',
      revNos = [m1, m3, j1, j2, j3].map(x => x.ticket_no);
    check(
      'they get the split-out email naming only their own number',
      new RegExp(`\\b${m2.ticket_no}\\b`).test(revMail) &&
        !revNos.some(n => new RegExp(`\\b${n}\\b`).test(revMail)) &&
        revMail.includes('The light is a separate job') &&
        !/Revs|Revb/.test(revMail),
      revMail,
    );
    check(
      "the revived ticket is back in the provider's list and counts once in the reports",
      (await api('/tickets?status=open', { token: T.pavan })).data.some(x => x.id === tO.id) &&
        (await api('/reports?days=1', { token: T.asha })).data.counts.open === openBefore,
    );
    // the count going down: three in room 205 raise a ticket to High; splitting one takes it back to Medium; a priority set by hand stays
    const kf = { form_data: { loc_block: 'Science block', loc_floor: '1st floor', loc_room: '205', issue: 'Fan' } },
      k1 = await own('Splita', kf),
      k2 = await own('Splitb', kf),
      k3 = await own('Splitc', { ...kf, files: [{ name: 'own.png', type: 'image/png', source: 'camera', data: PNG }] });
    const tK = await tk(k1.ticket_no),
      rowK = no => q('SELECT id, event_id FROM ticket_requestors WHERE ticket_no=?', no).then(r => r[0]);
    check('three reports in one room make one High ticket', k2.merged && k3.merged && tK.affected_count === 3 && tK.priority === 'high');
    const r3 = await rowK(k3.ticket_no),
      spK = await ok('provider splits Splitc out', `/tickets/${tK.id}/requestors/${r3.id}/split`, { token: T.pavan, method: 'POST', body: {} });
    const nK = await tk(k3.ticket_no),
      cEv = (await q("SELECT id FROM ticket_events WHERE ticket_id=? AND event_type='created'", nK.id))[0];
    check(
      "fewer people bring a priority raised by the count back down; the student's photo goes with them",
      (await tk(k1.ticket_no)).affected_count === 2 &&
        (await tk(k1.ticket_no)).priority === 'medium' &&
        (ps => ps.length === 1 && ps[0].ticket_id === nK.id && ps[0].event_id === cEv?.id)(
          await q("SELECT ticket_id, event_id FROM attachments WHERE file_name='own.png' AND ticket_id IN (?, ?)", tK.id, nK.id),
        ) &&
        spK.ticket_id === nK.id,
    );
    await ok('provider sets the priority by hand', `/tickets/${tK.id}/priority`, { token: T.pavan, method: 'POST', body: { priority: 'critical' } });
    await ok('…and splits another out', `/tickets/${tK.id}/requestors/${(await rowK(k2.ticket_no)).id}/split`, { token: T.pavan, method: 'POST', body: {} });
    check('a priority set by hand is left alone by a split', (await tk(k1.ticket_no)).priority === 'critical' && (await tk(k1.ticket_no)).affected_count === 1);
  }

  sec('Final review fixes');
  {
    await stop();
    await start(); // fresh rate limits
    const tk = async no => (await q('SELECT * FROM tickets WHERE tenant_id=? AND ticket_no=?', alpha.id, no))[0];
    const rowOf = async no => (await q('SELECT * FROM ticket_requestors WHERE tenant_id=? AND ticket_no=? AND detached_at IS NULL', alpha.id, no))[0];
    const fx = (n, room, issue = 'Fan', extra = {}) =>
      raise('alpha', {
        ...elecBody(n, `${n.toLowerCase()}@fix.example.com`),
        ...extra,
        form_data: { loc_block: 'Main block', loc_floor: 'Ground floor', loc_room: room, issue },
      }).then(r => r.data || r);
    const join = (into, no) => api(`/tickets/${into}/join`, { token: T.pavan, method: 'POST', body: { ticket_no: no } });
    const split = (id, rid) => api(`/tickets/${id}/requestors/${rid}/split`, { token: T.pavan, method: 'POST', body: {} });
    const word = n => new RegExp(`\\b${n}\\b`);
    // C1: a student who joined the old way (a row with no number of its own) and is moved by a Join gets a number and token of their own
    const la = await fx('Legfirst', 'F1', 'Fan', {
      description: 'Fan sparks at the regulator',
      files: [{ name: 'legfirst.png', type: 'image/png', source: 'camera', data: PNG }],
    });
    const lo = await fx('Legold', 'F1', 'Light'),
      tA = await tk(la.ticket_no),
      tO = await tk(lo.ticket_no);
    await run(
      "INSERT INTO ticket_requestors (id, tenant_id, ticket_id, name, contact, raised_at, is_first) VALUES (?, ?, ?, 'Legacy', 'legacy@fix.example.com', ?, 0)",
      crypto.randomUUID(),
      alpha.id,
      tO.id,
      new Date().toISOString(),
    );
    const jr = await join(tA.id, lo.ticket_no);
    const leg = (await q("SELECT * FROM ticket_requestors WHERE contact='legacy@fix.example.com' AND detached_at IS NULL"))[0] || {};
    check(
      'C1: a legacy joiner moved by a Join gets a number and token of their own',
      jr.status === 200 &&
        leg.ticket_id === tA.id &&
        !!leg.ticket_no &&
        ![la.ticket_no, lo.ticket_no].includes(leg.ticket_no) &&
        !!leg.tracking_token &&
        ![tA.tracking_token, tO.tracking_token].includes(leg.tracking_token),
      JSON.stringify([jr.error, leg]),
    );
    const legMail = (await q("SELECT subject, text_body FROM notifications WHERE template_key='joined_into' AND recipient='legacy@fix.example.com'"))[0] || {
      subject: '',
      text_body: '',
    };
    const leaks = m =>
      [la.ticket_no, lo.ticket_no].some(n => word(n).test(m.subject + m.text_body)) ||
      [tA.tracking_token, tO.tracking_token].some(k => m.text_body.includes(k)) ||
      /Legfirst|Fan sparks|legfirst\.png|\/api\/files\//.test(m.subject + m.text_body);
    check(
      "C1: …their join email carries only that number and link, never the first student's subject, complaint or photo",
      legMail.subject.includes(`[${leg.ticket_no}]`) && legMail.text_body.includes(`k=${leg.tracking_token}`) && !leaks(legMail),
      legMail.subject + '\n' + legMail.text_body,
    );
    await act(tA.id, { to: 'in_progress', note: 'Electrician on the way' });
    const legUp = (
      await q("SELECT subject, text_body FROM notifications WHERE template_key='status_in_progress' AND recipient='legacy@fix.example.com'")
    )[0] || { subject: '', text_body: '' };
    check(
      'C1: …and so does every later update',
      legUp.subject.includes(`[${leg.ticket_no}]`) && legUp.text_body.includes(`k=${leg.tracking_token}`) && !leaks(legUp),
      legUp.text_body,
    );
    // C1 backfill (and M3): a restart gives every live row still without a number one from the campus counter; the tr_no index is kept as it is
    const lb = await fx('Legback', 'F2'),
      tB = await tk(lb.ticket_no),
      before = (await q('SELECT last_number n FROM ticket_counters WHERE tenant_id=? AND year=0', alpha.id))[0].n;
    await run(
      "INSERT INTO ticket_requestors (id, tenant_id, ticket_id, name, contact, raised_at, is_first) VALUES (?, ?, ?, 'Legacy Two', 'legacy2@fix.example.com', ?, 0)",
      crypto.randomUUID(),
      alpha.id,
      tB.id,
      new Date().toISOString(),
    );
    const idx = async () => (await q("SELECT 'tr_no'::regclass::oid::text o"))[0].o,
      idx0 = await idx();
    await stop();
    await start();
    const l2 = (await q("SELECT * FROM ticket_requestors WHERE contact='legacy2@fix.example.com'"))[0],
      after = (await q('SELECT last_number n FROM ticket_counters WHERE tenant_id=? AND year=0', alpha.id))[0].n;
    check(
      'C1 backfill: after a restart every live row has a number; the legacy one takes the next from the counter, with a token of its own',
      (await q('SELECT count(*)::int n FROM ticket_requestors WHERE detached_at IS NULL AND ticket_no IS NULL'))[0].n === 0 &&
        l2.ticket_no === String(before + 1).padStart(4, '0') &&
        after === before + 1 &&
        l2.tracking_token?.length >= 32 &&
        l2.tracking_token !== tB.tracking_token,
      JSON.stringify({ before, after, l2 }),
    );
    check(
      'C1 backfill: …and their number opens the shared ticket as them',
      (p => p.ticket_no === l2.ticket_no && !!p.mine && !/Legback/.test(JSON.stringify(p)))((await api(`/public/alpha/tickets/${l2.ticket_no}`)).data || {}),
    );
    check('M3: a restart keeps the tr_no index (no drop and rebuild)', (await idx()) === idx0);
    // I1: a joined ticket is worked on the ticket it went into
    const ha = await fx('Histy', 'F4', 'Fan'),
      hb = await fx('Histy', 'F4', 'Light'),
      tHa = await tk(ha.ticket_no),
      tHb = await tk(hb.ticket_no);
    await join(tHa.id, hb.ticket_no);
    const help = (await q("SELECT id FROM services WHERE code='HELP'"))[0].id,
      w = (p, body, token = T.pavan) => api(`/tickets/${tHb.id}/${p}`, { token, method: 'POST', body });
    const rs = [
      await w('status', { to: 'open', note: 'Reopening it', approved: true }),
      await w('notes', { body: 'A note', approved: true }),
      await w('transfer', { service_id: help, note: 'Moving it', approved: true }),
      await w('priority', { priority: 'low' }),
      await w('reminders', { in: 'day', note: 'Check it' }),
      await w('extend', { hours: 2, reason: 'More time' }, T.asha),
    ];
    check(
      'I1: a joined ticket answers 409 "Joined into #X; work it there" to every staff write',
      rs.every(r => r.status === 409 && r.error.message.includes(`Joined into #${ha.ticket_no}; work it there`)) &&
        (await tk(hb.ticket_no)).status === 'closed',
      JSON.stringify(rs.map(r => [r.status, r.error?.message])),
    );
    check(
      'I1: "Previous tickets" leaves out a ticket joined away',
      !(await api(`/tickets/${tHa.id}`, { token: T.pavan })).data.requestor_history.some(h => h.id === tHb.id),
    );
    // I2: a report that found a ticket open just before a Join committed joins the ticket it went into, never the joined one
    const ra = await fx('Racea', 'F3', 'Fan'),
      rb = await fx('Raceb', 'F3', 'Light'),
      tRa = await tk(ra.ticket_no),
      tRb = await tk(rb.ticket_no);
    await join(tRa.id, rb.ticket_no);
    await run("UPDATE tickets SET status='open' WHERE id=?", tRb.id); // the stale read: findMatch saw it open
    const rc = await fx('Racec', 'F3', 'Light');
    await run("UPDATE tickets SET status='closed' WHERE id=?", tRb.id);
    check(
      'I2: a report racing a join lands on the ticket it went into, never on the joined one',
      rc.merged && (await rowOf(rc.ticket_no))?.ticket_id === tRa.id && (await tk(ra.ticket_no)).affected_count === 3,
      JSON.stringify([rc, await rowOf(rc.ticket_no)]),
    );
    // I3: staff find a student by that student's own number
    check(
      "I3: Home search by a joiner's own number finds the shared ticket",
      ((await api(`/tickets?status=all&q=${rc.ticket_no}`, { token: T.pavan })).data || []).some(x => x.id === tRa.id),
    );
    const sbt = (await api('/bot', { method: 'POST', token: T.pavan, body: { q: `ticket ${rc.ticket_no}` } })).data || {};
    check(
      "I3: the staff bot answers a joiner's number with the shared ticket",
      sbt.text?.startsWith(`Ticket ${rc.ticket_no} (part of #${ra.ticket_no})`) && sbt.items?.[0]?.href === `#/c/t/${tRa.id}`,
      sbt.text,
    );
    // I5: the group report counts a joined ticket's close nowhere
    const grp = (await api('/group/report', { token: T.sa })).data.find(g => g.code === 'ALPHA');
    check(
      'I5: the group report leaves joined tickets out of "closed"',
      grp.closed === (await q("SELECT count(*)::int n FROM tickets WHERE tenant_id=? AND status='closed' AND joined_into IS NULL", alpha.id))[0].n,
      JSON.stringify(grp),
    );
    // M2: a split-created ticket keeps the place but not the problem key, so today's reports never join it and "close earlier" never closes it
    const pa = await fx('Probone', 'F5'),
      pb2 = await fx('Probtwo', 'F5'),
      tPa = await tk(pa.ticket_no);
    const sp = await split(tPa.id, (await rowOf(pb2.ticket_no)).id),
      nP = await tk(pb2.ticket_no);
    check(
      'M2: the split ticket keeps the place and problem label, not the problem key',
      sp.status === 200 && nP.problem_key === null && nP.location_key === tPa.location_key && nP.problem_label === tPa.problem_label,
      JSON.stringify(nP),
    );
    const pc = await fx('Probthree', 'F5');
    check('M2: …a later report joins the shared ticket', pc.merged && (await rowOf(pc.ticket_no)).ticket_id === tPa.id);
    // M5: a split-created ticket does not count against the student's daily limit
    await fx('Limhost', 'F6');
    const ls = await fx('Limsplit', 'F6');
    await split((await rowOf(ls.ticket_no)).ticket_id, (await rowOf(ls.ticket_no)).id);
    const more = [];
    for (const room of ['G1', 'G2', 'G3', 'G4', 'G5', 'G6'])
      more.push(
        await raise('alpha', {
          ...elecBody('Limsplit', 'limsplit@fix.example.com'),
          form_data: { loc_block: 'Main block', loc_floor: 'Ground floor', loc_room: room, issue: 'Fan' },
        }),
      );
    check(
      'M5: after a split the student can still raise five tickets today, and the sixth is refused',
      more.slice(0, 5).every(x => x.status === 200) && more[5].status === 429,
      JSON.stringify(more.map(x => x.status)),
    );
    // M4: one reopen request per ticket, worded for whoever asks; the note limit is per student
    const oa = await fx('Reoa', 'F7'),
      ob = await fx('Reob', 'F7'),
      tR = await tk(oa.ticket_no);
    await act(tR.id, { to: 'closed', note: 'Fixed the fan' });
    const reo = no => api(`/public/alpha/tickets/${no}/reopen`, { method: 'POST', body: { reason: 'Still broken' } });
    const rB = await reo(ob.ticket_no),
      rA = await reo(oa.ticket_no),
      rB2 = await reo(ob.ticket_no);
    check(
      'M4: a second student is told someone already asked; the same one is told they did',
      rB.status === 200 &&
        rA.status === 409 &&
        /^Someone already asked to reopen this ticket\. The team will answer soon\./.test(rA.error.message) &&
        rB2.status === 409 &&
        /^You already asked/.test(rB2.error.message),
      JSON.stringify([rB.status, rA.error?.message, rB2.error?.message]),
    );
    check('M4: the staff reopen card names the student who asked', (await api(`/tickets/${tR.id}`, { token: T.pavan })).data.reopen_request?.by === 'Reob');
    for (let i = 0; i < 20; i++) await api(`/public/alpha/tickets/${oa.ticket_no}/notes`, { method: 'POST', body: { body: `Note ${i}` } });
    const nA = await api(`/public/alpha/tickets/${oa.ticket_no}/notes`, { method: 'POST', body: { body: 'One more' } }),
      nB = await api(`/public/alpha/tickets/${ob.ticket_no}/notes`, { method: 'POST', body: { body: 'Mine' } });
    check("M4: one student's notes do not use up another's limit", nA.status === 429 && nB.status === 200, JSON.stringify([nA.status, nB.status]));
  }

  sec('Team daily queue, provider phone and priority for requestors');
  {
    // its own block, so its names don't clash with the rest
    await stop();
    await start(); // fresh rate limits
    const A = { token: T.sa, tenant: (await q("SELECT id FROM tenants WHERE slug='alpha'"))[0].id },
      aid = A.tenant;
    const pavanId = (await q("SELECT id FROM users WHERE email='pavan@example.com'"))[0].id;
    await ok('Pavan has a mobile number', `/users/${pavanId}`, { ...A, method: 'PATCH', body: { phone: '9000055555' } });
    const { n: today } = (
      await q(
        "SELECT count(*)::int n FROM tickets WHERE service_id=? AND joined_into IS NULL AND (queue_day=(now() AT TIME ZONE 'Asia/Kolkata')::date OR (queue_day IS NULL AND created_date=(now() AT TIME ZONE 'Asia/Kolkata')::date))",
        ids.elec,
      )
    )[0];
    await ok('admin sets Electrical to take today’s tickets + 2 a day', `/services/${ids.elec}`, { ...A, method: 'PATCH', body: { daily_cap: today + 2 } });
    await fails('tickets a day must be a whole number', `/services/${ids.elec}`, { ...A, method: 'PATCH', body: { daily_cap: -3 } }, 400);
    check('the service shows its daily limit', (await api('/services', A)).data.find(x => x.id === ids.elec)?.daily_cap === today + 2);
    const qb = (n, type) =>
      raise('alpha', {
        ...elecBody(n, `${n.toLowerCase()}@queue.example.com`, { requestor_type: type }),
        form_data: { loc_block: 'Main block', loc_floor: '2nd floor', loc_room: `Q-${n}`, issue: 'Fan' },
      });
    const r1 = (await qb('Qa', 'student')).data,
      r2 = (await qb('Qb', 'faculty')).data,
      r3 = (await qb('Qc', 'student')).data,
      r4 = (await qb('Qd', 'faculty')).data;
    check('the first tickets within the limit land today, no queue number', r1?.ticket_no && !r1.queue && !r2.queue, JSON.stringify(r1));
    check(
      'past the limit: queue number 1 and 2, how many ahead, and the day it reaches the team',
      r3.queue?.queue_no === 1 && r3.queue.ahead === 0 && r4.queue?.queue_no === 2 && r4.queue.ahead === 1 && r4.queue.waiting === 2 && !!r4.queue.lands_on,
      JSON.stringify(r4.queue),
    );
    const t3 = (await q('SELECT * FROM tickets WHERE tenant_id=? AND ticket_no=?', aid, r3.ticket_no))[0];
    check(
      'a queued ticket waits for the next working day, its target counted from then',
      t3.queued === 1 && t3.queue_day > t3.created_date && t3.lands_at > t3.created_at && t3.due_at > t3.lands_at,
      JSON.stringify({ d: t3.queue_day, l: t3.lands_at, due: t3.due_at }),
    );
    check(
      'students never see the provider’s mobile number; others do',
      r1.providers.every(p => !('phone' in p)) && r2.providers.some(p => p.phone === '9000055555'),
      JSON.stringify([r1.providers, r2.providers]),
    );
    const pub1 = (await api(`/public/alpha/tickets/${r1.ticket_no}`)).data,
      pub2 = (await api(`/public/alpha/tickets/${r2.ticket_no}`)).data,
      pub3 = (await api(`/public/alpha/tickets/${r3.ticket_no}`)).data;
    check('ticket page: no phone for a student, phone for faculty', pub1.providers.every(p => !p.phone) && pub2.providers.some(p => p.phone === '9000055555'));
    check('ticket page never shows the priority to the requestor', !('priority' in pub1) && !('priority' in pub3));
    check('ticket page shows the queue number', pub3.queue?.queue_no === 1 && !pub1.queue);
    const mails = async (key, id) => q('SELECT recipient, html, text_body FROM notifications WHERE template_key=? AND ticket_id=?', key, id);
    const c3 = (await mails('created', t3.id))[0];
    check('the received email gives the queue number and the day', /Queue number: 1/.test(c3?.text_body) && /In queue/.test(c3.html), c3?.text_body);
    check('no new-ticket email to the providers while it waits', (await mails('new_ticket', t3.id)).length === 0);
    check(
      'requestor emails never show the priority; provider emails do',
      !/Priority/.test(c3.html) &&
        !/Priority/.test((await mails('created', (await q('SELECT id FROM tickets WHERE tenant_id=? AND ticket_no=?', aid, r1.ticket_no))[0].id))[0].html) &&
        /Priority/.test(
          (await mails('new_ticket', (await q('SELECT id FROM tickets WHERE tenant_id=? AND ticket_no=?', aid, r1.ticket_no))[0].id))[0]?.html || '',
        ),
    );
    const list = (await api('/tickets?status=all', { token: T.pavan })).data,
      inq = (await api('/tickets?status=queued', { token: T.pavan })).data;
    check(
      'the provider’s list holds only what landed; "In queue" holds the rest, in order',
      !list.some(x => x.ticket_no === r3.ticket_no) &&
        list.some(x => x.ticket_no === r1.ticket_no) &&
        inq.map(x => x.ticket_no).join() === [r3.ticket_no, r4.ticket_no].join(),
    );
    check('reports count the queue apart from open', (await api('/reports?days=1', { token: T.pavan })).data.counts.queued === 2);
    // the day comes: the queue lands at the start of working hours, the team and the requestor are emailed
    await run('UPDATE tickets SET lands_at=? WHERE id=?', new Date(Date.now() - 60e3).toISOString(), t3.id);
    await stop();
    await start(); // the release runs a few seconds after start
    const landed = await waitFor(async () => (await q('SELECT queued FROM tickets WHERE id=?', t3.id))[0].queued === 0, 9000);
    check('on its day the ticket reaches the team', landed && (await mails('new_ticket', t3.id)).some(m => m.recipient === 'pavan@example.com'));
    check('the requestor is told it reached the team', (await mails('queue_landed', t3.id)).length === 1);
    check('the one behind it moves up to number 1', (await api(`/public/alpha/tickets/${r4.ticket_no}`)).data.queue?.queue_no === 1);
    const t4 = (await q('SELECT id FROM tickets WHERE tenant_id=? AND ticket_no=?', aid, r4.ticket_no))[0];
    r = await act(t4.id, { to: 'in_progress', note: 'Taking it early' });
    check('a provider can take a queued ticket early', r.status === 200 && (await q('SELECT queued FROM tickets WHERE id=?', t4.id))[0].queued === 0);
    await ok('limit off again', `/services/${ids.elec}`, { ...A, method: 'PATCH', body: { daily_cap: '' } });

    // sub-teams: Maintenance → Plumbing, each with its own providers, escalation officers, limit and queue
    const latId = (await q("SELECT id FROM users WHERE email='lata@example.com'"))[0].id,
      ashaId = (await q("SELECT id FROM users WHERE email='asha@example.com'"))[0].id;
    const maint = await ok('main team Maintenance', '/services', {
      ...A,
      method: 'POST',
      body: { code: 'MAINT', name: 'Maintenance', form_schema: { form_type: 'general', fields: [] } },
    });
    await ok('Lata is Maintenance’s nodal officer', `/services/${maint.id}/members`, { ...A, method: 'PUT', body: { user_ids: [latId] } });
    const plumb = await ok('sub-team Plumbing with two escalation officers and 1 ticket a day', '/services', {
      ...A,
      method: 'POST',
      body: {
        code: 'PLUMB',
        name: 'Plumbing',
        parent_id: maint.id,
        daily_cap: 1,
        escalation_user_ids: [latId, ashaId],
        form_schema: { form_type: 'general', fields: [] },
      },
    });
    await ok('Plumbing’s providers', `/services/${plumb.id}/members`, { ...A, method: 'PUT', body: { user_ids: [pavanId] } });
    await fails('a sub-team cannot have sub-teams', '/services', { ...A, method: 'POST', body: { code: 'DEEP', name: 'Deep', parent_id: plumb.id } }, 400);
    const sv = (await api('/services', A)).data.find(x => x.id === plumb.id);
    check('the sub-team shows its main team and every escalation officer', sv.parent_id === maint.id && sv.escalation_users.length === 2);
    check(
      'the portal knows which team a sub-team belongs to',
      (await api('/public/alpha')).data.services.find(x => x.code === 'PLUMB')?.parent_id === maint.id,
    );
    const pr = n =>
      raise('alpha', {
        service_id: plumb.id,
        name: n,
        email: `${n.toLowerCase()}@plumb.example.com`,
        subject: 'Tap leaking ' + n,
        location: 'Washroom ' + n,
        requestor_type: 'staff',
      });
    const p1 = (await pr('Pa')).data,
      p2 = (await pr('Pb')).data;
    check('the sub-team has its own limit and queue', p1?.ticket_no && !p1.queue && p2?.queue?.queue_no === 1, JSON.stringify(p2));
    check(
      'the main team’s nodal officer sees the sub-team’s tickets',
      (await api('/tickets?status=all', { token: T.lata })).data.some(x => x.ticket_no === p1.ticket_no),
    );
    check(
      'the sub-team’s provider sees them too',
      (await api('/tickets?status=all', { token: T.pavan })).data.some(x => x.ticket_no === p1.ticket_no),
    );
    const pt = (await q('SELECT id FROM tickets WHERE tenant_id=? AND ticket_no=?', aid, p1.ticket_no))[0];
    await run('UPDATE tickets SET escalated_at=?, escalated_to=? WHERE id=?', new Date().toISOString(), latId, pt.id);
    await ok('admin changes Plumbing’s escalation officers to Asha only', `/services/${plumb.id}`, {
      ...A,
      method: 'PATCH',
      body: { escalation_user_ids: [ashaId] },
    });
    check(
      'the change is saved',
      (await api('/services', A)).data
        .find(x => x.id === plumb.id)
        .escalation_users.map(u => u.id)
        .join() === ashaId,
    );
    check(
      'open escalated tickets move to the new escalation officer, who is emailed',
      (await q('SELECT escalated_to FROM tickets WHERE id=?', pt.id))[0].escalated_to === ashaId &&
        (await q("SELECT 1 FROM notifications WHERE template_key='escalated' AND ticket_id=? AND recipient='asha@example.com'", pt.id)).length === 1,
    );
    // the team's own escalation time, and only its escalation officers are told
    const late = (await pr('Pc')).data,
      lt = (await q('SELECT id FROM tickets WHERE tenant_id=? AND ticket_no=?', aid, late.ticket_no))[0];
    await run('UPDATE tickets SET queued=0, due_at=? WHERE id=?', new Date(Date.now() - 60e3).toISOString(), lt.id); // missed its target a minute ago
    await ok('Plumbing escalates 200 working hours after the target', `/services/${plumb.id}`, { ...A, method: 'PATCH', body: { escalate_after_hours: 200 } });
    await stop();
    await start();
    await sleep(5000);
    check('not escalated before the team’s time is up', !(await q('SELECT escalated_at FROM tickets WHERE id=?', lt.id))[0].escalated_at);
    await ok('Plumbing escalates the moment the target is missed', `/services/${plumb.id}`, { ...A, method: 'PATCH', body: { escalate_after_hours: 0 } });
    await stop();
    await start();
    const escd = await waitFor(async () => (await q('SELECT escalated_to FROM tickets WHERE id=? AND escalated_at IS NOT NULL', lt.id))[0], 9000);
    const em = (
      (await waitFor(async () => {
        const r = await q("SELECT recipient FROM notifications WHERE template_key='escalated' AND ticket_id=?", lt.id);
        return r.length ? r : null;
      }, 5000)) || []
    ).map(r => r.recipient);
    check('on time it escalates to the chosen officer', escd?.escalated_to === ashaId, JSON.stringify(escd));
    check('only the escalation officer is emailed, not the team’s providers', em.length === 1 && em[0] === 'asha@example.com', JSON.stringify(em));
  }

  sec('Suggestion box and team SLA');
  {
    const A = { token: T.sa, tenant: (await q("SELECT id FROM tenants WHERE slug='alpha'"))[0].id };
    await stop();
    await start();
    const sg = await api('/public/alpha/tickets', {
      method: 'POST',
      body: {
        kind: 'suggestion',
        service_id: ids.elec,
        name: 'Sia',
        email: 'sia@sugg.example.com',
        phone: '9000066666',
        requestor_type: 'faculty',
        identifier: 'FAC9',
        department: 'Physio',
        subject: 'Motion-sensor lights in corridors',
        description: 'Lights stay on all night; sensors would save power.',
        form_data: { loc_block: '', issue: '' },
      },
    });
    const st_ = (await q('SELECT * FROM tickets WHERE ticket_no=? AND tenant_id=?', sg.data?.ticket_no, A.tenant))[0];
    check(
      'a suggestion goes through the same form: no location or service questions needed',
      sg.status === 200 && sg.data.kind === 'suggestion',
      JSON.stringify(sg.error || sg.data),
    );
    check('it has no target time, low priority, and never counts as overdue', st_.kind === 'suggestion' && st_.due_at === null && st_.priority === 'low');
    check(
      'a suggestion needs words',
      (
        await api('/public/alpha/tickets', {
          method: 'POST',
          body: {
            kind: 'suggestion',
            service_id: ids.elec,
            name: 'Sia',
            email: 'sia2@sugg.example.com',
            phone: '9000066667',
            requestor_type: 'faculty',
            identifier: 'F',
            department: 'D',
            subject: 'x',
          },
        })
      ).status === 400,
    );
    check(
      'the provider sees it under Suggestions, with the requester type',
      (await api('/tickets?status=suggestions', { token: T.pavan })).data.some(t => t.id === st_.id && t.requestor_type === 'faculty'),
    );
    const sd = (await api(`/tickets/${st_.id}`, { token: T.pavan })).data;
    check('its page has no SLA clock', sd.kind === 'suggestion' && sd.sla_left_min === null);
    check(
      'the received email says the team will read it (no target)',
      (await q("SELECT body, html FROM notifications WHERE template_key='created' AND ticket_id=?", st_.id))[0]?.html.includes('will read your suggestion'),
    );
    await ok('priority can still change, without a target', `/tickets/${st_.id}/priority`, { token: T.pavan, method: 'POST', body: { priority: 'high' } });
    check('still no target after that', (await q('SELECT due_at FROM tickets WHERE id=?', st_.id))[0].due_at === null);
    const cl = await api(`/tickets/${st_.id}/status`, { token: T.pavan, method: 'POST', body: { to: 'closed', note: 'Added to next year’s plan' } });
    check('closing a suggestion gives no SLA points', cl.status === 200 && cl.data.points === undefined);
    // team SLA: a sub-team without its own targets uses its main team's
    const main = await ok('main team with its own SLA', '/services', {
      ...A,
      method: 'POST',
      body: { code: 'CIVIL', name: 'Civil works', sla: { critical: 2, high: 4, medium: 6, low: 12 }, form_schema: { form_type: 'general', fields: [] } },
    });
    const sub = await ok('sub-team with none', '/services', {
      ...A,
      method: 'POST',
      body: { code: 'PAINT', name: 'Painting', parent_id: main.id, form_schema: { form_type: 'general', fields: [] } },
    });
    check('the team’s SLA is saved', (await api('/services', A)).data.find(x => x.id === main.id)?.sla.medium === 6);
    const pt = await api('/public/alpha/tickets', {
      method: 'POST',
      body: {
        service_id: sub.id,
        name: 'Pi',
        email: 'pi@sla.example.com',
        phone: '9000077771',
        requestor_type: 'staff',
        identifier: 'S1',
        department: 'Admin',
        subject: 'Wall paint peeling',
        location: 'Block C',
      },
    });
    const pr_ = (await q('SELECT created_at, due_at FROM tickets WHERE ticket_no=? AND tenant_id=?', pt.data.ticket_no, A.tenant))[0];
    const { calendar, workingBetween } = await import('../src/lib/sla.js'),
      tnr = (await q('SELECT * FROM tenants WHERE id=?', A.tenant))[0];
    check(
      'a sub-team ticket uses its main team’s target (6 working hours, not the campus 8)',
      workingBetween(calendar(tnr), pr_.created_at, pr_.due_at) === 6 * 60,
      JSON.stringify(pr_),
    );
    // deactivate and delete a service
    await fails('a team with tickets cannot be deleted', `/services/${ids.elec}`, { ...A, method: 'DELETE' }, 409, 'deactivate it instead');
    await fails('a main team with sub-teams cannot be deleted', `/services/${main.id}`, { ...A, method: 'DELETE' }, 409, 'sub-teams');
    const tmp = await ok('a new unused service', '/services', {
      ...A,
      method: 'POST',
      body: { code: 'TMPX', name: 'Temp service', form_schema: { form_type: 'general', fields: [] } },
    });
    await ok('…with a provider', `/services/${tmp.id}/members`, {
      ...A,
      method: 'PUT',
      body: { user_ids: [(await q("SELECT id FROM users WHERE email LIKE 'pavan%'"))[0].id] },
    });
    await ok('deactivate it', `/services/${tmp.id}`, { ...A, method: 'PATCH', body: { is_active: 0 } });
    check('a deactivated service leaves the portal', !(await api('/public/alpha')).data.services.some(x => x.id === tmp.id));
    await fails('a provider cannot delete a service', `/services/${tmp.id}`, { token: T.pavan, method: 'DELETE' }, 403);
    await ok('an admin deletes the unused service', `/services/${tmp.id}`, { ...A, method: 'DELETE' });
    check(
      'it is gone, with its providers list',
      !(await api('/services', A)).data.some(x => x.id === tmp.id) && !(await q('SELECT 1 FROM service_members WHERE service_id=?', tmp.id)).length,
    );
  }

  sec('Fair Score: busy and quiet teams ranked on equal terms');
  {
    const A = { token: T.sa, tenant: (await q("SELECT id FROM tenants WHERE slug='alpha'"))[0].id },
      tid = A.tenant;
    const mk = async (name, email) => (await ok(`provider ${name}`, '/users', { ...A, method: 'POST', body: { name, email, role: 'provider' } })).id;
    const [p1, p2, p3, p4, p5] = [
      await mk('Busy One', 'busy1@fair.example.com'),
      await mk('Busy Two', 'busy2@fair.example.com'),
      await mk('Quiet One', 'quiet1@fair.example.com'),
      await mk('Quiet Two', 'quiet2@fair.example.com'),
      await mk('New One', 'new1@fair.example.com'),
    ];
    const busy = await ok('a busy team with long jobs', '/services', {
      ...A,
      method: 'POST',
      body: { code: 'BUSYX', name: 'Busy Maintenance', form_schema: { form_type: 'general', fields: [] } },
    });
    const quiet = await ok('a quiet team with quick jobs', '/services', {
      ...A,
      method: 'POST',
      body: { code: 'QUIETX', name: 'Quiet Exams', form_schema: { form_type: 'general', fields: [] } },
    });
    const third = await ok('a third team', '/services', {
      ...A,
      method: 'POST',
      body: { code: 'NEWX', name: 'New Team', form_schema: { form_type: 'general', fields: [] } },
    });
    await ok('busy members', `/services/${busy.id}/members`, { ...A, method: 'PUT', body: { user_ids: [p1, p2] } });
    await ok('new team member', `/services/${third.id}/members`, { ...A, method: 'PUT', body: { user_ids: [p5] } });
    await ok('quiet members', `/services/${quiet.id}/members`, { ...A, method: 'PUT', body: { user_ids: [p3, p4] } });
    const { calendar, addWorking, dateStart } = await import('../src/lib/sla.js'),
      tnr = (await q('SELECT * FROM tenants WHERE id=?', tid))[0],
      cal = calendar(tnr);
    let day = null;
    for (let b = 12; b < 30 && !day; b++) {
      const d = new Date(Date.now() - b * 864e5).toISOString().slice(0, 10);
      if (cal.days.has(new Date(d + 'T00:00:00Z').getUTCDay())) day = d;
    }
    const start = addWorking(cal, dateStart(cal.tz, day), 0);
    let seq = 0;
    // close n tickets for a provider, each taking `work` working minutes (all within their SLA)
    const closeN = async (svc, who, n, work) => {
      for (let i = 0; i < n; i++) {
        seq++;
        const t = await ok(`ticket ${seq}`, '/tickets', {
          ...A,
          method: 'POST',
          body: {
            channel: 'walk_in',
            service_id: svc,
            name: 'Fair ' + seq,
            email: `fair${seq}@fair.example.com`,
            phone: '90000' + String(10000 + seq),
            requestor_type: 'staff',
            subject: 'Fair job ' + seq,
            description: 'x',
            location: 'Room ' + seq,
          },
        });
        const closed = addWorking(cal, start, work);
        await q(
          "UPDATE tickets SET status='closed', closed_by=?, created_at=?, lands_at=NULL, closed_at=?, due_at=?, held_minutes=0, priority='medium' WHERE id=?",
          who,
          start,
          closed,
          addWorking(cal, closed, 60),
          t.id,
        );
      }
    };
    await closeN(busy.id, p1, 10, 600);
    await closeN(busy.id, p2, 10, 900);
    await closeN(quiet.id, p3, 6, 30);
    await closeN(quiet.id, p4, 6, 60);
    await closeN(third.id, p5, 2, 600);
    const f = (await api('/fair', A)).data,
      row = id => f.rows.find(x => x.id === id),
      order = f.rows.filter(x => [p1, p2, p3, p4].includes(x.id)).map(x => x.id);
    check(
      'each ticket is measured against its own team’s usual time (busy 12.5 h, quiet 45 min)',
      row(p1).team_typical_hours === 12.5 && row(p3).team_typical_hours === 0.8 && row(p1).team === 'Busy Maintenance' && row(p3).team === 'Quiet Exams',
      JSON.stringify([row(p1), row(p3)]),
    );
    check(
      'the quick provider of the quiet team (6 tickets, 3 work-hours) ranks with the best of the busy team (10 tickets, 100 work-hours)',
      order.join() === [p3, p1, p2, p4].join(),
      JSON.stringify(f.rows.filter(x => [p1, p2, p3, p4].includes(x.id)).map(x => [x.name, x.score, x.parts])),
    );
    check(
      'the math: Quiet One 78.9 = 0.4×68.2 pace + 0.3×100 on time + 0.15×100 done right + 0.15×44.4 load',
      row(p3).score === 78.9 && row(p3).parts.pace === 68 && row(p3).parts.load === 44 && row(p1).score === 78.3,
      JSON.stringify([row(p3), row(p1)]),
    );
    check('too few tickets: listed as not ranked yet', row(p5).eligible === false && row(p5).rank === undefined && row(p5).tickets === 2);
    await fails(
      'a provider can’t change the Fair Score settings',
      '/fair',
      { token: (await login('busy1@fair.example.com', (await q('SELECT 1'))[0] && 'x')) || T.pavan, method: 'PUT', body: { min_tickets: 1 } },
      403,
    );
    await fails('weights must be 0–100', '/fair', { ...A, method: 'PUT', body: { weights: { pace: 150 } } }, 400);
    await ok('admin lowers the minimum to 2', '/fair', { ...A, method: 'PUT', body: { min_tickets: 2 } });
    check('…then the new provider is ranked too', (await api('/fair', A)).data.rows.find(x => x.id === p5).eligible === true);
    await ok('(back to 5)', '/fair', { ...A, method: 'PUT', body: { min_tickets: 5 } });
    // --- rules the independent audit found unfair ---
    const board = async () => {
      await ok('(the board is worked out afresh)', '/fair', { ...A, method: 'PUT', body: { min_tickets: 5 } });
      const d = (await api('/fair', A)).data;
      return id => d.rows.find(x => x.id === id);
    };
    const mkT = async (svc, n) =>
      (
        await ok(`ticket “${n}”`, '/tickets', {
          ...A,
          method: 'POST',
          body: {
            channel: 'walk_in',
            service_id: svc,
            name: n,
            email: `${n.toLowerCase().replace(/\W/g, '')}@fair.example.com`,
            phone: '9000012345',
            requestor_type: 'staff',
            subject: n,
            description: 'x',
            location: 'Room ' + n,
          },
        })
      ).id;
    const soon = () => new Date(Date.now() + 1000).toISOString();
    // a ticket that waited with another team
    let b0 = await board(),
      h3 = b0(p3).hours,
      n3 = b0(p3).tickets;
    const tr = await mkT(busy.id, 'Moved job');
    await q('UPDATE tickets SET created_at=?, due_at=? WHERE id=?', start, addWorking(cal, start, 480), tr); // it sat with the busy team for 12 days or more
    await ok('a ticket that waited with one team is moved to another', `/tickets/${tr}/transfer`, {
      ...A,
      method: 'POST',
      body: { service_id: quiet.id, note: 'This is an exam matter.', approved: true },
    });
    await q("UPDATE tickets SET status='closed', closed_by=?, closed_at=? WHERE id=?", p3, soon(), tr);
    let b1 = await board();
    check(
      '…the days with the old team are not charged to whoever closes it in the new one',
      b1(p3).tickets === n3 + 1 && b1(p3).hours - h3 <= 0.1,
      `${h3} → ${b1(p3).hours} work hours`,
    );
    // a ticket that sat closed and was reopened
    const ro = await mkT(quiet.id, 'Reopened job'),
      roNo = (await q('SELECT ticket_no FROM tickets WHERE id=?', ro))[0].ticket_no,
      two = Date.now() - 2 * 864e5;
    await q(
      "UPDATE tickets SET status='closed', closed_by=?, created_at=?, closed_at=?, due_at=? WHERE id=?",
      p3,
      new Date(two - 30 * 60e3).toISOString(),
      new Date(two).toISOString(),
      new Date(two + 3600e3).toISOString(),
      ro,
    );
    b0 = await board();
    h3 = b0(p3).hours;
    const miss3 = b0(p3).reopens_holds;
    await ok('the requester asks to reopen a ticket closed two days ago', `/public/alpha/tickets/${roNo}/reopen`, {
      method: 'POST',
      body: { reason: 'It broke again.' },
    });
    await fails(
      'with that request waiting, staff cannot reopen it by a plain status change (that skipped the “done right” mark)',
      `/tickets/${ro}/status`,
      { ...A, method: 'POST', body: { to: 'open', note: 'reopening', is_internal: true } },
      409,
      'asked to reopen',
    );
    await ok('it is accepted', `/tickets/${ro}/reopen-request`, {
      ...A,
      method: 'POST',
      body: { decision: 'accept', note: 'We will look again.', approved: true },
    });
    await q("UPDATE tickets SET status='closed', closed_by=?, closed_at=? WHERE id=?", p3, soon(), ro);
    b1 = await board();
    check(
      '…the days it sat closed are not counted as work; the reopen itself is counted once, under Done right',
      b1(p3).hours <= h3 + 0.1 && b1(p3).reopens_holds === miss3 + 1,
      `${h3} → ${b1(p3).hours} work hours, ${miss3} → ${b1(p3).reopens_holds} misses`,
    );
    // a job done in the evening
    const nt = await mkT(quiet.id, 'Night job'),
      nine = new Date(Date.parse(dateStart(cal.tz, day)) + 21 * 3600e3).toISOString(); // 9 pm that day
    b0 = await board();
    h3 = b0(p3).hours;
    await q(
      "UPDATE tickets SET status='closed', closed_by=?, created_at=?, closed_at=?, due_at=? WHERE id=?",
      p3,
      nine,
      new Date(Date.parse(nine) + 30 * 60e3).toISOString(),
      addWorking(cal, nine, 60),
      nt,
    );
    b1 = await board();
    check(
      'a 30-minute job done at 9 in the evening counts 30 minutes (it used to count 1)',
      Math.abs(b1(p3).hours - h3 - 0.5) < 0.05,
      `${h3} → ${b1(p3).hours} work hours`,
    );
    // tickets someone raises and closes themselves
    const rp = await ok('(Quiet Two gets a password)', `/users/${p4}/reset-password`, { ...A, method: 'POST' });
    let t4 = await login('quiet2@fair.example.com', rp.temp_password);
    await ok('(and chooses their own)', '/me/password', { token: t4, method: 'POST', body: { current: rp.temp_password, password: 'Quiet#Two2026' } });
    t4 = await login('quiet2@fair.example.com', 'Quiet#Two2026');
    b0 = await board();
    const was = { n4: b0(p4).tickets, pace4: b0(p4).pace, pace3: b0(p3).pace, usual3: b0(p3).team_typical_hours };
    for (let i = 0; i < 6; i++) {
      const own = await ok('Quiet Two raises an internal ticket for the own team', '/tickets', {
        token: t4,
        method: 'POST',
        body: { channel: 'internal', service_id: quiet.id, name: 'Quiet Two', email: 'quiet2@fair.example.com', subject: 'Own job ' + i, description: 'x' },
      });
      await ok('…and closes it at once', `/tickets/${own.id}/status`, { token: t4, method: 'POST', body: { to: 'closed', note: 'Done.', approved: true } });
    }
    b1 = await board();
    check(
      '…six of them change nothing on the board: not their own place, not their colleagues’',
      b1(p4).tickets === was.n4 && b1(p4).pace === was.pace4 && b1(p3).pace === was.pace3 && b1(p3).team_typical_hours === was.usual3,
      JSON.stringify([was, { n4: b1(p4).tickets, pace4: b1(p4).pace, pace3: b1(p3).pace, usual3: b1(p3).team_typical_hours }]),
    );
    const wk = await ok('a walk-in they log at the counter', '/tickets', {
      token: t4,
      method: 'POST',
      body: {
        channel: 'walk_in',
        service_id: quiet.id,
        name: 'Walker',
        email: 'walker@fair.example.com',
        phone: '9000012346',
        requestor_type: 'staff',
        subject: 'Counter job',
        description: 'x',
        location: 'Counter',
      },
    });
    await ok('…and close at once', `/tickets/${wk.id}/status`, {
      token: t4,
      method: 'POST',
      body: { to: 'closed', note: 'Done at the counter.', approved: true },
    });
    b1 = await board();
    check(
      '…counts as their ticket, but not in Pace or in the team’s usual time',
      b1(p4).tickets === was.n4 + 1 && b1(p4).pace === was.pace4 && b1(p3).team_typical_hours === was.usual3,
      JSON.stringify([b1(p4).tickets, b1(p4).pace, b1(p3).team_typical_hours]),
    );
    check(
      'the real share closed on time is given with the score',
      b1(p3).on_time_of >= 6 && b1(p3).on_time_count <= b1(p3).on_time_of && b1(p3).on_time_count >= 6,
      JSON.stringify([b1(p3).on_time_count, b1(p3).on_time_of]),
    );
    // someone in two teams; equal scores
    const p6 = await mk('Both Teams', 'both@fair.example.com');
    await ok('(a person in two teams)', `/services/${busy.id}/members`, { ...A, method: 'PUT', body: { user_ids: [p1, p2, p6] } });
    await ok('(…the second)', `/services/${quiet.id}/members`, { ...A, method: 'PUT', body: { user_ids: [p3, p4, p6] } });
    const [w1, w2] = [await mk('Twin A', 'twina@fair.example.com'), await mk('Twin B', 'twinb@fair.example.com')];
    const twin = await ok('a team of two who do the same work', '/services', {
      ...A,
      method: 'POST',
      body: { code: 'TWINX', name: 'Twin Team', form_schema: { form_type: 'general', fields: [] } },
    });
    await ok('(its members)', `/services/${twin.id}/members`, { ...A, method: 'PUT', body: { user_ids: [w1, w2] } });
    await closeN(twin.id, w1, 5, 120);
    await closeN(twin.id, w2, 5, 120);
    b1 = await board();
    check(
      'someone in two teams with no closed ticket is listed under one team: its name and its id belong together',
      b1(p6).team === 'Busy Maintenance' && b1(p6).team_id === busy.id,
      JSON.stringify([b1(p6).team, b1(p6).team_id === busy.id]),
    );
    check(
      'equal scores share a place (both get the medal)',
      b1(w1).score === b1(w2).score && b1(w1).rank === b1(w2).rank && Number.isInteger(b1(w1).rank),
      JSON.stringify([b1(w1).score, b1(w1).rank, b1(w2).score, b1(w2).rank]),
    );
    // settings and targets
    await fails('an emptied weight is refused, not saved as 0', '/fair', { ...A, method: 'PUT', body: { weights: { pace: '' } } }, 400, 'whole number');
    await fails('weights are the four named numbers', '/fair', { ...A, method: 'PUT', body: { weights: 'junk' } }, 400);
    await fails('a setting the board does not have is refused, not ignored', '/fair', { ...A, method: 'PUT', body: { k: 0 } }, 400, 'Not a Fair Score setting');
    await fails(
      'the usual time must look back at least as far as the ranking window',
      '/fair',
      { ...A, method: 'PUT', body: { window_days: 90, baseline_days: 14 } },
      400,
      'look back',
    );
    const od = await mkT(quiet.id, 'Late job'),
      past = new Date(Date.now() - 3600e3).toISOString();
    await q('UPDATE tickets SET due_at=?, priority=? WHERE id=?', past, 'high', od);
    await ok('the priority of a ticket that already missed its target is lowered', `/tickets/${od}/priority`, {
      ...A,
      method: 'POST',
      body: { priority: 'low' },
    });
    check(
      '…the missed target stays where it was (it used to move ahead, so the ticket closed “on time”)',
      (await q('SELECT due_at FROM tickets WHERE id=?', od))[0].due_at === past,
    );
    for (const id of [p6, w1, w2]) await ok('(the extra accounts are switched off)', `/users/${id}`, { ...A, method: 'PATCH', body: { is_active: 0 } });
    await ok('(the extra team is switched off)', `/services/${twin.id}`, { ...A, method: 'PATCH', body: { is_active: 0 } });
  }

  sec('Teams: a closed main team closes its sub-teams; only real values are saved');
  {
    const A = { token: T.sa, tenant: ids.alpha };
    const mainZ = await ok('a main team', '/services', {
      ...A,
      method: 'POST',
      body: { code: 'MAINZ', name: 'Main Zed', form_schema: { form_type: 'general', fields: [] } },
    });
    const subZ = await ok('…with a sub-team', '/services', {
      ...A,
      method: 'POST',
      body: { code: 'SUBZ', name: 'Sub Zed', parent_id: mainZ.id, form_schema: { form_type: 'general', fields: [] } },
    });
    const listed = async () => (await api('/public/alpha')).data.services.map(s => s.code);
    check('both are on the portal', (await listed()).includes('MAINZ') && (await listed()).includes('SUBZ'));
    await ok('the main team is deactivated', `/services/${mainZ.id}`, { ...A, method: 'PATCH', body: { is_active: 0 } });
    check(
      '…its sub-team leaves the portal with it (it used to stay on, as a team of its own)',
      !(await listed()).includes('MAINZ') && !(await listed()).includes('SUBZ'),
    );
    r = await raise('alpha', { service_id: subZ.id, name: 'Zed', email: 'zed@teams.example.com', subject: 'x', location: 'y' });
    check('…and takes no new tickets', r.status === 404, String(r.status));
    await ok('the main team is activated again', `/services/${mainZ.id}`, { ...A, method: 'PATCH', body: { is_active: 1 } });
    check('…and the sub-team is back with it', (await listed()).includes('SUBZ'));
    await fails('is_active is 1 or 0, nothing else', `/services/${mainZ.id}`, { ...A, method: 'PATCH', body: { is_active: 2 } }, 400);
    await fails('…not a word either (it used to answer 500)', `/services/${mainZ.id}`, { ...A, method: 'PATCH', body: { is_active: 'yes' } }, 400);
    await fails('a team’s name cannot be made blank', `/services/${mainZ.id}`, { ...A, method: 'PATCH', body: { name: '   ' } }, 400);
    for (const id of [subZ.id, mainZ.id]) await ok('(the test teams are removed)', `/services/${id}`, { ...A, method: 'DELETE' });
  }

  sec('Morning brief: whole campus for admins, own team for providers');
  {
    const tid = (await q("SELECT id FROM tenants WHERE slug='alpha'"))[0].id,
      pav = (await q("SELECT id, email FROM users WHERE email='pavan@example.com'"))[0];
    await fails('a provider can’t send it', '/digest/send', { token: T.pavan, method: 'POST' }, 403);
    const r = await ok('admin sends this campus’s morning brief now', '/digest/send', { token: T.asha, method: 'POST' });
    const mails = await q(
      "SELECT recipient, template_key, subject, body FROM notifications WHERE template_key IN ('digest','digest_admin') ORDER BY created_at DESC LIMIT ?",
      r.sent,
    );
    const adm = mails.find(m => m.template_key === 'digest_admin' && m.recipient === 'asha@example.com'),
      mine = mails.find(m => m.template_key === 'digest' && m.recipient === pav.email);
    check(
      'the campus admin gets the whole campus: counts, then every open ticket by group',
      !!adm &&
        /\d+ open · Overdue \d+ · Due today \d+/.test(adm.body) &&
        /(Yesterday|Since \w+): \d+ raised, \d+ closed/.test(adm.body) &&
        /OVERDUE \(\d+\)/.test(adm.body),
      adm?.body?.slice(0, 400),
    );
    const myS = (
      await q(
        'SELECT m.service_id FROM service_members m WHERE m.user_id=? UNION SELECT s.id FROM services s JOIN service_members m ON m.service_id=s.parent_id WHERE m.user_id=?',
        pav.id,
        pav.id,
      )
    ).map(x => x.service_id);
    const other = (
      await q(
        `SELECT ticket_no FROM tickets WHERE tenant_id=? AND status IN ('open','in_progress') AND queued=0 AND coalesce(kind,'issue')<>'suggestion' AND NOT (service_id = ANY(?::text[])) LIMIT 1`,
        tid,
        myS,
      )
    )[0];
    const own = (
      await q(
        `SELECT ticket_no FROM tickets WHERE tenant_id=? AND status IN ('open','in_progress') AND queued=0 AND coalesce(kind,'issue')<>'suggestion' AND service_id = ANY(?::text[]) LIMIT 1`,
        tid,
        myS,
      )
    )[0];
    check(
      'a provider gets only their own team’s tickets',
      !!mine &&
        (!own || mine.body.includes('#' + own.ticket_no)) &&
        (!other || !mine.body.includes('#' + other.ticket_no)) &&
        /Morning brief\] .+: (\d+ open tickets?|nothing open) · /.test(mine.subject),
      mine?.subject,
    );
    check('…and the admin’s list has the other teams’ tickets too', !other || adm.body.includes('#' + other.ticket_no));
    check('no brief for another campus’s admin', !mails.some(m => m.recipient === 'bina@example.com'));
    check(
      'one email per person',
      new Set(mails.map(m => m.recipient + m.template_key)).size === mails.length && mails.length === r.sent && r.sent >= 2,
      String(r.sent),
    );
  }

  sec('Replies: tidied on this server, previewed, polite template');
  {
    const tk = (
      await q(
        "SELECT t.id, t.ticket_no, t.tenant_id FROM tickets t JOIN services s ON s.id=t.service_id WHERE s.code='ELEC' AND t.status IN ('open','in_progress') ORDER BY t.created_at LIMIT 1",
      )
    )[0];
    const pv = (
      await api(`/tickets/${tk.id}/preview`, {
        token: T.pavan,
        method: 'POST',
        body: { to: 'note', note: 'tubelight choke is damged we orderd new one wil fix by tommorow plz wait' },
      })
    ).data;
    check(
      'the note is tidied: spelling, short-forms, capitals and a full stop',
      pv.text === 'Tube light choke is damaged we ordered new one will fix by tomorrow please wait.',
      pv.text,
    );
    check(
      '…with the list of fixes and the original kept',
      pv.changes.some(c => c.from === 'damged' && c.to === 'damaged') && pv.original.startsWith('tubelight'),
    );
    check(
      'the preview is the real email: Hi name, the note, Thank you and the provider’s name',
      /Hi /.test(pv.html) &&
        pv.html.includes('Tube light choke is damaged') &&
        /Thank you,/.test(pv.html) &&
        pv.html.includes('Pavan Provider') &&
        /ONE DESK/.test(pv.html),
    );
    const keep = (
      await api(`/tickets/${tk.id}/preview`, {
        token: T.pavan,
        method: 'POST',
        body: { to: 'note', note: 'Mail sent to Abc.Xyz@college.edu.in, see https://erp.example.com/fee?id=7' },
      })
    ).data;
    check(
      'emails and links are left exactly as typed',
      keep.text.includes('Abc.Xyz@college.edu.in') && keep.text.includes('https://erp.example.com/fee?id=7'),
      keep.text,
    );
    const nm = (
      await api(`/tickets/${tk.id}/preview`, {
        token: T.pavan,
        method: 'POST',
        body: {
          to: 'note',
          note: 'devi madam and suresh garu will visit r block tommorow. rani, priya, anil reddy and sita informed, contact HR or IT dept. 40 wat bulb fixd in room r 12',
        },
      })
    ).data;
    check(
      'names, places and abbreviations are never “corrected” (Devi, Rani, Priya, Reddy, R block, HR)',
      nm.text ===
        'Devi madam and suresh garu will visit R block tomorrow. Rani, priya, anil reddy and sita informed, contact HR or IT dept. 40 wat bulb fixed in room R 12.',
      nm.text,
    );
    const ac = (
      await api(`/tickets/${tk.id}/preview`, {
        token: T.pavan,
        method: 'POST',
        body: { to: 'note', note: 'wifi router in pg hostel wing c replaced, pls check ur id. WATER PROBLEM IN BLOCK A SOLVED' },
      })
    ).data;
    check(
      'campus abbreviations and block letters shown the usual way',
      ac.text === 'Wi-Fi router in PG hostel wing C replaced, please check your ID. WATER PROBLEM IN BLOCK A SOLVED.',
      ac.text,
    );
    await ok('a note sent without the preview is still tidied for the requester', `/tickets/${tk.id}/notes`, {
      token: T.pavan,
      method: 'POST',
      body: { body: 'we r checking the mcb now' },
    });
    const ev1 = (await q("SELECT body, meta FROM ticket_events WHERE ticket_id=? AND event_type='note' ORDER BY id DESC LIMIT 1", tk.id))[0];
    check(
      '…stored clean, the provider’s original kept for staff only',
      ev1.body === 'We are checking the MCB now.' && JSON.parse(ev1.meta).original === 'we r checking the mcb now',
      JSON.stringify(ev1),
    );
    await ok('a note approved in the preview is sent exactly as approved', `/tickets/${tk.id}/notes`, {
      token: T.pavan,
      method: 'POST',
      body: { body: 'ok sir, done', approved: true },
    });
    check(
      '…as approved',
      (await q("SELECT body FROM ticket_events WHERE ticket_id=? AND event_type='note' ORDER BY id DESC LIMIT 1", tk.id))[0].body === 'ok sir, done',
    );
    const slug = (await q('SELECT slug FROM tenants WHERE id=?', tk.tenant_id))[0].slug,
      pub = (await api(`/public/${slug}/tickets/${tk.ticket_no}`)).data;
    check(
      'the requester’s ticket page shows only the tidied text, never the original',
      JSON.stringify(pub).includes('We are checking the MCB now.') && !JSON.stringify(pub).includes('we r checking'),
    );
    const mail = (await q("SELECT body FROM notifications WHERE ticket_id=? AND template_key='note' ORDER BY created_at DESC LIMIT 2", tk.id))
      .map(x => x.body)
      .join('\n');
    check(
      'the email: Hi, the note, Thank you and the provider’s name and team',
      mail.includes('We are checking the MCB now.') && /Thank you,\n\*\*Pavan Provider\*\* · Electrical team/.test(mail),
      mail.slice(0, 300),
    );
    const ph = (await api('/reply-phrases?service=' + (await q("SELECT id FROM services WHERE code='ELEC' LIMIT 1"))[0].id, { token: T.pavan })).data;
    check(
      'ready-made sentences for every step',
      ['in_progress', 'hold', 'open', 'closed', 'rejected', 'note'].every(k => ph.phrases[k].length >= 3),
    );
    await fails('a provider can’t change them', '/reply-phrases', { token: T.pavan, method: 'PUT', body: { phrases: { closed: ['x'] } } }, 403);
    const elec = (await q("SELECT id FROM services WHERE code='ELEC' LIMIT 1"))[0].id;
    await ok('admin sets Electrical’s own closing sentences (tidied on save)', '/reply-phrases', {
      token: T.asha,
      method: 'PUT',
      body: { scope: elec, phrases: { closed: ['fuse replaced, power is back', 'MCB reset done'] } },
    });
    const ph2 = (await api('/reply-phrases?service=' + elec, { token: T.pavan })).data;
    check(
      'the team sees its own list; other steps fall back to the campus list',
      ph2.phrases.closed[0] === 'Fuse replaced, power is back.' && ph2.phrases.hold.length >= 3,
      JSON.stringify(ph2.phrases.closed),
    );
    await ok('back to the campus list', '/reply-phrases', { token: T.asha, method: 'PUT', body: { scope: elec, reset: true } });
    const rq = (await q("SELECT html FROM notifications WHERE ticket_id=? AND template_key='note' ORDER BY created_at DESC LIMIT 1", tk.id))[0].html;
    const st = (await q("SELECT html FROM notifications WHERE template_key='new_ticket' ORDER BY created_at DESC LIMIT 1"))[0].html;
    check(
      'requester emails carry the brand: Learn · Live · Grow, the ONE strip and the welcome message',
      rq.includes('Learn · Live · Grow') && /Own<\/b>|>O<\/b>wn/.test(rq) && rq.includes('elevate your academic and learning experience'),
    );
    check(
      'staff emails carry only the header line',
      st.includes('Learn · Live · Grow') && !st.includes('elevate your academic') && !st.includes('navigate it to the right team'),
    );
    await ok('the super admin edits the welcome message', '/mail/config', {
      token: T.sa,
      method: 'PUT',
      body: { brand: { brand_welcome: 'Welcome to ONE DESK. Test line.' } },
    });
    await ok('another note', `/tickets/${tk.id}/notes`, { token: T.pavan, method: 'POST', body: { body: 'Checked again.', approved: true } });
    check(
      '…and the next email uses it',
      (await q("SELECT html FROM notifications WHERE ticket_id=? AND template_key='note' ORDER BY created_at DESC LIMIT 1", tk.id))[0].html.includes(
        'Test line.',
      ),
    );
    await ok('(back to the standard text)', '/mail/config', {
      token: T.sa,
      method: 'PUT',
      body: {
        brand: {
          brand_welcome:
            "Welcome to ONE DESK, St. Mary's own student service centre. We are always working to elevate your academic and learning experience, and to help every student grow into a life-ready professional.",
        },
      },
    });
  }

  sec('Reply clean-up: prepared corrections only; names, capitals and codes are never touched');
  {
    const P = x => polish(x).text,
      same = (...xs) =>
        xs.filter(x => {
          const o = P(x),
            base = o.replace(/\.$/, '');
          return base !== x && base !== x[0].toUpperCase() + x.slice(1);
        });
    const never = [
        ...new Set(
          fs
            .readFileSync(path.join(ROOT, 'tools/never-touch.txt'), 'utf8')
            .split(/\s+/)
            .filter(Boolean)
            .map(w => w.toLowerCase()),
        ),
      ],
      L = x => P(x).toLowerCase();
    const hurt = never.filter(
      w =>
        !L(`we spoke to ${w} today`).includes(` ${w} `) ||
        !L(`${w} will come today`).startsWith(`${w} `) ||
        !L(`informed Dr. ${w} and Mr. ${w}`).includes(`dr. ${w} and mr. ${w}`) ||
        !L(`${w} sir informed`).startsWith(`${w} sir`) ||
        !L(`PLEASE CONTACT ${w.toUpperCase()} IN THE OFFICE`).includes(` ${w} `),
    );
    check(
      `${never.length} names, places, brands and campus terms come out as typed: in small letters, at the start of a sentence, after Dr./Mr., before “sir”, in capitals`,
      never.length > 2500 && !hurt.length,
      hurt.slice(0, 12).join(', '),
    );
    const typos = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'lib', 'typos.json'), 'utf8'));
    check(
      'the two correction lists hold no name or term, and no slip shorter than 6 letters',
      !never.some(w => Object.hasOwn(SHORT, w) || Object.hasOwn(typos, w)) && Object.keys(typos).every(k => k.length >= 6) && Object.keys(typos).length > 5000,
    );
    check(
      'people and brands stay themselves (these became China, Mannish, Satay, Hedge, Moron and worse)',
      !same(
        'Chinna will clean the room today',
        'spoke to satya and manish, hegde sir also informed',
        'Omron BP monitor is not working, we will replace it',
        'niger seeds chutney served today',
        'meet brian sir or christina madam in accounts',
        'Uppal bus will come late',
        'Imprest amount released to hostel office',
        'Wen Li seminar on AI',
        'Ty BPT students: lab at 9',
      ).length,
      same(
        'Chinna will clean the room today',
        'spoke to satya and manish, hegde sir also informed',
        'Omron BP monitor is not working, we will replace it',
        'niger seeds chutney served today',
      )
        .map(P)
        .join(' | '),
    );
    check(
      'a note in capitals stays in capitals (names, initials and codes keep theirs); its words are still corrected',
      P('SPOKE TO RAVI KUMAR SIR. UPS AND TV REPAIRED IN R BLOCK ROOM 12B. CONTACT IT TEAM OR VC OFFICE') ===
        'SPOKE TO RAVI KUMAR SIR. UPS AND TV REPAIRED IN R BLOCK ROOM 12B. CONTACT IT TEAM OR VC OFFICE.' &&
        P('INFORMED R SURESH GARU AND U RAMESH') === 'INFORMED R SURESH GARU AND U RAMESH.' &&
        P('PLS WAIT TOMMOROW WE WIL FIX THE PROBLAM') === 'PLEASE WAIT TOMORROW WE WILL FIX THE PROBLEM.',
      P('PLS WAIT TOMMOROW WE WIL FIX THE PROBLAM'),
    );
    check(
      '“r” and “u” are “are” and “you” only where the sentence shows it; initials and abbreviations are left',
      P('informed r suresh garu') === 'Informed r suresh garu.' &&
        P('w.r.t. your ticket, work is in progress') === 'w.r.t. your ticket, work is in progress.' &&
        P('r/o Guntur, c/o warden, u/s 10') === 'r/o Guntur, c/o warden, u/s 10.' &&
        P('in which block r u staying') === 'In which block are you staying.' &&
        P('fans r working, thank u priya') === 'Fans are working, thank you priya.' &&
        P('we r coming now, u r requested to wait') === 'We are coming now, you are requested to wait.',
      [P('in which block r u staying'), P('fans r working, thank u priya')].join(' | '),
    );
    check(
      'short forms with another meaning on a campus are left where they mean that',
      P('room b4 fan capacitor changed') === 'Room b4 fan capacitor changed.' &&
        P('collect key b4 8pm') === 'Collect key before 8pm.' &&
        P('apply pl for 2 days') === 'Apply pl for 2 days.' &&
        P('pl. collect from counter 2') === 'Please collect from counter 2.' &&
        P('til laddu and gud served for sankranti') === 'Til laddu and gud served for sankranti.' &&
        P('see pg 12 of the manual') === 'See pg 12 of the manual.' &&
        P('hv panel maintenance on sunday') === 'HV panel maintenance on sunday.',
      [P('collect key b4 8pm'), P('pl. collect from counter 2'), P('hv panel maintenance on sunday')].join(' | '),
    );
    check(
      'abbreviations with a full stop do not break the sentence',
      P('It will take approx. 2 days') === 'It will take approximately 2 days.' &&
        P('sent to dept. for approval') === 'Sent to department for approval.' &&
        P('accounts dept. will call you') === 'Accounts dept. will call you.' &&
        P('office is open from 10 a.m. to 5 p.m. on working days') === 'Office is open from 10 a.m. to 5 p.m. on working days.' &&
        P('B.Tech and M.Sc students can collect') === 'B.Tech and M.Sc students can collect.' &&
        P('e.g. id card, fee receipt etc. are required') === 'e.g. ID card, fee receipt etc. are required.' &&
        P('the no. of chairs is 40. Rs. five hundred paid') === 'The no. of chairs is 40. Rs. five hundred paid.',
      P('the no. of chairs is 40. Rs. five hundred paid'),
    );
    check(
      'passwords, user names, network names, addresses and file names are never changed, and a password gets no full stop',
      P('connect to smru-wifi with password smru@123') === 'Connect to smru-wifi with password smru@123' &&
        P('ur password is welcom@123 and username is erp_student') === 'Your password is welcom@123 and username is erp_student' &&
        P('Your MAC a4:5e:60:c1:22:9f is registered') === 'Your MAC a4:5e:60:c1:22:9f is registered.' &&
        P('pay at smru.edu.in/erp/login or bit.ly/smru-info') === 'Pay at smru.edu.in/erp/login or bit.ly/smru-info' &&
        P('download form.pdf from drive.google.com/file/d/1AbCdEf') === 'Download form.pdf from drive.google.com/file/d/1AbCdEf' &&
        P('roll no 23BPT014, mail ravi@smru') === 'Roll no 23BPT014, mail ravi@smru',
      [P('ur password is welcom@123 and username is erp_student'), P('pay at smru.edu.in/erp/login or bit.ly/smru-info')].join(' | '),
    );
    check(
      'a letter next to “block”, “room”, “wing” is a place only where it can be nothing else',
      P('pls come to lab u can collect ur id card') === 'Please come to lab you can collect your ID card.' &&
        P('cleaning done in 2nd floor n 3rd floor') === 'Cleaning done in 2nd floor n 3rd floor.' &&
        P('we gave the hall a 2nd coat of paint') === 'We gave the hall a 2nd coat of paint.' &&
        P('plug point in room r 12 and c wing repaired') === 'Plug point in room R 12 and C wing repaired.',
      P('plug point in room r 12 and c wing repaired'),
    );
    check(
      'smileys, product names, a signature and a missing space',
      P('thanks :) will do') === 'Thanks :) will do.' &&
        P('iPhone charger issue. ePass scholarship status is pending') === 'iPhone charger issue. ePass scholarship status is pending.' &&
        P('Thanks & Regards,\nSuresh Kumar\nElectrician\n98480 12345') === 'Thanks & Regards,\nSuresh Kumar\nElectrician\n98480 12345' &&
        P('work is done.please check') === 'Work is done. Please check.' &&
        P('- tap changed\n- flush repaired') === '- Tap changed.\n- Flush repaired.' &&
        P('at 5 : 30 pm the bus starts') === 'At 5:30 pm the bus starts.',
      [P('work is done.please check'), P('- tap changed\n- flush repaired')].join(' | '),
    );
    // the second review of the clean-up
    check(
      'a user name, a number or a file name with a dot inside is not cut in two; a missing space is put in only before a word sentences start with',
      P('ur user id is sai.kiran, roll.no 14, pls send error.log today') === 'Your user ID is sai.kiran, roll.no 14, please send error.log today.' &&
        P('login with priya.reddy as username') === 'Login with priya.reddy as username.' &&
        P('fan repaired.pls check') === 'Fan repaired. Please check.' &&
        P('work done.we will close the ticket') === 'Work done. We will close the ticket.' &&
        polish('fan repaired.pls check').changes.some(c => c.from === 'repaired.pls' && c.to === 'repaired. pls'),
      [P('ur user id is sai.kiran, roll.no 14, pls send error.log today'), P('fan repaired.pls check')].join(' | '),
    );
    check(
      'a short form typed with its own dot is written out only where the next word settles what the dot is',
      P('it will take 2 hrs. pls wait') === 'It will take 2 hours. Please wait.' &&
        P('we got approval from dept. now work will start') === 'We got approval from department. Now work will start.' &&
        P('total cost approx. Rs 4,200') === 'Total cost approximately Rs 4,200.' &&
        P('balance amt. Rs 15,000 to be paid') === 'Balance amount Rs 15,000 to be paid.' &&
        P('send it to dept. HOD for sign') === 'Send it to dept. HOD for sign.' &&
        P('pls pay the balance amt. receipt will be given') === 'Please pay the balance amt. receipt will be given.',
      [P('it will take 2 hrs. pls wait'), P('total cost approx. Rs 4,200'), P('pls pay the balance amt. receipt will be given')].join(' | '),
    );
    check(
      'after “pm.”, “no.” or a month a new sentence gets its capital; “1 dec. to 5 dec. in” does not',
      P('technician will come at 4 pm. pls be in the room') === 'Technician will come at 4 pm. Please be in the room.' &&
        P('is the fan working? no. we will check again') === 'Is the fan working? No. We will check again.' &&
        P('exams from 1 dec. to 5 dec. in block c') === 'Exams from 1 dec. to 5 dec. in block C.' &&
        P('office is open mon. to fri. only') === 'Office is open mon. to fri. only.' &&
        P('convocation is on 20th dec. register online b4 5th dec') === 'Convocation is on 20th dec. Register online before 5th dec.',
      [P('technician will come at 4 pm. pls be in the room'), P('exams from 1 dec. to 5 dec. in block c')].join(' | '),
    );
    check(
      'short forms with two meanings follow the words around them',
      P('pls fwd this to accounts') === 'Please forward this to accounts.' &&
        P('we fwd ur request to HOD') === 'We forwarded your request to HOD.' &&
        P('mee complaint ni warden ki fwd chesamu') === 'Mee complaint ni warden ki fwd chesamu.' &&
        P('10 pc chairs issued') === '10 pc chairs issued.' &&
        P('ur pc is repaired') === 'Your PC is repaired.' &&
        P('many ups and downs in voltage') === 'Many ups and downs in voltage.' &&
        P('pls share ur bank ac no') === 'Please share your bank account no.' &&
        P('refund will be credited to ur ac') === 'Refund will be credited to your ac.' &&
        P('ur ac is not cooling') === 'Your AC is not cooling.' &&
        P('cabin b4 is allotted to new faculty') === 'Cabin b4 is allotted to new faculty.' &&
        P('ur seat no is b4 in exam hall') === 'Your seat no is b4 in exam hall.' &&
        P('return books b4 sem end') === 'Return books before sem end.' &&
        P('2day leave sanctioned for u') === '2day leave sanctioned for you.' &&
        P('will come 2day evening') === 'Will come today evening.' &&
        P('pl balance is 4 days') === 'Pl balance is 4 days.' &&
        P('pl send the form') === 'Please send the form.' &&
        P('see pg no 14 of prospectus') === 'See pg no 14 of prospectus.',
      [P('pls fwd this to accounts'), P('pls share ur bank ac no'), P('return books b4 sem end'), P('pl balance is 4 days')].join(' | '),
    );
    check(
      'chat words at the start of a sentence are not turned into abbreviations; a single letter is a block only where it cannot be a word',
      P('bt we tried 2 times') === 'Bt we tried 2 times.' &&
        P('jst now completed') === 'Just now completed.' &&
        P('can u block my old id card') === 'Can you block my old ID card.' &&
        P('pls c class timetable on notice board') === 'Please c class timetable on notice board.' &&
        P('shift to r block') === 'Shift to R block.',
      [P('bt we tried 2 times'), P('can u block my old id card')].join(' | '),
    );
    check(
      'a note in capitals gets its corrections in capitals',
      P('ELECTRICIAN WILL COME 2DAY EVENING') === 'ELECTRICIAN WILL COME TODAY EVENING.' &&
        P('IM INJECTION GIVEN TO STUDENT') === 'IM INJECTION GIVEN TO STUDENT.' &&
        P('IVE CHECKED ON WENSDAY, PLS WAIT') === "I'VE CHECKED ON WEDNESDAY, PLEASE WAIT.",
      P('IVE CHECKED ON WENSDAY, PLS WAIT'),
    );
    check(
      'a “thank you” line gets its capital; the lines after it are tidied when they are sentences and left alone when they are a signature',
      P('fan repaired\nthank you\nalso pls close the ticket. we wil not come again') ===
        'Fan repaired.\nThank you\nAlso please close the ticket. We will not come again.' &&
        P('work done\nregards\nravi kumar\nelectrical team') === 'Work done.\nRegards\nravi kumar\nelectrical team',
      P('fan repaired\nthank you\nalso pls close the ticket. we wil not come again'),
    );
    check(
      '“r” and “u” are settled from the corrected neighbour, in one go',
      P('fans r wrking now') === 'Fans are working now.' &&
        P('u chk and confirm') === 'You check and confirm.' &&
        P(P('fans r wrking now')) === P('fans r wrking now'),
      P('fans r wrking now'),
    );
    check(
      'a password, an OTP, an address or a network name at the end gets no full stop; ordinary endings still do; a menu path keeps its short forms',
      P('new password is Welcome123') === 'New password is Welcome123' &&
        P('gateway is 10.10.4.1') === 'Gateway is 10.10.4.1' &&
        P('connect to smru-wifi') === 'Connect to smru-wifi' &&
        P('ur otp is 4521') === 'Your OTP is 4521' &&
        P('key is missing') === 'Key is missing.' &&
        P('come at 5pm') === 'Come at 5pm.' &&
        P('student is in ip ward, bed 4') === 'Student is in IP ward, bed 4.' &&
        P('go to admin/info page in erp') === 'Go to admin/info page in ERP.' &&
        P('fan/lihgt repaired') === 'fan/light repaired.',
      [P('new password is Welcome123'), P('key is missing'), P('go to admin/info page in erp')].join(' | '),
    );
    const all = [
      'tubelight choke is damged we orderd new one wil fix by tommorow plz wait',
      'Recieved ur complaint, techncian wil come',
      'ac in hod cabin servicd. filtr cleaned',
      'Thanks & Regards,\nSuresh Kumar',
      'pl. collect from counter 2',
      'in which block r u staying',
    ];
    check(
      'running it twice changes nothing more; odd input is handled',
      all.every(x => P(P(x)) === P(x)) &&
        P('Recieved ur complaint, techncian wil come') === 'Received your complaint, technician will come.' &&
        P(null) === '' &&
        P('a\u0000b c') === 'Ab c.' &&
        P('   ') === '',
      all.filter(x => P(P(x)) !== P(x)).join(' | '),
    );
    const ptk = (
      await q(
        "SELECT t.id FROM tickets t JOIN services s ON s.id=t.service_id WHERE s.code='ELEC' AND t.status IN ('open','in_progress') ORDER BY t.created_at LIMIT 1",
      )
    )[0];
    await fails(
      'a note that is not text is refused (not turned into “[object Object]”)',
      `/tickets/${ptk.id}/notes`,
      { token: T.pavan, method: 'POST', body: { body: { a: 1 } } },
      400,
    );
    await fails('…in the preview too', `/tickets/${ptk.id}/preview`, { token: T.pavan, method: 'POST', body: { to: 'note', note: ['pls', 'chk'] } }, 400);
  }

  sec('Replies: what the requester may and may not see; long and many-line notes; who gets it');
  {
    const mk = async (name, room, extra = {}) => {
      const r = await raise('alpha', {
        service_id: ids.elec,
        name,
        email: `${name.toLowerCase()}@rep.example.com`,
        requestor_type: 'student',
        subject: `${name}: socket loose`,
        form_data: { loc_block: 'Main block', loc_floor: '2nd floor', loc_room: room, issue: 'Fan' },
        ...extra,
      });
      return {
        no: r.data?.ticket_no,
        id: (await q("SELECT id FROM tickets WHERE ticket_no=? AND tenant_id=(SELECT id FROM tenants WHERE slug='alpha')", r.data?.ticket_no))[0]?.id,
        r,
      };
    };
    const mailsOf2 = (id, key) =>
      q('SELECT recipient, body, html, text_body FROM notifications WHERE ticket_id=? AND template_key=? ORDER BY created_at', id, key);
    // a private note while reopening a closed ticket stays private
    const a = await mk('Reo', 'Reply room 1');
    await act(a.id, { to: 'closed', note: 'Socket tightened.', approved: true });
    const before = (await mailsOf2(a.id, 'status_open')).length;
    await ok('staff reopen a closed ticket with an internal note', `/tickets/${a.id}/status`, {
      token: T.pavan,
      method: 'POST',
      body: { to: 'open', note: 'closed by mistake, this student complains every week', is_internal: true },
    });
    const pubA = JSON.stringify((await api(`/public/alpha/tickets/${a.no}`)).data),
      evA = await q('SELECT event_type, is_internal, body FROM ticket_events WHERE ticket_id=? ORDER BY id DESC LIMIT 2', a.id);
    check(
      '…the requester sees that it was reopened, never the note, and is not emailed',
      pubA.includes('"reopened"') &&
        !pubA.includes('complains every week') &&
        evA.some(e => e.event_type === 'note' && e.is_internal === 1 && e.body.includes('complains')) &&
        evA.some(e => e.event_type === 'reopened' && !e.body) &&
        (await mailsOf2(a.id, 'status_open')).length === before,
      JSON.stringify(evA),
    );
    // reopened with a note for the requester: they are emailed, and the preview showed exactly that
    await act(a.id, { to: 'closed', note: 'Closed again.', approved: true });
    const pvR = (
      await api(`/tickets/${a.id}/preview`, { token: T.pavan, method: 'POST', body: { to: 'open', note: 'we will check the socket again tomorrow' } })
    ).data;
    await ok('staff reopen it with a note for the requester', `/tickets/${a.id}/status`, {
      token: T.pavan,
      method: 'POST',
      body: { to: 'open', note: pvR.text, approved: true, typed: 'we will check the socket again tomorrow' },
    });
    const reoMail = (await mailsOf2(a.id, 'status_open')).pop();
    check(
      '…the requester gets the email the preview promised',
      pvR.sends === true &&
        !!reoMail &&
        reoMail.recipient === 'reo@rep.example.com' &&
        reoMail.body.includes('We will check the socket again tomorrow.') &&
        /Reopened/.test(reoMail.html) &&
        /Reopened/.test(pvR.html),
      reoMail?.body?.slice(0, 200),
    );
    // photos sent with a reopening are kept, under the reopening (or under the internal note, for the team only)
    await act(a.id, { to: 'closed', note: 'Closed once more.', approved: true });
    await ok('staff reopen it with a photo', `/tickets/${a.id}/status`, {
      token: T.pavan,
      method: 'POST',
      body: {
        to: 'open',
        note: 'See the photo of the socket.',
        approved: true,
        files: [{ name: 'socket.png', type: 'image/png', source: 'gallery', data: PNG }],
      },
    });
    const reoAtt = (
      await q(
        "SELECT a.file_name, e.event_type, e.is_internal FROM attachments a JOIN ticket_events e ON e.id=a.event_id WHERE a.ticket_id=? AND a.file_name='socket.png'",
        a.id,
      )
    )[0];
    check('…the photo is kept with the reopening', reoAtt?.event_type === 'reopened' && reoAtt.is_internal === 0, JSON.stringify(reoAtt));
    await act(a.id, { to: 'closed', note: 'And closed.', approved: true });
    await ok('staff reopen it with an internal note and a photo', `/tickets/${a.id}/status`, {
      token: T.pavan,
      method: 'POST',
      body: {
        to: 'open',
        note: 'wiring photo for the team',
        is_internal: true,
        files: [{ name: 'wiring.png', type: 'image/png', source: 'gallery', data: PNG }],
      },
    });
    const reoInt = (
      await q(
        "SELECT e.event_type, e.is_internal FROM attachments a JOIN ticket_events e ON e.id=a.event_id WHERE a.ticket_id=? AND a.file_name='wiring.png'",
        a.id,
      )
    )[0];
    check(
      '…that photo stays with the internal note: the requester never sees it',
      reoInt?.event_type === 'note' && reoInt.is_internal === 1 && !JSON.stringify((await api(`/public/alpha/tickets/${a.no}`)).data).includes('wiring'),
      JSON.stringify(reoInt),
    );
    // "Also close earlier open tickets": the preview names them; an internal closing note stays internal on them too
    const ce1 = await mk('Cea', 'Reply room 21');
    await q('UPDATE tickets SET created_date = created_date - 1 WHERE id=?', ce1.id);
    const ce2 = await mk('Ceb', 'Reply room 21');
    const pvE = (
      await api(`/tickets/${ce2.id}/preview`, { token: T.pavan, method: 'POST', body: { to: 'closed', note: 'socket replaced', close_earlier: true } })
    ).data;
    check(
      'the preview of a closing that also closes earlier tickets names them and how many people get the note',
      ce2.id !== ce1.id && pvE.earlier?.tickets.length === 1 && pvE.earlier.tickets[0] === ce1.no && pvE.earlier.people === 1,
      JSON.stringify(pvE.earlier),
    );
    check(
      '…without the box ticked, nothing is said about them',
      (await api(`/tickets/${ce2.id}/preview`, { token: T.pavan, method: 'POST', body: { to: 'closed', note: 'socket replaced' } })).data.earlier === null,
    );
    const ceBefore = (await mailsOf2(ce1.id, 'status_closed')).length;
    const rCe = await act(ce2.id, { to: 'closed', note: 'both were the same loose wire, student broke it', is_internal: true, close_earlier: true });
    const ceOld = (await q('SELECT status FROM tickets WHERE id=?', ce1.id))[0],
      ceEv = await q(
        "SELECT event_type, is_internal, body FROM ticket_events WHERE ticket_id=? AND event_type IN ('status_changed','note') ORDER BY id DESC LIMIT 2",
        ce1.id,
      );
    check(
      'an internal note that also closes an earlier ticket: it is closed, the note stays with the team, its requester gets no email with it',
      rCe.data?.closed_earlier === 1 &&
        ceOld.status === 'closed' &&
        ceEv.some(e => e.event_type === 'status_changed' && e.body === '') &&
        ceEv.some(e => e.event_type === 'note' && e.is_internal === 1 && e.body.includes('loose wire')) &&
        (await mailsOf2(ce1.id, 'status_closed')).length === ceBefore &&
        !JSON.stringify((await api(`/public/alpha/tickets/${ce1.no}`)).data).includes('loose wire'),
      JSON.stringify([rCe.data || rCe.error, ceEv]),
    );
    // a transfer and the answer to a reopen request are checked like every reply: the preview shows their own email
    const otherT = (
      await q(
        "SELECT id, name FROM services WHERE tenant_id=(SELECT id FROM tenants WHERE slug='alpha') AND id<>? AND parent_id IS NULL AND is_active=1 LIMIT 1",
        ids.elec,
      )
    )[0];
    const trT = await mk('Pvt', 'Reply room 22');
    const pvT = (
      await api(`/tickets/${trT.id}/preview`, {
        token: T.pavan,
        method: 'POST',
        body: { to: 'transfer', service_id: otherT.id, note: 'pls chk this, not our dept' },
      })
    ).data;
    check(
      'the preview of a transfer: tidied, in the email the requester gets when it moves, naming the new team',
      pvT?.text === 'Please check this, not our department.' &&
        pvT.html.includes(otherT.name) &&
        pvT.html.includes('Please check this') &&
        pvT.earlier === null,
      JSON.stringify(pvT?.subject || pvT),
    );
    await fails(
      '…the team to move to must be picked',
      `/tickets/${trT.id}/preview`,
      { token: T.pavan, method: 'POST', body: { to: 'transfer', note: 'moving it' } },
      400,
      'Pick the team',
    );
    await fails(
      '…and an unknown step is refused, not previewed as something else',
      `/tickets/${trT.id}/preview`,
      { token: T.pavan, method: 'POST', body: { to: 'archived', note: 'x' } },
      400,
      'Pick a status',
    );
    await fails(
      'the answer to a reopen request is previewed only when there is one',
      `/tickets/${trT.id}/preview`,
      { token: T.pavan, method: 'POST', body: { to: 'reopen_accept', note: 'we will look again' } },
      409,
    );
    await act(trT.id, { to: 'closed', note: 'Done.', approved: true });
    await ok('the requester asks to reopen it', `/public/alpha/tickets/${trT.no}/reopen`, { method: 'POST', body: { reason: 'Still loose.' } });
    const pvA = (
      await api(`/tickets/${trT.id}/preview`, { token: T.pavan, method: 'POST', body: { to: 'reopen_accept', note: 'we wil send the electrician again' } })
    ).data;
    const pvDc = (await api(`/tickets/${trT.id}/preview`, { token: T.pavan, method: 'POST', body: { to: 'reopen_decline', note: 'it was checked twice' } }))
      .data;
    check(
      '…accept and decline each show their own email, tidied',
      pvA?.text === 'We will send the electrician again.' &&
        pvA.sends === true &&
        pvDc?.text === 'It was checked twice.' &&
        pvA.subject !== pvDc.subject &&
        pvA.html !== pvDc.html,
      JSON.stringify([pvA?.subject, pvDc?.subject]),
    );
    await ok('…and the answer sent as previewed', `/tickets/${trT.id}/reopen-request`, {
      token: T.pavan,
      method: 'POST',
      body: { decision: 'accept', note: pvA.text, approved: true, typed: 'we wil send the electrician again' },
    });
    check('…goes out exactly as shown', (await mailsOf2(trT.id, 'reopen_accepted')).pop()?.body.includes('We will send the electrician again.'));
    // transfer and reopen decisions keep what the provider typed, for staff
    const other2 = (
      await q(
        "SELECT id FROM services WHERE tenant_id=(SELECT id FROM tenants WHERE slug='alpha') AND id<>? AND parent_id IS NULL AND is_active=1 LIMIT 1",
        ids.elec,
      )
    )[0].id;
    const b = await mk('Trn', 'Reply room 2');
    await ok('a transfer note', `/tickets/${b.id}/transfer`, {
      token: T.pavan,
      method: 'POST',
      body: { service_id: other2, note: 'pls chk this, not our dept' },
    });
    const evB = (await q("SELECT body, meta FROM ticket_events WHERE ticket_id=? AND event_type='transferred'", b.id))[0];
    check(
      '…is tidied for the requester and the original is kept for staff',
      evB.body === 'Please check this, not our department.' && JSON.parse(evB.meta).original === 'pls chk this, not our dept',
      JSON.stringify(evB),
    );
    // length and type
    const c = await mk('Len', 'Reply room 3');
    await fails(
      'a note over 5,000 characters is refused',
      `/tickets/${c.id}/notes`,
      { token: T.pavan, method: 'POST', body: { body: 'a '.repeat(2501) } },
      400,
      'too long',
    );
    await fails(
      '…in the preview and on a status change too',
      `/tickets/${c.id}/preview`,
      { token: T.pavan, method: 'POST', body: { to: 'note', note: 'x'.repeat(5001) } },
      400,
      'too long',
    );
    await fails('…and from the requester’s side', `/public/alpha/tickets/${c.no}/notes`, { method: 'POST', body: { body: 'y'.repeat(5001) } }, 400, 'too long');
    const t0 = Date.now();
    await api(`/tickets/${c.id}/preview`, { token: T.pavan, method: 'POST', body: { to: 'note', note: 'a'.repeat(5000) } });
    check('one very long word is tidied at once (it used to hold the whole server for seconds)', Date.now() - t0 < 1500, `${Date.now() - t0} ms`);
    // tidying writes short forms out, so a long note can grow: one that would no longer fit goes as typed
    const grow = 'pls chk asap '.repeat(380).trim();
    const pvG = (await api(`/tickets/${c.id}/preview`, { token: T.pavan, method: 'POST', body: { to: 'note', note: grow } })).data;
    check(
      'a note that tidying would push past 5,000 characters is previewed exactly as typed, and the preview says so',
      grow.length <= 5000 && pvG?.as_typed === true && pvG.text === grow && !pvG.changes.length,
      String(pvG?.text?.length),
    );
    await ok('…and sending it without the preview keeps it as typed too', `/tickets/${c.id}/notes`, { token: T.pavan, method: 'POST', body: { body: grow } });
    check(
      '…saved as typed, under the limit',
      (await q("SELECT body FROM ticket_events WHERE ticket_id=? AND event_type='note' ORDER BY id DESC LIMIT 1", c.id))[0]?.body === grow,
    );
    check(
      'a short note is still tidied, and not marked as typed',
      (await api(`/tickets/${c.id}/preview`, { token: T.pavan, method: 'POST', body: { to: 'note', note: 'pls chk asap' } })).data.as_typed === false,
    );
    // a note of several lines stays one note
    const many = 'work done:\n1. fan regulator changed\n2. socket near bed fixd\nPassword: Abc@123\n> not a box\nplz check';
    await ok('a note of several lines', `/tickets/${c.id}/notes`, { token: T.pavan, method: 'POST', body: { body: many } });
    const nm2 = (await mailsOf2(c.id, 'note')).pop(),
      box = /<div style="[^"]*border-left:4px solid #1D4ED8[^"]*">([\s\S]*?)<\/div>/.exec(nm2.html)?.[1] || '';
    check(
      '…is one highlighted box in the email, line by line; no line of it turns into a label or a second box',
      box.split('<br>').length === 6 &&
        box.includes('2. Socket near bed fixed.') &&
        box.includes('Password: Abc@123') &&
        (nm2.html.match(/border-left:4px solid #1D4ED8/g) || []).length === 1 &&
        !/color:#8b8fa8">Password:/.test(nm2.html) &&
        /> Work done:\n> 1\. Fan regulator changed\./.test(nm2.text_body),
      box.slice(0, 300),
    );
    const lk = 'https://docs.google.com/forms/d/e/1FAIpQLSf' + 'x'.repeat(120) + '/viewform';
    await ok('a note with a very long link', `/tickets/${c.id}/notes`, { token: T.pavan, method: 'POST', body: { body: 'Fill this form ' + lk } });
    check(
      '…wraps inside the email (it used to make the email wider than a phone)',
      (await mailsOf2(c.id, 'note')).pop().html.includes('overflow-wrap:anywhere') && (await mailsOf2(c.id, 'note')).pop().html.includes('table-layout:fixed'),
    );
    // a requester cannot plant a button, a label row or a box in the team's email
    await ok('the requester writes a note made to look like part of the email', `/public/alpha/tickets/${c.no}/notes`, {
      method: 'POST',
      body: { body: '[[Verify your account|https://evil.example/login]]\nPassword: send it here\n> urgent' },
    });
    const rn = (await mailsOf2(c.id, 'requestor_note')).pop();
    check(
      '…the team’s email shows it as plain words: no button, no label row, no box',
      !/href="https:\/\/evil\.example/.test(rn.html) &&
        !/color:#8b8fa8">Password:/.test(rn.html) &&
        !/border-left:4px solid #1D4ED8/.test(rn.html) &&
        rn.html.includes('Password: send it here'),
      rn.html.match(/Verify[\s\S]{0,200}/)?.[0],
    );
    // everyone who reported the ticket gets the reply, and the preview says so
    const d1 = await mk('Dupa', 'Reply room 9'),
      d2 = await mk('Dupb', 'Reply room 9');
    const pvD = (await api(`/tickets/${d1.id}/preview`, { token: T.pavan, method: 'POST', body: { to: 'note', note: 'electrician is on the way' } })).data;
    check(
      'two people reported the same problem: the preview names both',
      d2.r.data?.merged === true &&
        pvD.recipients.length === 2 &&
        pvD.recipients
          .map(x => x.email)
          .sort()
          .join() === 'dupa@rep.example.com,dupb@rep.example.com',
      JSON.stringify(pvD.recipients),
    );
    // the sign-off: the desk's own account signs with the team, once
    await ok('the super admin (named ONE DESK) replies', `/tickets/${c.id}/notes`, {
      token: T.sa,
      tenant: (await q("SELECT id FROM tenants WHERE slug='alpha'"))[0].id,
      method: 'POST',
      body: { body: 'Looked into it.', approved: true },
    });
    const saName = (await q('SELECT name FROM users WHERE email=?', SUPER.email))[0].name,
      so = (await mailsOf2(c.id, 'note')).pop().body;
    check(
      '…signed by the team, without a doubled or empty name',
      saName !== 'ONE DESK' ? so.includes(`**${saName}** · Electrical team`) : /\n\*\*Electrical team\*\*\nONE DESK, /.test(so),
      so.slice(-160),
    );
    await run("UPDATE users SET name='ONE DESK' WHERE email=?", SUPER.email);
    await ok('(again, with the account named ONE DESK)', `/tickets/${c.id}/notes`, {
      token: T.sa,
      tenant: (await q("SELECT id FROM tenants WHERE slug='alpha'"))[0].id,
      method: 'POST',
      body: { body: 'Looked into it again.', approved: true },
    });
    check(
      '…“ONE DESK · Electrical team” above “ONE DESK, campus” became the team alone',
      /\n\*\*Electrical team\*\*\nONE DESK, /.test((await mailsOf2(c.id, 'note')).pop().body),
      (await mailsOf2(c.id, 'note')).pop().body.slice(-160),
    );
    await run('UPDATE users SET name=? WHERE email=?', saName, SUPER.email);
    // a suggestion that is closed is thanked, not "resolved"
    const sgn = await api('/public/alpha/tickets', {
      method: 'POST',
      body: {
        kind: 'suggestion',
        service_id: ids.elec,
        name: 'Sugi',
        email: 'sugi@rep.example.com',
        phone: '9000055551',
        requestor_type: 'faculty',
        identifier: 'FAC7',
        department: 'Physio',
        subject: 'Projector in every lab',
        description: 'It would help the classes.',
      },
    });
    const sid2 = (await q("SELECT id FROM tickets WHERE ticket_no=? AND tenant_id=(SELECT id FROM tenants WHERE slug='alpha')", sgn.data?.ticket_no))[0]?.id;
    const pvS = (await api(`/tickets/${sid2}/preview`, { token: T.pavan, method: 'POST', body: { to: 'closed', note: 'Noted for next year’s budget.' } })).data;
    await act(sid2, { to: 'closed', note: 'Noted for next year’s budget.', approved: true });
    const sm = (await mailsOf2(sid2, 'suggestion_closed')).pop();
    check(
      'closing a suggestion: “Thank you for your suggestion”, nothing about “resolved” or reopening; the preview said the same',
      !!sm &&
        /Thank you for your suggestion "Projector in every lab"/.test(sm.body) &&
        !/resolved|Still not fixed/i.test(sm.body) &&
        /Thank you for your suggestion/.test(pvS.subject + pvS.html) &&
        !(await mailsOf2(sid2, 'status_closed')).length,
      sm?.body?.slice(0, 200),
    );
    // ready-made sentences: a sub-team follows its main team; only changed steps are saved; an emptied step falls back
    const tidA = (await q("SELECT id FROM tenants WHERE slug='alpha'"))[0].id,
      mainT = (await q('SELECT id, parent_id FROM services WHERE tenant_id=? AND parent_id IS NOT NULL AND is_active=1 LIMIT 1', tidA))[0];
    await ok('the main team gets its own closing sentence', '/reply-phrases', {
      token: T.asha,
      method: 'PUT',
      body: { scope: mainT.parent_id, phrases: { closed: ['main team closed sentence'] } },
    });
    await ok('the sub-team gets its own “on hold” sentences only', '/reply-phrases', {
      token: T.asha,
      method: 'PUT',
      body: { scope: mainT.id, phrases: { hold: ['waiting for paint', 'Waiting for paint.', 'waiting for brush'] } },
    });
    const phS = (await api('/reply-phrases?service=' + mainT.id, { token: T.sa, tenant: tidA })).data;
    check(
      '…it keeps following its main team for the other steps; doubles are dropped after tidying',
      phS.phrases.closed[0] === 'Main team closed sentence.' &&
        phS.phrases.hold.join('|') === 'Waiting for paint.|Waiting for brush.' &&
        !phS.saved[mainT.id].closed,
      JSON.stringify(phS.phrases.hold),
    );
    await ok('an emptied step goes back to the list it followed', '/reply-phrases', {
      token: T.asha,
      method: 'PUT',
      body: { scope: mainT.id, phrases: { hold: [] } },
    });
    check(
      '…and a team with nothing of its own left has no list',
      !(await api('/reply-phrases', { token: T.asha })).data.saved[mainT.id] &&
        (await api('/reply-phrases?service=' + mainT.id, { token: T.sa, tenant: tidA })).data.phrases.hold.length >= 3,
    );
    await ok('(the main team’s list is dropped again)', '/reply-phrases', { token: T.asha, method: 'PUT', body: { scope: mainT.parent_id, reset: true } });
  }

  sec('Emails: “Latest updates” as one joined timeline; the preview is the email that goes out');
  {
    const TO = 'tara@tl.example.com',
      tl = await raise('alpha', {
        service_id: ids.elec,
        name: 'Tara',
        email: TO,
        requestor_type: 'student',
        subject: 'Switch board sparking',
        form_data: { loc_block: 'Main block', loc_floor: '2nd floor', loc_room: 'Timeline room 3', issue: 'Fan' },
      });
    const tk = (await q("SELECT id FROM tickets WHERE ticket_no=? AND tenant_id=(SELECT id FROM tenants WHERE slug='alpha')", tl.data?.ticket_no))[0];
    check('a ticket to follow', !!tk, JSON.stringify(tl.error || ''));
    // times are compared by shape: the preview is built a moment before the email, so a minute can tick over between the two
    const norm = h =>
      String(h || '')
        .replace(/\d{1,2}:\d{2}\s?[ap]m/gi, 'TIME')
        .replace(/\d{1,2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*( \d{4})?/g, 'DAY');
    const differs = (a, b) => {
      let i = 0;
      while (i < a.length && a[i] === b[i]) i++;
      return `${a.slice(Math.max(0, i - 80), i + 80)} ≠ ${b.slice(Math.max(0, i - 80), i + 80)}`;
    };
    const mailOf = async (key, to) =>
      (
        await q(
          'SELECT html, text_body FROM notifications WHERE ticket_id=? AND template_key=? AND recipient=? ORDER BY created_at DESC LIMIT 1',
          tk.id,
          key,
          to,
        )
      )[0];
    const same = async (name, to, body, key) => {
      const pv = (await api(`/tickets/${tk.id}/preview`, { token: T.pavan, method: 'POST', body: { to, ...body } })).data;
      const r = await act(tk.id, { to, ...body, note: pv.text, approved: true }),
        m = await mailOf(key, TO);
      check(
        name,
        r.status === 200 && !!m && norm(m.html) === norm(pv.html),
        r.status === 200 && m ? differs(norm(m.html), norm(pv.html)) : `${r.status} ${r.error?.message || 'no email'}`,
      );
      return m;
    };
    const m1 = await same(
      'work started: the preview and the email that goes out are the same',
      'in_progress',
      { note: 'our technician is on the way' },
      'status_in_progress',
    );
    check(
      '…newest first with a “Latest” tag, who did it with the team, the note in its box',
      m1.html.indexOf('Work started') < m1.html.indexOf('Ticket received') &&
        m1.html.includes('>Latest<') &&
        m1.html.includes('Pavan Provider, Electrical team') &&
        m1.html.includes('Our technician is on the way.'),
      m1.html.match(/Latest updates[\s\S]{0,600}/)?.[0],
    );
    check('…the requester’s own step reads “You”', /· You</.test(m1.html) && !/· Tara</.test(m1.html), m1.html.match(/Latest updates[\s\S]{0,400}/)?.[0]);
    await same(
      'on hold: the preview shows the hold, its reason and the resume time, as the email does',
      'hold',
      { note: 'parts ordered', hold_reason: 'parts' },
      'status_hold',
    );
    await same('resumed: the same again, with the moved target', 'in_progress', { note: 'parts arrived, work resumed' }, 'status_open');
    await ok('the requester adds a note', `/public/alpha/tickets/${tl.data.ticket_no}/notes`, { method: 'POST', body: { body: 'Please come after 4 pm.' } });
    const st = await mailOf('requestor_note', 'pavan@example.com');
    check(
      'the team’s email names the requester (no “You”) and colours each step',
      /· Tara</.test(st.html) && !/· You</.test(st.html) && st.html.includes('bgcolor="#F79009"') && st.html.includes('bgcolor="#7A5AF8"'),
      st.html.match(/Latest updates[\s\S]{0,300}/)?.[0],
    );
    const m4 = await same('closed: the same again', 'closed', { note: 'switch board replaced and tested' }, 'status_closed');
    check(
      'more than 5 updates: the last 5 are shown, with a link to the rest',
      (m4.html.match(/mso-line-height-rule:exactly/g) || []).length === 5 &&
        m4.html.includes('Showing the last 5 updates') &&
        m4.html.includes('See all on your ticket page') &&
        !m4.html.includes('Ticket received'),
    );
    check(
      'the plain-text version carries the same list',
      /Latest updates\n.+· Pavan Provider, Electrical team · Resolved: Switch board replaced and tested\./.test(m4.text_body) &&
        /See all updates: http/.test(m4.text_body),
      m4.text_body.match(/Latest updates[\s\S]{0,300}/)?.[0],
    );
  }

  sec('Emails: fixes from the independent audit');
  {
    await stop();
    await start(); // fresh rate limits
    const tidA = (await q("SELECT id FROM tenants WHERE slug='alpha'"))[0].id,
      SA = { token: T.sa, tenant: tidA };
    const mailTo = async (to, key) =>
      (
        await q(
          'SELECT id, recipient, subject, body, html, text_body, status, secret FROM notifications WHERE recipient=? AND template_key=? ORDER BY created_at DESC LIMIT 1',
          to,
          key,
        )
      )[0];
    const idOf = async no => (await q('SELECT id FROM tickets WHERE tenant_id=? AND ticket_no=?', tidA, no))[0]?.id;
    // --- two people on one ticket: each reads their own report ---
    const wtr = await ok('a team with a Location & Student form, with nobody on it yet', '/services', {
      ...SA,
      method: 'POST',
      body: {
        code: 'WATER',
        name: 'Water supply',
        form_schema: {
          form_type: 'both',
          lists: { block: ['Main block', 'Hostel block'] },
          fields: [{ key: 'issue', label: 'Issue', type: 'select', required: true, options: ['No water', 'Leak'] }],
        },
      },
    });
    const stu = (n, sid, words, extra = {}) =>
      raise('alpha', {
        service_id: wtr.id,
        name: n,
        email: `${n.toLowerCase()}@join.example.com`,
        requestor_type: 'student',
        subject: `${n}: no water`,
        description: words,
        form_data: {
          loc_block: 'Hostel block',
          loc_floor: '1st floor',
          loc_room: '118',
          issue: 'No water',
          stu_branch: 'BPT',
          stu_id: sid,
          stu_dept: 'Physiotherapy',
        },
        ...extra,
      });
    const pic = n => [{ name: n, type: 'image/png', source: 'gallery', data: PNG }];
    const j1 = await stu('Divya', '23BPT777', 'No water since morning. Call me on my personal number 9000011111.', { files: pic('tap.png') });
    const j2 = await stu('Esha', '23BPT888', 'Nothing from the tap in our room either.', { files: pic('mine.png') });
    const jt = await idOf(j1.data?.ticket_no);
    const keyOf = async type =>
      (
        await q(
          'SELECT a.storage_key k FROM attachments a JOIN ticket_events e ON e.id::text=a.event_id::text WHERE a.ticket_id=? AND e.event_type=?',
          jt,
          type,
        )
      )[0]?.k;
    const k1 = await keyOf('created'),
      k2 = await keyOf('merged');
    const e1 = await mailTo('divya@join.example.com', 'created'),
      e2 = await mailTo('esha@join.example.com', 'created');
    check(
      'a second student reports the same room and problem: one ticket, two people',
      j2.data?.merged === true && (await q('SELECT 1 FROM ticket_requestors WHERE ticket_id=?', jt)).length === 2 && !!k1 && !!k2 && k1 !== k2,
      JSON.stringify(j2.data || j2.error),
    );
    check(
      'the first student’s email shows the ticket as they raised it',
      /23BPT777/.test(e1.text_body) && /personal number 9000011111/.test(e1.text_body) && e1.html.includes(k1),
      e1.text_body.slice(0, 300),
    );
    const all2 = e2.subject + e2.text_body + e2.html;
    check(
      'the one who joined reads their own words and photo: never the first student’s ID, description or photo',
      !/23BPT777|9000011111|Divya/.test(all2) &&
        !all2.includes(k1) &&
        e2.text_body.includes('Nothing from the tap in our room either.') &&
        e2.html.includes(k2) &&
        e2.subject.includes('Esha: no water') &&
        /Known issue: 1 other/.test(e2.body) &&
        /Issue: No water/.test(e2.text_body),
      e2.text_body.slice(0, 600),
    );
    r = await act(jt, { to: 'in_progress', note: 'The plumber is on the way.', approved: true }, T.asha);
    const s1 = await mailTo('divya@join.example.com', 'status_in_progress'),
      s2 = await mailTo('esha@join.example.com', 'status_in_progress');
    check(
      '…the same in every later update; in “Latest updates” the other person is not named',
      r.status === 200 &&
        /23BPT777/.test(s1.text_body) &&
        /· You</.test(s1.html) &&
        !/23BPT777|9000011111|Divya/.test(s2.subject + s2.text_body + s2.html) &&
        s2.text_body.includes('Nothing from the tap') &&
        /Hi Esha,/.test(s2.body) &&
        s2.body.includes('"Esha: no water"') &&
        s2.html.includes('Someone else who reported this'),
      s2.text_body.slice(0, 700),
    );
    await ok('the first student adds a note from their page', `/public/alpha/tickets/${j1.data.ticket_no}/notes`, {
      method: 'POST',
      body: { body: 'Still no water at 6 pm, my roommate is unwell.' },
    });
    await ok('the team replies to everyone on the ticket', `/tickets/${jt}/notes`, {
      token: T.asha,
      method: 'POST',
      body: { body: 'The tanker arrives at 7 pm.', approved: true },
    });
    const n1 = await mailTo('divya@join.example.com', 'note'),
      n2 = await mailTo('esha@join.example.com', 'note');
    check(
      'one’s own note is shown with its words; another person’s note is not shown to the others',
      n1.html.includes('my roommate is unwell') &&
        !n2.html.includes('roommate') &&
        !n2.html.includes('Divya') &&
        n2.html.includes('Someone else who reported this') &&
        n2.html.includes('The tanker arrives at 7 pm.'),
      n2.text_body.slice(0, 600),
    );
    check(
      'a team with nobody on it: the campus admin is told about the new ticket, so it does not wait unseen',
      (await q("SELECT 1 FROM notifications WHERE ticket_id=? AND template_key='new_ticket' AND recipient='asha@example.com'", jt)).length === 1,
    );
    // --- one email address, one line, a length limit ---
    for (const bad of [
      'one@victims.example.com;two@victims.example.com',
      'a@x.example.com,b@y.example.com',
      'Dean <dean@x.example.com>',
      'a b@x.example.com',
      'a@x',
      'a@@x.example.com',
    ])
      await fails(
        `a ticket for “${bad}” is refused: exactly one address`,
        '/public/alpha/tickets',
        { method: 'POST', body: { ...elecBody('Many', bad), phone: '9000077001' } },
        400,
        'valid email',
      );
    const sp = await raise('alpha', elecBody('Spaced', '  Jaya.Spaced@Student.Example.COM '));
    check(
      'an address typed with capitals and spaces around it is used trimmed and in small letters, from the first email on',
      sp.status === 200 &&
        (await q("SELECT recipient FROM notifications WHERE template_key='created' AND subject LIKE ?", `[${sp.data?.ticket_no}]%`))[0]?.recipient ===
          'jaya.spaced@student.example.com',
      JSON.stringify(sp.error || ''),
    );
    await fails(
      'a staff account for a list of addresses is refused too',
      '/users',
      { ...SA, method: 'POST', body: { name: 'List', email: 'a@x.example.com;b@y.example.com' } },
      400,
      'one address',
    );
    await fails(
      'a description over 5,000 characters is refused',
      '/public/alpha/tickets',
      { method: 'POST', body: { ...elecBody('Long', 'long@join.example.com'), phone: '9000077002', description: 'x'.repeat(5001) } },
      400,
      '5,000',
    );
    const cr = await raise('alpha', { ...elecBody('Ctl', 'ctl@join.example.com'), subject: 'Tap\rBcc: evil@x.example.com\nSecond line' });
    const crM = await mailTo('ctl@join.example.com', 'created');
    check(
      'a subject with line breaks or control characters becomes one clean line, in the ticket and in the email subject',
      cr.status === 200 && crM?.subject === `[${cr.data.ticket_no}] Ticket received: Tap Bcc: evil@x.example.com Second line`,
      JSON.stringify(crM?.subject),
    );
    // --- the failed-email list, and Resend ---
    await run("UPDATE notifications SET status='failed', last_error='test' WHERE id=?", crM.id);
    const att = (await api('/attention', { token: T.asha })).data.failed_mail.find(m => m.id === crM.id);
    check(
      'Attention lists a failed email by its subject and address: never its text',
      !!att && att.subject === crM.subject && !('body' in att) && !('html' in att) && !('text_body' in att) && !('secret' in att),
      JSON.stringify(Object.keys(att || {})),
    );
    await run("UPDATE notifications SET status='sent' WHERE id=?", crM.id);
    const rs = await api(`/notifications/${crM.id}/resend`, { token: T.asha, method: 'POST' });
    check(
      'an email that already went out is not sent again by Resend',
      rs.status === 200 && rs.data.queued === 0 && (await q('SELECT status FROM notifications WHERE id=?', crM.id))[0].status === 'sent',
      JSON.stringify(rs.data),
    );
    // --- passwords in stored emails ---
    const cfgWas = (await api('/mail/config', { token: T.sa })).data;
    await ok('(a mail flow is connected for the next checks)', '/mail/config', {
      token: T.sa,
      method: 'PUT',
      body: { url: FLOW_URL, key: flow.key, sending: true },
    });
    const au = (await q("SELECT tenant_id, meta FROM audit_logs WHERE action='mail.config' ORDER BY created_at DESC LIMIT 1"))[0];
    check(
      'a change to the mail connection is logged for no campus, and without the flow’s address',
      au.tenant_id === null &&
        !au.meta.includes(FLOW_URL) &&
        /"url":"\(changed\)"/.test(au.meta) &&
        !(await api('/audit', { token: T.asha })).data.some(a => a.action === 'mail.config') &&
        (await api('/audit', SA)).data.some(a => a.action === 'mail.config'),
      au.meta,
    );
    const nu = await ok('an admin adds a person to the Water team', '/users', {
      ...SA,
      method: 'POST',
      body: { name: 'Wally Water', email: 'wally@join.example.com', service_ids: [wtr.id] },
    });
    const inv = await waitFor(async () => {
      const m = await mailTo('wally@join.example.com', 'invite');
      return m?.status === 'sent' ? m : null;
    }, 8000);
    const got = flow.received.find(m => m.to === 'wally@join.example.com' && /Welcome/.test(m.subject));
    check(
      'the welcome email reaches the person with the temporary password',
      !!inv && !!got && got.html.includes(nu.temp_password) && got.text.includes(nu.temp_password) && /works for 14 days/.test(got.text),
    );
    check(
      '…and once it is handed over, the stored copy shows dots instead of the password',
      !!inv &&
        inv.secret === null &&
        ![inv.body, inv.html, inv.text_body].some(x => x.includes(nu.temp_password)) &&
        inv.body.includes('••••••') &&
        inv.html.includes('••••••'),
      inv?.body?.slice(-220),
    );
    const na = await ok('a campus admin is added', '/users', {
      ...SA,
      method: 'POST',
      body: { name: 'Zed Admin', email: 'zed@join.example.com', role: 'tenant_admin' },
    });
    const invA = await mailTo('zed@join.example.com', 'invite');
    check(
      'the welcome email says what is true for each role',
      /You see every ticket of your campus/.test(invA.body) &&
        !/You get an email when a new ticket arrives/.test(invA.body) &&
        /Your services: All services of your campus/.test(invA.body) &&
        /You get an email when a new ticket arrives in your services/.test(inv.body),
      invA.body.slice(0, 500),
    );
    await run('UPDATE users SET pw_issued_at=? WHERE id=?', new Date(Date.now() - 15 * 864e5).toISOString(), nu.id);
    const exp = await api('/auth/login', { method: 'POST', body: { email: 'wally@join.example.com', password: nu.temp_password } });
    check(
      'a temporary password an admin issued stops working after 14 days, and says what to do',
      exp.status === 401 && /14 days/.test(exp.error.message) && /Forgot password/.test(exp.error.message),
      exp.error?.message,
    );
    const rp = await ok('the admin resets it', `/users/${nu.id}/reset-password`, { ...SA, method: 'POST' });
    check('…a reset gives a fresh one that works', !!(await login('wally@join.example.com', rp.temp_password)));
    // --- a sub-team with no members of its own ---
    const sub = await ok('a sub-team of Water supply with no members of its own', '/services', {
      ...SA,
      method: 'POST',
      body: { code: 'WTANK', name: 'Water tanks', parent_id: wtr.id, form_schema: { form_type: 'general', fields: [] } },
    });
    const sb = await raise('alpha', {
        service_id: sub.id,
        name: 'Farid',
        email: 'farid@join.example.com',
        subject: 'Tank lid is open',
        location: 'Roof of block B',
      }),
      sbT = await idOf(sb.data?.ticket_no);
    const sbM = await q("SELECT recipient, text_body FROM notifications WHERE ticket_id=? AND template_key='new_ticket'", sbT);
    check(
      'its main team’s provider is told about its tickets, and the requester reads who handles it',
      sbM.some(m => m.recipient === 'wally@join.example.com') &&
        !sbM.some(m => m.recipient === 'asha@example.com') &&
        /Handled by: Wally Water/.test((await mailTo('farid@join.example.com', 'created')).text_body),
      JSON.stringify(sbM.map(m => m.recipient)),
    );
    check('the staff link in an email carries the campus, so a super admin lands in the right one', !!sbM[0]?.text_body.includes(`/#/c/t/${sbT}?c=${tidA}`));
    // --- tickets staff raised, and requests between staff, on the public side ---
    const room77 = { loc_block: 'Main block', loc_floor: '1st floor', loc_room: '77', issue: 'Leak' };
    const wk = await ok('staff log a walk-in for the Water team, with the caller’s photo', '/tickets', {
      ...SA,
      method: 'POST',
      body: {
        channel: 'walk_in',
        service_id: wtr.id,
        name: 'Wendy Walkin',
        email: 'wendy@join.example.com',
        phone: '9000077010',
        requestor_type: 'staff',
        identifier: 'S9',
        department: 'Admin',
        subject: 'Walk-in: tap broken',
        description: 'Tap broken in the staff room.',
        form_data: room77,
        files: pic('wendy-tap.png'),
      },
    });
    const wkKey = (await q('SELECT storage_key k FROM attachments WHERE ticket_id=?', wk.id))[0]?.k;
    const jay = await raise('alpha', {
      service_id: wtr.id,
      name: 'Jay',
      email: 'jay@join.example.com',
      requestor_type: 'staff',
      subject: 'Jay: tap',
      description: 'The tap is broken for me too.',
      form_data: room77,
    });
    const jayPage = jay.data?.merged ? (await api(`/public/alpha/tickets/${jay.data.ticket_no}`)).data : null;
    check(
      'someone who joins a ticket staff typed in for a caller does not see the caller’s photo',
      !!wkKey &&
        !!jayPage &&
        jayPage.ticket_no === jay.data.ticket_no &&
        !JSON.stringify(jayPage).includes(wkKey) &&
        !/Wendy|staff room/.test(JSON.stringify(jayPage)),
      JSON.stringify(jay.data || jay.error),
    );
    const itn = await ok('a request between staff (Internal)', '/tickets', {
      token: T.pavan,
      method: 'POST',
      body: { channel: 'internal', service_id: ids.trans, subject: 'Internal: fuel theft suspected', description: 'Do not tell students.' },
    });
    const itMail = await waitFor(() => mailTo('pavan@example.com', 'created'));
    check(
      '…is not on the public side at all: its number opens nothing, takes no note, and the help chat does not know it',
      (await api(`/public/alpha/tickets/${itn.ticket_no}`)).status === 404 &&
        (await api(`/public/alpha/tickets/${itn.ticket_no}/notes`, { method: 'POST', body: { body: 'x' } })).status === 404 &&
        /couldn't find/.test((await api('/public/alpha/bot', { method: 'POST', body: { q: itn.ticket_no } })).data.text),
    );
    check(
      '…and the staff member’s own email opens it in the staff app',
      !!itMail?.text_body.includes(`/#/c/t/${itn.id}?c=${tidA}`) && !itMail.text_body.includes(`/t/${itn.ticket_no}?k=`),
      itMail?.text_body.slice(0, 400),
    );
    check(
      'the requester’s page gives a provider’s name, never the email address',
      (pp => pp.providers.length > 0 && pp.providers.every(x => x.name && !('email' in x)))((await api('/public/alpha/tickets/0001')).data),
    );
    const dv = await raise('alpha', elecBody('Divya', 'divya@join.example.com')),
      dvId = await idOf(dv.data?.ticket_no);
    const hist = async tok => ((await api(`/tickets/${dvId}`, tok)).data?.requestor_history || []).map(h => h.ticket_no);
    check(
      'a provider sees a requester’s other tickets only where they may open them (not another team’s)',
      !!dvId && !(await hist({ token: T.pavan })).includes(j1.data.ticket_no) && (await hist({ token: T.asha })).includes(j1.data.ticket_no),
      JSON.stringify([await hist({ token: T.pavan }), await hist({ token: T.asha })]),
    );
    // --- targets ---
    const cal = (await q('SELECT work_end, work_days, timezone FROM tenants WHERE id=?', tidA))[0],
      [eh, em] = String(cal.work_end || '17:00')
        .split(':')
        .map(Number);
    const endOfDay = new Date(
      Date.parse(new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10) + 'T00:00:00Z') + (eh * 60 + em - 330) * 6e4,
    ).toISOString(); // closing time in India, 3 days on
    const hz = await raise('alpha', elecBody('Holdz', 'holdz@join.example.com')),
      hzId = await idOf(hz.data?.ticket_no);
    await act(hzId, { to: 'in_progress', note: 'Looking at it.', approved: true });
    await run('UPDATE tickets SET due_at=? WHERE id=?', endOfDay, hzId);
    await act(hzId, { to: 'hold', hold_reason: 'parts', note: 'Waiting for the part.', approved: true });
    r = await act(hzId, { to: 'in_progress', note: 'The part has arrived.', approved: true });
    check(
      'a ticket put on hold and resumed at once keeps its target (closing time did not become the next morning)',
      r.status === 200 && (await q('SELECT due_at FROM tickets WHERE id=?', hzId))[0].due_at === endOfDay,
      (await q('SELECT due_at FROM tickets WHERE id=?', hzId))[0].due_at,
    );
    await act(hzId, { to: 'closed', note: 'Part fitted and tested.', approved: true });
    const cl = await mailTo('holdz@join.example.com', 'status_closed');
    check(
      'the closed email offers the reopen once',
      (cl.text_body.match(/reopen it within/g) || []).length === 1 && /If it is not fixed, you can ask to reopen it within \d+ days/.test(cl.text_body),
      cl.text_body.slice(0, 500),
    );
    const mv = await raise('alpha', elecBody('Movd', 'movd@join.example.com')),
      mvId = await idOf(mv.data?.ticket_no);
    await run(
      "UPDATE tickets SET due_at=?, escalated_at=?, escalated_to=(SELECT id FROM users WHERE email='asha@example.com') WHERE id=?",
      new Date(Date.now() - 3 * 864e5).toISOString(),
      new Date(Date.now() - 2 * 864e5).toISOString(),
      mvId,
    );
    await ok('an overdue, escalated ticket is moved to another team', `/tickets/${mvId}/transfer`, {
      token: T.pavan,
      method: 'POST',
      body: { service_id: wtr.id, note: 'This is a water problem.', approved: true },
    });
    const moved = (await q('SELECT due_at, escalated_at, service_id FROM tickets WHERE id=?', mvId))[0];
    check(
      '…the new team starts with its own full target: it is not escalated on them a minute later',
      moved.service_id === wtr.id && moved.escalated_at === null && moved.due_at > new Date().toISOString(),
      JSON.stringify(moved),
    );
    check(
      '…both teams are told, with the new target',
      /New target: /.test((await mailTo('wally@join.example.com', 'transferred'))?.text_body || '') && !!(await mailTo('pavan@example.com', 'transferred')),
    );
    // --- wording ---
    const pv = async key => (await api('/mail/preview', { token: T.sa, method: 'POST', body: { key } })).data;
    const pvD = await pv('digest'),
      pvO = await pv('status_open'),
      pvT = await pv('transferred_requestor');
    check(
      'the morning brief previews with a subject, the team and the counts',
      /\[Morning brief\] Electrical: 2 open tickets · /.test(pvD.subject) && pvD.html.includes('Overdue 1') && pvD.html.includes('OVERDUE (1)'),
      pvD.subject,
    );
    check(
      '“Good news: work on … has resumed.” is drawn as a sentence, not as a label and its value',
      !/color:#8b8fa8">Good news:/.test(pvO.html) && pvO.html.includes('Good news: work on'),
      pvO.html.match(/Good news[\s\S]{0,120}/)?.[0],
    );
    check('the provider’s note sits in its box in the “moved to another team” email too', /border-left:4px solid #1D4ED8/.test(pvT.html));
    await fails(
      'a campus cannot be given a time zone that does not exist',
      `/tenants/${tidA}`,
      { ...SA, method: 'PATCH', body: { timezone: 'Asia/Calcuta' } },
      400,
      'time zone',
    );
    // --- an email that has not gone out keeps its password until that password stops working ---
    await ok('(sending is paused)', '/mail/config', { token: T.sa, method: 'PUT', body: { sending: false } });
    const rp2 = await ok('the admin resets the password while emails are paused', `/users/${nu.id}/reset-password`, { ...SA, method: 'POST' });
    const held = await waitFor(async () => {
      const m = await mailTo('wally@join.example.com', 'password_reset');
      return m?.status === 'logged' ? m : null;
    }, 8000);
    check(
      'the copy that is still waiting keeps the password, so it can be sent later',
      !!held && held.secret === rp2.temp_password && held.body.includes(rp2.temp_password),
      JSON.stringify(held?.status),
    );
    const wt = await login('wally@join.example.com', rp2.temp_password);
    await ok('the person signs in and chooses their own password', '/me/password', {
      token: wt,
      method: 'POST',
      body: { current: rp2.temp_password, password: 'Wally2026okay' },
    });
    // --- morning brief: once a day, in the morning only, whatever goes wrong ---
    await run(
      `CREATE OR REPLACE FUNCTION brief_fail() RETURNS trigger AS $$ BEGIN IF NEW.recipient = 'pavan@example.com' AND NEW.template_key = 'digest' THEN RAISE EXCEPTION 'simulated failure while writing one brief'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`,
    );
    await run('CREATE TRIGGER brief_fail BEFORE INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION brief_fail()');
    const zoneAt = h => {
      const o = ((h - new Date().getUTCHours() + 36) % 24) - 12;
      return o === 0 ? 'Etc/GMT' : `Etc/GMT${o > 0 ? '-' : '+'}${Math.abs(o)}`;
    }; // a zone where it is h o'clock now
    const briefs = async since =>
      q(
        "SELECT recipient, template_key, body FROM notifications WHERE tenant_id=? AND template_key IN ('digest','digest_admin') AND created_at>? ORDER BY created_at",
        tidA,
        since,
      );
    const mark = async () => (await q('SELECT value FROM app_settings WHERE key=?', 'digest:' + tidA))[0]?.value;
    await run("UPDATE tenants SET timezone=?, work_days='0,1,2,3,4,5,6' WHERE id=?", zoneAt(9), tidA);
    await run('DELETE FROM app_settings WHERE key=?', 'digest:' + tidA);
    let t0 = new Date().toISOString();
    await stop();
    await start({ BRIEF_TICK_MS: '1000', BRIEF_MAX_LINES: '3' });
    await waitFor(mark, 12000);
    await sleep(3500); // …and three more looks after the day was marked
    const b1 = await briefs(t0),
      cnt = (to, k) => b1.filter(m => m.recipient === to && m.template_key === k).length;
    check(
      'at 9 in the morning the brief goes out once; one person’s failure neither stops the others nor repeats theirs',
      !!(await mark()) &&
        cnt('asha@example.com', 'digest_admin') === 1 &&
        cnt('wally@join.example.com', 'digest') === 1 &&
        cnt('pavan@example.com', 'digest') === 0,
      JSON.stringify(b1.map(m => m.recipient)),
    );
    const ab = b1.find(m => m.recipient === 'asha@example.com')?.body || '',
      heads = ab
        .split('\n')
        .map((l, i, a) => [l, a[i + 1] || ''])
        .filter(([l]) => /^[A-Z][A-Z ]+ \(\d+/.test(l));
    check(
      'a list longer than the limit: a heading only above lines that are shown, the rest summed up at the end',
      heads.length >= 1 &&
        heads.every(([, nx]) => nx.startsWith('#')) &&
        /…and more in ONE Desk: \d+ /.test(ab) &&
        ab.split('\n').filter(l => l.startsWith('#')).length === 3,
      ab.slice(0, 700),
    );
    const swept = await waitFor(async () => {
      const m = (await q('SELECT body, html, secret FROM notifications WHERE id=?', held.id))[0];
      return m.secret === null ? m : null;
    }, 14000);
    check(
      'once the person has chosen their own password, the waiting copy of the old one is masked',
      !!swept && !swept.body.includes(rp2.temp_password) && swept.body.includes('••••••') && !swept.html.includes(rp2.temp_password),
    );
    check(
      '…and their own new password is not kept in the stored “password changed” notice',
      !(await mailTo('wally@join.example.com', 'password_changed')).body.includes('Wally2026okay'),
    );
    await run('UPDATE tenants SET timezone=? WHERE id=?', zoneAt(15), tidA);
    await run('DELETE FROM app_settings WHERE key=?', 'digest:' + tidA);
    t0 = new Date().toISOString();
    await stop();
    await start({ BRIEF_TICK_MS: '1000' });
    await sleep(4000);
    check(
      'a server that comes up in the afternoon does not send “Good morning”',
      (await briefs(t0)).length === 0 && !(await mark()),
      JSON.stringify((await briefs(t0)).map(m => m.recipient)),
    );
    await run('DROP TRIGGER brief_fail ON notifications');
    await run('DROP FUNCTION brief_fail()');
    // the day before a day off: "Since <day>" covers the last working day and the day off
    const ist = d => new Date(d).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'long' }),
      wdNo = d => ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].indexOf(ist(d));
    await run(
      'UPDATE tenants SET timezone=?, work_days=? WHERE id=?',
      'Asia/Kolkata',
      [0, 1, 2, 3, 4, 5, 6].filter(d => d !== wdNo(Date.now() - 864e5)).join(','),
      tidA,
    );
    await stop();
    await start();
    await run('UPDATE tickets SET created_at=? WHERE id=?', new Date(Date.now() - 2 * 864e5).toISOString(), sbT);
    await act(sbT, { to: 'hold', hold_reason: 'parts', note: 'Waiting for a new lid.', approved: true }, T.asha);
    await run('UPDATE tickets SET hold_due_at=? WHERE id=?', new Date(Date.now() - 864e5).toISOString(), sbT);
    t0 = new Date().toISOString();
    const d1 = await ok('the admin sends the brief now', '/digest/send', { token: T.asha, method: 'POST' });
    const ab2 = (await briefs(t0)).find(m => m.recipient === 'asha@example.com')?.body || '',
      since = new RegExp(`Since ${ist(Date.now() - 2 * 864e5)}: (\\d+) raised, \\d+ closed`).exec(ab2);
    check(
      'after a day off the brief counts from the last working day (“Since …”), not an empty “Yesterday”',
      !!since && Number(since[1]) >= 1 && !/Yesterday:/.test(ab2),
      ab2.slice(0, 300),
    );
    check(
      'a hold that ran past its limit is said so and counted',
      /\(\d+ past the hold limit\)/.test(ab2) && /Tank lid is open.* · hold limit passed /.test(ab2),
      ab2.match(/ON HOLD[\s\S]{0,300}/)?.[0],
    );
    check('“send now” says how many are really on their way', d1.sent >= 2 && d1.written === d1.sent && d1.live === false, JSON.stringify(d1));
    await ok('(the brief emails are switched off)', '/mail/config', { token: T.sa, method: 'PUT', body: { events: { digest: false, digest_admin: false } } });
    const d2 = await ok('the admin sends it again', '/digest/send', { token: T.asha, method: 'POST' });
    check('…with the brief switched off: written to the log, none sent', d2.sent === 0 && d2.written >= 2, JSON.stringify(d2));
    // put things back as the other checks expect them
    await ok('(the brief emails are switched on again)', '/mail/config', {
      token: T.sa,
      method: 'PUT',
      body: { events: { digest: true, digest_admin: true }, url: cfgWas.url || '', sending: cfgWas.sending },
    });
    await run('UPDATE tenants SET timezone=?, work_days=? WHERE id=?', cal.timezone, cal.work_days, tidA);
    for (const id of [na.id, nu.id]) await ok('(the extra accounts are switched off)', `/users/${id}`, { ...SA, method: 'PATCH', body: { is_active: 0 } });
    for (const id of [sub.id, wtr.id]) await ok('(the extra teams are switched off)', `/services/${id}`, { ...SA, method: 'PATCH', body: { is_active: 0 } });
    await stop();
    await start();
  }

  sec('Notice board: team notices, pop-up before raising, permissions');
  {
    const tid = (await q("SELECT id FROM tenants WHERE slug='alpha'"))[0].id,
      elec = (await q("SELECT id FROM services WHERE code='ELEC' AND tenant_id=?", tid))[0].id;
    const other = (
      await q(
        "SELECT id FROM services WHERE tenant_id=? AND id<>? AND parent_id IS NULL AND id NOT IN (SELECT service_id FROM service_members WHERE user_id=(SELECT id FROM users WHERE email='pavan@example.com')) LIMIT 1",
        tid,
        elec,
      )
    )[0].id;
    const nt = await ok('a provider posts a notice for their own team', '/notices', {
      token: T.pavan,
      method: 'POST',
      body: { service_id: elec, title: 'power cut in block a til 4pm', body: 'Generator work. Power back by 4 pm.', important: true, status: 'published' },
    });
    await fails('…but not for another team', '/notices', { token: T.pavan, method: 'POST', body: { service_id: other, title: 'x', status: 'published' } }, 403);
    await fails(
      '…and not for the whole campus',
      '/notices',
      { token: T.pavan, method: 'POST', body: { service_id: '', title: 'x', status: 'published' } },
      403,
    );
    const camp = await ok('an admin posts one for the whole campus, for students', '/notices', {
      token: T.asha,
      method: 'POST',
      body: { title: 'Fee last date 30 Nov', body: 'Pay at the accounts office.', audience: 'student', status: 'published' },
    });
    const draft = await ok('a draft', '/notices', { token: T.pavan, method: 'POST', body: { service_id: elec, title: 'Draft notice', status: 'draft' } });
    const PDF = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF').toString('base64');
    await ok('a PDF attached', `/notices/${nt.id}/files`, { token: T.pavan, method: 'POST', body: { name: 'schedule.pdf', data: PDF } });
    await fails(
      'not other kinds of files',
      `/notices/${nt.id}/files`,
      {
        token: T.pavan,
        method: 'POST',
        body: { name: 'run.exe', data: 'data:application/octet-stream;base64,' + Buffer.from('MZ' + 'x'.repeat(40)).toString('base64') },
      },
      400,
    );
    const board = (await api('/public/alpha/notices')).data;
    check(
      'the board: live notices only, the important one first',
      board[0].id === nt.id && board[0].important === true && board.some(x => x.id === camp.id),
      JSON.stringify(board.map(x => x.title)),
    );
    check(
      '…drafts never show; files can be opened',
      !board.some(x => x.id === draft.id) &&
        board.find(x => x.id === nt.id).files[0].name === 'schedule.pdf' &&
        (await fetch(API.replace('/api', '') + board.find(x => x.id === nt.id).files[0].url)).status === 200,
    );
    check(
      '“for Faculty” hides the students-only notice',
      !(await api('/public/alpha/notices?for=faculty')).data.some(x => x.id === camp.id) &&
        (await api('/public/alpha/notices?for=student')).data.some(x => x.id === camp.id),
    );
    const pop = (await api(`/public/alpha/notices/for/${elec}`)).data;
    // policies: a provider posts their team's standing rules (text + files); shown on the team's form, never on the board or in the pop-up
    const pol = await ok('a provider posts a policy for their own team', '/notices', {
      token: T.pavan,
      method: 'POST',
      body: {
        kind: 'policy',
        service_id: elec,
        title: 'Electrical work request policy',
        body: 'Requests after 4 pm are done the next working day.',
        status: 'published',
        ends_at: '2020-01-01T00:00:00Z',
      },
    });
    await fails(
      '…not for another team',
      '/notices',
      { token: T.pavan, method: 'POST', body: { kind: 'policy', service_id: other, title: 'x', status: 'published' } },
      403,
    );
    for (const [nm] of [['rules.pdf'], ['photo.png']])
      await ok(`policy file: ${nm}`, `/notices/${pol.id}/files`, { token: T.pavan, method: 'POST', body: { name: nm, data: nm.endsWith('pdf') ? PDF : PNG } });
    const pols = (await api(`/public/alpha/policies/for/${elec}`)).data;
    check(
      "the team's form lists the policy with its files (no end date kept)",
      pols.length === 1 && pols[0].id === pol.id && pols[0].kind === 'policy' && pols[0].files.length === 2 && !pols[0].ends_at,
      JSON.stringify(pols),
    );
    check(
      'a policy is not a notice: not on the board, not in the pop-up',
      !(await api('/public/alpha/notices')).data.some(x => x.id === pol.id) &&
        !(await api(`/public/alpha/notices/for/${elec}`)).data.some(x => x.id === pol.id),
    );
    check('the policy page opens', (await api(`/public/alpha/notices/${pol.id}`)).data?.title === 'Electrical work request policy');
    await ok('withdraw the policy', `/notices/${pol.id}`, { token: T.pavan, method: 'PATCH', body: { end_now: true } });
    check('withdrawn: gone from the form', !(await api(`/public/alpha/policies/for/${elec}`)).data.length);
    check('raising for Electrical: its notice pops up (not the whole-campus one)', pop.length === 1 && pop[0].id === nt.id);
    await api('/public/alpha/notices/seen', { method: 'POST', body: { ids: [nt.id] } });
    await api('/public/alpha/notices/seen', { method: 'POST', body: { ids: [nt.id], outcome: 'answered' } });
    const tk = await api('/public/alpha/tickets', {
      method: 'POST',
      body: {
        service_id: elec,
        name: 'Nia',
        email: 'nia@notice.example.com',
        phone: '9000088881',
        requestor_type: 'student',
        identifier: 'S9',
        department: 'BPT',
        subject: 'Fan not working',
        form_data: { loc_block: 'Main block', loc_floor: '2nd floor', loc_room: 'Notice room 7', issue: 'Fan' },
        seen_notices: [nt.id],
      },
    });
    const tid2 = (await q('SELECT id FROM tickets WHERE ticket_no=? AND tenant_id=?', tk.data?.ticket_no, tid))[0]?.id;
    check(
      'a ticket raised after reading it says so (for the team only)',
      !!tid2 && (await q("SELECT is_internal FROM ticket_events WHERE ticket_id=? AND event_type='notice_seen'", tid2))[0]?.is_internal === 1,
      JSON.stringify(tk.error || ''),
    );
    // a provider shares the team's notice and a policy in a reply; the requester gets them in the email and on the ticket page
    const pol2 = await ok('a live policy to share', '/notices', {
      token: T.pavan,
      method: 'POST',
      body: { kind: 'policy', service_id: elec, title: 'Power work timings', body: 'Work in rooms is done 9 to 5.', status: 'published' },
    });
    const shr = await ok('the ticket lists what can be shared', `/tickets/${tid2}/shareable`, { token: T.pavan });
    check(
      "…the team's live notice and policy, and the campus notice",
      [nt.id, pol2.id, camp.id].every(x => shr.some(y => y.id === x)) && !shr.some(y => y.id === draft.id && 1) && !shr.some(y => y.id === pol.id),
      JSON.stringify(shr.map(x => x.title)),
    );
    await fails(
      'a notice of another team cannot be shared',
      `/tickets/${tid2}/notes`,
      { token: T.pavan, method: 'POST', body: { body: 'See this.', approved: true, shared: [draft.id] } },
      400,
    );
    await ok('reply with a note + notice + policy', `/tickets/${tid2}/notes`, {
      token: T.pavan,
      method: 'POST',
      body: { body: 'Hi, please see the notice and our policy. Thank you.', approved: true, shared: [nt.id, pol2.id] },
    });
    const nmail = (await q("SELECT text_body, html FROM notifications WHERE template_key='note' AND ticket_id=? ORDER BY created_at DESC LIMIT 1", tid2))[0];
    check(
      'the email has the note and "Please see" with both links',
      !!nmail &&
        /Please see/.test(nmail.html + nmail.text_body) &&
        (nmail.html + nmail.text_body).includes(`/notices/${pol2.id}`) &&
        (nmail.html + nmail.text_body).includes(`/notices/${nt.id}`),
      String(nmail?.text_body).slice(0, 300),
    );
    const pubT = (await api(`/public/alpha/tickets/${tk.data.ticket_no}?k=${tk.data.tracking_token}`)).data;
    check(
      "the requester's ticket page lists both, no staff-only details",
      pubT.events.some(e => e.shared?.length === 2 && e.shared.some(x => x.kind === 'policy' && x.title === 'Power work timings') && !('url' in e.shared[0])),
      JSON.stringify(pubT.events.map(e => e.shared)),
    );
    check(
      'each counts one share',
      (await q('SELECT shared FROM notices WHERE id IN (?, ?)', nt.id, pol2.id)).every(r => r.shared === 1),
    );
    await ok('an internal note ignores sharing', `/tickets/${tid2}/notes`, {
      token: T.pavan,
      method: 'POST',
      body: { body: 'internal', is_internal: true, shared: [nt.id] },
    });
    check('…no extra share counted', (await q('SELECT shared FROM notices WHERE id=?', nt.id))[0].shared === 1);
    const n1 = (await api('/notices/' + nt.id, { token: T.pavan })).data;
    check(
      'the team sees the counts: seen, found their answer, raised anyway',
      n1.views === 1 && n1.answered === 1 && n1.raised === 1,
      JSON.stringify([n1.views, n1.answered, n1.raised]),
    );
    check(
      'the title is tidied like a reply (no full stop added)',
      (await api('/notices/' + nt.id, { token: T.pavan })).data.title === 'Power cut in block a till 4pm',
      (await api('/notices/' + nt.id, { token: T.pavan })).data.title,
    );
    const wf = await ok('a Word file attached (named .zip: it is stored under what it really is)', `/notices/${nt.id}/files`, {
      token: T.pavan,
      method: 'POST',
      body: { name: 'circular.zip', data: docxOf() },
    });
    await ok('an Excel file attached', `/notices/${nt.id}/files`, { token: T.pavan, method: 'POST', body: { name: 'timetable.xlsx', data: xlsxOf() } });
    await fails('at most 3 files', `/notices/${nt.id}/files`, { token: T.pavan, method: 'POST', body: { name: 'more.pdf', data: PDF } }, 400, 'at most 3');
    const refused = async (name, data) => (await api(`/notices/${draft.id}/files`, { token: T.pavan, method: 'POST', body: { name, data } })).status === 400;
    check(
      'macro-enabled Office files are refused, whatever they are named and however the macro part is spelt',
      (await refused('macro.docm', docxOf([['word/vbaProject.bin', 'x']], 'application/vnd.ms-word.document.macroEnabled.main+xml'))) &&
        (await refused('plain-name.docx', docxOf([['word/VBAPROJECT.BIN', 'x']]))) &&
        (await refused('sheet.xlsx', xlsxOf([['xl/macrosheets/sheet1.xml', '<x/>']]))) &&
        (await refused('form.docx', docxOf([['word/activeX/activeX1.xml', '<x/>']]))),
    );
    check(
      '…so are templates, a zip with a program in it, a .jar, and a zip that only carries a Word-looking name',
      (await refused('t.dotx', docxOf([], 'application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml'))) &&
        (await refused('tools.docx', docxOf([['setup.exe', 'MZ']]))) &&
        (await refused(
          'app.jar',
          zipOf([
            ['META-INF/MANIFEST.MF', 'Manifest-Version: 1.0'],
            ['word/document.class', 'x'],
          ]),
        )) &&
        (await refused(
          'fake.docx',
          'data:application/octet-stream;base64,' +
            Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('x'.repeat(30) + 'word/document.xml' + 'y'.repeat(30))]).toString('base64'),
        )),
    );
    check(
      '…an empty file and a picture type browsers do not show get a clear reason',
      (
        await api(`/notices/${draft.id}/files`, { token: T.pavan, method: 'POST', body: { name: 'empty.pdf', data: 'data:application/pdf;base64,' } })
      ).error?.message.includes('empty') &&
        (
          await api(`/notices/${draft.id}/files`, {
            token: T.pavan,
            method: 'POST',
            body: { name: 'scan.tiff', data: 'data:image/tiff;base64,' + Buffer.from('II*\0' + 'x'.repeat(40), 'latin1').toString('base64') },
          })
        ).error?.message.includes('JPEG or PNG'),
    );
    const nf = (await api('/public/alpha/notices/' + nt.id)).data.files;
    check(
      'Word and Excel download with their own type and name',
      nf.length === 3 &&
        /wordprocessingml/.test(nf[1].type) &&
        nf[1].name === 'circular.docx' &&
        wf.name === 'circular.docx' &&
        /spreadsheetml/.test(nf[2].type) &&
        /attachment; filename="circular\.docx"/.test((await fetch(APP + nf[1].url)).headers.get('content-disposition') || ''),
      JSON.stringify(nf.map(f => f.name)),
    );
    const longName = await ok('a very long file name keeps its ending', `/notices/${draft.id}/files`, {
      token: T.pavan,
      method: 'POST',
      body: { name: 'x'.repeat(200) + '.pdf', data: PDF },
    });
    check('…cut to 120 characters, still .pdf', longName.name.length === 120 && longName.name.endsWith('.pdf'));
    check(
      'a draft’s file is not public; the team opens it signed in',
      (await fetch(`${APP}/api/notice-files/${longName.key}`)).status === 404 &&
        (await api(`/notices/${draft.id}/files/${longName.key}`, { token: T.pavan, raw: true })).status === 200 &&
        (await api(`/notices/${draft.id}/files/${longName.key}`, { raw: true })).status === 401,
    );
    await fails('removing a file that is not on the notice says so', `/notices/${draft.id}/files/${wf.key}`, { token: T.pavan, method: 'DELETE' }, 404);
    await ok('removing a file', `/notices/${draft.id}/files/${longName.key}`, { token: T.pavan, method: 'DELETE' });
    check(
      '…takes it off the disk too, and both steps are in the audit trail',
      !fs.existsSync(path.join(UPLOADS, longName.key)) &&
        (await q("SELECT count(*)::int n FROM audit_logs WHERE entity_id=? AND action IN ('notice.file_add','notice.file_remove')", draft.id))[0].n === 2,
    );
    const why = async (name, data) => (await api(`/notices/${draft.id}/files`, { token: T.pavan, method: 'POST', body: { name, data } })).error?.message || '';
    check(
      'a file with macros is told so; a file that is no Office file at all is told that, not “macros”',
      /macros are not accepted/.test(
        await why('macro.docm', docxOf([['word/vbaProject.bin', 'x']], 'application/vnd.ms-word.document.macroEnabled.main+xml')),
      ) &&
        /macros are not accepted/.test(await why('sheet.xlsx', xlsxOf([['xl/macrosheets/sheet1.xml', '<x/>']]))) &&
        /macros are not accepted/.test(
          await why(
            'old.doc',
            'data:application/msword;base64,' +
              Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.from('WordDocument_VBA_PROJECT', 'utf16le')]).toString(
                'base64',
              ),
          ),
        ) &&
        /none of these/.test(await why('tools.docx', docxOf([['setup.exe', 'MZ']]))) &&
        !/macros/.test(await why('tools.docx', docxOf([['setup.exe', 'MZ']]))),
    );
    const lbl = await ok(
      'a Word file with what Word itself adds (a sensitivity label, a custom ribbon, a signature, left-overs) is taken',
      `/notices/${draft.id}/files`,
      {
        token: T.pavan,
        method: 'POST',
        body: {
          name: 'labelled.docx',
          data: docxOf([
            ['docMetadata/LabelInfo.xml', '<x/>'],
            ['customUI/customUI14.xml', '<x/>'],
            ['userCustomization/customUI.xml', '<x/>'],
            ['package/services/digital-signature/origin.psdor', ''],
            ['[trash]/0001.dat', 'x'],
          ]),
        },
      },
    );
    await ok('(that file is removed again)', `/notices/${draft.id}/files/${lbl.key}`, { token: T.pavan, method: 'DELETE' });
    const nph = await ok('a camera photo on a notice', `/notices/${draft.id}/files`, {
      token: T.pavan,
      method: 'POST',
      body: { name: 'board.jpg', data: jpgData(cameraJpeg()) },
    });
    const nphB = fs.readFileSync(path.join(UPLOADS, nph.key));
    check(
      "…goes up without the place it was taken or the phone's details (a notice is public); the picture is the same",
      !hides(nphB) && Buffer.compare(jpeg.decode(nphB).data, jpeg.decode(cameraJpeg()).data) === 0 && nph.name === 'board.jpg',
    );
    await ok('(that photo is removed again)', `/notices/${draft.id}/files/${nph.key}`, { token: T.pavan, method: 'DELETE' });
    // several uploads arriving together must not pass the limit of 3
    const many = await ok('a notice for the upload race', '/notices', {
      token: T.pavan,
      method: 'POST',
      body: { service_id: elec, title: 'Upload race', status: 'draft' },
    });
    const race = await Promise.all(
      Array.from({ length: 6 }, (_, i) => api(`/notices/${many.id}/files`, { token: T.pavan, method: 'POST', body: { name: `f${i}.pdf`, data: PDF } })),
    );
    check(
      'six uploads at once: three are kept',
      race.filter(r => r.status === 200).length === 3 &&
        (await q('SELECT count(*)::int n FROM notice_files WHERE notice_id=?', many.id))[0].n === 3 &&
        fs.readdirSync(UPLOADS).filter(f => f.endsWith('.pdf')).length ===
          (
            await q(
              "SELECT (SELECT count(*) FROM notice_files WHERE storage_key LIKE '%.pdf') + (SELECT count(*) FROM attachments WHERE storage_key LIKE '%.pdf') AS n",
            )
          )[0].n,
      race.map(r => r.status).join(' '),
    );
    await ok('deleting that notice', '/notices/' + many.id, { token: T.pavan, method: 'DELETE' });
    check(
      '…removes its files from the disk',
      !(await q('SELECT 1 FROM notice_files WHERE notice_id=?', many.id)).length &&
        fs.readdirSync(UPLOADS).filter(f => f.endsWith('.pdf')).length ===
          (
            await q(
              "SELECT (SELECT count(*) FROM notice_files WHERE storage_key LIKE '%.pdf') + (SELECT count(*) FROM attachments WHERE storage_key LIKE '%.pdf') AS n",
            )
          )[0].n,
    );
    const newTeam = await ok('a new team is created', '/services', {
      token: T.sa,
      tenant: tid,
      method: 'POST',
      body: { code: 'NEWDEPT', name: 'New Department', form_schema: { form_type: 'general', fields: [] } },
    });
    check(
      '…and it is in the notice team list straight away (admin), not for a provider outside it',
      (await api('/notices', { token: T.asha })).data.teams.some(x => x.id === newTeam.id) &&
        !(await api('/notices', { token: T.pavan })).data.teams.some(x => x.id === newTeam.id),
    );
    const later = await ok('a notice scheduled for tomorrow', '/notices', {
      token: T.asha,
      method: 'POST',
      body: { service_id: newTeam.id, title: 'Opens tomorrow', starts_at: new Date(Date.now() + 864e5).toISOString(), status: 'published' },
    });
    check(
      'scheduled: listed for staff as scheduled, not yet on the board',
      (await api('/notices', { token: T.asha })).data.notices.find(x => x.id === later.id)?.state === 'scheduled' &&
        !(await api('/public/alpha/notices')).data.some(x => x.id === later.id),
    );
    await fails('Until must be after Show from', '/notices/' + later.id, { token: T.asha, method: 'PATCH', body: { ends_at: new Date().toISOString() } }, 400);
    await ok('end it now', '/notices/' + nt.id, { token: T.pavan, method: 'PATCH', body: { end_now: true } });
    check(
      'an ended notice leaves the board and the pop-up',
      !(await api('/public/alpha/notices')).data.some(x => x.id === nt.id) && !(await api(`/public/alpha/notices/for/${elec}`)).data.length,
    );
    check(
      'the list for a provider: only their teams',
      (await api('/notices', { token: T.pavan })).data.notices.every(x => x.service_id === elec) &&
        (await api('/notices', { token: T.asha })).data.notices.some(x => x.id === camp.id),
    );
    await fails('a provider can’t delete the campus notice', '/notices/' + camp.id, { token: T.pavan, method: 'DELETE' }, 404);
    await ok('the admin deletes it', '/notices/' + camp.id, { token: T.asha, method: 'DELETE' });
    check('deleted: gone for everyone', !(await api('/public/alpha/notices')).data.some(x => x.id === camp.id));
    check(
      'the file of an ended notice is no longer public either',
      (await fetch(APP + nf[0].url)).status === 404 && (await api(`/notices/${nt.id}/files/${wf.key}`, { token: T.pavan, raw: true })).status === 200,
    );
    // counters
    const cn = await ok('a notice for the counters', '/notices', {
      token: T.pavan,
      method: 'POST',
      body: { service_id: elec, title: 'Counter notice', status: 'published' },
    });
    const seen = body => api('/public/alpha/notices/seen', { method: 'POST', body }),
      cnt = async id => (await q('SELECT views, answered, raised FROM notices WHERE id=?', id))[0];
    await seen({ ids: [cn.id, cn.id, cn.id, cn.id] });
    await seen({ ids: [cn.id], outcome: 'answered' });
    await seen({ ids: [cn.id], outcome: 'answered' });
    await seen({ ids: [draft.id, 'not-an-id', nt.id] });
    check(
      'counters: a notice named four times in one go counts once, answers never pass views, drafts and ended notices are not counted',
      (await cnt(cn.id)).views === 1 && (await cnt(cn.id)).answered === 1 && (await cnt(draft.id)).views === 0 && (await cnt(nt.id)).views === 1,
      JSON.stringify([await cnt(cn.id), await cnt(draft.id), await cnt(nt.id)]),
    );
    check(
      'students see which team posted a notice, never the person; the team sees who',
      (await api('/public/alpha/notices/' + cn.id)).data.posted_by === 'Electrical team' &&
        !JSON.stringify((await api('/public/alpha/notices')).data).includes('Pavan') &&
        (await api('/notices/' + cn.id, { token: T.pavan })).data.posted_by === 'Pavan Provider',
    );
    // who it is for
    const fac = await ok('a team notice for faculty only', '/notices', {
      token: T.pavan,
      method: 'POST',
      body: { service_id: elec, title: 'Faculty lab keys', audience: 'faculty', status: 'published' },
    });
    check(
      'the pop-up before a ticket shows it to faculty and to “All”, not to a student',
      (await api(`/public/alpha/notices/for/${elec}?for=student`)).data.every(x => x.id !== fac.id) &&
        (await api(`/public/alpha/notices/for/${elec}?for=faculty`)).data.some(x => x.id === fac.id) &&
        (await api(`/public/alpha/notices/for/${elec}`)).data.some(x => x.id === fac.id),
    );
    await fails(
      'an unknown “For” is refused, not saved as Everyone',
      '/notices/' + fac.id,
      { token: T.pavan, method: 'PATCH', body: { audience: 'students' } },
      400,
      'who the notice is for',
    );
    // dates
    await fails(
      'a date that does not exist is refused',
      '/notices',
      { token: T.pavan, method: 'POST', body: { service_id: elec, title: 'Bad date', starts_at: '2027-02-30T10:00:00.000Z', status: 'draft' } },
      400,
      'Show from',
    );
    await fails(
      '…so is a bare number or a date without a time zone',
      '/notices',
      { token: T.pavan, method: 'POST', body: { service_id: elec, title: 'Bad date', starts_at: '12', ends_at: '2027-03-01T10:00', status: 'draft' } },
      400,
    );
    await fails(
      'publishing with an Until that is already over is refused',
      '/notices',
      {
        token: T.pavan,
        method: 'POST',
        body: { service_id: elec, title: 'Too late', ends_at: new Date(Date.now() - 3600e3).toISOString(), status: 'published' },
      },
      400,
      'already past',
    );
    // tidying: lengths, saving again, the poster's own words
    const longT = (
      'Fee refund: pls bring ur ID card and ur receipt to the accounts office by 5 pm, pls come early and pls wait in the line ' + 'now '.repeat(10)
    )
      .slice(0, 120)
      .trim();
    const lg = await ok('a title that grows past 120 characters when tidied is saved', '/notices', {
      token: T.pavan,
      method: 'POST',
      body: { service_id: elec, title: longT, status: 'published' },
    });
    check(
      '…and the poster is told the text was tidied',
      lg.tidied === true && lg.title.length > 120 && lg.title.includes('please bring your ID card'),
      JSON.stringify(lg),
    );
    await ok('…it can still be saved again unchanged (text that was tidied is not tidied twice)', '/notices/' + lg.id, {
      token: T.pavan,
      method: 'PATCH',
      body: { title: lg.title, important: true },
    });
    await ok('…and ended', '/notices/' + lg.id, { token: T.pavan, method: 'PATCH', body: { end_now: true } });
    const own = await ok('“use my text exactly” keeps what was typed', '/notices/' + lg.id, {
      token: T.pavan,
      method: 'PATCH',
      body: { title: 'Wen Li seminar on AI, pls come', as_typed: true },
    });
    check(
      '…exactly',
      own.title === 'Wen Li seminar on AI, pls come' &&
        own.tidied === false &&
        (await q('SELECT title FROM notices WHERE id=?', lg.id))[0].title === 'Wen Li seminar on AI, pls come',
    );
    const nul = await ok('a stray NUL character in the text is dropped, not an error', '/notices', {
      token: T.pavan,
      method: 'POST',
      body: { service_id: elec, title: 'Lift\u0000 under repair', body: 'Use the stairs\u0000.', status: 'draft' },
    });
    check(
      '…saved clean',
      (await q('SELECT title, body FROM notices WHERE id=?', nul.id))[0].title === 'Lift under repair' &&
        (await q('SELECT body FROM notices WHERE id=?', nul.id))[0].body === 'Use the stairs.',
    );
    check(
      '…and a NUL in a link is a plain “not found”, never a crash',
      (await api('/public/alpha/notices/%00')).status === 404 &&
        (await fetch(`${APP}/api/notice-files/%00`)).status === 404 &&
        (await api('/notices/%00', { token: T.pavan, method: 'DELETE' })).status === 404 &&
        (await api(`/public/alpha/notices/for/%00`)).status === 200,
    );
    // a draft published later is today's notice
    await run('UPDATE notices SET created_at=?, published_at=NULL WHERE id=?', new Date(Date.now() - 10 * 864e5).toISOString(), nul.id);
    await ok('a draft written ten days ago is published today', '/notices/' + nul.id, { token: T.pavan, method: 'PATCH', body: { status: 'published' } });
    const b2 = (await api('/public/alpha/notices')).data;
    check(
      '…dated today and listed with the newest, not below everything written since',
      b2.filter(x => !x.important)[0]?.id === nul.id && Date.now() - new Date(b2.find(x => x.id === nul.id).published_at) < 60000,
      JSON.stringify(b2.map(x => x.title)),
    );
    // a deactivated team
    const offTeam = await ok('a team with a live notice', '/services', {
      token: T.sa,
      tenant: tid,
      method: 'POST',
      body: { code: 'OFFDEPT', name: 'Off Department', form_schema: { form_type: 'general', fields: [] } },
    });
    const on1 = await ok('its notice', '/notices', {
      token: T.asha,
      method: 'POST',
      body: { service_id: offTeam.id, title: 'Office shifted to block C', status: 'published' },
    });
    await ok('the team is deactivated', '/services/' + offTeam.id, { token: T.sa, tenant: tid, method: 'PATCH', body: { is_active: 0 } });
    const stf = (await api('/notices', { token: T.asha })).data.notices.find(x => x.id === on1.id);
    check(
      'a deactivated team’s notice leaves the board and its own page, and the team’s list says why',
      !(await api('/public/alpha/notices')).data.some(x => x.id === on1.id) &&
        (await api('/public/alpha/notices/' + on1.id)).status === 404 &&
        stf?.state === 'off' &&
        stf.team_active === false,
      JSON.stringify(stf),
    );
    await ok('editing it keeps it with its team', '/notices/' + on1.id, {
      token: T.asha,
      method: 'PATCH',
      body: { service_id: offTeam.id, title: 'Office shifted to block C', body: 'From Monday.' },
    });
    check('…it is not moved to the whole campus', (await q('SELECT service_id FROM notices WHERE id=?', on1.id))[0].service_id === offTeam.id);
    await fails(
      'no new notice for a deactivated team',
      '/notices',
      { token: T.asha, method: 'POST', body: { service_id: offTeam.id, title: 'x', status: 'draft' } },
      400,
      'deactivated',
    );
    await ok('(that team is deleted again)', '/services/' + offTeam.id, { token: T.sa, tenant: tid, method: 'DELETE' });
    // a notice whose Until has passed can still be corrected; a draft cannot go up with an Until that has passed
    const past = new Date(Date.now() - 3600e3).toISOString(),
      ex = await ok('a notice that ends in a minute', '/notices', {
        token: T.pavan,
        method: 'POST',
        body: { service_id: elec, title: 'Lift closed', ends_at: new Date(Date.now() + 60e3).toISOString(), status: 'published' },
      });
    await run('UPDATE notices SET ends_at=? WHERE id=?', past, ex.id);
    const exN = (await api('/notices/' + ex.id, { token: T.pavan })).data;
    await ok('…once it has ended, its text is corrected with the form as it is (same Until, still published)', '/notices/' + ex.id, {
      token: T.pavan,
      method: 'PATCH',
      body: { title: 'Lift closed for repair', ends_at: exN.ends_at, status: 'published' },
    });
    check(
      '…saved, and still ended',
      (await q('SELECT title FROM notices WHERE id=?', ex.id))[0].title === 'Lift closed for repair' &&
        (await api('/notices/' + ex.id, { token: T.pavan })).data.state === 'ended',
    );
    await fails(
      '…but a new Until that has also passed is refused',
      '/notices/' + ex.id,
      { token: T.pavan, method: 'PATCH', body: { ends_at: new Date(Date.now() - 7200e3).toISOString(), status: 'published' } },
      400,
      'already past',
    );
    const exD = await ok('a draft with an Until', '/notices', {
      token: T.pavan,
      method: 'POST',
      body: { service_id: elec, title: 'Draft with an end', ends_at: new Date(Date.now() + 60e3).toISOString(), status: 'draft' },
    });
    await run('UPDATE notices SET ends_at=? WHERE id=?', past, exD.id);
    await fails(
      '…published after its Until has passed is refused, not put up for nobody',
      '/notices/' + exD.id,
      { token: T.pavan, method: 'PATCH', body: { status: 'published' } },
      400,
      'already past',
    );
    for (const x of [ex, exD]) await api('/notices/' + x.id, { token: T.pavan, method: 'DELETE' });
    // a sub-team whose main team is deactivated: its notices are not shown either, and the team list says which team to switch on
    const offMain = await ok('a main team', '/services', {
      token: T.sa,
      tenant: tid,
      method: 'POST',
      body: { code: 'OFFMAIN', name: 'Off Main', form_schema: { form_type: 'general', fields: [] } },
    });
    const offSub = await ok('…with a sub-team', '/services', {
      token: T.sa,
      tenant: tid,
      method: 'POST',
      body: { code: 'OFFSUB', name: 'Off Sub', parent_id: offMain.id, form_schema: { form_type: 'general', fields: [] } },
    });
    const subN = await ok('…which has a live notice', '/notices', {
      token: T.asha,
      method: 'POST',
      body: { service_id: offSub.id, title: 'Sub-team notice', status: 'published' },
    });
    await ok('the main team is deactivated (the sub-team itself stays on)', '/services/' + offMain.id, {
      token: T.sa,
      tenant: tid,
      method: 'PATCH',
      body: { is_active: 0 },
    });
    const subL = (await api('/notices', { token: T.asha })).data,
      subRow = subL.notices.find(x => x.id === subN.id);
    check(
      '…its notice is off for students, and staff are told it is the main team that is off',
      !(await api('/public/alpha/notices')).data.some(x => x.id === subN.id) &&
        subRow?.state === 'off' &&
        subRow.main_off === 'Off Main' &&
        (await api('/notices/' + subN.id, { token: T.asha })).data.main_off === 'Off Main' &&
        !subL.teams.some(x => x.id === offSub.id),
      JSON.stringify(subRow),
    );
    await fails(
      '…no new notice for that sub-team; the reason names the main team',
      '/notices',
      { token: T.asha, method: 'POST', body: { service_id: offSub.id, title: 'x', status: 'draft' } },
      400,
      'Off Main',
    );
    await api('/notices/' + subN.id, { token: T.asha, method: 'DELETE' });
    await ok('(the sub-team is deleted again)', '/services/' + offSub.id, { token: T.sa, tenant: tid, method: 'DELETE' });
    await ok('(and its main team)', '/services/' + offMain.id, { token: T.sa, tenant: tid, method: 'DELETE' });
    // the pop-up shows 10; the server sends an 11th only so that it can say there are more
    const popT = await ok('a team with many notices', '/services', {
      token: T.sa,
      tenant: tid,
      method: 'POST',
      body: { code: 'POPDEPT', name: 'Pop Department', form_schema: { form_type: 'general', fields: [] } },
    });
    for (let i = 0; i < 12; i++)
      await ok(`(notice ${i + 1})`, '/notices', {
        token: T.asha,
        method: 'POST',
        body: { service_id: popT.id, title: `Pop notice ${i + 1}`, status: 'published' },
      });
    check(
      'twelve live notices: the pop-up request gets 11 (10 to show and one that says “more”)',
      (await api(`/public/alpha/notices/for/${popT.id}`)).data.length === 11,
    );
    await ok('(that team and its notices are deleted again)', '/services/' + popT.id, { token: T.sa, tenant: tid, method: 'DELETE' });
    // "raised a ticket anyway"
    const oth = await ok('another team’s notice', '/notices', {
      token: T.asha,
      method: 'POST',
      body: { service_id: other, title: 'Other team notice', status: 'published' },
    });
    const rq3 = {
      service_id: elec,
      requestor_type: 'student',
      identifier: 'S10',
      department: 'BPT',
      subject: 'Fan regulator broken',
      form_data: { loc_block: 'Main block', loc_floor: '2nd floor', loc_room: 'Notice room 8', issue: 'Fan' },
    };
    const tk3 = await api('/public/alpha/tickets', {
      method: 'POST',
      body: { ...rq3, name: 'Omi', email: 'omi@notice.example.com', phone: '9000088882', seen_notices: [cn.id, oth.id, draft.id] },
    });
    check(
      '“raised anyway” counts only what the pop-up showed: the team’s own published notices',
      tk3.status === 200 && (await cnt(cn.id)).raised === 1 && (await cnt(oth.id)).raised === 0 && (await cnt(draft.id)).raised === 0,
      JSON.stringify(tk3.error || [await cnt(cn.id), await cnt(oth.id)]),
    );
    const tk4 = await api('/public/alpha/tickets', {
      method: 'POST',
      body: { ...rq3, name: 'Pia', email: 'pia@notice.example.com', phone: '9000088883', seen_notices: [cn.id] },
    });
    check(
      'a report that joins an existing ticket is counted too',
      tk4.status === 200 && tk4.data.merged === true && (await cnt(cn.id)).raised === 2,
      JSON.stringify(tk4.data || tk4.error),
    );
    await ok('(the other team’s notice is removed)', '/notices/' + oth.id, { token: T.asha, method: 'DELETE' });
    for (const x of [cn, fac, nul, lg, draft]) await api('/notices/' + x.id, { token: T.pavan, method: 'DELETE' });
    check(
      '(the test notices are cleared: Electrical has no live notice left for the screens tested below)',
      !(await api(`/public/alpha/notices/for/${elec}`)).data.length,
    );
    const nd = await ok('a file on the new team’s notice', `/notices/${later.id}/files`, {
      token: T.asha,
      method: 'POST',
      body: { name: 'plan.pdf', data: PDF },
    });
    await ok('a team with notices (and no tickets) can be deleted', '/services/' + newTeam.id, { token: T.sa, tenant: tid, method: 'DELETE' });
    check(
      '…its notices and their files go with it; the notice list still loads',
      !(await q('SELECT 1 FROM notices WHERE service_id=?', newTeam.id)).length &&
        !(await q('SELECT 1 FROM notice_files WHERE notice_id=?', later.id)).length &&
        (await api('/notices', { token: T.asha })).status === 200 &&
        !(await api('/notices', { token: T.asha })).data.teams.some(x => x.id === newTeam.id),
      JSON.stringify(nd || ''),
    );
  }

  sec('Forgot password: a temporary password by email');
  {
    const pav = (await q("SELECT email FROM users WHERE email LIKE 'pavan%' LIMIT 1"))[0].email,
      mustChange = async e => (await q('SELECT must_change_pw m FROM users WHERE email=?', e))[0]?.m;
    const r1 = await api('/auth/forgot', { method: 'POST', body: { email: 'nobody-here@example.com' } }),
      r2 = await api('/auth/forgot', { method: 'POST', body: { email: pav.toUpperCase() } });
    check('the same answer for a known and an unknown email', r1.status === 200 && r2.status === 200 && r1.data.message === r2.data.message);
    const fm = await q("SELECT recipient, body FROM notifications WHERE template_key='password_forgot' ORDER BY created_at DESC");
    const tpw = fm[0]?.body.match(/Temporary password: (\S+)/)?.[1];
    check('only the real account gets the email, with a temporary password', fm.length === 1 && fm[0].recipient === pav && !!tpw);
    const lt = await api('/auth/login', { method: 'POST', body: { email: pav, password: tpw } });
    check('the temporary password signs in and asks for a new password', lt.status === 200 && (await mustChange(pav)) === 1);
    await ok('choosing a new password with the temporary one', '/me/password', {
      token: lt.data.token,
      method: 'POST',
      body: { current: tpw, password: 'Pavan#New2026' },
    });
    check(
      'after that the temporary one stops working and the new one works',
      !(await login(pav, tpw)) && !!(await login(pav, 'Pavan#New2026')) && (await mustChange(pav)) === 0,
    );
    check(
      'choosing a new password signs out every other session of the account; this one carries on with a new token',
      (await api('/me', { token: lt.data.token })).status === 401 && (await api('/me', { token: T.pavan })).status === 401,
    );
    await api('/auth/forgot', { method: 'POST', body: { email: pav } });
    const tpw2 = (
      await q("SELECT body FROM notifications WHERE template_key='password_forgot' AND recipient=? ORDER BY created_at DESC LIMIT 1", pav)
    )[0].body.match(/Temporary password: (\S+)/)[1];
    await api('/auth/forgot', { method: 'POST', body: { email: pav } });
    const again = await api('/auth/forgot', { method: 'POST', body: { email: pav } });
    check(
      'asking again within the hour (anyone can, with your address) does not cancel the temporary password already in the inbox',
      again.status === 200 &&
        again.data.message === r1.data.message &&
        (await q("SELECT count(*)::int n FROM notifications WHERE template_key='password_forgot' AND recipient=?", pav))[0].n === 2 &&
        !!(await login(pav, tpw2)),
    );
    const stuck = await login(pav, tpw2);
    check(
      'a session from a temporary password can only choose a new password: the rest of the desk stays shut',
      (await api('/tickets', { token: stuck })).status === 403 &&
        (await api('/me', { token: stuck })).status === 200 &&
        !('temp_pw_hash' in (await api('/me', { token: stuck })).data.user) &&
        !('password_hash' in (await api('/me', { token: stuck })).data.user) &&
        !('token_v' in (await api('/me', { token: stuck })).data.user),
    );
    await fails(
      '…and the new password cannot be the temporary one again',
      '/me/password',
      { token: stuck, method: 'POST', body: { current: tpw2, password: tpw2 } },
      400,
      'different',
    );
    await q('UPDATE users SET must_change_pw=0 WHERE email=?', pav); // (the person did not use it: their own password still stands)
    check('the own password keeps working while a temporary one is out (no lock-out)', !!(await login(pav, 'Pavan#New2026')));
    await q('UPDATE users SET temp_pw_expires=? WHERE email=?', new Date(Date.now() - 1000).toISOString(), pav);
    const last = (
      await q("SELECT body FROM notifications WHERE template_key='password_forgot' AND recipient=? ORDER BY created_at DESC LIMIT 1", pav)
    )[0].body.match(/Temporary password: (\S+)/)[1];
    check('an expired temporary password is refused', !(await login(pav, last)));
    const tk2 = await login(pav, 'Pavan#New2026');
    const bk = await ok('(back to the usual test password)', '/me/password', {
      token: tk2,
      method: 'POST',
      body: { current: 'Pavan#New2026', password: 'Pavan2026ok' },
    });
    check('the answer carries the new session', (await api('/me', { token: bk.token })).status === 200 && (await api('/me', { token: tk2 })).status === 401);
    // wrong tries are counted per account: a few wrong passwords do not lock the whole campus out, ten do stop that account for a while
    for (let i = 0; i < 10; i++) await api('/auth/login', { method: 'POST', body: { email: 'lata@example.com', password: 'wrong-' + i } });
    const locked = await api('/auth/login', { method: 'POST', body: { email: 'lata@example.com', password: 'wrong-again' } });
    check(
      'ten wrong passwords for one account: that account waits 15 minutes; everyone else on the same network still signs in',
      locked.status === 429 && /Forgot password/.test(locked.error.message) && !!(await login(pav, 'Pavan2026ok')),
      `${locked.status} ${locked.error?.message}`,
    );
    check(
      'a password that is not text is simply wrong (it used to answer 500)',
      (await api('/auth/login', { method: 'POST', body: { email: pav, password: 12345678 } })).status === 401,
    );
    await stop();
    await start(); // (fresh counts)
    T.pavan = await login(pav, 'Pavan2026ok');
  }

  sec('Sessions, headers and checks (18 Nov audit)');
  {
    // one account guessed from many addresses: after 50 wrong passwords in an hour it is locked for everyone, other accounts are not
    const bad = i =>
      api('/auth/login', { method: 'POST', ip: `10.88.${i >> 8}.${i & 255}`, body: { email: 'spread-guess@example.com', password: `Wrong${i}x` } });
    for (let i = 0; i < 50; i++) await bad(i);
    const r = await bad(999);
    check('50 wrong passwords for one account from 50 addresses: the next is refused', r.status === 429, r.status);
    const other = await api('/auth/login', { method: 'POST', ip: '10.88.9.9', body: { email: 'someone-else@example.com', password: 'Wrong1x' } });
    check('…another account is not affected', other.status === 401, other.status);
  }
  {
    const page = await fetch(APP + '/'),
      csp = page.headers.get('content-security-policy') || '';
    check(
      'every page carries a Content-Security-Policy: own scripts only, Google Fonts, pictures from the site and https, not framed',
      /script-src 'self'(;| )/.test(csp) &&
        !/script-src[^;]*unsafe-inline/.test(csp) &&
        /fonts\.googleapis\.com/.test(csp) &&
        /fonts\.gstatic\.com/.test(csp) &&
        /img-src 'self' data: blob: https:/.test(csp) &&
        /frame-ancestors 'none'/.test(csp) &&
        /frame-src 'self' blob:/.test(csp),
      csp,
    );
    const idx = await page.text();
    check(
      '…and the app page has no inline script left (the install catcher is boot.js)',
      !/<script>(?!<\/script>)/.test(idx) && idx.includes('src="boot.js"') && (await fetch(APP + '/boot.js')).status === 200,
    );
    check(
      'the guide page keeps its own small script',
      /script-src 'self' 'unsafe-inline'/.test((await fetch(APP + '/guide/requestor.html')).headers.get('content-security-policy') || ''),
    );
    const big = JSON.stringify({ email: 'x@example.com', password: 'y'.repeat(2e6) });
    check(
      'a request without a sign-in takes a small body (no tens of MB posted to sign-in)',
      (await fetch(API + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: big })).status === 413,
    );
    const hostSent = await new Promise(res => {
      const u = new URL(APP + '/');
      import('node:http').then(h =>
        h
          .get({ host: u.hostname, port: u.port, path: '/', headers: { host: 'evil.example.com' } }, r => {
            r.resume();
            res(r.statusCode);
          })
          .on('error', () => res(0)),
      );
    });
    await new Promise(r => setTimeout(r, 300));
    check(
      'a made-up Host header never becomes the address emails link to',
      hostSent === 200 && !(await q("SELECT 1 FROM app_settings WHERE key='public_base_url' AND value LIKE '%evil%'")).length,
      String(hostSent),
    );
    await fails(
      'the public address must be a plain web address',
      '/mail/config',
      { token: T.sa, method: 'PUT', body: { base: 'https://desk.example.edu/"><script>' } },
      400,
      'plain web address',
    );
    // staff details are checked
    await fails(
      'a staff phone must look like one',
      '/users',
      { token: T.asha, method: 'POST', body: { name: 'Odd Phone', email: 'oddphone@example.com', phone: 'call me' } },
      400,
      'Phone',
    );
    await fails('a name must be text', '/users', { token: T.asha, method: 'POST', body: { name: { x: 1 }, email: 'objname@example.com' } }, 400);
    const nu = await ok('a provider is added', '/users', {
      token: T.asha,
      method: 'POST',
      body: { name: 'Sesha Session', email: 'sesha@example.com', phone: '98765 43210' },
    });
    await fails('is_active takes 1 or 0 only', '/users/' + nu.id, { token: T.asha, method: 'PATCH', body: { is_active: 'no' } }, 400, 'is_active');
    const t0 = await login('sesha@example.com', nu.temp_password);
    const ch = await ok('(they choose their own password)', '/me/password', {
      token: t0,
      method: 'POST',
      body: { current: nu.temp_password, password: 'Sesha#Own2026' },
    });
    const s1 = ch.token,
      s2 = await login('sesha@example.com', 'Sesha#Own2026');
    check('(two sessions work)', (await api('/me', { token: s1 })).status === 200 && (await api('/me', { token: s2 })).status === 200);
    await ok('the admin switches the account off', '/users/' + nu.id, { token: T.asha, method: 'PATCH', body: { is_active: 0 } });
    await ok('…and on again', '/users/' + nu.id, { token: T.asha, method: 'PATCH', body: { is_active: true } });
    check(
      'switching an account off ends its sessions for good, even once it is on again',
      (await api('/me', { token: s1 })).status === 401 && (await api('/me', { token: s2 })).status === 401,
    );
    const s3 = await login('sesha@example.com', 'Sesha#Own2026');
    const rp = await ok('the admin resets the password', `/users/${nu.id}/reset-password`, { token: T.asha, method: 'POST' });
    check(
      'a reset ends the sessions too; the new temporary password opens only “choose a password”',
      (await api('/me', { token: s3 })).status === 401 &&
        !(await login('sesha@example.com', 'Sesha#Own2026')) &&
        (await api('/tickets', { token: await login('sesha@example.com', rp.temp_password) })).status === 403,
    );
    // spreadsheet formulas
    const csv = await (await api('/tickets.csv?status=all', { token: T.asha, raw: true })).text();
    check('CSV cells that would start a formula are written as text', !/(^|,)"[=+@]/m.test(csv), csv.slice(0, 200));
  }

  sec('Remind me later (a provider’s reminder on a ticket)');
  {
    const tk = (
      await q(
        "SELECT id, status, due_at, ticket_no, subject FROM tickets WHERE service_id=? AND status IN ('open','in_progress') ORDER BY created_at LIMIT 1",
        ids.elec,
      )
    )[0];
    const r1 = await ok('a provider sets a reminder for a week', `/tickets/${tk.id}/reminders`, {
      token: T.pavan,
      method: 'POST',
      body: { in: 'week', note: 'Check the new bulb still works' },
    });
    check('it lands about 7 days ahead', Math.abs(new Date(r1.remind_at) - Date.now() - 7 * 864e5) < 120e3);
    await fails('a reminder needs a note', `/tickets/${tk.id}/reminders`, { token: T.pavan, method: 'POST', body: { in: 'day', note: ' ' } }, 400);
    await fails(
      'a reminder must be in the future',
      `/tickets/${tk.id}/reminders`,
      { token: T.pavan, method: 'POST', body: { at: new Date(Date.now() - 3600e3).toISOString(), note: 'x' } },
      400,
    );
    await fails(
      'and within a year',
      `/tickets/${tk.id}/reminders`,
      { token: T.pavan, method: 'POST', body: { at: new Date(Date.now() + 400 * 864e5).toISOString(), note: 'x' } },
      400,
    );
    const at = new Date(Date.now() + 3 * 3600e3).toISOString();
    const r2 = await ok('or for a picked date and time', `/tickets/${tk.id}/reminders`, {
      token: T.pavan,
      method: 'POST',
      body: { at, note: 'Call the electrician' },
    });
    const after = (await q('SELECT status, due_at FROM tickets WHERE id=?', tk.id))[0];
    check('the ticket itself does not change', after.status === tk.status && after.due_at === tk.due_at);
    const tv = (await api(`/tickets/${tk.id}`, { token: T.pavan })).data;
    check('the ticket page lists my reminders, soonest first', tv.reminders.length === 2 && tv.reminders[0].id === r2.id);
    check(
      'the admin on the same ticket does not see them (they are mine)',
      (await api(`/tickets/${tk.id}`, { token: T.sa, tenant: (await q('SELECT tenant_id FROM tickets WHERE id=?', tk.id))[0].tenant_id })).data?.reminders
        ?.length === 0,
    );
    await fails(
      'someone without the ticket cannot set one',
      `/tickets/${tk.id}/reminders`,
      { token: T.bina, method: 'POST', body: { in: 'day', note: 'x' } },
      404,
    );
    // what is typed: only text for the note; a date and time without a zone is campus time
    await fails(
      'a note that is not text is refused (it used to answer 500)',
      `/tickets/${tk.id}/reminders`,
      { token: T.pavan, method: 'POST', body: { in: 'day', note: 12345 } },
      400,
    );
    await fails('…a list too', `/tickets/${tk.id}/reminders`, { token: T.pavan, method: 'POST', body: { in: 'day', note: ['a', 'b'] } }, 400);
    const d10 = new Date(Date.now() + 10 * 864e5).toISOString().slice(0, 10);
    const r3 = await ok('a date and time as typed in the box, with no time zone', `/tickets/${tk.id}/reminders`, {
      token: T.pavan,
      method: 'POST',
      body: { at: `${d10}T10:00`, note: 'Ten in the morning' },
    });
    check('…is campus time: 10:00 in India, whatever the device or the server is set to', r3.remind_at === `${d10}T04:30:00.000Z`, r3.remind_at);
    await ok('(that one is cleared)', `/reminders/${r3.id}/done`, { token: T.pavan, method: 'POST' });
    // a reminder on a ticket that then moves to a team its owner is not in
    const tidR = (await q('SELECT tenant_id FROM tickets WHERE id=?', tk.id))[0].tenant_id,
      mvR = await raise('alpha', elecBody('Remmove', 'remmove@example.com')),
      mvT = (await q('SELECT id FROM tickets WHERE ticket_no=? AND tenant_id=?', mvR.data?.ticket_no, tidR))[0].id;
    const away = (
      await q(
        "SELECT id FROM services s WHERE tenant_id=? AND is_active=1 AND parent_id IS NULL AND coalesce(form_schema::jsonb->>'form_type','')<>'food' AND id NOT IN (SELECT service_id FROM service_members WHERE user_id=(SELECT id FROM users WHERE email='pavan@example.com')) ORDER BY name LIMIT 1",
        tidR,
      )
    )[0].id;
    const r4 = await ok('a reminder on another ticket', `/tickets/${mvT}/reminders`, {
      token: T.pavan,
      method: 'POST',
      body: { in: 'day', note: 'Check the fan' },
    });
    await ok('…which is then moved to a team the provider is not in', `/tickets/${mvT}/transfer`, {
      token: T.pavan,
      method: 'POST',
      body: { service_id: away, note: 'This belongs to another team.', approved: true },
    });
    await q('UPDATE ticket_reminders SET remind_at=? WHERE id IN (?, ?)', new Date(Date.now() - 60e3).toISOString(), r2.id, r4.id);
    await stop();
    await start();
    await new Promise(r => setTimeout(r, 6500)); // the worker runs 5 s after start
    const mail = await q("SELECT recipient, subject, body, text_body FROM notifications WHERE template_key='reminder' AND ticket_id=?", tk.id);
    check(
      'when it comes due the provider is emailed once; the note is in the email, never in its subject (subjects show in the Email log)',
      mail.length === 1 &&
        mail[0].subject === `[${tk.ticket_no}] Reminder: ${tk.subject}` &&
        mail[0].body.includes('> Call the electrician') &&
        /Status: /.test(mail[0].text_body) &&
        !/We'll email you|You can reopen|ask to reopen/.test(mail[0].text_body),
      JSON.stringify(mail.map(m => [m.subject, m.text_body.slice(0, 300)])),
    );
    check(
      'a reminder on a ticket its owner can no longer open is not mailed, and leaves their list',
      (await q("SELECT 1 FROM notifications WHERE template_key='reminder' AND ticket_id=?", mvT)).length === 0 &&
        (await q('SELECT done_at FROM ticket_reminders WHERE id=?', r4.id))[0].done_at !== null &&
        !(await api('/reminders', { token: T.pavan })).data.due.some(m => m.id === r4.id),
    );
    const mine = (await api('/reminders', { token: T.pavan })).data;
    check(
      'it shows as due on Home; the week one is still upcoming',
      mine.due.length === 1 && mine.due[0].id === r2.id && mine.upcoming.some(m => m.id === r1.id),
    );
    await fails('only its owner can clear it', `/reminders/${r2.id}/done`, { token: T.lata, method: 'POST' }, 404);
    await ok('marking it done', `/reminders/${r2.id}/done`, { token: T.pavan, method: 'POST' });
    check('done reminders leave the list', (await api('/reminders', { token: T.pavan })).data.due.length === 0);
  }

  sec('Start-up and staff New ticket (18 Nov audit)');
  {
    const idx = (
      await q("SELECT indexname FROM pg_indexes WHERE indexname IN ('t_closed_by','att_ticket','att_key','nf_notice','ntf_ticket','ntf_queue')")
    ).map(r => r.indexname);
    check(
      "indexes for the look-ups that used to read whole tables (closed tickets, a ticket's files, a notice's files, the email queue)",
      idx.length === 6,
      idx.join(','),
    );
    const body = {
      channel: 'walk_in',
      service_id: ids.elec,
      name: 'Twice Sent',
      email: 'twice@example.com',
      subject: 'Sent twice on a slow line',
      idempotency_key: 'staff-idem-1',
      form_data: { loc_block: 'Main block', loc_floor: 'Ground floor', loc_room: 'Lobby', issue: 'Light' },
    };
    const a1 = await ok('staff New ticket sent once', '/tickets', { token: T.pavan, method: 'POST', body });
    const a2 = await ok('…and the same form again (a second tap)', '/tickets', { token: T.pavan, method: 'POST', body });
    check(
      'the same form sent twice makes one ticket',
      a1?.id && a1.id === a2?.id && (await q("SELECT count(*)::int n FROM tickets WHERE idempotency_key='staff-idem-1'"))[0].n === 1,
    );
    check(
      'the start-up lock on the tables is let go once they are up to date (a helper script is never kept waiting)',
      (await q("SELECT count(*)::int n FROM pg_locks WHERE locktype='advisory' AND objid=746100"))[0].n === 0,
    );
  }

  sec('Food: rate a meal (feedback) or report a problem (ticket)');
  {
    // its own block
    await stop();
    await start({ FOOD_REPORT_KEY: 'food-report-key-0123456789' });
    const A = { token: T.sa, tenant: (await q("SELECT id FROM tenants WHERE slug='alpha'"))[0].id },
      aid = A.tenant;
    const { mealAt, DEFAULT_MEAL_WINDOWS: W } = await import('../public/shared.js');
    check(
      'default meal by time: being served, else the one just finished, else breakfast',
      mealAt(W, '07:00') === 'breakfast' &&
        mealAt(W, '10:45') === 'breakfast' &&
        mealAt(W, '12:00') === 'lunch' &&
        mealAt(W, '16:00') === 'snacks' &&
        mealAt(W, '20:00') === 'dinner' &&
        mealAt(W, '23:40') === 'dinner' &&
        mealAt(W, '05:00') === 'breakfast',
    );
    const pavanId = (await q("SELECT id FROM users WHERE email='pavan@example.com'"))[0].id;
    const fsvc = await ok('a Food service (form type Food)', '/services', {
      ...A,
      method: 'POST',
      body: { code: 'FOODX', name: 'Food & Catering', form_schema: { form_type: 'food', fields: [] } },
    });
    await ok('the kitchen provider', `/services/${fsvc.id}/members`, { ...A, method: 'PUT', body: { user_ids: [pavanId] } });
    await fails('meal times must be HH:MM, start before end', '/food/settings', { ...A, method: 'PUT', body: { windows: { lunch: ['15:00', '12:00'] } } }, 400);
    // every meal starts at midnight here, so the checks below can rate "today's" meals whatever the clock says (a meal not served yet cannot be rated: tested further down)
    await ok('admin adds messes and meal times', '/food/settings', {
      ...A,
      method: 'PUT',
      body: {
        locations: [{ name: 'Boys mess' }, { name: 'Girls mess' }],
        windows: { breakfast: ['00:00', '10:30'], lunch: ['00:00', '15:00'], dinner: ['00:00', '22:00'] },
      },
    });
    await fails('a provider cannot change them', '/food/settings', { token: T.pavan, method: 'PUT', body: { locations: [] } }, 403);
    const fi = await ok('the food screens’ data', '/public/alpha/food');
    check(
      'locations, meal times, chips and categories for the forms',
      fi.locations.length === 2 &&
        fi.windows.dinner[1] === '22:00' &&
        fi.meals.join() === 'breakfast,lunch,dinner' &&
        fi.chips.includes('Cold food') &&
        fi.categories.length === 7 &&
        fi.meals.includes(fi.meal_now),
    );
    const L1 = fi.locations[0].id,
      L2 = fi.locations[1].id,
      fb = (b, dk = 'dev-' + Math.random().toString(36).slice(2, 12)) => api('/public/alpha/food/feedback', { method: 'POST', body: { device_key: dk, ...b } });
    let r = await fb({ location_id: L1, meal: 'lunch' });
    check('a rating needs stars', r.status === 400 && /stars/.test(r.error.message));
    r = await fb({ location_id: L1, meal: 'lunch', rating: 2, chips: ['Cold food', 'Taste'], comment: 'Rice was cold' }, 'dev-once-0001');
    check(
      'feedback saved, anonymous, no ticket',
      r.status === 200 &&
        /goes to the kitchen team/.test(r.data.message) &&
        (await q('SELECT count(*)::int n FROM tickets WHERE service_id=?', fsvc.id))[0].n === 0,
    );
    r = await fb({ location_id: L1, meal: 'lunch', rating: 4 }, 'dev-once-0001');
    check('one rating per meal per device a day', r.status === 409 && /already rated lunch/.test(r.error.message));
    check('unknown chips are refused', (await fb({ location_id: L1, meal: 'lunch', rating: 3, chips: ['Bad vibes'] })).status === 400);
    for (const [rt, meal, loc, chips] of [
      [5, 'lunch', L2, ['Good food 👍']],
      [4, 'breakfast', L1, []],
      [1, 'dinner', L1, ['Cold food', 'Quantity']],
    ])
      await fb({ location_id: loc, meal, rating: rt, chips, name: 'Roll 23BPT01' });
    const PNGF = [{ name: 'p.png', type: 'image/png', source: 'camera', data: PNG }];
    const cb = (who, extra = {}) => ({
      location_id: L1,
      meal: 'lunch',
      category: 'insect',
      description: 'Insect in the dal',
      name: who,
      email: `${who.toLowerCase()}@food.example.com`,
      phone: '9000044444',
      ...extra,
    });
    r = await api('/public/alpha/food/complaint', { method: 'POST', body: cb('Fa', { description: '' }) });
    check(
      'a photo is optional (only the description is asked for here)',
      r.status === 400 && !/photo/i.test(r.error.message) && /describe/i.test(r.error.message),
      r.error?.message,
    );
    r = await api('/public/alpha/food/complaint', {
      method: 'POST',
      body: cb('Fa', {
        files: [{ name: 'a.pdf', type: 'application/pdf', data: 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4 x').toString('base64') }],
      }),
    });
    check('photos only (no PDFs)', r.status === 400);
    const c1 = (await api('/public/alpha/food/complaint', { method: 'POST', body: cb('Fa', { files: PNGF }) })).data,
      c2 = (await api('/public/alpha/food/complaint', { method: 'POST', body: cb('Fb', { files: PNGF }) })).data;
    const ct = (await q('SELECT * FROM tickets WHERE tenant_id=? AND ticket_no=?', aid, c1?.ticket_no))[0];
    check(
      'a complaint is a normal ticket for the food service, with location, meal and category',
      ct?.service_id === fsvc.id && ct.meal === 'lunch' && ct.food_category === 'insect' && ct.food_location_id === L1 && ct.subject.includes('Insect'),
      JSON.stringify(c1),
    );
    check(
      'the same problem at the same mess today joins that ticket, under its own number',
      c2?.ticket_no !== c1.ticket_no &&
        c2.merged &&
        c2.affected_count === 2 &&
        (await q('SELECT ticket_id FROM ticket_requestors WHERE tenant_id=? AND ticket_no=?', aid, c2.ticket_no))[0]?.ticket_id === ct.id,
    );
    const c3 = (await api('/public/alpha/food/complaint', { method: 'POST', body: cb('Fc', { category: 'other', files: PNGF }) })).data,
      c4 = (await api('/public/alpha/food/complaint', { method: 'POST', body: cb('Fd', { category: 'other', files: PNGF }) })).data;
    check('"Something else" complaints never merge', c3.ticket_no !== c4.ticket_no && !c4.merged);
    check(
      'the requestor gets the usual acknowledgement email',
      (await q("SELECT 1 FROM notifications WHERE template_key='created' AND ticket_id=? AND recipient='fa@food.example.com'", ct.id)).length === 1,
    );
    r = await fb({ location_id: L2, meal: 'lunch', converted_from_complaint: true, chips: ['Hygiene look'], comment: 'Tables dirty', name: 'Fe' }, null);
    const conv = (await q('SELECT * FROM food_feedback WHERE tenant_id=? AND converted_from_complaint', aid))[0];
    check(
      '"No, send as feedback": saved as feedback, no stars needed, comment and chip kept, no ticket',
      r.status === 200 && conv?.rating === null && conv.comment === 'Tables dirty' && conv.chips[0] === 'Hygiene look',
    );
    const dash = await ok('the kitchen provider’s dashboard', '/food/dashboard', { token: T.pavan });
    check(
      'today per meal: average, count and top chips',
      dash.today.per_meal.lunch.count === 2 &&
        dash.today.per_meal.lunch.avg === 3.5 &&
        dash.today.per_meal.dinner.chips[0].chip === 'Cold food' &&
        dash.today.total === 5 &&
        dash.complaints === 3,
      JSON.stringify(dash.today.per_meal.lunch),
    );
    check('location filter', (await api(`/food/dashboard?location=${L2}`, { token: T.pavan })).data.today.total === 2);
    await fails('only the food team and admins see food scores', '/food/dashboard', { token: T.lata }, 403);
    // feedback for a chosen day; meals and tags set by the admin
    {
      const pf = (await api('/public/alpha/food')).data,
        dback = n => {
          const d = new Date(pf.today + 'T00:00:00Z');
          d.setUTCDate(d.getUTCDate() - n);
          return d.toISOString().slice(0, 10);
        };
      const y = await fb({ location_id: L1, meal: 'lunch', meal_date: dback(1), rating: 4 }, 'dev-yday-1');
      check(
        'feedback for yesterday’s lunch is kept under yesterday',
        y.status === 200 && (await q("SELECT meal_date::text d FROM food_feedback WHERE device_key='dev-yday-1'"))[0]?.d === dback(1),
        JSON.stringify(y.error),
      );
      check(
        'the same phone can’t rate that lunch twice; the message names the day',
        (r => r.status === 409 && / on /.test(r.error.message))(await fb({ location_id: L1, meal: 'lunch', meal_date: dback(1), rating: 2 }, 'dev-yday-1')),
      );
      check('not a future day', (await fb({ location_id: L1, meal: 'lunch', meal_date: dback(-1), rating: 4 })).status === 400);
      check('not more than 6 days back', (await fb({ location_id: L1, meal: 'lunch', meal_date: dback(7), rating: 4 })).status === 400);
      const before = (await api('/food/settings', A)).data;
      check('settings list the three default meals (Breakfast, Lunch, Dinner) and tags', before.meals.length === 3 && before.chips.includes('Cold food'));
      await fails('a meal needs a name', '/food/settings', { ...A, method: 'PUT', body: { meals: [{ name: '', start: '08:00', end: '09:00' }] } }, 400);
      await ok('admin adds Brunch, switches off Dinner and sets their own tags', '/food/settings', {
        ...A,
        method: 'PUT',
        body: {
          meals: [...before.meals.map(m => ({ ...m, active: m.key !== 'dinner' })), { name: 'Brunch', start: '00:00', end: '11:30' }],
          chips: ['Tasty', 'Too oily', 'Small portion'],
        },
      });
      const pf2 = (await api('/public/alpha/food')).data;
      check(
        'the form now offers Brunch and not Dinner, with the new tags',
        pf2.meals.includes('brunch') &&
          !pf2.meals.includes('dinner') &&
          pf2.meal_list.find(m => m.key === 'brunch').name === 'Brunch' &&
          pf2.chips.join() === 'Tasty,Too oily,Small portion',
      );
      check('a switched-off meal can’t be rated', (await fb({ location_id: L1, meal: 'dinner', rating: 4 })).status === 400);
      check(
        'old tags are refused, new ones accepted',
        (await fb({ location_id: L1, meal: 'brunch', rating: 3, chips: ['Cold food'] })).status === 400 &&
          (await fb({ location_id: L1, meal: 'brunch', rating: 3, chips: ['Tasty'] })).status === 200,
      );
      for (const [i, c] of ['Dal was too salty', 'too salty and cold rice', 'Cold rice, too salty again'].entries())
        await fb({ location_id: L1, meal: 'brunch', rating: 2, comment: c }, 'dev-kw-' + i);
      const dsh = (await api('/food/dashboard', { token: T.pavan })).data;
      check(
        'the kitchen dashboard shows Brunch, per day and meal',
        dsh.meals.some(m => m.key === 'brunch') && dsh.today.per_meal.brunch.count === 4 && Array.isArray(dsh.period.counts.brunch),
      );
      const kw = dsh.period.keywords,
        salty = kw.find(k => k.word === 'too salty');
      check(
        'major keywords from written reviews: “too salty” 3 times, with example reviews',
        salty?.count === 3 && salty.examples.length === 3 && kw.some(k => k.word === 'cold rice' && k.count === 2),
        JSON.stringify(kw.slice(0, 5).map(k => [k.word, k.count])),
      );
      check('…and per meal', dsh.period.per_meal.brunch.keywords[0]?.word === 'too salty' && dsh.period.reviews >= 3);
      const mv = (await api('/food/meal?meal=brunch', { token: T.pavan })).data;
      check(
        'one meal’s page: every entry with its cumulative summary',
        mv.total === 4 && mv.rows.length === 4 && mv.summary.per_meal.brunch.count === 4 && mv.summary.keywords[0]?.word === 'too salty',
        JSON.stringify({ t: mv.total }),
      );
      check(
        '…filter by stars and by written reviews',
        (await api('/food/meal?meal=brunch&stars=3', { token: T.pavan })).data.total === 1 &&
          (await api('/food/meal?meal=brunch&written=1', { token: T.pavan })).data.total === 3,
      );
      await fails('only the food team sees it', '/food/meal?meal=brunch', { token: T.lata }, 403);
      await ok('admin puts the defaults back', '/food/settings', {
        ...A,
        method: 'PUT',
        body: { meals: before.meals.map(m => ({ ...m, active: true })), chips: before.default_chips },
      });
      check('back to three meals', (await api('/public/alpha/food')).data.meals.join() === 'breakfast,lunch,dinner');
      const cs = dsh.complaint_split;
      check(
        'the kitchen sees complaints apart from feedback: total, open, by problem and by meal',
        cs.total >= 1 && cs.open >= 1 && cs.by_category.length >= 1 && cs.by_meal.reduce((x, y) => x + y.count, 0) === cs.total,
        JSON.stringify(cs),
      );
      const fj = (
        await q(
          "SELECT id FROM tickets WHERE service_id=? AND joined_into IS NULL AND created_date=(now() AT TIME ZONE 'Asia/Kolkata')::date LIMIT 1",
          dsh.service.id,
        )
      )[0];
      await run('UPDATE tickets SET joined_into=? WHERE id=?', ids.t1, fj.id); // joined into another ticket: that one counts it
      const cs2 = (await api('/food/dashboard', { token: T.pavan })).data.complaint_split;
      await run('UPDATE tickets SET joined_into=NULL WHERE id=?', fj.id);
      check(
        'I5: a complaint joined into another is not counted again on the kitchen dashboard (nor in the food reports)',
        cs2.total === cs.total - 1,
        JSON.stringify([cs.total, cs2.total]),
      );
    }
    // the export: meal names, a campus-time column, and nothing a spreadsheet would run as a formula
    const pf = (await api('/public/alpha/food')).data,
      dback = n => {
        const d = new Date(pf.today + 'T00:00:00Z');
        d.setUTCDate(d.getUTCDate() - n);
        return d.toISOString().slice(0, 10);
      };
    await fb({ location_id: L1, meal: 'breakfast', rating: 3, comment: '=HYPERLINK("http://attacker.example","menu")', name: '@SUM(1+1)' }, 'dev-csv-0001');
    const csvB = Buffer.from(await (await fetch(`${API}/food/feedback.csv`, { headers: { authorization: 'Bearer ' + T.pavan } })).arrayBuffer()),
      csvF = csvB.toString('utf8');
    check(
      'CSV export: the meal by its name, typed text that looks like a formula made plain text, readable in Excel',
      csvB[0] === 0xef &&
        csvB[1] === 0xbb &&
        csvB[2] === 0xbf &&
        csvF.slice(1).startsWith('meal_date,meal,meal_key,location,rating') &&
        /"Breakfast","breakfast"/.test(csvF) &&
        csvF.includes(`"'=HYPERLINK(""http://attacker.example"",""menu"")"`) &&
        csvF.includes(`"'@SUM(1+1)"`) &&
        /sent_at_campus_time/.test(csvF),
      csvF.slice(0, 200),
    );
    // what may be rated, and by whom
    check(
      'wrong kinds of values are refused, not guessed at (stars as true or a list, a review that is not text, 30 February)',
      (await fb({ location_id: L1, meal: 'lunch', rating: true })).status === 400 &&
        (await fb({ location_id: L1, meal: 'lunch', rating: [5] })).status === 400 &&
        (await fb({ location_id: L1, meal: 'lunch', rating: 4, comment: { a: 1 } })).status === 400 &&
        (await fb({ location_id: L1, meal: 'lunch', rating: 4, meal_date: pf.today.slice(0, 5) + '02-30' })).status === 400,
    );
    const noKey = b => api('/public/alpha/food/feedback', { method: 'POST', body: b });
    const nk1 = await noKey({ location_id: L2, meal: 'breakfast', rating: 1 }),
      nk2 = await noKey({ location_id: L2, meal: 'breakfast', rating: 1 });
    check('leaving the device key out does not allow rating one meal again and again', nk1.status === 200 && nk2.status === 409, `${nk1.status} ${nk2.status}`);
    const hNow = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
    if (hNow < 21) {
      // a meal that starts two hours from now (not possible to set up in the last hours of the day)
      const cur = (await api('/food/settings', A)).data.meals;
      await ok('a meal that is served later today', '/food/settings', {
        ...A,
        method: 'PUT',
        body: { meals: [...cur, { name: 'Late snack', start: `${String(hNow + 2).padStart(2, '0')}:00`, end: '23:59' }] },
      });
      const lateR = await fb({ location_id: L1, meal: 'late_snack', rating: 4 }),
        ydayR = await fb({ location_id: L1, meal: 'late_snack', rating: 4, meal_date: dback(1) });
      check(
        'a meal of today that has not been served yet cannot be rated; yesterday’s can',
        lateR.status === 400 && /not been served yet/.test(lateR.error.message) && ydayR.status === 200,
        JSON.stringify(lateR.error),
      );
      await ok('(that meal is removed: it has a rating, so it is switched off and keeps its name)', '/food/settings', {
        ...A,
        method: 'PUT',
        body: { meals: cur },
      });
      check(
        '…a removed meal that was rated stays, switched off; the form no longer offers it',
        (await api('/food/settings', A)).data.meals.some(m => m.key === 'late_snack' && !m.active) &&
          !(await api('/public/alpha/food')).data.meals.includes('late_snack'),
      );
    } else check('(a meal not served yet cannot be rated: not checked in the last hours of the day)', true);
    const cur2 = (await api('/food/settings', A)).data.meals;
    await ok('a meal added by mistake', '/food/settings', {
      ...A,
      method: 'PUT',
      body: { meals: [...cur2, { name: 'Brekfast typo', start: '00:00', end: '09:00' }] },
    });
    await ok('…and removed again', '/food/settings', { ...A, method: 'PUT', body: { meals: cur2 } });
    check('a removed meal that was never rated is deleted for good', !(await api('/food/settings', A)).data.meals.some(m => /typo/.test(m.name)));
    const twoCol = (await api('/food/settings', A)).data.meals.filter(m => m.active).map(m => m.color);
    check('every meal has its own colour', new Set(twoCol).size === twoCol.length, twoCol.join());
    // settings are saved all together or not at all
    const tagsBefore = (await api('/food/settings', A)).data.chips;
    await fails(
      'a save with one wrong part is refused as a whole',
      '/food/settings',
      { ...A, method: 'PUT', body: { chips: ['Only this'], locations: [{ name: 'Same' }, { name: 'same' }] } },
      400,
      'same name',
    );
    check('…nothing of it was saved', (await api('/food/settings', A)).data.chips.join() === tagsBefore.join());
    await fails(
      'odd values are refused, not saved as “[object Object]”',
      '/food/settings',
      { ...A, method: 'PUT', body: { meals: [{ name: {}, start: '08:00', end: '09:00' }] } },
      400,
    );
    await fails('…', '/food/settings', { ...A, method: 'PUT', body: { meals: [null] } }, 400);
    await ok('two messes swap names in one save', '/food/settings', {
      ...A,
      method: 'PUT',
      body: {
        locations: [
          { id: L1, name: 'Girls mess' },
          { id: L2, name: 'Boys mess' },
        ],
      },
    });
    await ok('(and back)', '/food/settings', {
      ...A,
      method: 'PUT',
      body: {
        locations: [
          { id: L1, name: 'Boys mess' },
          { id: L2, name: 'Girls mess' },
        ],
      },
    });
    check('…and the change is in the audit trail', (await q("SELECT count(*)::int n FROM audit_logs WHERE action='food.settings'"))[0].n >= 3);
    // praise is not an issue
    await ok('the admin marks which tags are praise', '/food/settings', {
      ...A,
      method: 'PUT',
      body: { chips: [...tagsBefore.filter(c => c !== 'Tasty'), 'Tasty'], good_chips: ['Tasty', 'Good food 👍'] },
    });
    for (const i of [1, 2, 3]) await fb({ location_id: L1, meal: 'breakfast', rating: 5, chips: ['Tasty'] }, 'dev-good-' + i);
    const dg = (await api('/food/dashboard', { token: T.pavan })).data,
      repG = (await (await fetch(`${API}/reports/food/daily?tenant=alpha&format=json`, { headers: { 'x-report-key': 'food-report-key-0123456789' } })).json())
        .data;
    check(
      'the dashboard knows which tags are praise; the daily email’s “Top 3 issues” leaves them out',
      dg.good_chips.includes('Tasty') &&
        dg.period.chips.some(c => c.chip === 'Tasty') &&
        !/<li>Tasty/.test(repG.html.match(/Top 3 issues[\s\S]*?<\/ol>|Top 3 issues[\s\S]*?No issues tagged/)?.[0] || 'x<li>Tasty') &&
        !/<li>Good food/.test(repG.html.match(/Top 3 issues[\s\S]*?<\/ol>|Top 3 issues[\s\S]*?No issues tagged/)?.[0] || ''),
      repG.html.match(/Top 3 issues[\s\S]{0,300}/)?.[0],
    );
    await ok('(tags back to the standard ones)', '/food/settings', { ...A, method: 'PUT', body: { chips: tagsBefore } });
    // a rating that comes in late for an earlier day is in the next daily report
    await run(
      "INSERT INTO food_feedback (id, tenant_id, location_id, meal, rating, chips, comment, meal_date, created_at) VALUES (gen_random_uuid()::text, ?, ?, 'dinner', 2, '{}', 'Late night rating for yesterday dinner', ?, ?)",
      aid,
      L1,
      dback(1),
      new Date().toISOString(),
    );
    const repL = (
      await (await fetch(`${API}/reports/food/daily?tenant=alpha&format=json`, { headers: { 'x-report-key': 'food-report-key-0123456789' } })).json()
    ).data;
    check(
      '…listed under “Came in since the last report, for earlier days”',
      /Came in since the last report, for earlier days/.test(repL.html) && /Late night rating for yesterday dinner/.test(repL.html),
    );
    // dates
    await fails(
      'a range of more than 400 days is refused with a clear message',
      '/food/dashboard?from=2024-01-01&to=2026-01-01',
      { token: T.pavan },
      400,
      '400 days',
    );
    // one meal's page: the next page starts after the last row shown, also when new feedback arrived meanwhile
    for (let i = 0; i < 55; i++)
      await run(
        "INSERT INTO food_feedback (id, tenant_id, location_id, meal, rating, chips, meal_date, created_at) VALUES (gen_random_uuid()::text, ?, ?, 'lunch', 4, '{}', ?, ?)",
        aid,
        L1,
        pf.today,
        new Date(Date.now() - 60000 - i * 1000).toISOString(),
      );
    const pg1 = (await api('/food/meal?meal=lunch', { token: T.pavan })).data;
    await fb({ location_id: L2, meal: 'lunch', rating: 5 }, 'dev-page-new1');
    const pg2 = (await api(`/food/meal?meal=lunch&offset=50&after=${pg1.rows.at(-1).id}`, { token: T.pavan })).data;
    check(
      '“Show more” repeats no row when a new rating arrived in between',
      pg1.rows.length === 50 && pg2.rows.length > 0 && !pg2.rows.some(r => pg1.rows.some(x => x.id === r.id)),
      `${pg1.rows.length} ${pg2.rows.length}`,
    );
    // complaints: what joins a ticket and what does not
    const cmp = o =>
      api('/public/alpha/food/complaint', {
        method: 'POST',
        body: {
          location_id: L2,
          meal: 'breakfast',
          category: 'spoiled',
          description: 'Stale bread at breakfast',
          name: 'Cmp',
          email: 'cmp@food.example.com',
          phone: '9000044451',
          requestor_type: 'student',
          ...o,
        },
      });
    const k1 = await cmp({}),
      k2 = await cmp({ meal: 'dinner', description: 'Stale curry at dinner' });
    check(
      'the same person, another meal the same day: a second ticket (it used to be dropped without a word)',
      k1.status === 200 && k2.status === 200 && !k2.data.merged && k2.data.ticket_no !== k1.data.ticket_no,
      JSON.stringify(k2.data || k2.error),
    );
    const k3 = await cmp({ description: 'More stale bread, see the photo', files: PNGF }),
      k1id = (await q('SELECT id FROM tickets WHERE tenant_id=? AND ticket_no=?', aid, k1.data.ticket_no))[0].id;
    check(
      'the same person reporting the same problem again: the new words and photo are added and the kitchen is told',
      k3.data?.merged &&
        (await q("SELECT body FROM ticket_events WHERE ticket_id=? AND event_type='note'", k1id)).some(
          e => e.body === 'Reported again: More stale bread, see the photo',
        ) &&
        (await q('SELECT count(*)::int n FROM attachments WHERE ticket_id=?', k1id))[0].n === 1 &&
        (await q("SELECT count(*)::int n FROM notifications WHERE ticket_id=? AND template_key='requestor_note'", k1id))[0].n >= 1,
      JSON.stringify(k3.data || k3.error),
    );
    const k4 = await cmp({ name: 'Other', email: 'other@food.example.com', phone: '9000044452' });
    check(
      'another person, the same problem at the same meal and mess: one ticket (under their own number)',
      k4.data?.merged &&
        k4.data.ticket_no !== k1.data.ticket_no &&
        (await q('SELECT ticket_id FROM ticket_requestors WHERE tenant_id=? AND ticket_no=?', aid, k4.data.ticket_no))[0]?.ticket_id === k1id,
    );
    const b1 = await cmp({
        category: 'billing',
        meal: 'lunch',
        description: 'Lunch coupon charged twice',
        name: 'Rao',
        email: 'rao@food.example.com',
        phone: '9000044453',
      }),
      b2 = await cmp({
        category: 'billing',
        meal: 'lunch',
        description: 'Mess card debited for a meal I did not take',
        name: 'Charan',
        email: 'charan@food.example.com',
        phone: '9000044454',
      });
    check(
      'billing and staff-behaviour complaints are personal: never joined to someone else’s ticket',
      b1.status === 200 && b2.status === 200 && !b2.data.merged && b1.data.ticket_no !== b2.data.ticket_no,
    );
    // one person is one email: a phone number someone else typed never hands over their record
    const rq0 = (await q("SELECT id, name, email FROM requestors WHERE tenant_id=? AND lower(email)='rao@food.example.com'", aid))[0];
    await cmp({ category: 'other', meal: 'lunch', description: 'Another matter', name: 'Anil Kumar', email: 'anil@food.example.com', phone: '9000044453' });
    const rq1 = (await q('SELECT name, email FROM requestors WHERE id=?', rq0.id))[0];
    check(
      'a new person who types a phone number already on file gets their own record; the other person’s name and email stay',
      rq1.name === 'Rao' &&
        rq1.email === 'rao@food.example.com' &&
        (await q("SELECT count(*)::int n FROM requestors WHERE tenant_id=? AND lower(email)='anil@food.example.com'", aid))[0].n === 1,
      JSON.stringify(rq1),
    );
    // one Food team per campus
    await fails(
      'a second Food team on a campus is refused',
      '/services',
      { ...A, method: 'POST', body: { code: 'FOODY', name: 'Night Canteen', form_schema: { form_type: 'food', fields: [] } } },
      400,
      'already has a Food team',
    );
    const gen2 = await ok('an ordinary team', '/services', {
      ...A,
      method: 'POST',
      body: { code: 'FOODZ', name: 'Canteen desk', form_schema: { form_type: 'general', fields: [] } },
    });
    await fails(
      '…also by turning another team into one',
      '/services/' + gen2.id,
      { ...A, method: 'PATCH', body: { form_schema: { form_type: 'food', fields: [] } } },
      400,
      'already has a Food team',
    );
    await ok('(that team is deleted)', '/services/' + gen2.id, { ...A, method: 'DELETE' });
    // no Food team: nobody would read a rating, so none is taken
    await ok('the Food team is deactivated', '/services/' + fsvc.id, { ...A, method: 'PATCH', body: { is_active: 0 } });
    check('without an active Food team feedback is not taken', (await fb({ location_id: L1, meal: 'breakfast', rating: 4 })).status === 404);
    await ok('(and activated again)', '/services/' + fsvc.id, { ...A, method: 'PATCH', body: { is_active: 1 } });
    // reports
    const rep = (per, qs = '', key = 'food-report-key-0123456789') =>
      fetch(`${API}/reports/food/${per}?tenant=alpha&format=json${qs}`, { headers: { 'x-report-key': key } });
    check('report endpoints need the report key', (await rep('daily', '', 'wrong-key-wrong-key-wrong-k')).status === 401);
    const daily = (await (await rep('daily')).json()).data;
    check(
      'daily report: score per meal, ratings chart, top issues, comments, link, sent to the food providers',
      !daily.empty &&
        daily.to.includes('pavan@example.com') &&
        /Score per meal/.test(daily.html) &&
        /\/api\/food-chart\/[^"]+\.png/.test(daily.html) &&
        /Top 3 issues/.test(daily.html) &&
        /Rice was cold/.test(daily.html) &&
        /View full report/.test(daily.html),
      daily.subject,
    );
    check(
      'the food report carries the same header as every email: the logo and the “Learn · Live · Grow” line',
      daily.html.includes('Learn · Live · Grow') && /<img src="[^"]+\/logo\.png"/.test(daily.html),
      daily.html.slice(0, 900),
    );
    const png = await fetch(APP + daily.html.match(/\/api\/food-chart\/[^"]+\.png/)[0]);
    check(
      'charts are real PNG images (for Outlook)',
      png.status === 200 && png.headers.get('content-type') === 'image/png' && (await png.arrayBuffer()).byteLength > 200,
    );
    check(
      'a tampered chart link is refused',
      (await fetch(APP + daily.html.match(/\/api\/food-chart\/[^"]+\.png/)[0].replace(/\.[^.]+\.png$/, '.AAAAAAAAAAAAAAAAAAAAAA.png'))).status === 404,
    );
    // yesterday and last month, to see trends
    const day = n => {
      const d = new Date(daily.from + 'T00:00:00Z');
      d.setUTCDate(d.getUTCDate() + n);
      return d.toISOString().slice(0, 10);
    };
    await run(
      "INSERT INTO food_feedback (id, tenant_id, location_id, meal, rating, chips, meal_date, created_at) VALUES (gen_random_uuid()::text, ?, ?, 'lunch', 1, '{Taste}', ?, ?)",
      aid,
      L1,
      day(-2),
      new Date().toISOString(),
    );
    await run(
      "INSERT INTO food_feedback (id, tenant_id, location_id, meal, rating, chips, meal_date, created_at) VALUES (gen_random_uuid()::text, ?, ?, 'lunch', 2, '{}', ?, ?)",
      aid,
      L1,
      day(-40),
      new Date().toISOString(),
    );
    const weekly = (await (await rep('weekly')).json()).data,
      monthly = (await (await rep('monthly')).json()).data;
    check(
      'weekly report: 7 days, daily line chart per meal, best and worst meal, recurring issues',
      weekly.from === day(-6) &&
        weekly.until === daily.from &&
        /Daily score per meal/.test(weekly.html) &&
        /Best: <b>/.test(weekly.html) &&
        /Recurring issues/.test(weekly.html),
    );
    check(
      'monthly report: weekly trend, this vs last month with ▲/▼, improved/declined, repeated issues',
      monthly.from.endsWith('-01') &&
        /Weekly trend per meal/.test(monthly.html) &&
        /Last month/.test(monthly.html) &&
        /Most repeated issues/.test(monthly.html),
    );
    const empty = (await (await rep('daily', '&date=2020-01-01')).json()).data;
    check('no feedback in a period: still a short "No feedback received" report', empty.empty && /No feedback received/.test(empty.html));
    check(
      'the HTML itself (for Power Automate) is served as a page',
      (await (await fetch(`${API}/reports/food/daily?tenant=alpha&key=food-report-key-0123456789`)).text()).startsWith('<!doctype html>'),
    );
    check(
      '…a page of pictures and text only: no script may run on it',
      /default-src 'none'/.test(
        (await fetch(`${API}/reports/food/daily?tenant=alpha&key=food-report-key-0123456789`)).headers.get('content-security-policy') || '',
      ),
    );
    ids.foodTicket = c1.ticket_no;
  }

  sec('Campus features: Canteen, Notice board, Policies switched on/off per campus');
  {
    const aid = (await q("SELECT id FROM tenants WHERE slug='alpha'"))[0].id,
      A = { token: T.sa, tenant: aid };
    const elecId = (await q("SELECT id FROM services WHERE code='ELEC' AND tenant_id=?", aid))[0].id,
      foodId = (await q("SELECT id FROM services WHERE code='FOODX' AND tenant_id=?", aid))[0].id;
    await fails(
      'a campus admin cannot switch campus features',
      `/tenants/${aid}`,
      { token: T.asha, method: 'PATCH', body: { features_off: ['canteen'] } },
      403,
    );
    await fails('unknown campus features are refused', `/tenants/${aid}`, { token: T.sa, method: 'PATCH', body: { features_off: ['rockets'] } }, 400);
    check(
      'before: the campus page lists the food service',
      (await api('/public/alpha')).data.services.some(x => x.id === foodId),
    );
    await ok('super admin switches the Canteen off for Alpha', `/tenants/${aid}`, { token: T.sa, method: 'PATCH', body: { features_off: ['canteen'] } });
    check('Canteen off: no food service on the campus page', !(await api('/public/alpha')).data.services.some(x => x.id === foodId));
    check('…the food screens have no service', (await api('/public/alpha/food')).data.service === null);
    await fails('…a food complaint is refused', '/public/alpha/food/complaint', { method: 'POST', body: { category: 'hygiene', description: 'x' } }, 404);
    await fails(
      '…a ticket to the food service is refused',
      '/public/alpha/tickets',
      { method: 'POST', body: { service_id: foodId, name: 'N', email: 'n@example.com', phone: '9000077711', subject: 's', description: 'd' } },
      404,
    );
    check(
      '…Food scores closed for the kitchen team and admins',
      (await api('/food/access', { token: T.pavan })).data.ok === false && (await api('/food/access', { token: T.asha })).data.ok === false,
    );
    check('…other campuses keep theirs (Beta untouched)', !(await api('/me', { token: T.sa })).data.tenants.find(t => t.slug === 'beta').features_off);
    await ok('Notice board off too (Policies stay)', `/tenants/${aid}`, { token: T.sa, method: 'PATCH', body: { features_off: ['canteen', 'notices'] } });
    check(
      'Notice board off: no notices on the campus page or before raising',
      (await api('/public/alpha/notices')).data.length === 0 && (await api(`/public/alpha/notices/for/${elecId}`)).data.length === 0,
    );
    await fails(
      '…staff cannot post a notice',
      '/notices',
      { token: T.pavan, method: 'POST', body: { service_id: elecId, title: 'x', status: 'published' } },
      403,
      'switched off',
    );
    const sp = await ok('…but a policy still can be posted', '/notices', {
      token: T.pavan,
      method: 'POST',
      body: { kind: 'policy', service_id: elecId, title: 'Still a policy', status: 'published' },
    });
    check('…the staff page offers only Policies', JSON.stringify((await api('/notices', { token: T.pavan })).data.kinds) === '["policy"]');
    check(
      '…policies still show on the form',
      (await api(`/public/alpha/policies/for/${elecId}`)).data.some(x => x.id === sp.id),
    );
    await ok('Policies off as well', `/tenants/${aid}`, { token: T.sa, method: 'PATCH', body: { features_off: ['canteen', 'notices', 'policies'] } });
    check(
      'Policies off: none on the form, none to share, the page is closed',
      (await api(`/public/alpha/policies/for/${elecId}`)).data.length === 0 && (await api(`/public/alpha/notices/${sp.id}`)).status === 404,
    );
    const anyT = (await q('SELECT id FROM tickets WHERE service_id=? LIMIT 1', elecId))[0].id;
    check('…nothing to share in a reply', (await api(`/tickets/${anyT}/shareable`, { token: T.pavan })).data.length === 0);
    await ok('everything switched back on', `/tenants/${aid}`, { token: T.sa, method: 'PATCH', body: { features_off: [] } });
    check(
      'all back: food service, notices and the policy return',
      (await api('/public/alpha')).data.services.some(x => x.id === foodId) &&
        (await api(`/public/alpha/policies/for/${elecId}`)).data.some(x => x.id === sp.id) &&
        (await api('/food/access', { token: T.asha })).data.ok === true,
    );
    await api(`/notices/${sp.id}`, { token: T.pavan, method: 'DELETE' });
    // the Mail desk: loaded by default (MAIL_ENABLED unset), but off for every campus until a super admin turns it on
    const bid = (await q("SELECT id FROM tenants WHERE slug='beta'"))[0].id,
      role = async o => (await api('/maildesk/me', o)).data?.role;
    check(
      'Mail desk off by default: no mail role (no Mail tab) for the super admin, the campus admin or a provider',
      (await role(A)) === null && (await role({ token: T.asha })) === null && (await role({ token: T.pavan })) === null,
    );
    await fails('…its routes answer 404', '/maildesk/settings', A, 404);
    await fails('…for the campus admin too', '/maildesk/threads', { token: T.asha }, 404);
    await fails('a campus admin cannot turn the Mail desk on', `/tenants/${aid}`, { token: T.asha, method: 'PATCH', body: { features_on: ['mail'] } }, 403);
    await ok('super admin turns the Mail desk on for Alpha', `/tenants/${aid}`, { token: T.sa, method: 'PATCH', body: { features_on: ['mail'] } });
    check(
      '…at once, no restart: the super admin is mail admin, the campus admin a mail manager',
      (await role(A)) === 'admin' && (await role({ token: T.asha })) === 'manager',
    );
    const mset = await api('/maildesk/settings', { token: T.asha }),
      mcx = await api('/maildesk/connections', A);
    check(
      '…Mail → Settings opens, with the Microsoft 365 connection for the super admin',
      mset.status === 200 && mset.data.setup !== false && mcx.status === 200 && mcx.data.ms365?.connected === false,
      JSON.stringify(mcx.error || mset.error),
    );
    await fails('…a campus admin cannot change the Microsoft 365 connection', '/maildesk/connections/ms365', { token: T.asha, method: 'PUT', body: {} }, 403);
    await fails(
      '…a bad Microsoft 365 ID is refused on screen',
      '/maildesk/connections/ms365',
      { ...A, method: 'PUT', body: { tenant_id: 'abc', client_id: 'x', client_secret: 'y' } },
      400,
    );
    const mbx = await ok('…the super admin adds a mailbox (it starts off)', '/maildesk/channels', {
      ...A,
      method: 'POST',
      body: { address: 'reach@alpha.example.com', display_name: 'Admissions' },
    });
    check(
      '…listed on Mail → Settings',
      (await api('/maildesk/settings', A)).data.channels.some(c => c.id === mbx.id && c.mode === 'off'),
    );
    check('…Beta keeps it off', (await role({ token: T.sa, tenant: bid })) === null);
    check(
      '…"everything back on" for Beta does not turn its Mail desk on',
      (await api(`/tenants/${bid}`, { token: T.sa, method: 'PATCH', body: { features_off: [] } })).status === 200 &&
        (await role({ token: T.sa, tenant: bid })) === null,
    );
    await ok('Mail desk off again for Alpha', `/tenants/${aid}`, { token: T.sa, method: 'PATCH', body: { features_off: ['mail'] } });
    check(
      '…no mail role again, nothing deleted',
      (await role(A)) === null && (await role({ token: T.asha })) === null && (await q('SELECT 1 FROM mail.channels WHERE id=?', mbx.id)).length === 1,
    );
    await fails('…its routes answer 404 again', `/maildesk/channels/${mbx.id}`, { ...A, method: 'PATCH', body: { display_name: 'x' } }, 404);
    check('…the super admin pages for all campuses still open', (await api('/maildesk/connections', A)).status === 200);
    await run('DELETE FROM mail.channels WHERE id=?', mbx.id);
  }

  sec('Super admin from .env on a live database');
  const mustChange = async e => (await q('SELECT must_change_pw m FROM users WHERE email=?', e))[0]?.m;
  // email only (no password in .env): created with a generated temporary password, emailed; once
  {
    const mc = async e => (await q('SELECT must_change_pw m FROM users WHERE email=?', e))[0]?.m;
    await stop();
    const s3 = await start({ SUPER_ADMIN_EMAIL: 'boss@example.com' });
    const inv = await q("SELECT body FROM notifications WHERE recipient='boss@example.com' AND template_key='invite'");
    const pw3 = inv[0]?.body.match(/Temporary password: (\S+)/)?.[1];
    check(
      'SUPER_ADMIN_EMAIL alone: super admin created and the temporary password emailed',
      /boss@example.com: created/.test(s3.out()) &&
        inv.length === 1 &&
        !!pw3 &&
        !!(await login('boss@example.com', pw3)) &&
        (await mc('boss@example.com')) === 1,
      s3.out().slice(-400),
    );
    await stop();
    const s4 = await start({ SUPER_ADMIN_EMAIL: 'boss@example.com' });
    check(
      '…and not again on the next deploy',
      /already set up/.test(s4.out()) &&
        (await q("SELECT count(*)::int n FROM notifications WHERE recipient='boss@example.com'"))[0].n === 1 &&
        !!(await login('boss@example.com', pw3)),
    );
  }
  // the built-in owner (OWNER_EMAIL; in production the code's default): always an active super admin, temp password emailed and logged
  {
    await stop();
    const so = await start({ OWNER_EMAIL: 'owner@smru.example.com' });
    const opw = so.out().match(/owner@smru.example.com: created;.*Temporary password: (\S+)/)?.[1];
    const inv = await q("SELECT 1 FROM notifications WHERE recipient='owner@smru.example.com' AND template_key='invite'");
    check(
      'the built-in owner is created as super admin; the temporary password is emailed and in the server log',
      !!opw && inv.length === 1 && !!(await login('owner@smru.example.com', opw)),
      so.out().slice(-300),
    );
    check(
      '…that temporary password expires like an invite (it is in the log)',
      !!(await q("SELECT pw_issued_at FROM users WHERE email='owner@smru.example.com'"))[0]?.pw_issued_at,
    );
    await q("UPDATE users SET role='provider', tenant_id=(SELECT id FROM tenants LIMIT 1) WHERE email='owner@smru.example.com'");
    await login('owner@smru.example.com', opw);
    check(
      'the owner signs in as super admin even if someone changed their role',
      (await q("SELECT role, tenant_id FROM users WHERE email='owner@smru.example.com'"))[0].role === 'super_admin',
    );
    // the owner has chosen their own password, and is (say) a campus admin when the deploy names them owner
    const otk = await login('owner@smru.example.com', opw);
    await ok('(the owner chooses their own password)', '/me/password', { token: otk, method: 'POST', body: { current: opw, password: 'Owner#Own2026' } });
    const mailsTo = async () => (await q("SELECT count(*)::int n FROM notifications WHERE recipient='owner@smru.example.com'"))[0].n,
      before = await mailsTo();
    await q("UPDATE users SET role='tenant_admin', tenant_id=(SELECT id FROM tenants LIMIT 1) WHERE email='owner@smru.example.com'");
    await stop();
    const so1 = await start({ OWNER_EMAIL: 'owner@smru.example.com' });
    check(
      'an existing campus admin with the owner email, who chose their own password, is made super admin on deploy: password unchanged, no email',
      /owner@smru.example.com: made super admin \(was tenant_admin\); password unchanged/.test(so1.out()) &&
        (await q("SELECT role, tenant_id FROM users WHERE email='owner@smru.example.com'"))[0].role === 'super_admin' &&
        !!(await login('owner@smru.example.com', 'Owner#Own2026')) &&
        (await mailsTo()) === before,
      so1.out().slice(-300),
    );
    await stop();
    const so2 = await start({ OWNER_EMAIL: 'owner@smru.example.com' });
    check('next deploy: already set up, no second email', /owner@smru.example.com: already set up/.test(so2.out()) && (await mailsTo()) === before);
    // …but a password somebody else issued (an account an admin created or reset, that never chose its own) is not trusted with every campus
    const oid = (await q("SELECT id FROM users WHERE email='owner@smru.example.com'"))[0].id,
      anyTeam = (await q('SELECT id, tenant_id FROM services WHERE is_active=1 LIMIT 1'))[0];
    await q("UPDATE users SET role='provider', tenant_id=?, must_change_pw=1 WHERE id=?", anyTeam.tenant_id, oid);
    await q(
      'INSERT INTO service_members (id, tenant_id, service_id, user_id, created_at) VALUES (?, ?, ?, ?, ?)',
      'own-team-row',
      anyTeam.tenant_id,
      anyTeam.id,
      oid,
      new Date().toISOString(),
    );
    await stop();
    const so3 = await start({ OWNER_EMAIL: 'owner@smru.example.com' });
    check(
      'an account with the owner email whose password an admin issued gets a fresh temporary password by email: whoever issued the old one cannot sign in as super admin',
      /owner@smru.example.com: temporary password set/.test(so3.out()) &&
        !(await login('owner@smru.example.com', 'Owner#Own2026')) &&
        (await mailsTo()) === before + 1 &&
        (await q('SELECT role FROM users WHERE id=?', oid))[0].role === 'super_admin',
      so3.out().slice(-300),
    );
    check(
      '…and it leaves its teams: a super admin belongs to no campus',
      (await q('SELECT count(*)::int n FROM service_members WHERE user_id=?', oid))[0].n === 0,
    );
  }
  await stop();
  let s2 = await start({ SUPER_ADMIN_EMAIL: 'second@example.com', SUPER_ADMIN_PASSWORD: 'SecondAdmin#2026' });
  let t2 = await login('second@example.com', 'SecondAdmin#2026');
  check(
    'a new email in SUPER_ADMIN_* becomes another super admin, with a temporary password',
    /second@example.com: created/.test(s2.out()) && !!t2 && (await mustChange('second@example.com')) === 1 && !!(await login(SUPER.email, SUPER.password)),
  );
  check(
    'their sign-in details are emailed: welcome with the temporary password',
    (await q("SELECT body FROM notifications WHERE template_key='invite' AND recipient='second@example.com'"))[0]?.body.includes('SecondAdmin#2026'),
  );
  check('the app says they must choose a new password', (await api('/me', { token: t2 })).data.user.must_change_pw === 1);
  await ok('first sign-in: they choose their own password', '/me/password', {
    token: t2,
    method: 'POST',
    body: { current: 'SecondAdmin#2026', password: 'MyOwnChoice2026' },
  });
  await stop();
  s2 = await start({ SUPER_ADMIN_EMAIL: 'second@example.com', SUPER_ADMIN_PASSWORD: 'SecondAdmin#2026' });
  check(
    'the same lines on later starts never undo the chosen password',
    !/SUPER_ADMIN_\*/.test(s2.out()) &&
      !!(await login('second@example.com', 'MyOwnChoice2026')) &&
      !(await login('second@example.com', 'SecondAdmin#2026')) &&
      (await mustChange('second@example.com')) === 0,
  );
  await stop();
  s2 = await start({ SUPER_ADMIN_EMAIL: 'second@example.com', SUPER_ADMIN_PASSWORD: 'Forgotten#Reset1' });
  check(
    'a reset is emailed too, with the new temporary password',
    (await q("SELECT body FROM notifications WHERE template_key='password_reset' AND recipient='second@example.com'"))[0]?.body.includes('Forgotten#Reset1'),
  );
  check(
    'a changed SUPER_ADMIN_PASSWORD is a reset: temporary again, others untouched',
    /temporary password set/.test(s2.out()) &&
      !!(await login('second@example.com', 'Forgotten#Reset1')) &&
      (await mustChange('second@example.com')) === 1 &&
      !!(await login(SUPER.email, SUPER.password)),
  );
  // a template saved before the joined timeline existed gets the block once; a later edit by the admin is left alone
  const tplBefore = (await q("SELECT value FROM app_settings WHERE key='mail_templates'"))[0]?.value;
  await run(
    "INSERT INTO app_settings (key, value) VALUES ('mail_templates', ?) ON CONFLICT (key) DO UPDATE SET value=excluded.value",
    JSON.stringify({
      status_in_progress: { subject: '[{{ticket_no}}] Started', body: 'Hi {{requestor_name}},\nWe started.\n{{ticket_details}}' },
      status_rejected: { subject: '[{{ticket_no}}] No', body: 'Sorry.' },
      note: { subject: 'x', body: 'Plain note.' },
    }),
  );
  await run("DELETE FROM app_settings WHERE key='migr_timeline_v1'");
  await stop();
  const sm = await start({ FOOD_REPORT_KEY: 'food-report-key-0123456789' });
  const tpl = async () => JSON.parse((await q("SELECT value FROM app_settings WHERE key='mail_templates'"))[0].value);
  check(
    'saved templates get “Latest updates” once (before the ticket details, or at the end); others are untouched',
    (await tpl()).status_in_progress.body === 'Hi {{requestor_name}},\nWe started.\n{{timeline}}\n{{ticket_details}}' &&
      (await tpl()).status_rejected.body === 'Sorry.\n{{timeline}}' &&
      (await tpl()).note.body === 'Plain note.' &&
      /added to 2 saved email templates/.test(sm.out()),
    JSON.stringify(await tpl()),
  );
  await run(
    "UPDATE app_settings SET value=? WHERE key='mail_templates'",
    JSON.stringify({ status_rejected: { subject: '[{{ticket_no}}] No', body: 'Sorry, no timeline here.' } }),
  );
  // …and two people who had become one record through a shared phone number (the old rule)
  const alone = (
    await q(
      "SELECT t.id, t.requestor_id, tr.contact FROM tickets t JOIN ticket_requestors tr ON tr.ticket_id=t.id AND tr.is_first=1 AND tr.detached_at IS NULL WHERE t.joined_into IS NULL AND NOT EXISTS (SELECT 1 FROM ticket_requestors x WHERE x.ticket_id=t.id AND x.is_first=0) AND tr.contact LIKE '%@%' AND t.is_internal=0 ORDER BY t.created_at LIMIT 1",
    )
  )[0];
  await run("UPDATE requestors SET email='took.over@example.com' WHERE id=?", alone.requestor_id);
  await run("DELETE FROM app_settings WHERE key='migr_requestors_v1'");
  await stop();
  const sk = await start({ FOOD_REPORT_KEY: 'food-report-key-0123456789' });
  const alone2 = (await q('SELECT r.email, r.id FROM tickets t JOIN requestors r ON r.id=t.requestor_id WHERE t.id=?', alone.id))[0];
  check(
    'a ticket whose requester record had been taken over through a shared phone number goes back to the person who raised it',
    alone2.email === alone.contact.toLowerCase() && alone2.id !== alone.requestor_id && /given back to the record/.test(sk.out()),
    JSON.stringify(alone2),
  );
  check('…and never again: an admin who takes the block out keeps it out', (await tpl()).status_rejected.body === 'Sorry, no timeline here.');
  if (tplBefore === undefined) await run("DELETE FROM app_settings WHERE key='mail_templates'");
  else await run("UPDATE app_settings SET value=? WHERE key='mail_templates'", tplBefore);
  await stop();
  await start({ FOOD_REPORT_KEY: 'food-report-key-0123456789' });

  // ======================= G2. canteen =======================
  sec('Canteen: set up, menu, order, token, counter');
  const A2 = ids.alpha,
    pid = (await q("SELECT id FROM users WHERE email='pavan@example.com'"))[0].id,
    lid = (await q("SELECT id FROM users WHERE email='lata@example.com'"))[0].id;
  T.pavan = await login('pavan@example.com', 'Pavan2026ok');
  T.lata = await login('lata@example.com', 'Lata2026ok');
  check('canteen is off by default: students see no menu', (await api('/public/alpha/canteen')).data?.on === false);
  await fails('a campus admin cannot switch the canteen on', '/canteen/setup', { token: T.asha, method: 'PUT', body: { on: true, managers: [pid] } }, 403);
  await fails(
    'at most two canteen managers',
    '/canteen/setup',
    { token: T.sa, tenant: A2, method: 'PUT', body: { on: true, managers: [pid, lid, 'x'] } },
    400,
    'at most',
  );
  await fails(
    'a campus admin cannot be a canteen manager (desk providers only)',
    '/canteen/setup',
    { token: T.sa, tenant: A2, method: 'PUT', body: { on: true, managers: [(await q("SELECT id FROM users WHERE email='asha@example.com'"))[0].id] } },
    400,
  );
  await ok('super admin switches the canteen on with Pavan as manager', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { on: true, managers: [pid] },
  });
  check(
    'Pavan may run the canteen; Lata (not a manager) may not',
    (await api('/canteen/access', { token: T.pavan })).data.manage === true && (await api('/canteen/access', { token: T.lata })).data.manage === false,
  );
  await fails('a non-manager cannot add to the menu', '/canteen/categories', { token: T.lata, method: 'POST', body: { name: 'X' } }, 403);
  const cat = await ok('manager adds a category', '/canteen/categories', { token: T.pavan, method: 'POST', body: { name: 'Snacks' } });
  const dosa = await ok('manager adds an item with a price', '/canteen/items', {
    token: T.pavan,
    method: 'POST',
    body: { name: 'Masala dosa', price: '45', category_id: cat.id },
  });
  const tea = await ok('…and another', '/canteen/items', { token: T.pavan, method: 'POST', body: { name: 'Tea', price: '12.50', category_id: cat.id } });
  await fails('a price must be a number', '/canteen/items', { token: T.pavan, method: 'POST', body: { name: 'Bad', price: 'abc' } }, 400);
  // the creator picks the item's emoji (or leaves it on automatic, from the name); only food emojis from the list are taken
  const emoItem = await ok('an item with its own emoji', '/canteen/items', {
    token: T.pavan,
    method: 'POST',
    body: { name: 'Emoji check item', price: '30', category_id: cat.id, emoji: '🍩' },
  });
  await fails(
    '…an emoji that is not on the list is refused',
    '/canteen/items',
    { token: T.pavan, method: 'POST', body: { name: 'Odd', price: '10', emoji: '💣' } },
    400,
    'emoji',
  );
  check('…saved with the item', (await q('SELECT emoji FROM canteen_items WHERE id=?', emoItem.id))[0]?.emoji === '🍩');
  await ok('…changed back to automatic', '/canteen/items/' + emoItem.id, { token: T.pavan, method: 'PATCH', body: { emoji: '' } });
  check('…cleared', (await q('SELECT emoji FROM canteen_items WHERE id=?', emoItem.id))[0]?.emoji === null);
  await ok('…and set again', '/canteen/items/' + emoItem.id, { token: T.pavan, method: 'PATCH', body: { emoji: '🍩' } });
  check(
    'the menu carries the chosen emoji',
    (await api('/canteen/menu', { token: T.pavan })).data?.categories.flatMap(c => c.items).find(i => i.id === emoItem.id)?.emoji === '🍩',
  );
  await run('DELETE FROM canteen_items WHERE id=?', emoItem.id); // (only for these checks: the rest of the run counts the menu without it)
  {
    const { emojiFor, ITEM_EMOJIS } = await import(pathToFileURL(path.join(ROOT, 'public/shared.js')).href);
    check(
      'automatic emoji: veg tikka is not meat, rice dishes, rolls, drinks',
      emojiFor('Paneer tikka') !== '🍗' &&
        emojiFor('Chicken tikka') === '🍗' &&
        emojiFor('Curd rice') === '🍚' &&
        emojiFor('Veg roll') === '🌯' &&
        emojiFor('Buttermilk') === '🥛' &&
        emojiFor('Masala tea') === '🍵' &&
        emojiFor('Gobi manchurian') === '🥘' &&
        emojiFor('Egg puff') === '🥟',
      ['Paneer tikka', 'Curd rice', 'Veg roll', 'Buttermilk', 'Masala tea', 'Gobi manchurian', 'Egg puff'].map(n => n + ' ' + emojiFor(n)).join(', '),
    );
    check(
      'every automatic emoji is one the creator can pick too',
      ITEM_EMOJIS.length >= 60 && ['🍛', '🍚', '🌯', '🥛', '🍵', '🥘', '🥟', '🍗', '🍽️'].every(e => ITEM_EMOJIS.includes(e)),
    );
  }
  const menu0 = (await api('/public/alpha/canteen')).data;
  check(
    'students browse the menu without logging in; closed until opened',
    menu0.on && !menu0.open && menu0.categories[0].items.length === 2 && menu0.categories[0].items.find(i => i.name === 'Tea').price_paise === 1250,
  );
  await fails(
    'the canteen is closed: no orders',
    '/public/alpha/canteen/orders',
    { method: 'POST', body: { device: 'x', name: 'S', items: [{ id: dosa.id, qty: 1 }] } },
    400,
    'not taking orders',
  );
  await ok('manager opens the canteen for the day', '/canteen/open', { token: T.pavan, method: 'POST' });
  await ok('…and marks Tea sold out', '/canteen/items/' + tea.id, { token: T.pavan, method: 'PATCH', body: { sold_out: true } });
  await fails(
    'ordering without a verified email is refused',
    '/public/alpha/canteen/orders',
    { method: 'POST', body: { device: 'nope', name: 'S', items: [{ id: dosa.id, qty: 1 }] } },
    401,
  );
  await ok('student asks for an email code', '/public/alpha/canteen/otp', { method: 'POST', body: { email: 'Stu@Example.com' } });
  const otpMail = (await q("SELECT subject FROM notifications WHERE template_key='canteen_otp' AND recipient='stu@example.com'"))[0],
    code = otpMail?.subject.match(/\d{6}/)?.[0];
  check('the code is emailed', !!code);
  await fails(
    'a wrong code is refused',
    '/public/alpha/canteen/verify',
    { method: 'POST', body: { email: 'stu@example.com', code: code === '000000' ? '111111' : '000000' } },
    400,
    'not right',
  );
  const dev = await ok('the right code verifies this device', '/public/alpha/canteen/verify', { method: 'POST', body: { email: 'stu@example.com', code } });
  await fails('a code works only once', '/public/alpha/canteen/verify', { method: 'POST', body: { email: 'stu@example.com', code } }, 400);
  check(
    'the device stays verified (no code for the next order)',
    (await api('/public/alpha/canteen/device', { method: 'POST', body: { device: dev.device } })).data.ok === true,
  );
  // cash is only for buying at the counter: an online order (pickup or delivery) is paid by UPI
  await fails(
    'no UPI ID yet: online orders are refused, the student is sent to the counter',
    '/public/alpha/canteen/orders',
    { method: 'POST', body: { device: dev.device, name: 'Stu', items: [{ id: dosa.id, qty: 1 }] } },
    400,
    'buy at the canteen counter',
  );
  check('…and the menu tells the page that online ordering needs UPI', (await api('/public/alpha/canteen')).data.pay.upi === false);
  await ok('manager adds the canteen UPI ID', '/canteen/payments', { token: T.pavan, method: 'PUT', body: { upi_id: 'alpha@okhdfcbank' } });
  check('the student page offers no cash for online orders', (await api('/public/alpha/canteen')).data.pay.cash === false);
  await fails(
    'an online order sent as cash is refused',
    '/public/alpha/canteen/orders',
    { method: 'POST', body: { device: dev.device, name: 'Stu', items: [{ id: dosa.id, qty: 1 }], pay_mode: 'cash' } },
    400,
    'buy at the canteen counter',
  );
  const o1 = await ok('student places an order', '/public/alpha/canteen/orders', {
    method: 'POST',
    body: { device: dev.device, name: 'Stu', items: [{ id: dosa.id, qty: 2 }], note: 'less oil' },
  });
  check('…and gets token #001, total from the server price', o1.token === '#001' && o1.total_paise === 9000 && o1.status === 'placed');
  const o2 = await ok('a second order gets the next token', '/public/alpha/canteen/orders', {
    method: 'POST',
    body: { device: dev.device, name: 'Stu', items: [{ id: dosa.id, qty: 1 }] },
  });
  check('…#002', o2.token === '#002');
  await fails('the order page needs its key', `/public/alpha/canteen/orders/${o1.id}?k=wrong`, {}, 404);
  const board = await ok('the manager sees new orders', '/canteen/orders', { token: T.pavan });
  check('…both orders, newest first', board.orders.length === 2 && board.orders[0].token === '#002');
  await fails('rejecting needs a reason', `/canteen/orders/${o2.id}/rejected`, { token: T.pavan, method: 'POST', body: {} }, 400, 'reason');
  await ok('manager rejects with a reason', `/canteen/orders/${o2.id}/rejected`, {
    token: T.pavan,
    method: 'POST',
    body: { reason: 'Too many orders right now' },
  });
  check(
    'the student sees the rejection and its reason, and is emailed',
    (await api(`/public/alpha/canteen/orders/${o2.id}?k=${o2.key}`)).data.reject_reason === 'Too many orders right now' &&
      (await q("SELECT 1 FROM notifications WHERE template_key='canteen_rejected' AND recipient='stu@example.com'")).length === 1,
  );
  await fails('an order cannot jump to collected', `/canteen/orders/${o1.id}/collected`, { token: T.pavan, method: 'POST' }, 400);
  await ok('manager accepts', `/canteen/orders/${o1.id}/accepted`, { token: T.pavan, method: 'POST' });
  await fails(
    'an accepted order can no longer be cancelled by the student',
    `/public/alpha/canteen/orders/${o1.id}/cancel`,
    { method: 'POST', body: { k: o1.key } },
    400,
  );
  await ok('manager marks it ready', `/canteen/orders/${o1.id}/ready`, { token: T.pavan, method: 'POST' });
  check(
    "the student's page shows ready, and a ready email went out",
    (await api(`/public/alpha/canteen/orders/${o1.id}?k=${o1.key}`)).data.status === 'ready' &&
      (await q("SELECT 1 FROM notifications WHERE template_key='canteen_ready' AND recipient='stu@example.com'")).length === 1,
  );
  await ok('collected at the counter', `/canteen/orders/${o1.id}/collected`, { token: T.pavan, method: 'POST' });
  const rep = await ok('canteen report', '/canteen/report', { token: T.pavan });
  check(
    'collected orders go into the report (sales, top items, reject reasons)',
    rep.collected === 1 &&
      rep.revenue_paise === 9000 &&
      rep.top[0].name === 'Masala dosa' &&
      rep.top[0].qty === 2 &&
      rep.rejected === 1 &&
      rep.reasons[0].reason === 'Too many orders right now',
  );
  check('a campus admin can also see the canteen desk', (await api('/canteen/report', { token: T.asha })).status === 200);
  const o3 = await ok('a placed order…', '/public/alpha/canteen/orders', {
    method: 'POST',
    body: { device: dev.device, name: 'Stu', items: [{ id: dosa.id, qty: 1 }] },
  });
  await ok('…can be cancelled by the student', `/public/alpha/canteen/orders/${o3.id}/cancel`, { method: 'POST', body: { k: o3.key } });
  check("My orders lists this device's orders", (await api('/public/alpha/canteen/mine', { method: 'POST', body: { device: dev.device } })).data.length === 3);
  const bk = await ok('an out-of-stock item can still be booked', '/public/alpha/canteen/orders', {
    method: 'POST',
    body: { device: dev.device, name: 'Stu', items: [{ id: tea.id, qty: 1 }] },
  });
  check('…the order and its line are flagged for the manager to confirm', bk.has_booked === true && bk.items[0].booked === true);
  await api(`/public/alpha/canteen/orders/${bk.id}/cancel`, { method: 'POST', body: { k: bk.key } });
  await ok('manager closes for the day', '/canteen/close', { token: T.pavan, method: 'POST' });
  check('closed: students see it closed', (await api('/public/alpha/canteen')).data.open === false);
  await ok('(open again for the screens below)', '/canteen/open', { token: T.pavan, method: 'POST' });
  check('closing and reopening the same day keeps sold-out marks', (await q('SELECT sold_out FROM canteen_items WHERE id=?', tea.id))[0].sold_out === 1); // same day: kept
  await run("UPDATE tenants SET canteen_stock_day='2000-01-01' WHERE id=?", A2);
  await api('/canteen/open', { token: T.pavan, method: 'POST' });
  check('…on the next day everything is back in stock', (await q('SELECT sold_out FROM canteen_items WHERE id=?', tea.id))[0].sold_out === 0);

  sec('Canteen: name, privileges, leftover orders');
  check('default name is the campus name + Canteen', (await api('/public/alpha/canteen')).data.name === 'Alpha Campus Canteen');
  await ok('the manager renames the canteen', '/canteen/name', { token: T.pavan, method: 'PUT', body: { name: 'Hilltop Café' } });
  check('students see the new name', (await api('/public/alpha/canteen')).data.name === 'Hilltop Café');
  await fails('another provider cannot rename it', '/canteen/name', { token: T.lata, method: 'PUT', body: { name: 'X Café' } }, 403);
  await ok('the campus admin can rename it', '/canteen/name', { token: T.asha, method: 'PUT', body: { name: 'Hilltop Café' } });
  await ok('the super admin sets the name in Set up', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { on: true, managers: [pid], name: 'Hilltop Café' },
  });
  const lo = await ok('an order…', '/public/alpha/canteen/orders', {
    method: 'POST',
    body: { device: dev.device, name: 'Late', items: [{ id: dosa.id, qty: 1 }] },
  });
  await run("UPDATE canteen_orders SET day='2000-01-02' WHERE id=?", lo.id);
  const b2 = await ok('…left unfinished yesterday', '/canteen/orders', { token: T.pavan });
  check(
    'stays on the board, marked as from an earlier day',
    b2.orders.some(o => o.id === lo.id && o.earlier),
  );
  const cl = await ok('closing reports orders still in progress', '/canteen/close', { token: T.pavan, method: 'POST' });
  check('…pending count', cl.pending >= 1);
  await api(`/canteen/orders/${lo.id}/accepted`, { token: T.pavan, method: 'POST' });
  await api(`/canteen/orders/${lo.id}/ready`, { token: T.pavan, method: 'POST' });
  await ok('a ready order the student never collected can be closed as not collected', `/canteen/orders/${lo.id}/rejected`, {
    token: T.pavan,
    method: 'POST',
    body: { reason: 'Not collected' },
  });
  await ok('switching the canteen off…', '/canteen/setup', { token: T.sa, tenant: A2, method: 'PUT', body: { on: false, managers: [pid] } });
  check(
    '…hides the menu and order pages from students',
    (await api('/public/alpha/canteen')).data.on === false && (await api(`/public/alpha/canteen/orders/${o1.id}?k=${o1.key}`)).status === 404,
  );
  await ok('(back on and open for the screens)', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { on: true, managers: [pid], name: 'Hilltop Café' },
  });
  await api('/canteen/open', { token: T.pavan, method: 'POST' });

  sec('Canteen: short link and QR code');
  const sl = await fetch(APP + '/Alpha/cafeteria', { redirect: 'manual' });
  check(
    '<campus>/cafeteria opens the canteen menu',
    sl.status === 302 && sl.headers.get('location') === '/#/d/alpha/canteen',
    sl.status + ' ' + sl.headers.get('location'),
  );
  check('an unknown campus goes to the home page', (await fetch(APP + '/nowhere/cafeteria', { redirect: 'manual' })).headers.get('location') === '/');
  const qr = await fetch(API + '/canteen-qr/alpha.svg');
  check('the QR code is an SVG of the short link', qr.status === 200 && /image\/svg/.test(qr.headers.get('content-type')) && /<svg/.test(await qr.text()));
  check('the manager sees the short link', /\/alpha\/cafeteria$/.test((await api('/canteen/menu', { token: T.pavan })).data.link));

  sec('Canteen: timings and what students see');
  await fails(
    'closing must be after opening',
    '/canteen/hours',
    { token: T.pavan, method: 'PUT', body: { open: '18:00', close: '09:00', days: [1] } },
    400,
    'after',
  );
  await fails(
    'another provider cannot set the timings',
    '/canteen/hours',
    { token: T.lata, method: 'PUT', body: { open: '08:00', close: '20:00', days: [1] } },
    403,
  );
  const dow = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' })).getDay();
  await ok('manager sets timings that skip today', '/canteen/hours', {
    token: T.pavan,
    method: 'PUT',
    body: { open: '00:00', close: '23:59', days: [(dow + 1) % 7], last_order_min: 0 },
  });
  const cs = (await api('/public/alpha/canteen')).data;
  check('students see the timings and that it is closed today', cs.open === false && cs.state.why === 'not_today' && cs.state.hours.open === '00:00');
  await fails(
    '…and cannot order outside the timings',
    '/public/alpha/canteen/orders',
    { method: 'POST', body: { device: dev.device, name: 'S', items: [{ id: dosa.id, qty: 1 }] } },
    400,
  );
  await ok('timings for every day, all day', '/canteen/hours', {
    token: T.pavan,
    method: 'PUT',
    body: { open: '00:00', close: '23:59', days: [0, 1, 2, 3, 4, 5, 6], last_order_min: 0 },
  });
  const cs2 = (await api('/public/alpha/canteen')).data;
  check(
    'inside the timings and opened: ordering is on, with the order-until time',
    cs2.open === true && cs2.state.why === 'open' && cs2.state.last_order_at === '23:59',
  );
  const ow = await ok('an order inside the timings', '/public/alpha/canteen/orders', {
    method: 'POST',
    body: { device: dev.device, name: 'Stu', items: [{ id: dosa.id, qty: 1 }] },
  });
  const ov = (await api(`/public/alpha/canteen/orders/${ow.id}?k=${ow.key}`)).data;
  check('the order page says how many are ahead and the usual wait', typeof ov.ahead === 'number' && 'wait_min' in ov);
  check('popular items need at least two sold this week', Array.isArray(cs2.popular));
  await ok('"No time limit" clears the timings', '/canteen/hours', { token: T.pavan, method: 'PUT', body: { clear: true } });

  sec('Canteen: payment before the kitchen, door delivery');
  await api(`/canteen/orders/${ow.id}/rejected`, { token: T.pavan, method: 'POST', body: { reason: 'Test clean-up' } });
  const ord = b =>
    api('/public/alpha/canteen/orders', {
      method: 'POST',
      body: { device: dev.device, name: 'Stu', phone: '9000000001', items: [{ id: dosa.id, qty: 2 }], ...b },
    });
  await api('/canteen/payments', { token: T.pavan, method: 'PUT', body: { upi_id: '' } }); // back to no UPI ID for these checks
  await fails(
    'UPI is refused until the canteen adds its UPI ID',
    '/public/alpha/canteen/orders',
    { method: 'POST', body: { device: dev.device, name: 'Stu', items: [{ id: dosa.id, qty: 1 }], pay_mode: 'upi' } },
    400,
    'UPI',
  );
  await fails('a wrong UPI ID is refused', '/canteen/payments', { token: T.pavan, method: 'PUT', body: { cash: true, upi_id: 'not a upi id' } }, 400, 'UPI ID');
  await fails(
    'delivery needs a UPI ID (delivery orders are paid by UPI)',
    '/canteen/payments',
    { token: T.pavan, method: 'PUT', body: { delivery: true, upi_id: '' } },
    400,
    'UPI',
  );
  await fails('another provider cannot change payments', '/canteen/payments', { token: T.lata, method: 'PUT', body: { cash: true } }, 403);
  await ok('manager sets the canteen UPI ID, door delivery with a ₹10 charge', '/canteen/payments', {
    token: T.pavan,
    method: 'PUT',
    body: { cash: true, upi_id: 'hilltop@okhdfcbank', upi_name: 'Hilltop Cafe', delivery: true, delivery_fee: 10, pay_window_min: 20 },
  });
  const pm = (await api('/public/alpha/canteen')).data.pay;
  check('students see UPI (no cash online) and delivery with its charge', !pm.cash && pm.upi && pm.delivery && pm.delivery_fee_paise === 1000);
  await fails(
    'delivery needs a place',
    '/public/alpha/canteen/orders',
    { method: 'POST', body: { device: dev.device, name: 'Stu', phone: '9000000001', items: [{ id: dosa.id, qty: 1 }], fulfil: 'delivery' } },
    400,
    'deliver',
  );
  await fails(
    'delivery needs a phone number',
    '/public/alpha/canteen/orders',
    { method: 'POST', body: { device: dev.device, name: 'Stu', items: [{ id: dosa.id, qty: 1 }], fulfil: 'delivery', deliver_to: 'B-Block 214' } },
    400,
    'phone',
  );
  await ok('manager limits delivery to two blocks', '/canteen/payments', {
    token: T.pavan,
    method: 'PUT',
    body: {
      cash: true,
      upi_id: 'hilltop@okhdfcbank',
      upi_name: 'Hilltop Cafe',
      delivery: true,
      delivery_fee: 10,
      pay_window_min: 20,
      delivery_blocks: 'Boys hostel A\nMain block',
    },
  });
  check(
    'the checkout offers those blocks and floors',
    JSON.stringify((await api('/public/alpha/canteen')).data.pay.blocks) === '["Boys hostel A","Main block"]',
  );
  await fails(
    'a block outside the list is refused',
    '/public/alpha/canteen/orders',
    {
      method: 'POST',
      body: { device: dev.device, name: 'Stu', phone: '9000000001', items: [{ id: dosa.id, qty: 1 }], fulfil: 'delivery', addr: { block: 'Mars', room: '1' } },
    },
    400,
    'block',
  );
  await fails(
    'a room number is needed',
    '/public/alpha/canteen/orders',
    {
      method: 'POST',
      body: { device: dev.device, name: 'Stu', phone: '9000000001', items: [{ id: dosa.id, qty: 1 }], fulfil: 'delivery', addr: { block: 'Main block' } },
    },
    400,
    'room',
  );
  await fails(
    'a cash delivery order is refused (cash only at the counter)',
    '/public/alpha/canteen/orders',
    {
      method: 'POST',
      body: {
        device: dev.device,
        name: 'Stu',
        phone: '9000000001',
        items: [{ id: dosa.id, qty: 1 }],
        fulfil: 'delivery',
        pay_mode: 'cash',
        addr: { block: 'Main block', room: '1' },
      },
    },
    400,
    'UPI',
  );
  const da = (
    await ord({ fulfil: 'delivery', pay_mode: 'upi', addr: { block: 'Boys hostel A', floor: '2nd floor', room: '214', landmark: 'next to the lift' } })
  ).data;
  check(
    'the address is saved in parts and as one line for the delivery person',
    da.deliver_to === 'Boys hostel A, 2nd floor, Room 214, near next to the lift' && da.deliver_addr.room === '214',
  );
  await api(`/public/alpha/canteen/orders/${da.id}/cancel`, { method: 'POST', body: { k: da.key } });
  await ok('an old "cash for delivery" setting is ignored', '/canteen/payments', {
    token: T.pavan,
    method: 'PUT',
    body: {
      cash: true,
      upi_id: 'hilltop@okhdfcbank',
      upi_name: 'Hilltop Cafe',
      delivery: true,
      delivery_cash: true,
      delivery_fee: 10,
      pay_window_min: 20,
      delivery_blocks: 'Boys hostel A\nMain block',
    },
  });
  const dc = await ord({ fulfil: 'delivery', pay_mode: 'cash', addr: { block: 'Main block', room: '7' } });
  check(
    '…a cash delivery order is still refused',
    dc.status === 400 && /counter/.test(dc.error?.message || JSON.stringify(dc)),
    JSON.stringify(dc).slice(0, 200),
  );
  const du = (await ord({ fulfil: 'delivery', deliver_to: 'B-Block, Room 214', pay_mode: 'upi' })).data;
  check(
    'a UPI delivery order: total includes the delivery charge, waiting for payment',
    du.total_paise === 9000 + 1000 && du.status === 'placed' && du.pay_status === 'unpaid' && du.status_text === 'Waiting for UPI payment',
  );
  const dv1 = (await api(`/public/alpha/canteen/orders/${du.id}?k=${du.key}`)).data;
  check(
    'the order page has a UPI pay link to the canteen for the exact amount',
    /^upi:\/\/pay\?/.test(dv1.upi.link) && dv1.upi.link.includes('pa=hilltop%40okhdfcbank') && dv1.upi.link.includes('am=100.00') && !!dv1.pay_by,
  );
  check('…and a UPI QR code', (await fetch(`${API}/public/alpha/canteen/orders/${du.id}/upi.svg?k=${du.key}`)).status === 200);
  await fails(
    'the order cannot go to the kitchen by itself',
    `/public/alpha/canteen/orders/${du.id}/upi-ref`,
    { method: 'POST', body: { k: du.key, ref: '12' } },
    400,
    'reference',
  );
  await ok('student sends the UPI reference number', `/public/alpha/canteen/orders/${du.id}/upi-ref`, {
    method: 'POST',
    body: { k: du.key, ref: '412345678901' },
  });
  check('…the order shows the payment is being checked', (await api(`/public/alpha/canteen/orders/${du.id}?k=${du.key}`)).data.pay_status === 'claimed');
  await fails(
    'a paid-by-UPI order cannot be cancelled by the student',
    `/public/alpha/canteen/orders/${du.id}/cancel`,
    { method: 'POST', body: { k: du.key } },
    400,
    'UPI',
  );
  const cash = await ord({ pay_mode: 'cash' });
  check('a cash pickup order is refused too: online orders are paid by UPI', cash.status === 400, JSON.stringify(cash).slice(0, 200));
  const cu = (await ord({})).data;
  check('a pickup order waits for its UPI payment', cu.status_text === 'Waiting for UPI payment' && cu.fulfil === 'pickup' && cu.pay_mode === 'upi');
  const du2 = (await ord({ pay_mode: 'upi' })).data;
  await fails(
    'the same UPI reference cannot be used twice',
    `/public/alpha/canteen/orders/${du2.id}/upi-ref`,
    { method: 'POST', body: { k: du2.key, ref: '412345678901' } },
    400,
    'already used',
  );
  const bd = (await api('/canteen/orders', { token: T.pavan })).data.orders;
  check(
    'the board shows payment mode, reference and delivery place',
    bd.find(o => o.id === du.id).upi_ref === '412345678901' && bd.find(o => o.id === du.id).deliver_to === 'B-Block, Room 214',
  );
  await fails(
    'staff cannot take cash for an online order (cash is only for counter sales)',
    `/canteen/orders/${cu.id}/accepted`,
    { token: T.pavan, method: 'POST', body: { pay_mode: 'cash' } },
    400,
    'counter',
  );
  await ok('staff confirm the UPI payment → it goes to the kitchen', `/canteen/orders/${cu.id}/accepted`, { token: T.pavan, method: 'POST' });
  check('…and is marked paid', (await q('SELECT pay_status, paid_by FROM canteen_orders WHERE id=?', cu.id))[0].pay_status === 'paid');
  await ok('staff verify the UPI payment → kitchen', `/canteen/orders/${du.id}/accepted`, { token: T.pavan, method: 'POST' });
  await ok('packed', `/canteen/orders/${du.id}/ready`, { token: T.pavan, method: 'POST' });
  await ok('…ready (pickup)', `/canteen/orders/${cu.id}/ready`, { token: T.pavan, method: 'POST' });
  await fails('a pickup order cannot go out for delivery', `/canteen/orders/${cu.id}/out`, { token: T.pavan, method: 'POST' }, 400, 'pickup');
  await ok('out for delivery', `/canteen/orders/${du.id}/out`, { token: T.pavan, method: 'POST' });
  check(
    'the student is told it is on its way',
    (await q("SELECT 1 FROM notifications WHERE template_key='canteen_out'")).length === 1 &&
      (await api(`/public/alpha/canteen/orders/${du.id}?k=${du.key}`)).data.status_text === 'Out for delivery',
  );
  await ok('delivered', `/canteen/orders/${du.id}/collected`, { token: T.pavan, method: 'POST' });
  check('…shows Delivered', (await api(`/public/alpha/canteen/orders/${du.id}?k=${du.key}`)).data.status_text === 'Delivered');
  await ok('pickup collected', `/canteen/orders/${cu.id}/collected`, { token: T.pavan, method: 'POST' });
  await run('UPDATE canteen_orders SET created_at=? WHERE id=?', new Date(Date.now() - 3600e3).toISOString(), du2.id);
  const ex = (await api(`/public/alpha/canteen/orders/${du2.id}?k=${du2.key}`)).data;
  check('an order not paid in time is cancelled by itself', ex.status === 'cancelled' && ex.reject_reason === 'Not paid in time');
  const late = (await ord({ pay_mode: 'upi' })).data;
  await run('UPDATE canteen_orders SET created_at=? WHERE id=?', new Date(Date.now() - 3600e3).toISOString(), late.id);
  await fails(
    'a UPI reference sent after the pay time cannot revive the order',
    `/public/alpha/canteen/orders/${late.id}/upi-ref`,
    { method: 'POST', body: { k: late.key, ref: 'LATE123456' } },
    400,
    'not waiting',
  );
  const pr = await ok('paid, then rejected…', '/public/alpha/canteen/orders', {
    method: 'POST',
    body: { device: dev.device, name: 'Stu', items: [{ id: dosa.id, qty: 1 }] },
  });
  await api(`/canteen/orders/${pr.id}/accepted`, { token: T.pavan, method: 'POST' });
  await api(`/canteen/orders/${pr.id}/rejected`, { token: T.pavan, method: 'POST', body: { reason: 'Kitchen problem' } });
  const crep = (await api('/canteen/report', { token: T.pavan })).data;
  check(
    'report: UPI sales (online orders take no cash), deliveries, not paid, refunds to give',
    crep.upi_paise >= 19000 && crep.cash_paise === 0 && crep.deliveries >= 1 && crep.not_paid >= 1 && crep.refunds.some(x => x.token === pr.token),
    JSON.stringify({ upi: crep.upi_paise, cash: crep.cash_paise }),
  );

  sec('Canteen: kitchen (KOT) login, end to end');
  const kid = (await q("SELECT id FROM users WHERE email='lata@example.com'"))[0].id;
  await fails(
    'a person cannot be both manager and kitchen',
    '/canteen/setup',
    { token: T.sa, tenant: A2, method: 'PUT', body: { on: true, managers: [pid], kitchen: [pid], name: 'Hilltop Café' } },
    400,
    'both',
  );
  await ok('super admin makes Lata kitchen staff', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { on: true, managers: [pid], kitchen: [kid], name: 'Hilltop Café' },
  });
  const ka = (await api('/canteen/access', { token: T.lata })).data;
  check('kitchen staff get the kitchen screen only (not orders, menu or payments)', ka.kitchen === true && ka.cook === true && ka.manage === false);
  await fails('kitchen staff cannot confirm payments', '/canteen/orders/x/accepted', { token: T.lata, method: 'POST' }, 403);
  const k1 = await ok('student orders (cash, 2 dosa + 1 tea, with a note)', '/public/alpha/canteen/orders', {
    method: 'POST',
    body: {
      device: dev.device,
      name: 'Ravi',
      items: [
        { id: dosa.id, qty: 2 },
        { id: tea.id, qty: 1 },
      ],
      note: 'no onion',
    },
  });
  check('not paid yet: nothing in the kitchen', !(await api('/canteen/kitchen', { token: T.lata })).data.kots.some(o => o.id === k1.id));
  const mb = (await api('/canteen/orders', { token: T.pavan })).data.orders.find(o => o.id === k1.id);
  check(
    'the manager sees order id, amount, items with quantities',
    mb.token === k1.token && mb.total_paise === 2 * 4500 + 1250 && mb.items.length === 2 && mb.items[0].qty === 2,
  );
  await ok('manager confirms the cash → KOT goes to the kitchen', `/canteen/orders/${k1.id}/accepted`, { token: T.pavan, method: 'POST' });
  const kk = (await api('/canteen/kitchen', { token: T.lata })).data.kots.find(o => o.id === k1.id);
  check(
    'the kitchen sees the KOT: items, quantities and the note',
    !!kk && kk.items.map(i => i.qty + ' ' + i.name).join() === '2 Masala dosa,1 Tea' && kk.note === 'no onion',
  );
  check(
    '…the student sees it was sent to the kitchen',
    (await api(`/public/alpha/canteen/orders/${k1.id}?k=${k1.key}`)).data.status_text === 'Sent to the kitchen',
  );
  await ok('kitchen starts cooking', `/canteen/kitchen/${k1.id}/start`, { token: T.lata, method: 'POST' });
  await fails('…only once', `/canteen/kitchen/${k1.id}/start`, { token: T.lata, method: 'POST' }, 400);
  check('the student sees it being cooked', (await api(`/public/alpha/canteen/orders/${k1.id}?k=${k1.key}`)).data.status_text === 'Being cooked');
  await ok('kitchen marks it ready', `/canteen/orders/${k1.id}/ready`, { token: T.lata, method: 'POST' });
  await fails('kitchen staff cannot hand it over (the counter does)', `/canteen/orders/${k1.id}/collected`, { token: T.lata, method: 'POST' }, 403);
  check(
    'the KOT leaves the kitchen list; the student sees Ready',
    !(await api('/canteen/kitchen', { token: T.lata })).data.kots.some(o => o.id === k1.id) &&
      (await api(`/public/alpha/canteen/orders/${k1.id}?k=${k1.key}`)).data.status === 'ready',
  );
  await ok('counter hands it over', `/canteen/orders/${k1.id}/collected`, { token: T.pavan, method: 'POST' });

  sec('Canteen: deals, badges, reports');
  await fails(
    'a deal needs 1–90% off',
    '/canteen/items/' + dosa.id,
    { token: T.pavan, method: 'PATCH', body: { deal_pct: 95, deal_kind: 'flash', deal_minutes: 30 } },
    400,
    '90',
  );
  await fails(
    'a flash sale needs a time',
    '/canteen/items/' + dosa.id,
    { token: T.pavan, method: 'PATCH', body: { deal_pct: 20, deal_kind: 'flash' } },
    400,
    'time',
  );
  await ok('manager starts a 20% flash sale on dosa for 30 min', '/canteen/items/' + dosa.id, {
    token: T.pavan,
    method: 'PATCH',
    body: { deal_pct: 20, deal_kind: 'flash', deal_minutes: 30 },
  });
  const dm = (await api('/public/alpha/canteen')).data,
    dd = [...dm.categories.flatMap(c => c.items)].find(i => i.id === dosa.id);
  check('students see the flash sale badge data and the new price', dd.deal.kind === 'flash' && dd.deal.pct === 20 && dd.price_now === 3600 && !!dd.deal.until);
  const fo = await ok('an order at the sale price', '/public/alpha/canteen/orders', {
    method: 'POST',
    body: { device: dev.device, name: 'Sale', items: [{ id: dosa.id, qty: 5 }] },
  });
  check(
    '…charged ₹36 each, remembering the full price and the deal',
    fo.total_paise === 5 * 3600 && fo.items[0].mrp_paise === 4500 && fo.items[0].deal === 'flash',
  );
  check('5 sold today: dosa gets the Fast moving badge', (await api('/public/alpha/canteen')).data.fast.includes(dosa.id));
  await run('UPDATE canteen_items SET deal_until=? WHERE id=?', new Date(Date.now() - 6e4).toISOString(), dosa.id);
  check(
    'when the sale time is over the full price is back',
    [...(await api('/public/alpha/canteen')).data.categories.flatMap(c => c.items)].find(i => i.id === dosa.id).price_now === 4500,
  );
  const eod = await ok('end-of-day sale: 30% off everything in stock for 60 min', '/canteen/deals/all', {
    token: T.pavan,
    method: 'POST',
    body: { pct: 30, minutes: 60, kind: 'eod' },
  });
  check(
    '…on every item in stock',
    eod.items >= 2 && [...(await api('/public/alpha/canteen')).data.categories.flatMap(c => c.items)].every(i => i.sold_out || i.deal?.kind === 'eod'),
  );
  await ok('end all deals', '/canteen/deals', { token: T.pavan, method: 'DELETE' });
  check(
    '…no deals left',
    [...(await api('/public/alpha/canteen')).data.categories.flatMap(c => c.items)].every(i => !i.deal),
  );
  await ok('a 50% discount on tea (no end)…', '/canteen/items/' + tea.id, { token: T.pavan, method: 'PATCH', body: { deal_pct: 50, deal_kind: 'discount' } });
  await ok('…then a 20% sale on everything', '/canteen/deals/all', { token: T.pavan, method: 'POST', body: { pct: 20, minutes: 30, kind: 'eod' } });
  const dl2 = [...(await api('/public/alpha/canteen')).data.categories.flatMap(c => c.items)];
  check(
    'the sale on everything keeps a bigger deal (tea stays 50%), others get 20%',
    dl2.find(i => i.id === tea.id).deal.pct === 50 && dl2.find(i => i.id === dosa.id).deal.pct === 20,
  );
  await api('/canteen/deals', { token: T.pavan, method: 'DELETE' });
  await api(`/canteen/orders/${fo.id}/accepted`, { token: T.pavan, method: 'POST' });
  await api(`/canteen/orders/${fo.id}/ready`, { token: T.pavan, method: 'POST' });
  await api(`/canteen/orders/${fo.id}/collected`, { token: T.pavan, method: 'POST' });
  const rr2 = (await api('/canteen/report', { token: T.pavan })).data;
  check(
    'reports: discounts given, deals, categories, busy hours, every item, customers, average order',
    rr2.discount_paise >= 5 * 900 &&
      rr2.deals.some(d => d.kind === 'flash' && d.qty >= 5) &&
      rr2.categories.some(c => c.category === 'Snacks') &&
      rr2.hours.length >= 1 &&
      rr2.items_all.some(i => i.name === 'Masala dosa') &&
      rr2.customers >= 1 &&
      rr2.aov_paise > 0,
    JSON.stringify({ d: rr2.discount_paise, k: rr2.deals, c: rr2.categories }),
  );
  const ccsv = await fetch(API + '/canteen/orders.csv', { headers: { authorization: 'Bearer ' + T.pavan } }),
    ct = await ccsv.text();
  check(
    'orders download as CSV: one row per order with payment, UTR and delivery',
    ccsv.status === 200 &&
      /text\/csv/.test(ccsv.headers.get('content-type')) &&
      /Order,Status,Name/.test(ct) &&
      ct.includes(fo.token) &&
      ct.includes('412345678901'),
  );
  await fails('students cannot download the CSV', '/canteen/orders.csv', {}, 401);

  sec('Canteen: counter (POS), printing, cash drawer');
  await run(
    `INSERT INTO users (id, tenant_id, name, email, role, password_hash, is_active, must_change_pw) SELECT 'u-cashier', tenant_id, 'Kavya Cashier', 'kavya@example.com', 'provider', password_hash, 1, 0 FROM users WHERE email='pavan@example.com'`,
  );
  T.kavya = await login('kavya@example.com', 'Pavan2026ok');
  await fails(
    'one canteen job per person',
    '/canteen/setup',
    { token: T.sa, tenant: A2, method: 'PUT', body: { on: true, managers: [pid], kitchen: [kid], counter: [kid], name: 'Hilltop Café' } },
    400,
    'one canteen job',
  );
  await ok('super admin makes Kavya counter staff (Lata stays kitchen)', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { on: true, managers: [pid], kitchen: [kid], counter: ['u-cashier'], name: 'Hilltop Café' },
  });
  const xca = (await api('/canteen/access', { token: T.kavya })).data;
  check('counter staff: counter and orders, not menu or reports', xca.counter && xca.cashier && !xca.manage && !xca.kitchen);
  await fails('counter staff cannot change the menu', '/canteen/items/' + dosa.id, { token: T.kavya, method: 'PATCH', body: { price: '1' } }, 403);
  await fails('…or see the reports', '/canteen/report', { token: T.kavya }, 403);
  await fails('kitchen staff cannot sell at the counter', '/canteen/pos', { token: T.lata, method: 'POST', body: { items: [{ id: dosa.id, qty: 1 }] } }, 403);
  const xpm0 = await ok('the counter loads the menu', '/canteen/pos', { token: T.kavya });
  check(
    '…with prices and print settings (one counter printer: KOT prints there too)',
    xpm0.categories.length >= 1 && xpm0.print.paper === '80' && xpm0.print.auto_bill === true && xpm0.print.kot_at_counter === true,
  );
  await fails('an empty bill is refused', '/canteen/pos', { token: T.kavya, method: 'POST', body: { items: [] } }, 400, 'item');
  await fails(
    'cash short of the bill is refused',
    '/canteen/pos',
    { token: T.kavya, method: 'POST', body: { items: [{ id: dosa.id, qty: 2 }], pay_mode: 'cash', tendered: '50' } },
    400,
    'less than',
  );
  await run('UPDATE canteen_items SET sold_out=1 WHERE id=?', tea.id);
  await fails(
    'a sold-out item cannot be sold at the counter',
    '/canteen/pos',
    { token: T.kavya, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }] } },
    400,
    'sold out',
  );
  await run('UPDATE canteen_items SET sold_out=0 WHERE id=?', tea.id);
  const xps = await ok('walk-in: 2 dosa + 1 tea, ₹200 cash', '/canteen/pos', {
    token: T.kavya,
    method: 'POST',
    body: {
      items: [
        { id: dosa.id, qty: 2 },
        { id: tea.id, qty: 1 },
      ],
      pay_mode: 'cash',
      tendered: '200',
      note: 'parcel',
    },
  });
  check('the walk-in gets a bill number and the cashier on it', Number.isInteger(xps.bill_no) && xps.cashier === 'Kavya Cashier' && xps.service === 'takeaway');
  check(
    '…paid, change ₹97.50, a counter order already in the kitchen',
    xps.status === 'accepted' &&
      xps.pay_status === 'paid' &&
      xps.channel === 'counter' &&
      xps.total_paise === 10250 &&
      xps.change_paise === 9750 &&
      xps.name === 'Walk-in',
  );
  check(
    'the KOT is on the kitchen screen at once',
    (await api('/canteen/kitchen', { token: T.lata })).data.kots.some(o => o.id === xps.id && o.note === 'parcel'),
  );
  const xdi = await ok('dine in at table 4', '/canteen/pos', {
    token: T.kavya,
    method: 'POST',
    body: { items: [{ id: tea.id, qty: 1 }], service: 'dine_in', table_no: '4' },
  });
  check(
    '…numbered bills run on (next bill number), dine in with its table',
    xdi.bill_no === xps.bill_no + 1 && xdi.service === 'dine_in' && xdi.table_no === '4',
  );
  await api(`/canteen/orders/${xdi.id}/rejected`, { token: T.kavya, method: 'POST', body: { reason: 'Test clean-up' } });
  const xpe = await ok('exact cash when nothing is typed', '/canteen/pos', {
    token: T.kavya,
    method: 'POST',
    body: { items: [{ id: tea.id, qty: 2 }], pay_mode: 'cash' },
  });
  check('…no change', xpe.change_paise === 0 && xpe.cash_tendered_paise === xpe.total_paise);
  const xrd = await ok('a walk-in sale for counter-only work', '/canteen/pos', { token: T.kavya, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }] } });
  await ok('counter staff can mark it ready themselves (no kitchen screen needed)', `/canteen/orders/${xrd.id}/ready`, { token: T.kavya, method: 'POST' });
  await ok('…and hand it over', `/canteen/orders/${xrd.id}/collected`, { token: T.kavya, method: 'POST' });
  await ok('a UPI sale at the counter with its reference', '/canteen/pos', {
    token: T.kavya,
    method: 'POST',
    body: { items: [{ id: dosa.id, qty: 1 }], pay_mode: 'upi', upi_ref: 'CTR998877' },
  });
  await fails(
    'the same UPI reference cannot be used again',
    '/canteen/pos',
    { token: T.kavya, method: 'POST', body: { items: [{ id: dosa.id, qty: 1 }], pay_mode: 'upi', upi_ref: 'ctr998877' } },
    400,
    'already used',
  );
  const xpr1 = await ok('the bill prints (first copy)', `/canteen/orders/${xps.id}/printed`, { token: T.kavya, method: 'POST', body: { kind: 'bill' } });
  const xpr2 = await ok('…a reprint', `/canteen/orders/${xps.id}/printed`, { token: T.kavya, method: 'POST', body: { kind: 'bill' } });
  check('a reprint is marked DUPLICATE', xpr1.duplicate === false && xpr2.duplicate === true && xpr2.prints === 2);
  check(
    'the kitchen can print the KOT',
    (await api(`/canteen/orders/${xps.id}/printed`, { token: T.lata, method: 'POST', body: { kind: 'kot' } })).data.prints === 1,
  );
  await fails('the kitchen cannot print bills', `/canteen/orders/${xps.id}/printed`, { token: T.lata, method: 'POST', body: { kind: 'bill' } }, 403);
  const xun = await ok('an online order not paid yet…', '/public/alpha/canteen/orders', {
    method: 'POST',
    body: { device: dev.device, name: 'Online', items: [{ id: dosa.id, qty: 1 }] },
  });
  await fails('…has no bill to print', `/canteen/orders/${xun.id}/printed`, { token: T.kavya, method: 'POST', body: { kind: 'bill' } }, 400, 'paid');
  const xacc = (await api(`/canteen/orders/${xun.id}/accepted`, { token: T.kavya, method: 'POST' })).data;
  check(
    'online order paid at the counter: gets the next bill number and the cashier',
    xacc.bill_no > xdi.bill_no && xacc.cashier === 'Kavya Cashier' && xacc.pay_status === 'paid',
  );
  await ok('kitchen: start, ready', `/canteen/kitchen/${xps.id}/start`, { token: T.lata, method: 'POST' });
  await api(`/canteen/orders/${xps.id}/ready`, { token: T.lata, method: 'POST' });
  await ok('the counter hands the walk-in order over', `/canteen/orders/${xps.id}/collected`, { token: T.kavya, method: 'POST' });
  await ok('a counter sale refunded (rejected after paying)', `/canteen/orders/${xpe.id}/rejected`, {
    token: T.kavya,
    method: 'POST',
    body: { reason: 'Customer changed mind' },
  });
  check('no email is sent for a walk-in', !(await q("SELECT 1 FROM notifications WHERE recipient='' OR recipient IS NULL")).length);
  const xshf = (await api('/canteen/shift', { token: T.kavya })).data;
  check(
    "Kavya's shift: cash and UPI she took, the refund apart (the online order she confirmed was paid by UPI)",
    xshf.cash_paise === 10250 + 1250 && xshf.upi_paise === 4500 + 4500 && xshf.refunds_paise === xpe.total_paise + xdi.total_paise && xshf.counter_orders === 3,
    JSON.stringify(xshf),
  );
  const xrc = (await api('/canteen/report', { token: T.pavan })).data;
  check(
    'reports: counter vs online sales, cash drawer by staff, reprints',
    xrc.channels.find(c => c.channel === 'counter').orders >= 1 &&
      xrc.staff.some(x => x.name === 'Kavya Cashier' && x.cash_paise === 11500 && x.upi_paise === 9000) &&
      xrc.reprints >= 1,
    JSON.stringify(xrc.staff),
  );
  const rday = (await api('/canteen/report?range=day', { token: T.pavan })).data;
  check("the report's Today uses the campus's own date", rday.from === rday.to && rday.to === rday.today && rday.tz === 'Asia/Kolkata');
  check(
    'cash and UPI taken match the cash drawer total',
    rday.cash_paise + rday.upi_paise === rday.staff.reduce((s, x) => s + x.cash_paise + x.upi_paise, 0),
    JSON.stringify({ c: rday.cash_paise, u: rday.upi_paise, st: rday.staff }),
  );
  check(
    'reports leave walk-ins out of the customer count',
    xrc.customers === new Set((await q("SELECT email FROM canteen_orders WHERE status='collected' AND email<>''")).map(r => r.email)).size,
  );
  check(
    'canteen SLA: kitchen and delivery targets in the reports, apart from the ticket SLA',
    xrc.sla.prep_target === 15 && xrc.sla.delivery_target === 20 && xrc.sla.prep_total >= 1,
  );
  await fails(
    'a canteen target must be sensible',
    '/canteen/payments',
    { token: T.pavan, method: 'PUT', body: { cash: true, upi_id: 'hilltop@okhdfcbank', prep_sla_min: 0.4 } },
    400,
    'Kitchen target',
  );
  check(
    'canteen-only staff (Kavya, Lata) open on the canteen; Pavan (also an Electrical provider) keeps the desk',
    (await api('/canteen/access', { token: T.kavya })).data.desk === false && (await api('/canteen/access', { token: T.pavan })).data.desk === true,
  );
  check(
    "Pavan still sees his team's tickets",
    (await api('/tickets?status=all', { token: T.pavan })).status === 200 && (await api('/tickets?status=all', { token: T.pavan })).data.length >= 1,
  );
  const fsc = (await api('/fair', { token: T.asha })).data,
    lb = (await api('/points', { token: T.pavan })).data;
  check(
    'canteen-only staff are not in the desk Fair Score or the points board',
    !JSON.stringify(fsc || {}).includes('Kavya Cashier') && !JSON.stringify(lb || {}).includes('Kavya Cashier'),
    JSON.stringify({ fs: !!fsc, lb: !!lb }),
  );
  check(
    'canteen orders never become tickets',
    (await q("SELECT count(*)::int n FROM tickets WHERE subject ILIKE '%canteen%' OR description ILIKE '%KOT%'"))[0].n === 0,
  );
  await ok('canteen name: rename…', '/canteen/name', { token: T.pavan, method: 'PUT', body: { name: 'Fuel Cafe' } });
  check('…students see it', (await api('/public/alpha/canteen')).data.name === 'Fuel Cafe');
  const rn = await ok('…and reset to the default', '/canteen/name', { token: T.pavan, method: 'PUT', body: { name: '' } });
  check('…back to "Alpha Campus Canteen"', rn.name === 'Alpha Campus Canteen' && (await api('/public/alpha/canteen')).data.name === 'Alpha Campus Canteen');
  await api('/canteen/name', { token: T.pavan, method: 'PUT', body: { name: 'Hilltop Café' } });
  await ok('counter staff mark tea sold out during the shift', `/canteen/items/${tea.id}/stock`, { token: T.kavya, method: 'POST', body: { sold_out: true } });
  check('…students see it sold out', [...(await api('/public/alpha/canteen')).data.categories.flatMap(c => c.items)].find(i => i.id === tea.id).sold_out === 1);
  await ok('kitchen staff put it back in stock', `/canteen/items/${tea.id}/stock`, { token: T.lata, method: 'POST', body: { sold_out: false } });
  await fails('…but cannot change its price', '/canteen/items/' + tea.id, { token: T.lata, method: 'PATCH', body: { price: '1' } }, 403);
  // available / unavailable: shown on both menus, but nobody can order it, and opening a new day does not reset it
  await ok('counter staff switch tea to unavailable', `/canteen/items/${tea.id}/stock`, { token: T.kavya, method: 'POST', body: { available: false } });
  const stuTea = async () => [...(await api('/public/alpha/canteen')).data.categories.flatMap(c => c.items)].find(i => i.id === tea.id);
  check('…students still see tea, marked unavailable', (await stuTea())?.available === 0);
  const posTea = async () => {
    const m = (await api('/canteen/pos', { token: T.kavya })).data;
    return [...m.categories.flatMap(c => c.items), ...m.uncategorised].find(i => i.id === tea.id);
  };
  check('…so does the counter', (await posTea())?.available === 0);
  check('…the Stock list shows it', (await api('/canteen/stock', { token: T.kavya })).data.find(i => i.id === tea.id)?.available === 0);
  await fails(
    '…a student cannot order it (not even book it)',
    '/public/alpha/canteen/orders',
    { method: 'POST', body: { device: dev.device, name: 'Stu', items: [{ id: tea.id, qty: 1 }] } },
    400,
    'unavailable',
  );
  await fails('…nor can the counter', '/canteen/pos', { token: T.kavya, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }] } }, 400, 'unavailable');
  await fails('…a stranger cannot switch it', `/canteen/items/${tea.id}`, { method: 'PATCH', body: { available: true } }, 401);
  await run("UPDATE tenants SET canteen_stock_day='2000-01-01' WHERE id=?", A2);
  await ok('…a new day opens', '/canteen/open', { token: T.pavan, method: 'POST' });
  check('…tea is still unavailable (only sold-out marks reset)', (await stuTea())?.available === 0);
  await ok('kitchen staff make it available again', `/canteen/items/${tea.id}`, { token: T.lata, method: 'PATCH', body: { available: true } });
  check('…students and the counter can order it', (await stuTea())?.available === 1 && (await posTea())?.available === 1);
  await fails(
    'the counter is told when the bill changed (a deal ended) instead of charging a different amount',
    '/canteen/pos',
    { token: T.kavya, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }], expect_paise: 1 } },
    409,
    'Prices changed',
  );
  await fails(
    '…and so is a student',
    '/public/alpha/canteen/orders',
    { method: 'POST', body: { device: dev.device, name: 'Stu', items: [{ id: tea.id, qty: 1 }], expect_paise: 1 } },
    409,
    'Prices changed',
  );
  const okp = await ok('the right expected total goes through', '/canteen/pos', {
    token: T.kavya,
    method: 'POST',
    body: { items: [{ id: tea.id, qty: 1 }], expect_paise: 1250 },
  });
  await api(`/canteen/orders/${okp.id}/ready`, { token: T.kavya, method: 'POST' });
  await api(`/canteen/orders/${okp.id}/collected`, { token: T.kavya, method: 'POST' });
  await ok('KOTs print in one place: choosing the kitchen printer turns off the counter one', '/canteen/payments', {
    token: T.pavan,
    method: 'PUT',
    body: { cash: true, upi_id: 'hilltop@okhdfcbank', auto_kot: true, kot_at_counter: true },
  });
  check('…only the counter one stays when both are sent', (await api('/canteen/menu', { token: T.pavan })).data.pay.auto_kot === false);
  await api('/canteen/payments', { token: T.pavan, method: 'PUT', body: { cash: true, upi_id: 'hilltop@okhdfcbank', kot_at_counter: true } });
  const uq = await fetch(API + '/canteen/pos/upi.svg?amount=1250', { headers: { authorization: 'Bearer ' + T.kavya } });
  check(
    'walk-in UPI: the counter gets a QR for the exact bill',
    uq.status === 200 && /svg/.test(uq.headers.get('content-type')) && /<svg/.test(await uq.text()),
  );
  check(
    '…not the kitchen, and not without an amount',
    (await fetch(API + '/canteen/pos/upi.svg?amount=1250', { headers: { authorization: 'Bearer ' + T.lata } })).status === 403 &&
      (await fetch(API + '/canteen/pos/upi.svg', { headers: { authorization: 'Bearer ' + T.kavya } })).status === 400,
  );
  await fails('counter staff cannot change item photos', `/canteen/items/${dosa.id}/photo`, { token: T.kavya, method: 'PUT', body: { data: PNG } }, 403);
  await fails(
    'a non-picture is refused as a photo',
    `/canteen/items/${dosa.id}/photo`,
    { token: T.pavan, method: 'PUT', body: { data: 'data:text/plain;base64,aGVsbG8gd29ybGQgdGhpcyBpcyB0ZXh0' } },
    400,
    'photo',
  );
  const cgp = await ok('a camera photo for the menu', `/canteen/items/${dosa.id}/photo`, {
    token: T.pavan,
    method: 'PUT',
    body: { data: jpgData(cameraJpeg()) },
  });
  const cgb = Buffer.from(await (await fetch(APP + cgp.img)).arrayBuffer());
  check(
    "…the menu shows it without the place it was taken or the phone's details, the picture the same",
    /\.jpg$/.test(cgp.img) && !hides(cgb) && Buffer.compare(jpeg.decode(cgb).data, jpeg.decode(cameraJpeg()).data) === 0,
  );
  const cph = await ok('manager adds a photo to Masala dosa', `/canteen/items/${dosa.id}/photo`, { token: T.pavan, method: 'PUT', body: { data: PNG } });
  check('…served for everyone to see', /^\/api\/canteen-img\/canteen-[a-f0-9]{24}\.png$/.test(cph.img) && (await fetch(APP + cph.img)).status === 200);
  check(
    '…on the student menu and the counter',
    [...(await api('/public/alpha/canteen')).data.categories.flatMap(c => c.items)].find(i => i.id === dosa.id).img === cph.img &&
      (await api('/canteen/pos', { token: T.kavya })).data.categories.flatMap(c => c.items).find(i => i.id === dosa.id).img === cph.img,
  );
  const pho = await ok('an order with it', '/canteen/pos', { token: T.kavya, method: 'POST', body: { items: [{ id: dosa.id, qty: 1 }] } });
  check(
    '…the kitchen KOT shows the photo (screens only)',
    (await api('/canteen/kitchen', { token: T.lata })).data.kots.find(o => o.id === pho.id)?.items[0].img === cph.img,
  );
  check(
    'a made-up photo name is not served',
    (await fetch(APP + '/api/canteen-img/..%2F..%2Fetc%2Fpasswd')).status === 404 && (await fetch(APP + '/api/canteen-img/canteen-zz.png')).status === 404,
  );
  await api(`/canteen/orders/${pho.id}/ready`, { token: T.kavya, method: 'POST' });
  await api(`/canteen/orders/${pho.id}/collected`, { token: T.kavya, method: 'POST' });
  // the live receipt: today's colour and word and a check code, the same on the student's screen and the counter's
  const rcO = await ok('a student order for the receipt', '/public/alpha/canteen/orders', {
    method: 'POST',
    body: { device: dev.device, name: 'Receipt', items: [{ id: tea.id, qty: 1 }] },
  });
  check('no receipt before payment', !(await api(`/public/alpha/canteen/orders/${rcO.id}?k=${rcO.key}`)).data.check);
  await ok('…paid at the counter', `/canteen/orders/${rcO.id}/accepted`, { token: T.kavya, method: 'POST' });
  const rcS = (await api(`/public/alpha/canteen/orders/${rcO.id}?k=${rcO.key}`)).data,
    rcB = (await api('/canteen/orders', { token: T.kavya })).data;
  check(
    "the receipt's daily colour and check code match what the counter sees",
    !!rcS.check &&
      rcS.check.color === rcB.today_check.color &&
      rcS.check.hex === rcB.today_check.hex &&
      rcS.check.code === rcB.orders.find(o => o.id === rcO.id).check_code &&
      /^\d{4}$/.test(rcS.check.code) &&
      !!rcS.server_time,
  );
  await api(`/canteen/orders/${rcO.id}/ready`, { token: T.kavya, method: 'POST' });
  await api(`/canteen/orders/${rcO.id}/collected`, { token: T.kavya, method: 'POST' });
  await run(
    `INSERT INTO users (id, tenant_id, name, email, role, password_hash, is_active, must_change_pw) SELECT 'u-owner', tenant_id, 'Omar Owner', 'owner2@example.com', 'provider', password_hash, 1, 0 FROM users WHERE email='pavan@example.com'`,
  );
  T.owner = await login('owner2@example.com', 'Pavan2026ok');
  await ok('super admin makes Omar the canteen owner', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { on: true, managers: [pid], kitchen: [kid], counter: ['u-cashier'], owner: ['u-owner'], name: 'Hilltop Café' },
  });
  const oa = (await api('/canteen/access', { token: T.owner })).data;
  check(
    'the owner gets the reports, opens on the canteen, and nothing else',
    oa.owner && oa.reports && !oa.manage && !oa.counter && !oa.kitchen && oa.desk === false,
  );
  check(
    '…the complete report and the CSV',
    (await api('/canteen/report?range=month', { token: T.owner })).status === 200 &&
      (await fetch(API + '/canteen/orders.csv', { headers: { authorization: 'Bearer ' + T.owner } })).status === 200,
  );
  await fails('…but cannot sell', '/canteen/pos', { token: T.owner, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }] } }, 403);
  await fails('…change prices', '/canteen/items/' + tea.id, { token: T.owner, method: 'PATCH', body: { price: '1' } }, 403);
  await fails('…or handle orders', '/canteen/orders', { token: T.owner }, 403);
  check('counter staff still cannot see reports', (await api('/canteen/report', { token: T.kavya })).status === 403);
  // ---- custom permissions per person ----
  const st0 = (await api('/canteen/setup', { token: T.sa, tenant: A2 })).data;
  check(
    "set up lists the features and each job's defaults",
    st0.features.length === 29 &&
      st0.features.every(f => f[2]) &&
      st0.jobs.counter.join() === 'pos,print_bill,orders,pay,reject,ready,handover,openclose,stock' &&
      st0.jobs.owner.join() === 'reports,reports_csv,inv_reports' &&
      st0.jobs.kitchen.join() === 'kitchen,kitchen_out,stock,ready',
  );
  const cbase = { on: true, managers: [pid], kitchen: [kid], counter: ['u-cashier'], owner: ['u-owner'], name: 'Hilltop Café' };
  await fails(
    'a person needs at least one feature',
    '/canteen/setup',
    { token: T.sa, tenant: A2, method: 'PUT', body: { ...cbase, perms: { 'u-cashier': [] } } },
    400,
    'at least one feature',
  );
  check('…and nothing was changed by the refused save', (await api('/canteen/access', { token: T.kavya })).data.can.pos === true);
  await ok('super admin lets Kavya (counter) also see reports, but not open the day', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { ...cbase, perms: { 'u-cashier': ['pos', 'print_bill', 'orders', 'pay', 'reject', 'ready', 'handover', 'stock', 'reports'] } },
  });
  const kc = (await api('/canteen/access', { token: T.kavya })).data;
  check('Kavya now has reports and not open/close', kc.can.reports && !kc.can.openclose && kc.can.pos);
  check('…the report opens for her', (await api('/canteen/report', { token: T.kavya })).status === 200);
  await fails('…open/close is refused', '/canteen/close', { token: T.kavya, method: 'POST' }, 403, 'job does not include');
  await ok('a save that does not mention her features keeps them', '/canteen/setup', { token: T.sa, tenant: A2, method: 'PUT', body: cbase });
  check(
    '…still custom',
    (await api('/canteen/access', { token: T.kavya })).data.can.reports === true &&
      (await api('/canteen/setup', { token: T.sa, tenant: A2 })).data.custom.includes('u-cashier'),
  );
  await ok("back to the job's defaults", '/canteen/setup', { token: T.sa, tenant: A2, method: 'PUT', body: { ...cbase, perms: { 'u-cashier': null } } });
  check(
    '…reports gone again, open/close back',
    (await api('/canteen/access', { token: T.kavya })).data.can.reports === false &&
      (await api('/canteen/access', { token: T.kavya })).data.can.openclose === true,
  );
  await ok('the kitchen can be given open/close', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { ...cbase, perms: { [kid]: ['kitchen', 'stock', 'ready', 'openclose', 'orders'] } },
  });
  check('…Lata can open the day now', (await api('/canteen/open', { token: T.lata, method: 'POST' })).status === 200);
  await fails(
    'a set with no screen to use it on is refused',
    '/canteen/setup',
    { token: T.sa, tenant: A2, method: 'PUT', body: { ...cbase, perms: { [kid]: ['stock', 'openclose'] } } },
    400,
    'at least one screen',
  );
  await fails(
    'confirming payments needs the Orders screen',
    '/canteen/setup',
    { token: T.sa, tenant: A2, method: 'PUT', body: { ...cbase, perms: { [kid]: ['kitchen', 'pay'] } } },
    400,
    'Orders',
  );
  await fails(
    'the orders CSV needs the Reports screen',
    '/canteen/setup',
    { token: T.sa, tenant: A2, method: 'PUT', body: { ...cbase, perms: { [kid]: ['kitchen', 'reports_csv'] } } },
    400,
    'Reports',
  );
  await ok('timings alone are fine: they open the Menu tab', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { ...cbase, perms: { [kid]: ['settings_hours'] } },
  });
  check(
    '…Lata sees the menu and may change the timings only',
    (await api('/canteen/menu', { token: T.lata })).status === 200 &&
      (await api('/canteen/access', { token: T.lata })).data.rename === true &&
      (await api('/canteen/name', { token: T.lata, method: 'PUT', body: { name: 'Nope Café' } })).status === 403 &&
      (await api('/canteen/kitchen', { token: T.lata })).status === 403,
  );
  await fails(
    'no more than 2 people with every feature (a counter person given everything counts)',
    '/canteen/setup',
    { token: T.sa, tenant: A2, method: 'PUT', body: { ...cbase, managers: [pid, 'u-owner'], owner: [], perms: { 'u-cashier': st0.features.map(f => f[0]) } } },
    400,
    'every canteen feature',
  );
  await ok('(kitchen back to defaults)', '/canteen/setup', { token: T.sa, tenant: A2, method: 'PUT', body: { ...cbase, perms: { [kid]: null } } });
  await fails('a campus admin cannot change canteen staff', '/canteen/setup', { token: T.asha, method: 'PUT', body: cbase }, 403);
  // ---- inventory ----
  await run(
    `INSERT INTO users (id, tenant_id, name, email, role, password_hash, is_active, must_change_pw) SELECT 'u-store', tenant_id, 'Sita Store', 'store@example.com', 'provider', password_hash, 1, 0 FROM users WHERE email='pavan@example.com'`,
  );
  T.store = await login('store@example.com', 'Pavan2026ok');
  await ok('super admin gives Sita the Inventory job', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { ...cbase, inventory: ['u-store'] },
  });
  const sa2 = (await api('/canteen/access', { token: T.store })).data;
  check(
    'inventory staff: only the inventory, opening on the canteen',
    sa2.inventory && sa2.can.inv_view && sa2.can.inv_in && !sa2.can.pos && !sa2.manage && !sa2.can.menu_items && !sa2.can.reports && sa2.desk === false,
  );
  await fails('…cannot sell', '/canteen/pos', { token: T.store, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }] } }, 403);
  await fails('counter staff cannot touch the inventory', '/canteen/inventory', { token: T.kavya }, 403);
  const rice = await ok('add rice: 25 kg, alert at 10, ₹48/kg', '/canteen/inventory', {
    token: T.store,
    method: 'POST',
    body: { name: 'Rice', unit: 'kg', category: 'Grains', qty: '25', min_qty: '10', cost: '48' },
  });
  check('…stock and value', rice.qty === 25 && rice.value_paise === 25 * 4800 && !rice.low);
  await fails('the same item twice is refused', '/canteen/inventory', { token: T.store, method: 'POST', body: { name: 'rice', unit: 'kg' } }, 400, 'already');
  const r1 = await ok('used 18 kg', `/canteen/inventory/${rice.id}/move`, { token: T.store, method: 'POST', body: { kind: 'use', qty: '18' } });
  check('…7 kg left: low stock', r1.qty === 7 && r1.low === true);
  await fails(
    'cannot use more than is there',
    `/canteen/inventory/${rice.id}/move`,
    { token: T.store, method: 'POST', body: { kind: 'use', qty: '8' } },
    400,
    'Only 7',
  );
  await fails('waste needs a reason', `/canteen/inventory/${rice.id}/move`, { token: T.store, method: 'POST', body: { kind: 'waste', qty: '1' } }, 400, 'why');
  await ok('1 kg wasted (wet)', `/canteen/inventory/${rice.id}/move`, { token: T.store, method: 'POST', body: { kind: 'waste', qty: '1', note: 'got wet' } });
  const r3 = await ok('bought 50 kg for ₹2,500', `/canteen/inventory/${rice.id}/move`, {
    token: T.store,
    method: 'POST',
    body: { kind: 'in', qty: '50', cost: '2500', note: 'Sri Ram Traders' },
  });
  check('…56 kg, the new price ₹50/kg', r3.qty === 56 && r3.cost_paise === 5000 && !r3.low);
  const r4 = await ok('a count finds 55 kg', `/canteen/inventory/${rice.id}/move`, { token: T.store, method: 'POST', body: { kind: 'count', qty: '55' } });
  check('…the level is set to the count', r4.qty === 55);
  await fails(
    'a count with no number is refused (not taken as zero)',
    `/canteen/inventory/${rice.id}/move`,
    { token: T.store, method: 'POST', body: { kind: 'count' } },
    400,
    'Enter the quantity',
  );
  await fails('an unknown unit is refused', '/canteen/inventory', { token: T.store, method: 'POST', body: { name: 'Salt', unit: 'bucket' } }, 400, 'unit');
  const inv = (await api('/canteen/inventory', { token: T.store })).data;
  check(
    'every change is kept with who did it',
    inv.moves.length === 5 && inv.moves.every(m => m.user_name === 'Sita Store') && inv.moves[0].kind === 'count' && inv.moves[0].qty === -1,
  );
  const ir = (await api('/canteen/inventory/report?range=day', { token: T.store })).data;
  check('inventory report: bought, used, wasted', ir.bought_paise === 250000 && ir.rows[0].use === 18 && ir.rows[0].waste === 1 && ir.waste_paise === 4800);
  check(
    'the owner sees the inventory report too (and can look, not change)',
    (await api('/canteen/inventory/report', { token: T.owner })).status === 200 &&
      (await api('/canteen/inventory', { token: T.owner })).status === 200 &&
      (await api(`/canteen/inventory/${rice.id}/move`, { token: T.owner, method: 'POST', body: { kind: 'in', qty: '1' } })).status === 403,
  );
  const icsv = await fetch(API + '/canteen/inventory.csv', { headers: { authorization: 'Bearer ' + T.store } });
  check('inventory history downloads as CSV', icsv.status === 200 && /Sri Ram Traders/.test(await icsv.text()));
  check('managers have the inventory too', (await api('/canteen/inventory', { token: T.pavan })).status === 200);
  {
    const res = await api('/canteen/inventory.csv', { token: T.store, raw: true }),
      text = Buffer.from(await res.arrayBuffer()).toString('utf8'),
      lines = text.slice(1).split('\r\n').filter(Boolean);
    check(
      'history CSV: UTF-8 BOM, CRLF, the exact columns, a dated file name',
      res.status === 200 &&
        text.startsWith('﻿') &&
        text.endsWith('\r\n') &&
        lines[0] === 'When (campus time),Item,Category,Unit,Change,Quantity,Before,After,Cost (₹),Note,By' &&
        /attachment; filename="canteen-inventory-history-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv"/.test(res.headers.get('content-disposition') || ''),
      lines[0] + ' | ' + res.headers.get('content-disposition'),
    );
    check(
      '…oldest first, campus time as YYYY-MM-DD HH:MM, signed quantities (the opening count, used −18, wasted −1, in +50 with its cost)',
      lines.length === 6 &&
        lines.slice(1).every(l => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2},Rice,Grains,kg,/.test(l)) &&
        /,Count,25,0,25,0\.00,Opening stock,Sita Store$/.test(lines[1]) &&
        /,Used,-18,25,7,/.test(lines[2]) &&
        /,Wasted,-1,7,6,48\.00,got wet,/.test(lines[3]) &&
        /,Stock in,50,6,56,2500\.00,Sri Ram Traders,/.test(lines[4]),
      lines.join(' | '),
    );
    check("…a count down is a plain negative number (no ' in front)", /,Count,-1,56,55,50\.00,,Sita Store$/.test(lines[5]) && !text.includes("'-"), lines[5]);
    const none = Buffer.from(await (await api('/canteen/inventory.csv?from=2099-01-01&to=2099-01-31', { token: T.store, raw: true })).arrayBuffer()).toString(
      'utf8',
    );
    check('…?from=&to= limits the days (a future month: just the header)', none.slice(1).split('\r\n').filter(Boolean).length === 1);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()),
      td = await api(`/canteen/inventory.csv?from=${today}&to=${today}`, { token: T.store, raw: true });
    check(
      '…today only: all six, named for the days asked',
      Buffer.from(await td.arrayBuffer())
        .toString('utf8')
        .slice(1)
        .split('\r\n')
        .filter(Boolean).length === 6 && (td.headers.get('content-disposition') || '').includes(`history-${today}-to-${today}.csv`),
    );
    check('…counter staff get 403', (await api('/canteen/inventory.csv', { token: T.kavya, raw: true })).status === 403);
  }
  // ---- inventory categories: create, read, rename, reorder, delete ----
  const ic0 = (await api('/canteen/inventory', { token: T.store })).data;
  check(
    'the category typed on Rice became a real category, with its item count',
    ic0.cats.some(c => c.name === 'Grains' && c.items === 1) &&
      ic0.items.find(i => i.name === 'Rice').category_id === ic0.cats.find(c => c.name === 'Grains').id,
  );
  const dairy = await ok('add the category Dairy', '/canteen/inventory/categories', { token: T.store, method: 'POST', body: { name: 'Dairy' } });
  await fails(
    'the same category twice is refused (any letter case)',
    '/canteen/inventory/categories',
    { token: T.store, method: 'POST', body: { name: 'dairy' } },
    400,
    'already exists',
  );
  const milk = await ok('add Milk into Dairy', '/canteen/inventory', {
    token: T.store,
    method: 'POST',
    body: { name: 'Milk', unit: 'litre', category_id: dairy.id, qty: '20', min_qty: '5', cost: '56' },
  });
  check('…Milk is in Dairy', milk.category_id === dairy.id && milk.category === 'Dairy');
  await fails(
    'a category from another campus or a made-up one is refused',
    '/canteen/inventory',
    { token: T.store, method: 'POST', body: { name: 'Curd', unit: 'kg', category_id: 'nope' } },
    400,
    'category',
  );
  await ok('rename Dairy to Dairy & eggs', '/canteen/inventory/categories/' + dairy.id, { token: T.store, method: 'PATCH', body: { name: 'Dairy & eggs' } });
  const ic1 = (await api('/canteen/inventory', { token: T.store })).data;
  check('…the item shows the new name', ic1.items.find(i => i.id === milk.id).category === 'Dairy & eggs');
  await fails(
    "renaming onto another category's name is refused",
    '/canteen/inventory/categories/' + dairy.id,
    { token: T.store, method: 'PATCH', body: { name: 'grains' } },
    400,
    'already has that name',
  );
  const firstBefore = ic1.cats[0].name;
  await ok('move Dairy & eggs up', '/canteen/inventory/categories/' + dairy.id, { token: T.store, method: 'PATCH', body: { move: 'up' } });
  check('…it is now first', (await api('/canteen/inventory', { token: T.store })).data.cats[0].id === dairy.id && firstBefore !== 'Dairy & eggs');
  await ok('move a stock item to another category', '/canteen/inventory/' + milk.id, {
    token: T.store,
    method: 'PATCH',
    body: { category_id: ic1.cats.find(c => c.name === 'Grains').id },
  });
  await ok('…and back', '/canteen/inventory/' + milk.id, { token: T.store, method: 'PATCH', body: { category_id: dairy.id } });
  await fails(
    'a category with items cannot be deleted without saying where they go',
    '/canteen/inventory/categories/' + dairy.id,
    { token: T.store, method: 'DELETE', body: {} },
    409,
    'Pick where to move',
  );
  const gid = ic1.cats.find(c => c.name === 'Grains').id;
  const del = await ok('delete Dairy & eggs, moving Milk to Grains', '/canteen/inventory/categories/' + dairy.id, {
    token: T.store,
    method: 'DELETE',
    body: { move_to: gid },
  });
  const ic2 = (await api('/canteen/inventory', { token: T.store })).data;
  check(
    '…the category is gone and Milk is in Grains',
    del.moved === 1 && !ic2.cats.some(c => c.id === dairy.id) && ic2.items.find(i => i.id === milk.id).category === 'Grains',
  );
  const empty = await ok('an empty category', '/canteen/inventory/categories', { token: T.store, method: 'POST', body: { name: 'Spices' } });
  await ok('…deletes straight away', '/canteen/inventory/categories/' + empty.id, { token: T.store, method: 'DELETE', body: {} });
  await fails(
    'counter staff cannot change inventory categories',
    '/canteen/inventory/categories',
    { token: T.kavya, method: 'POST', body: { name: 'X' } },
    403,
  );
  check(
    'the inventory report groups by category',
    (await api('/canteen/inventory/report?range=day', { token: T.store })).data.by_category.some(c => c.category === 'Grains'),
  );
  const tur = await ok('turmeric in grams at ₹0.45 a gram', '/canteen/inventory', {
    token: T.store,
    method: 'POST',
    body: { name: 'Turmeric', unit: 'g', qty: '1000', cost: '0.45' },
  });
  check('…its value is exact (₹450, not rounded per gram)', tur.value_paise === 45000);
  await ok('…a count finds 990 g', `/canteen/inventory/${tur.id}/move`, { token: T.store, method: 'POST', body: { kind: 'count', qty: '990' } });
  check(
    "…the count's cost is the 10 g difference (₹4.50), not the whole stock",
    (await q("SELECT cost_paise FROM canteen_inv_moves WHERE item_id=? AND kind='count' ORDER BY created_at DESC LIMIT 1", tur.id))[0].cost_paise === 450,
  );
  await ok('remove turmeric', '/canteen/inventory/' + tur.id, { token: T.store, method: 'DELETE' });
  await ok('add a new Turmeric', '/canteen/inventory', { token: T.store, method: 'POST', body: { name: 'Turmeric', unit: 'g' } });
  await fails(
    'putting the old one back would make two with the same name',
    '/canteen/inventory/' + tur.id,
    { token: T.store, method: 'PATCH', body: { active: true } },
    400,
    'already has that name',
  );
  {
    const pan = await ok('Paneer: 2 kg, minimum 5 (low)', '/canteen/inventory', {
      token: T.store,
      method: 'POST',
      body: { name: 'Paneer', unit: 'kg', qty: '2', min_qty: '5', cost: '300' },
    });
    const res = await api('/canteen/inventory-stock.csv', { token: T.store, raw: true }),
      text = Buffer.from(await res.arrayBuffer()).toString('utf8'),
      lines = text.slice(1).split('\r\n').filter(Boolean);
    check(
      'stock list CSV: BOM, the exact columns, one row per active item in category order then name',
      res.status === 200 &&
        text.startsWith('﻿') &&
        lines[0] === 'Category,Item,Unit,Stock now,Minimum level,Cost per unit (₹),Stock value (₹),Status,Last changed (campus time)' &&
        lines.length === 5 &&
        lines
          .slice(1)
          .map(l => l.split(',')[1])
          .join() === 'Milk,Rice,Paneer,Turmeric',
      lines.join(' | '),
    );
    check(
      '…OK, Low and Out, values to 2 decimals, the last change in campus time',
      /^Grains,Rice,kg,55,10,50,2750\.00,OK,\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(lines[2]) &&
        /^,Paneer,kg,2,5,300,600\.00,Low,/.test(lines[3]) &&
        /^,Turmeric,g,0,0,0,0\.00,Out,/.test(lines[4]),
      lines.join(' | '),
    );
    check(
      '…the owner (reports) may download it too; counter staff may not',
      (await api('/canteen/inventory-stock.csv', { token: T.owner, raw: true })).status === 200 &&
        (await api('/canteen/inventory-stock.csv', { token: T.kavya, raw: true })).status === 403,
    );
    await ok('(Paneer removed)', '/canteen/inventory/' + pan.id, { token: T.store, method: 'DELETE' });
  }
  await run(`UPDATE tenants SET features_off='["canteen"]' WHERE id=?`, A2);
  check(
    'Tenants → Features: Canteen switched off for the campus hides the canteen for students and staff',
    (await api('/public/alpha/canteen')).data.on === false &&
      (await api('/canteen/pos', { token: T.kavya })).status === 403 &&
      (await api('/canteen/access', { token: T.pavan })).data.on === false,
  );
  await run('UPDATE tenants SET features_off=NULL WHERE id=?', A2);
  check('…and back on', (await api('/public/alpha/canteen')).data.on === true);
  await ok('campus admin can also sell at the counter', '/canteen/pos', { token: T.asha, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }] } });
  await api('/canteen/close', { token: T.pavan, method: 'POST' });
  await fails(
    'nothing is sold while the canteen is closed',
    '/canteen/pos',
    { token: T.kavya, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }] } },
    400,
    'Open the canteen',
  );
  await ok('counter staff can open the day', '/canteen/open', { token: T.kavya, method: 'POST' });
  const live = await ok('an order in progress…', '/canteen/pos', { token: T.kavya, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }] } });
  await fails(
    '…blocks switching the canteen off (no stranded orders)',
    '/canteen/setup',
    { token: T.sa, tenant: A2, method: 'PUT', body: { on: false, managers: [pid] } },
    400,
    'still in progress',
  );
  await api(`/canteen/orders/${live.id}/ready`, { token: T.kavya, method: 'POST' });
  await api(`/canteen/orders/${live.id}/collected`, { token: T.kavya, method: 'POST' });
  await run(
    `INSERT INTO users (id, tenant_id, name, email, role, password_hash, is_active, must_change_pw) SELECT 'u-temp', tenant_id, 'Temp Cook', 'temp@example.com', 'provider', password_hash, 1, 0 FROM users WHERE email='pavan@example.com'`,
  );
  await run(`INSERT INTO canteen_managers (tenant_id, user_id, created_at, kind) VALUES (?, 'u-temp', now()::text, 'kitchen')`, A2);
  await ok('a kitchen person is deactivated…', '/users/u-temp', { token: T.asha, method: 'PATCH', body: { is_active: 0 } });
  check('…their canteen job ends too (not back if reactivated)', !(await q("SELECT 1 FROM canteen_managers WHERE user_id='u-temp'")).length);
  // ---- inventory and kitchen in sync: a recipe leaves the store when its order goes to the kitchen ----
  sec('Canteen: recipes, kitchen take-out, sold out from the store, print stations');
  const batter = await ok('store: dosa batter 1 kg, alert at 0.2', '/canteen/inventory', {
    token: T.store,
    method: 'POST',
    body: { name: 'Vada batter', unit: 'kg', qty: '1', min_qty: '0.2', cost: '80' },
  });
  const vada = await ok('manager adds Medu vada', '/canteen/items', { token: T.pavan, method: 'POST', body: { name: 'Medu vada', price: '20' } });
  await fails(
    'a recipe needs a stock item from the inventory',
    `/canteen/items/${vada.id}/recipe`,
    { token: T.pavan, method: 'PUT', body: { lines: [{ inv_id: 'nope', qty: 1 }] } },
    400,
    'inventory',
  );
  await fails(
    '…and a quantity above 0',
    `/canteen/items/${vada.id}/recipe`,
    { token: T.pavan, method: 'PUT', body: { lines: [{ inv_id: batter.id, qty: 0 }] } },
    400,
    'one plate',
  );
  await fails(
    'counter staff cannot change recipes',
    `/canteen/items/${vada.id}/recipe`,
    { token: T.kavya, method: 'PUT', body: { lines: [{ inv_id: batter.id, qty: 0.1 }] } },
    403,
  );
  const rcp = await ok('recipe: one plate takes 0.25 kg batter (the same item twice is added together)', `/canteen/items/${vada.id}/recipe`, {
    token: T.pavan,
    method: 'PUT',
    body: {
      lines: [
        { inv_id: batter.id, qty: 0.15 },
        { inv_id: batter.id, qty: '0.1' },
      ],
    },
  });
  check('…saved once, with the plates the store can make', rcp.lines.length === 1 && rcp.lines[0].qty === 0.25 && rcp.left === 4, JSON.stringify(rcp));
  check('the menu screen shows the recipe and the plates left', (await api('/canteen/menu', { token: T.pavan })).data.left[vada.id] === 4);
  check(
    'the inventory shows what uses it',
    (await api('/canteen/inventory', { token: T.store })).data.items.find(i => i.id === batter.id).used_in[0]?.name === 'Medu vada',
  );
  const bqty = async () => (await q('SELECT qty FROM canteen_inv_items WHERE id=?', batter.id))[0].qty;
  const v1 = await ok('counter sells 2 vada', '/canteen/pos', { token: T.kavya, method: 'POST', body: { items: [{ id: vada.id, qty: 2 }] } });
  check(
    '…0.5 kg batter leaves the store at once, noted with the order',
    (await bqty()) === 0.5 && (await q("SELECT note FROM canteen_inv_moves WHERE order_id=? AND kind='use'", v1.id))[0]?.note.includes(v1.token),
  );
  await fails(
    'selling more than the store has asks first',
    '/canteen/pos',
    { token: T.kavya, method: 'POST', body: { items: [{ id: vada.id, qty: 3 }] } },
    409,
    'too little stock',
  );
  const vOn = await ok('an online order for 1 vada…', '/public/alpha/canteen/orders', {
    method: 'POST',
    body: { device: dev.device, name: 'Ravi', items: [{ id: vada.id, qty: 1 }] },
  });
  check('…takes nothing before it is paid', (await bqty()) === 0.5);
  await ok('…paid at the counter: to the kitchen', `/canteen/orders/${vOn.id}/accepted`, { token: T.kavya, method: 'POST' });
  check('…now its batter leaves the store', (await bqty()) === 0.25);
  await api(`/canteen/orders/${vOn.id}/accepted`, { token: T.kavya, method: 'POST' });
  check('…only once', (await bqty()) === 0.25);
  await ok('rejected before cooking…', `/canteen/orders/${vOn.id}/rejected`, { token: T.kavya, method: 'POST', body: { reason: 'Customer left' } });
  check(
    '…puts its batter back',
    (await bqty()) === 0.5 && (await q("SELECT 1 FROM canteen_inv_moves WHERE order_id=? AND kind='return'", vOn.id)).length === 1,
  );
  await ok('kitchen starts cooking order 1', `/canteen/kitchen/${v1.id}/start`, { token: T.lata, method: 'POST' });
  await ok('…then it is rejected', `/canteen/orders/${v1.id}/rejected`, { token: T.kavya, method: 'POST', body: { reason: 'Burnt, refunded' } });
  check('cooked food is not put back', (await bqty()) === 0.5);
  const kv = (await api('/canteen/kitchen', { token: T.lata })).data;
  check('the kitchen sees the store stock it may take out', Array.isArray(kv.take) && kv.take.find(i => i.id === batter.id)?.recipe === true);
  await ok('the kitchen takes 0.3 kg out of the store', `/canteen/inventory/${batter.id}/move`, {
    token: T.lata,
    method: 'POST',
    body: { kind: 'use', qty: '0.3', note: 'Kitchen: chutney' },
  });
  await fails('…but cannot buy stock in', `/canteen/inventory/${batter.id}/move`, { token: T.lata, method: 'POST', body: { kind: 'in', qty: '5' } }, 403);
  check(
    'below one plate: Medu vada is sold out by itself',
    (await q('SELECT sold_out, sold_out_by FROM canteen_items WHERE id=?', vada.id))[0].sold_out_by === 'stock',
  );
  check(
    '…the kitchen is told the store is running low',
    (await api('/canteen/kitchen', { token: T.lata })).data.low.some(i => i.id === batter.id),
  );
  await fails(
    '…and the counter cannot sell it',
    '/canteen/pos',
    { token: T.kavya, method: 'POST', body: { items: [{ id: vada.id, qty: 1 }] } },
    400,
    'sold out',
  );
  await ok('the store buys 2 kg', `/canteen/inventory/${batter.id}/move`, { token: T.store, method: 'POST', body: { kind: 'in', qty: '2', cost: '160' } });
  check('…Medu vada is back on its own', (await q('SELECT sold_out, sold_out_by FROM canteen_items WHERE id=?', vada.id))[0].sold_out === 0);
  await ok('marked sold out by hand…', `/canteen/items/${vada.id}/stock`, { token: T.kavya, method: 'POST', body: { sold_out: true } });
  await ok('…a stock change', `/canteen/inventory/${batter.id}/move`, { token: T.store, method: 'POST', body: { kind: 'in', qty: '1' } });
  check('…does not undo a hand mark', (await q('SELECT sold_out FROM canteen_items WHERE id=?', vada.id))[0].sold_out === 1);
  await api(`/canteen/items/${vada.id}/stock`, { token: T.kavya, method: 'POST', body: { sold_out: false } });
  const v4 = await ok('a sale that is cooked…', '/canteen/pos', { token: T.kavya, method: 'POST', body: { items: [{ id: vada.id, qty: 1 }] } });
  await api(`/canteen/orders/${v4.id}/ready`, { token: T.kavya, method: 'POST' });
  await ok('…and then not collected', `/canteen/orders/${v4.id}/rejected`, { token: T.kavya, method: 'POST', body: { reason: 'Not collected' } });
  check('…keeps its stock used (ready food was made)', (await bqty()) === 2.95, String(await bqty()));
  const nOrd = async () => (await q('SELECT count(*)::int n FROM canteen_orders'))[0].n,
    n0 = await nOrd();
  const dry = (await api('/canteen/pos', { token: T.kavya, method: 'POST', body: { items: [{ id: vada.id, qty: 1 }], pay_mode: 'upi', dry: true } })).data;
  check(
    'the check before a UPI payment at the counter makes no order and takes no stock',
    dry?.ok === true && (await nOrd()) === n0 && (await bqty()) === 2.95,
  );
  check(
    '…and still asks first when the store is short',
    (await api('/canteen/pos', { token: T.kavya, method: 'POST', body: { items: [{ id: vada.id, qty: 30 }], pay_mode: 'upi', dry: true } })).error?.code ===
      'LOW_STOCK',
  );
  const v3 = await ok('the store says 0.1 kg but the counter sells anyway', '/canteen/pos', {
    token: T.kavya,
    method: 'POST',
    body: { items: [{ id: vada.id, qty: 20 }], force_stock: true },
  }).catch(() => null);
  check(
    '…the stock stops at 0 and the change says count it',
    (await bqty()) === 0 && (await q('SELECT note FROM canteen_inv_moves WHERE order_id=?', v3?.id))[0]?.note.includes('count this stock'),
  );
  // ---- print stations ----
  const since = new Date().toISOString();
  const pq0 = (await api(`/canteen/print/queue?role=counter&since=${since}`, { token: T.kavya })).data;
  check('a counter print station starts empty (nothing from before it was on)', pq0.jobs.length === 0, JSON.stringify(pq0.jobs.map(j => j.kind)));
  const ps = await ok('a sale at the counter…', '/canteen/pos', { token: T.kavya, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }] } });
  const pq1 = (await api(`/canteen/print/queue?role=counter&since=${since}`, { token: T.kavya })).data;
  check(
    '…its bill (and its KOT: one printer) waits at the counter station',
    pq1.jobs.some(j => j.kind === 'bill' && j.order.id === ps.id) && pq1.jobs.some(j => j.kind === 'kot' && j.order.id === ps.id),
    JSON.stringify(pq1.jobs.map(j => j.kind)),
  );
  const c1 = (await api(`/canteen/orders/${ps.id}/printed`, { token: T.kavya, method: 'POST', body: { kind: 'bill', claim: true } })).data,
    c2 = (await api(`/canteen/orders/${ps.id}/printed`, { token: T.kavya, method: 'POST', body: { kind: 'bill', claim: true } })).data;
  check('two stations never print the same bill twice', c1.prints === 1 && c2.skip === true);
  const rt = (await api(`/canteen/orders/${ps.id}/printed`, { token: T.pavan, method: 'POST', body: { kind: 'bill', route: true, hand: true } })).data;
  check('Print pressed on another screen goes to the counter station', rt.routed === 'counter');
  const pq2 = (await api(`/canteen/print/queue?role=counter&since=${since}`, { token: T.kavya })).data;
  check(
    '…which prints it as a duplicate copy',
    pq2.jobs.some(j => j.kind === 'bill' && j.order.id === ps.id) &&
      (await api(`/canteen/orders/${ps.id}/printed`, { token: T.kavya, method: 'POST', body: { kind: 'bill', claim: true } })).data.duplicate === true,
  );
  await fails('kitchen staff cannot run the counter printer', `/canteen/print/queue?role=counter`, { token: T.lata }, 403);
  check('the kitchen screen can be the kitchen printer', (await api(`/canteen/print/queue?role=kitchen&since=${since}`, { token: T.lata })).status === 200);
  // ---- UPI at the counter: an order waiting to pay is approved as cash or UPI (with the UTR the cashier sees, or none) ----
  const u1 = await ok('an online order to pay at the counter…', '/public/alpha/canteen/orders', {
    method: 'POST',
    body: { device: dev.device, name: 'Pays by UPI here', items: [{ id: tea.id, qty: 1 }] },
  });
  await fails(
    '…a UTR that is not one is refused',
    `/canteen/orders/${u1.id}/accepted`,
    { token: T.kavya, method: 'POST', body: { pay_mode: 'upi', upi_ref: '12' } },
    400,
    'UTR',
  );
  await fails(
    '…a UTR used on another order is refused',
    `/canteen/orders/${u1.id}/accepted`,
    { token: T.kavya, method: 'POST', body: { pay_mode: 'upi', upi_ref: 'ctr998877' } },
    400,
    'already used',
  );
  const u1a = await ok('…paid by UPI at the counter, with the UTR from the canteen app', `/canteen/orders/${u1.id}/accepted`, {
    token: T.kavya,
    method: 'POST',
    body: { pay_mode: 'upi', upi_ref: 'CNT4455667' },
  });
  check(
    '…recorded as UPI with its UTR, paid, to the kitchen',
    u1a.pay_mode === 'upi' && u1a.upi_ref === 'CNT4455667' && u1a.pay_status === 'paid' && u1a.status === 'accepted',
  );
  check('the counter can show the UPI QR for an order', (await api('/canteen/pos/upi.svg?amount=1250', { token: T.kavya, raw: true })).status === 200);
  for (const o of [u1]) {
    await api(`/canteen/orders/${o.id}/ready`, { token: T.kavya, method: 'POST' });
    await api(`/canteen/orders/${o.id}/collected`, { token: T.kavya, method: 'POST' });
  }
  await ok('tidy: the recipe removed', `/canteen/items/${vada.id}/recipe`, { token: T.pavan, method: 'PUT', body: { lines: [] } });
  await api(`/canteen/items/${vada.id}`, { token: T.pavan, method: 'DELETE' });
  await api(`/canteen/inventory/${batter.id}`, { token: T.store, method: 'DELETE' });
  for (const o of [ps, v3].filter(Boolean)) {
    await api(`/canteen/orders/${o.id}/ready`, { token: T.kavya, method: 'POST' });
    await api(`/canteen/orders/${o.id}/collected`, { token: T.kavya, method: 'POST' });
  }
  // ---- fine features: every small action is its own tick box ----
  await ok('a kitchen chef also helps with the inventory: Used and Wasted only', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { ...cbase, perms: { [kid]: ['kitchen', 'stock', 'ready', 'inv_view', 'inv_use'] } },
  });
  check(
    '…Lata sees the inventory and the kitchen',
    (await api('/canteen/inventory', { token: T.lata })).status === 200 &&
      (await api('/canteen/kitchen', { token: T.lata })).status === 200 &&
      (await api('/canteen/access', { token: T.lata })).data.inventory === true,
  );
  await ok('…she records 1 kg of rice used', `/canteen/inventory/${rice.id}/move`, { token: T.lata, method: 'POST', body: { kind: 'use', qty: '1' } });
  await ok('…and 1 kg wasted', `/canteen/inventory/${rice.id}/move`, { token: T.lata, method: 'POST', body: { kind: 'waste', qty: '1', note: 'burnt' } });
  await fails(
    '…but not stock in',
    `/canteen/inventory/${rice.id}/move`,
    { token: T.lata, method: 'POST', body: { kind: 'in', qty: '5' } },
    403,
    'job does not include',
  );
  await fails('…nor counts', `/canteen/inventory/${rice.id}/move`, { token: T.lata, method: 'POST', body: { kind: 'count', qty: '5' } }, 403);
  await fails('…nor new stock items', '/canteen/inventory', { token: T.lata, method: 'POST', body: { name: 'Sugar', unit: 'kg' } }, 403);
  await fails('…nor editing them', '/canteen/inventory/' + rice.id, { token: T.lata, method: 'PATCH', body: { min_qty: '1' } }, 403);
  await fails('…nor inventory categories', '/canteen/inventory/categories', { token: T.lata, method: 'POST', body: { name: 'Oils' } }, 403);
  await fails('…nor the inventory report', '/canteen/inventory/report', { token: T.lata }, 403);
  {
    const durl = t => 'data:text/csv;base64,' + Buffer.from(t).toString('base64'),
      file = 'Category,Item,Unit,Stock now,Minimum level,Cost per unit (₹)\nGrains,Rice,kg,40,10,50\nSpices,Jeera,kg,1,0.5,400\n';
    await fails(
      'Upload stock needs "Add, edit and remove stock items"',
      '/canteen/inventory/upload/preview',
      { token: T.lata, method: 'POST', body: { name: 's.csv', data: durl(file) } },
      403,
      'job does not include',
    );
    await fails(
      '…and so does the import',
      '/canteen/inventory/upload/import',
      { token: T.lata, method: 'POST', body: { name: 's.csv', data: durl(file) } },
      403,
    );
    await ok('Lata may edit stock items, but not count or add categories', '/canteen/setup', {
      token: T.sa,
      tenant: A2,
      method: 'PUT',
      body: { ...cbase, perms: { [kid]: ['kitchen', 'inv_view', 'inv_items'] } },
    });
    const p = await ok('…her preview', '/canteen/inventory/upload/preview', { token: T.lata, method: 'POST', body: { name: 's.csv', data: durl(file) } });
    check(
      '…a new stock level is skipped (needs Counts) and a new category refused (needs Inventory categories), with reasons',
      p.refused === 2 &&
        p.added === 0 &&
        /needs the Counts feature/.test(p.rows[0].reason) &&
        /Inventory categories feature/.test(p.rows[1].reason) &&
        p.rows[1].row === 3,
      JSON.stringify(p),
    );
  }
  await ok('(Lata back to the kitchen defaults)', '/canteen/setup', { token: T.sa, tenant: A2, method: 'PUT', body: { ...cbase, perms: { [kid]: null } } });
  const noPay = ['pos', 'print_bill', 'orders', 'reject', 'ready', 'handover', 'openclose', 'stock'];
  await ok('a counter person without "confirm payments"', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { ...cbase, perms: { 'u-cashier': noPay } },
  });
  const npS = await ok('…still sells at the POS', '/canteen/pos', { token: T.kavya, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }] } });
  await api(`/canteen/orders/${npS.id}/ready`, { token: T.kavya, method: 'POST' });
  await api(`/canteen/orders/${npS.id}/collected`, { token: T.kavya, method: 'POST' });
  const npO = await ok('a student order online', '/public/alpha/canteen/orders', {
    method: 'POST',
    body: { device: dev.device, name: 'No pay', items: [{ id: tea.id, qty: 1 }] },
  });
  check(
    '…she sees it on the orders board',
    (await api('/canteen/orders', { token: T.kavya })).data.orders.some(o => o.id === npO.id),
  );
  await fails('…but cannot confirm its payment', `/canteen/orders/${npO.id}/accepted`, { token: T.kavya, method: 'POST' }, 403, 'job does not include');
  await ok('…she can still reject it', `/canteen/orders/${npO.id}/rejected`, { token: T.kavya, method: 'POST', body: { reason: 'Testing the features' } });
  await ok('(Kavya back to the counter defaults)', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { ...cbase, perms: { 'u-cashier': null } },
  });
  await ok('the owner with only the reports screen', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { ...cbase, perms: { 'u-owner': ['reports'] } },
  });
  check(
    '…sees the report but cannot download the orders CSV',
    (await api('/canteen/report', { token: T.owner })).status === 200 &&
      (await fetch(API + '/canteen/orders.csv', { headers: { authorization: 'Bearer ' + T.owner } })).status === 403,
  );
  await ok('…until "Download orders (CSV)" is ticked', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { ...cbase, perms: { 'u-owner': ['reports', 'reports_csv'] } },
  });
  check('…then the CSV downloads', (await fetch(API + '/canteen/orders.csv', { headers: { authorization: 'Bearer ' + T.owner } })).status === 200);
  await ok('a menu person: items and prices, no deals', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { ...cbase, perms: { 'u-owner': ['menu_items'] } },
  });
  const tNow = (await api('/canteen/menu', { token: T.owner })).data.categories.flatMap(c => c.items).find(i => i.id === tea.id);
  await ok('…can change a price', '/canteen/items/' + tea.id, { token: T.owner, method: 'PATCH', body: { price: String(tNow.price_paise / 100) } });
  await fails(
    '…cannot start a deal on an item',
    '/canteen/items/' + tea.id,
    { token: T.owner, method: 'PATCH', body: { deal_pct: 20, deal_kind: 'flash', deal_minutes: 30 } },
    403,
    'job does not include',
  );
  await fails('…nor a sale on everything', '/canteen/deals/all', { token: T.owner, method: 'POST', body: { pct: 20, minutes: 30 } }, 403);
  await fails('…nor photos, categories or the menu upload', '/canteen/categories', { token: T.owner, method: 'POST', body: { name: 'Nope' } }, 403);
  check(
    '…(photo and upload refused too)',
    (await api(`/canteen/items/${tea.id}/photo`, { token: T.owner, method: 'DELETE' })).status === 403 &&
      (await api('/canteen/menu/import', { token: T.owner, method: 'POST', body: { rows: [] } })).status === 403,
  );
  await ok('(Omar back to the owner defaults)', '/canteen/setup', { token: T.sa, tenant: A2, method: 'PUT', body: { ...cbase, perms: { 'u-owner': null } } });
  await run(`UPDATE canteen_managers SET perms='["pos","orders"]' WHERE user_id='u-cashier'`);
  const oldP = (await api('/canteen/access', { token: T.kavya })).data.can;
  check(
    'an old saved setting ["pos","orders"] opens up to the fine features it covered',
    ['pos', 'print_bill', 'orders', 'pay', 'reject', 'ready', 'handover'].every(f => oldP[f] === true) &&
      !oldP.openclose &&
      !oldP.stock &&
      !oldP.reports &&
      (await api('/canteen/setup', { token: T.sa, tenant: A2 })).data.perms['u-cashier'].slice().sort().join() ===
        'handover,orders,pay,pos,print_bill,ready,reject',
  );
  await run(`UPDATE canteen_managers SET perms=NULL WHERE user_id='u-cashier'`);
  // ---- several roles per person: a main job, plus the jobs they also work ----
  await run(
    `INSERT INTO users (id, tenant_id, name, email, role, password_hash, is_active, must_change_pw) SELECT 'u-chef', tenant_id, 'Mira Chef', 'mira@example.com', 'provider', password_hash, 1, 0 FROM users WHERE email='pavan@example.com'`,
  );
  T.mira = await login('mira@example.com', 'Pavan2026ok');
  const cb2 = { ...cbase, kitchen: [kid, 'u-chef'] };
  await fails(
    'another job must be a real one',
    '/canteen/setup',
    { token: T.sa, tenant: A2, method: 'PUT', body: { ...cb2, also: { 'u-chef': ['inventory', 'chef'] } } },
    400,
    'Unknown canteen job',
  );
  check('…and nothing was saved', !(await q("SELECT 1 FROM canteen_managers WHERE user_id='u-chef'")).length);
  await fails(
    'other jobs need a main job first',
    '/canteen/setup',
    { token: T.sa, tenant: A2, method: 'PUT', body: { ...cbase, also: { 'u-chef': ['inventory'] } } },
    400,
    'main canteen job',
  );
  await ok('super admin makes Mira Kitchen, also Inventory', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { ...cb2, also: { 'u-chef': ['inventory', 'kitchen'] } },
  });
  const ma = (await api('/canteen/access', { token: T.mira })).data;
  check(
    '…her roles are Kitchen and Inventory, from what she can do',
    ma.roles.join() === 'kitchen,inventory' &&
      ma.also.join() === 'inventory' &&
      ma.job === 'kitchen' &&
      ma.can.kitchen &&
      ma.can.inv_use &&
      ma.can.inv_in &&
      !ma.can.pos &&
      !ma.can.orders &&
      ma.desk === false,
    JSON.stringify(ma.roles),
  );
  const ms = (await api('/canteen/setup', { token: T.sa, tenant: A2 })).data;
  check(
    '…Set up lists her other job (her main job left out) and the combined defaults, not custom',
    ms.also['u-chef'].join() === 'inventory' &&
      ms.kitchen.includes('u-chef') &&
      !ms.custom.includes('u-chef') &&
      ['kitchen', 'stock', 'ready', 'inv_view', 'inv_in', 'inv_use', 'inv_count', 'inv_items', 'inv_categories', 'inv_reports'].every(f =>
        ms.perms['u-chef'].includes(f),
      ),
  );
  await ok('…she records 2 kg of rice used', `/canteen/inventory/${rice.id}/move`, { token: T.mira, method: 'POST', body: { kind: 'use', qty: '2' } });
  const mk = await ok('(a counter sale for the kitchen)', '/canteen/pos', { token: T.kavya, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }] } });
  await ok('…and starts its KOT', `/canteen/kitchen/${mk.id}/start`, { token: T.mira, method: 'POST' });
  await api(`/canteen/orders/${mk.id}/ready`, { token: T.mira, method: 'POST' });
  await api(`/canteen/orders/${mk.id}/collected`, { token: T.kavya, method: 'POST' });
  await fails('…but cannot sell', '/canteen/pos', { token: T.mira, method: 'POST', body: { items: [{ id: tea.id, qty: 1 }] } }, 403);
  await ok('a save that does not mention her other jobs keeps them', '/canteen/setup', { token: T.sa, tenant: A2, method: 'PUT', body: cb2 });
  check('…still Kitchen + Inventory', (await api('/canteen/access', { token: T.mira })).data.roles.join() === 'kitchen,inventory');
  await ok('the manager also works the counter', '/canteen/setup', { token: T.sa, tenant: A2, method: 'PUT', body: { ...cb2, also: { [pid]: ['counter'] } } });
  check('…still one manager: the 2-manager rule is fine', (await api('/canteen/access', { token: T.pavan })).data.also.join() === 'counter');
  await fails(
    'a third person who also works as manager is refused',
    '/canteen/setup',
    { token: T.sa, tenant: A2, method: 'PUT', body: { ...cb2, also: { 'u-chef': ['inventory', 'manager'], [kid]: ['manager'] } } },
    400,
    'every canteen feature',
  );
  await ok('(the manager back to manager only)', '/canteen/setup', { token: T.sa, tenant: A2, method: 'PUT', body: { ...cb2, also: { [pid]: [] } } });
  await ok('custom features for Mira…', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { ...cb2, perms: { 'u-chef': ['kitchen', 'ready', 'inv_view'] } },
  });
  check('…are custom', (await api('/canteen/setup', { token: T.sa, tenant: A2 })).data.custom.includes('u-chef'));
  await ok('removing her other job', '/canteen/setup', { token: T.sa, tenant: A2, method: 'PUT', body: { ...cb2, also: { 'u-chef': [] } } });
  const mb2 = (await api('/canteen/access', { token: T.mira })).data;
  check(
    '…takes the inventory away, and her features go back to the kitchen defaults',
    !mb2.can.inv_view &&
      !mb2.can.inv_use &&
      mb2.can.kitchen &&
      mb2.can.stock &&
      mb2.roles.join() === 'kitchen' &&
      !mb2.also.length &&
      !(await api('/canteen/setup', { token: T.sa, tenant: A2 })).data.custom.includes('u-chef'),
  );
  await fails('…the inventory is refused now', '/canteen/inventory', { token: T.mira }, 403);
  await ok('(Mira: Kitchen, also Inventory, for the screens)', '/canteen/setup', {
    token: T.sa,
    tenant: A2,
    method: 'PUT',
    body: { ...cb2, also: { 'u-chef': ['inventory'] } },
  });

  sec('Canteen: menu upload');
  {
    const B = ids.beta,
      SB = { token: T.sa, tenant: B }; // imports go to Beta (a clean menu) so Alpha's menu stays as the screens below expect
    const durl = (buf, type = 'text/csv') => `data:${type};base64,${Buffer.from(buf).toString('base64')}`;
    const SAMPLE = fs.readFileSync(path.join(ROOT, 'test/fixtures/canteen-menu-sample.csv')),
      XLSX = fs.readFileSync(path.join(ROOT, 'test/fixtures/menu.xlsx'));
    const FIELDS = ['category', 'name', 'price', 'description', 'is_veg', 'sold_out', 'active', 'sort_order', 'deal_pct', 'deal_kind', 'deal_minutes'];
    // what the dialog does: apply a column mapping { field: column index } to the rows the server read
    const mapRows = (rd, map) => rd.rows.map((r, i) => ({ ...Object.fromEntries(Object.entries(map).map(([f, c]) => [f, r[c]])), row: rd.lines[i] }));
    const byName = rd => Object.fromEntries(FIELDS.map(f => [f, rd.columns.indexOf(f)]).filter(([, c]) => c >= 0));
    await run(
      `INSERT INTO users (id, tenant_id, name, email, role, password_hash, is_active, must_change_pw) SELECT 'u-plain', tenant_id, 'Paul Plain', 'plain@example.com', 'provider', password_hash, 1, 0 FROM users WHERE email='pavan@example.com'`,
    );
    T.plain = await login('plain@example.com', 'Pavan2026ok');
    const readBody = { name: 'menu.csv', data: durl(SAMPLE) },
      impBody = { rows: [{ name: 'X', price: '10', row: 2 }], dry_run: true };
    const ends = [
      ['GET', '/canteen/menu-template.csv'],
      ['GET', '/canteen/menu-sample.csv'],
      ['GET', '/canteen/menu-export.csv'],
      ['POST', '/canteen/menu/read', readBody],
      ['POST', '/canteen/menu/import', impBody],
    ];
    for (const [who, tk] of [
      ['counter staff', T.kavya],
      ['kitchen staff', T.lata],
      ['a provider who is not a manager', T.plain],
    ])
      check(
        `${who} get 403 on all five upload endpoints (the current-menu download too)`,
        (await Promise.all(ends.map(([m, p, b]) => api(p, { token: tk, method: m, body: b })))).every(r => r.status === 403),
      );
    check(
      'no sign-in: 401 on all five',
      (await Promise.all(ends.map(([m, p, b]) => api(p, { method: m, body: b })))).every(r => r.status === 401),
    );
    check(
      'a campus with the canteen off refuses (super admin on Beta)',
      (await Promise.all(ends.map(([m, p, b]) => api(p, { ...SB, method: m, body: b })))).every(r => r.status === 403),
    );
    const tpl = await api('/canteen/menu-template.csv', { token: T.pavan, raw: true }),
      tplText = Buffer.from(await tpl.arrayBuffer()).toString('utf8');
    const tplLines = tplText.slice(1).split(/\r?\n/).filter(Boolean);
    check(
      'the manager downloads the template: UTF-8 with BOM, every field as a column, one example row',
      tpl.status === 200 &&
        /text\/csv/.test(tpl.headers.get('content-type')) &&
        tplText.startsWith('\ufeff') &&
        tplLines[0] === FIELDS.join(',') &&
        tplLines.length === 2 &&
        tplLines[1].split(',').length === FIELDS.length,
      tplText.slice(0, 200),
    );
    const nn = s => String(s).trim().replace(/\s+/g, ' ').toLowerCase(); // the server's one rule for "the same name"
    const sampleNames = SAMPLE.toString('utf8')
      .replace(/^\ufeff/, '')
      .trim()
      .split(/\r?\n/)
      .slice(1)
      .map(l => l.split(',')[1]);
    const ex = await api('/canteen/menu-export.csv', { token: T.pavan, raw: true }),
      exText = Buffer.from(await ex.arrayBuffer()).toString('utf8'),
      exLines = exText.slice(1).split(/\r\n/).filter(Boolean);
    const alphaItems = await q('SELECT name FROM canteen_items WHERE tenant_id=? AND active=1', A2);
    check(
      'the manager downloads the current menu: UTF-8 with BOM, the template columns, one row per item on the menu',
      ex.status === 200 &&
        /text\/csv/.test(ex.headers.get('content-type')) &&
        /attachment/.test(ex.headers.get('content-disposition') || '') &&
        exText.startsWith('\ufeff') &&
        exLines[0] === FIELDS.join(',') &&
        exLines.length - 1 === alphaItems.length &&
        alphaItems.length > 0,
      exText.slice(0, 300),
    );
    const smp = await api('/canteen/menu-sample.csv', { token: T.pavan, raw: true });
    check(
      '…and the sample menu, byte for byte the shipped fixture',
      smp.status === 200 && /attachment/.test(smp.headers.get('content-disposition') || '') && Buffer.from(await smp.arrayBuffer()).equals(SAMPLE),
    );
    const rdA = await ok('the manager reads a file (nothing saved)', '/canteen/menu/read', { token: T.pavan, method: 'POST', body: readBody });
    check(
      '…the sample: 11 columns, 29 rows, file row numbers',
      rdA?.columns?.join() === FIELDS.join() &&
        rdA.rows.length === 29 &&
        rdA.total === 29 &&
        rdA.lines[0] === 2 &&
        rdA.lines[28] === 30 &&
        rdA.rows[6][3] === 'Rice, 2 curries, dal, curd, pickle',
      JSON.stringify(rdA?.columns),
    );
    const dryP = await ok('…and previews it on Alpha', '/canteen/menu/import', {
      token: T.pavan,
      method: 'POST',
      body: { rows: mapRows(rdA, byName(rdA)), dry_run: true },
    });
    const onAlpha = sampleNames.filter(n => alphaItems.some(i => nn(i.name) === nn(n))).length; // e.g. "Masala dosa" and "Tea" from the menu sections: a name is one item across the menu
    check(
      '…a dry run reports without saving (names already on Alpha, in any category, are updates)',
      dryP?.added === 29 - onAlpha &&
        dryP.updated === onAlpha &&
        dryP.rejected.length === 0 &&
        !(await q("SELECT 1 FROM canteen_items WHERE tenant_id=? AND name='Gulab Jamun (2 pcs)'", A2)).length,
      JSON.stringify(dryP),
    );
    await run('UPDATE tenants SET canteen_on=1 WHERE id=?', B); // Beta's canteen on for the imports below (switched off again at the end)
    const cnt = async () => (await q('SELECT count(*)::int n FROM canteen_items WHERE tenant_id=?', B))[0].n;
    const rd = await ok('super admin reads the sample on Beta', '/canteen/menu/read', { ...SB, method: 'POST', body: readBody });
    const rows = mapRows(rd, byName(rd));
    const dry = await ok('dry run', '/canteen/menu/import', { ...SB, method: 'POST', body: { rows, dry_run: true } });
    check(
      '…29 to add in 5 new categories, and nothing changed',
      dry.added === 29 &&
        dry.updated === 0 &&
        dry.categories_created === 5 &&
        (await cnt()) === 0 &&
        !(await q('SELECT 1 FROM canteen_categories WHERE tenant_id=?', B)).length,
      JSON.stringify(dry),
    );
    const imp = await ok('import the sample', '/canteen/menu/import', { ...SB, method: 'POST', body: { rows, dry_run: false } });
    const bm = (await api('/canteen/menu', SB)).data;
    check(
      '…29 items in 5 categories exactly',
      imp.added === 29 &&
        imp.updated === 0 &&
        imp.categories_created === 5 &&
        imp.rejected.length === 0 &&
        (await cnt()) === 29 &&
        bm.categories.length === 5 &&
        bm.categories.reduce((s, c) => s + c.items.length, 0) === 29,
      JSON.stringify(imp),
    );
    const it = n => bm.categories.flatMap(c => c.items).find(i => i.name === n);
    check(
      '…prices, veg, order and deals as in the file',
      it('Chicken Biryani').price_paise === 12000 &&
        it('Chicken Biryani').is_veg === 0 &&
        it('Idli (2 pcs)').is_veg === 1 &&
        it('Plain Dosa').sort_order === 2 &&
        it('Mirchi Bajji (4 pcs)').deal?.kind === 'eod' &&
        it('Mirchi Bajji (4 pcs)').deal.pct === 20 &&
        it('Cold Coffee').deal?.kind === 'flash' &&
        bm.categories.map(c => c.name).join() === 'Breakfast,Meals,Snacks,Beverages,Desserts',
    );
    const imp2 = await ok('importing the same file again', '/canteen/menu/import', {
      ...SB,
      method: 'POST',
      body: { rows: rows.map(r => (r.name === 'Tea' ? { ...r, price: '14' } : r)), dry_run: false },
    });
    check(
      '…updates the 29 (same name in the same category), adds none',
      imp2.added === 0 &&
        imp2.updated === 29 &&
        imp2.categories_created === 0 &&
        (await cnt()) === 29 &&
        (await q("SELECT price_paise FROM canteen_items WHERE tenant_id=? AND name='Tea'", B))[0].price_paise === 1400,
      JSON.stringify(imp2),
    );
    // a CSV saved by a spreadsheet: BOM, semicolons, quoted commas, ₹ prices, yes/no veg, own column names
    const semi =
      '\ufeffItem Name;Rate;Veg;Section;Description\r\n"Paneer Roll";₹60;yes;Rolls;"Paneer, onion; mint"\r\nChicken Roll;"₹1,200";NO;Rolls;Big\r\n;;;;\r\nEgg Roll;₹45.50;n;;\r\n';
    const rs = await ok('a semicolon CSV with BOM reads', '/canteen/menu/read', { ...SB, method: 'POST', body: { name: 'Rolls.CSV', data: durl(semi) } });
    check(
      '…headers, quoted commas and ₹ prices as cells, blank rows skipped, row numbers kept',
      rs.columns.join('|') === 'Item Name|Rate|Veg|Section|Description' &&
        rs.rows.length === 3 &&
        rs.rows[0][4] === 'Paneer, onion; mint' &&
        rs.rows[1][1] === '₹1,200' &&
        rs.lines.join() === '2,3,5',
      JSON.stringify(rs),
    );
    const is = await ok('…and imports', '/canteen/menu/import', {
      ...SB,
      method: 'POST',
      body: { rows: mapRows(rs, { name: 0, price: 1, is_veg: 2, category: 3, description: 4 }), dry_run: false },
    });
    const rolls = await q(
      "SELECT i.name, i.price_paise, i.is_veg, i.description, c.name cat FROM canteen_items i LEFT JOIN canteen_categories c ON c.id=i.category_id WHERE i.tenant_id=? AND i.name LIKE '%Roll'",
      B,
    );
    const rl = n => rolls.find(r => r.name === n) || {};
    check(
      '…veg yes/NO/n, ₹1,200 = 120000 paise, an empty category = Uncategorised; Chicken Roll (Snacks) is the same item: updated and moved to Rolls',
      is.added === 2 &&
        is.updated === 1 &&
        is.moved === 1 &&
        is.categories_created === 1 &&
        rolls.filter(r => r.name === 'Chicken Roll').length === 1 &&
        rl('Paneer Roll').is_veg === 1 &&
        rl('Paneer Roll').description === 'Paneer, onion; mint' &&
        rl('Chicken Roll').price_paise === 120000 &&
        rl('Chicken Roll').is_veg === 0 &&
        rl('Egg Roll').price_paise === 4550 &&
        rl('Egg Roll').is_veg === 0 &&
        rl('Egg Roll').cat === null,
      JSON.stringify(rolls),
    );
    const tsv = await ok('a tab-separated file reads too', '/canteen/menu/read', {
      ...SB,
      method: 'POST',
      body: { name: 'm.csv', data: durl('name\tprice\nVada\t20\n') },
    });
    check('…two columns', tsv.columns.join() === 'name,price' && tsv.rows[0].join() === 'Vada,20');
    const rx = await ok('an Excel file (.xlsx) reads', '/canteen/menu/read', {
      ...SB,
      method: 'POST',
      body: { name: 'menu.xlsx', data: durl(XLSX, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') },
    });
    check(
      '…first sheet, a price typed as a number or as text',
      rx.columns.join('|') === 'Section|Item Name|Rate|Veg|Description' &&
        rx.rows.length === 4 &&
        rx.rows[0][2] === '15' &&
        rx.rows[1][2] === '25' &&
        rx.rows[2][2] === '20.5' &&
        rx.rows[3][2] === '₹30' &&
        rx.rows[2][4] === '',
      JSON.stringify(rx),
    );
    const ix = await ok('…and imports', '/canteen/menu/import', {
      ...SB,
      method: 'POST',
      body: { rows: mapRows(rx, { category: 0, name: 1, price: 2, is_veg: 3, description: 4 }), dry_run: false },
    });
    check(
      '…Filter Coffee ₹20.50, Egg Puff (Snacks) updated, Samosa updated',
      ix.added === 2 &&
        ix.updated === 2 &&
        (await q("SELECT price_paise FROM canteen_items WHERE tenant_id=? AND name='Filter Coffee'", B))[0]?.price_paise === 2050 &&
        (await q("SELECT price_paise, is_veg FROM canteen_items WHERE tenant_id=? AND name='Egg Puff'", B))[0].is_veg === 0,
      JSON.stringify(ix),
    );
    // bad rows are listed with their row numbers; the good ones still go in
    const badRows = [
      { row: 2, name: '', price: '10' },
      { row: 3, name: 'Bad price', price: 'abc' },
      { row: 4, name: 'Too much off', price: '10', deal_pct: '95', deal_kind: 'discount' },
      { row: 5, name: 'Flash no time', price: '10', deal_pct: '10', deal_kind: 'Flash sale' },
      { row: 6, name: 'Wow deal', price: '10', deal_pct: '10', deal_kind: 'wow' },
      { row: 7, name: 'Maybe veg', price: '10', is_veg: 'maybe' },
      { row: 8, name: 'No price', price: '' },
      {
        row: 9,
        category: 'Extras',
        name: 'Good one',
        price: '₹ 22',
        deal_pct: '15',
        deal_kind: 'End-of-day sale',
        deal_minutes: '30',
        sort_order: '4',
        sold_out: 'yes',
        is_veg: 'Non-Veg',
      },
      { row: 10, category: 'extras', name: 'good ONE', price: '25' },
    ];
    const before = await cnt();
    const bd = await ok('a file with bad rows: preview', '/canteen/menu/import', { ...SB, method: 'POST', body: { rows: badRows, dry_run: true } });
    const why = n => bd.rejected.find(r => r.row === n)?.reason || '';
    check(
      '…each bad row rejected with its row number and reason',
      bd.added === 1 &&
        bd.rejected.map(r => r.row).join() === '2,3,4,5,6,7,8,10' &&
        /name/i.test(why(2)) &&
        /price/i.test(why(3)) &&
        /90%/.test(why(4)) &&
        /time/i.test(why(5)) &&
        /discount, flash/i.test(why(6)) &&
        /yes or no/i.test(why(7)) &&
        /price/i.test(why(8)) &&
        /row 9/.test(why(10)) &&
        (await cnt()) === before,
      JSON.stringify(bd),
    );
    const bi = await ok('…import: the good row goes in, the rest are skipped', '/canteen/menu/import', {
      ...SB,
      method: 'POST',
      body: { rows: badRows, dry_run: false },
    });
    const g1 = (
      await q("SELECT i.*, c.name cat FROM canteen_items i JOIN canteen_categories c ON c.id=i.category_id WHERE i.tenant_id=? AND i.name='Good one'", B)
    )[0];
    check(
      '…with its deal (label accepted), flags and order',
      bi.added === 1 &&
        bi.rejected.length === 8 &&
        g1?.cat === 'Extras' &&
        g1.price_paise === 2200 &&
        g1.deal_kind === 'eod' &&
        g1.deal_pct === 15 &&
        !!g1.deal_until &&
        g1.sort_order === 4 &&
        g1.sold_out === 1 &&
        g1.is_veg === 0,
      JSON.stringify(g1),
    );
    // the 500-item cap counts what is on the menu plus what the file adds
    const n0 = await cnt();
    await run(
      `INSERT INTO canteen_items (id, tenant_id, name, price_paise, created_at) SELECT 'fill-' || g, ?, 'Filler ' || g, 100, now()::text FROM generate_series(1, ?::int) g`,
      B,
      499 - n0,
    );
    await fails(
      'the menu holds 500 items: a file adding two more to 499 is refused',
      '/canteen/menu/import',
      {
        ...SB,
        method: 'POST',
        body: {
          rows: [
            { row: 2, name: 'One', price: '1' },
            { row: 3, name: 'Two', price: '1' },
          ],
          dry_run: true,
        },
      },
      400,
      '500 items',
    );
    const one1 = await ok('…one more fits', '/canteen/menu/import', {
      ...SB,
      method: 'POST',
      body: { rows: [{ row: 2, name: 'One', price: '1' }], dry_run: false },
    });
    check('…500 now', one1.added === 1 && (await cnt()) === 500);
    await run("DELETE FROM canteen_items WHERE tenant_id=? AND (id LIKE 'fill-%' OR name='One')", B);
    await fails(
      'more than 500 rows in one import are refused',
      '/canteen/menu/import',
      { ...SB, method: 'POST', body: { rows: Array.from({ length: 501 }, (_, i) => ({ row: i + 2, name: 'R' + i, price: '1' })), dry_run: true } },
      400,
      '500',
    );
    // files that cannot be read
    await fails(
      'a file with only the header row',
      '/canteen/menu/read',
      { ...SB, method: 'POST', body: { name: 'm.csv', data: durl('\ufeffname,price\r\n') } },
      400,
      'only the header',
    );
    await fails('an empty file', '/canteen/menu/read', { ...SB, method: 'POST', body: { name: 'm.csv', data: durl('') } }, 400, 'empty');
    await fails('a binary file renamed .csv', '/canteen/menu/read', { ...SB, method: 'POST', body: { name: 'menu.csv', data: PNG } }, 400, 'CSV');
    await fails('a broken .xlsx', '/canteen/menu/read', { ...SB, method: 'POST', body: { name: 'menu.xlsx', data: durl('not a workbook') } }, 400, 'Excel');
    await fails(
      'an old .xls file: save as .xlsx or .csv',
      '/canteen/menu/read',
      { ...SB, method: 'POST', body: { name: 'menu.xls', data: durl('x') } },
      400,
      'Save it as .xlsx or .csv',
    );
    await fails('another type (.pdf)', '/canteen/menu/read', { ...SB, method: 'POST', body: { name: 'menu.pdf', data: durl('%PDF') } }, 400, '.csv or .xlsx');
    await fails(
      'more than 500 rows in a file',
      '/canteen/menu/read',
      { ...SB, method: 'POST', body: { name: 'm.csv', data: durl('name,price\n' + 'a,1\n'.repeat(501)) } },
      400,
      '500',
    );
    await fails(
      'a file over 5 MB',
      '/canteen/menu/read',
      { ...SB, method: 'POST', body: { name: 'm.csv', data: durl('name,price\n' + 'x'.repeat(5.5e6)) } },
      400,
      '5 MB',
    );
    // review fixes: a fractional deal, a too-long upload, a wide CSV, two imports at once, and Excel files built to exhaust memory
    const half = await ok('a deal of 0.5% …', '/canteen/menu/import', {
      ...SB,
      method: 'POST',
      body: { rows: [{ row: 2, name: 'Half off', price: '10', deal_pct: '0.5', deal_kind: 'discount' }], dry_run: true },
    });
    check('…is rejected (not read as 0, which would clear a deal)', half.added === 0 && /1 to 90/.test(half.rejected[0]?.reason || ''), JSON.stringify(half));
    await fails(
      'an upload over 7 MB is refused before decoding',
      '/canteen/menu/read',
      { ...SB, method: 'POST', body: { name: 'm.csv', data: 'data:text/csv;base64,' + 'A'.repeat(7.5e6) } },
      400,
      '5 MB',
    );
    await fails(
      'a CSV with a 200 KB header of commas',
      '/canteen/menu/read',
      { ...SB, method: 'POST', body: { name: 'm.csv', data: durl('name,price' + ','.repeat(2e5) + '\nVada,20\n') } },
      400,
      'Too many columns',
    );
    await fails(
      'a CSV with 51 named columns',
      '/canteen/menu/read',
      { ...SB, method: 'POST', body: { name: 'm.csv', data: durl(Array.from({ length: 51 }, (_, i) => 'c' + i).join(',') + '\n' + '1,'.repeat(50) + '1\n') } },
      400,
      'Too many columns',
    );
    const par = await ok('a file for two imports at once', '/canteen/menu/read', {
      ...SB,
      method: 'POST',
      body: { name: 'p.csv', data: durl('category,name,price\nParallel,P1,10\nParallel,P2,11\nParallel,P3,12\n') },
    });
    const parRows = mapRows(par, byName(par)),
      [pa, pb] = await Promise.all([0, 1].map(() => api('/canteen/menu/import', { ...SB, method: 'POST', body: { rows: parRows, dry_run: false } })));
    const parItems = await q("SELECT i.name FROM canteen_items i JOIN canteen_categories c ON c.id=i.category_id WHERE i.tenant_id=? AND c.name='Parallel'", B);
    check(
      'two imports of the same file at once: its items and its category exactly once',
      pa.status === 200 &&
        pb.status === 200 &&
        pa.data.added + pb.data.added === 3 &&
        parItems.length === 3 &&
        (await q("SELECT count(*)::int n FROM canteen_categories WHERE tenant_id=? AND name='Parallel'", B))[0].n === 1,
      JSON.stringify({ pa: pa.data, pb: pb.data, parItems }),
    );
    const colName = n => {
      let s = '';
      for (n++; n; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
      return s;
    };
    const XT = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const mkXlsx = sheet =>
      Buffer.from(
        zipSync({
          // the smallest workbook Excel and the reader accept: one sheet
          '[Content_Types].xml': strToU8(
            '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
          ),
          '_rels/.rels': strToU8(
            `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
          ),
          'xl/workbook.xml': strToU8(
            `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheets><sheet name="Menu" sheetId="1" r:id="rId1"/></sheets></workbook>`,
          ),
          'xl/_rels/workbook.xml.rels': strToU8(
            `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
          ),
          'xl/worksheets/sheet1.xml': strToU8(
            `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${sheet}</worksheet>`,
          ),
        }),
      );
    const grid = (nr, nc) => {
      const out = ['<sheetData>'];
      for (let r = 1; r <= nr; r++) {
        out.push(`<row r="${r}">`);
        for (let c = 0; c < nc; c++)
          out.push(r === 1 ? `<c r="${colName(c)}1" t="inlineStr"><is><t>Col ${c + 1}</t></is></c>` : `<c r="${colName(c)}${r}"><v>${r}</v></c>`);
        out.push('</row>');
      }
      out.push('</sheetData>');
      return out.join('');
    };
    const xin = await ok('an .xlsx just inside the limits (50 columns, 500 rows) still reads', '/canteen/menu/read', {
      ...SB,
      method: 'POST',
      body: { name: 'big.xlsx', data: durl(mkXlsx(`<dimension ref="A1:${colName(49)}501"/>` + grid(501, 50)), XT) },
    });
    check('…all of it', xin?.columns?.length === 50 && xin.total === 500 && xin.rows[499][49] === '501', JSON.stringify(xin?.columns?.length));
    await fails(
      'an .xlsx with 51 columns',
      '/canteen/menu/read',
      { ...SB, method: 'POST', body: { name: 'wide.xlsx', data: durl(mkXlsx(grid(3, 51)), XT) } },
      400,
      'Too many columns',
    );
    const tall = mkXlsx(
      `<dimension ref="A1:B150000"/><sheetData>${Array.from({ length: 150000 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i}</v></c><c r="B${i + 1}"><v>1</v></c></row>`).join('')}</sheetData>`,
    );
    let t0 = Date.now();
    await fails(
      `an .xlsx with 150,000 rows (${Math.round(tall.length / 1024)} KB) is refused before it is parsed`,
      '/canteen/menu/read',
      { ...SB, method: 'POST', body: { name: 'tall.xlsx', data: durl(tall, XT) } },
      400,
      'too large',
    );
    check('…quickly', Date.now() - t0 < 4000, `${Date.now() - t0} ms`);
    await fails(
      'an .xlsx whose sheet unpacks to over 10 MB',
      '/canteen/menu/read',
      {
        ...SB,
        method: 'POST',
        body: {
          name: 'fat.xlsx',
          data: durl(mkXlsx(`<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${'x'.repeat(11e6)}</t></is></c></row></sheetData>`), XT),
        },
      },
      400,
      'too large',
    );
    const bomb = mkXlsx('<dimension ref="A1:XFD200000"/><sheetData><row r="200000"><c r="XFD200000" t="inlineStr"><is><t>x</t></is></c></row></sheetData>');
    t0 = Date.now();
    await fails(
      `a ${(bomb.length / 1024).toFixed(1)} KB .xlsx with one cell at XFD200000 is refused`,
      '/canteen/menu/read',
      { ...SB, method: 'POST', body: { name: 'bomb.xlsx', data: durl(bomb, XT) } },
      400,
      'too large',
    );
    check(
      '…quickly, and the server stays up',
      Date.now() - t0 < 3000 &&
        (await fetch(API + '/health').then(
          r => r.ok,
          () => false,
        )),
      `${Date.now() - t0} ms`,
    );
    const bomb2 = mkXlsx('<sheetData><row r="1"><c r="A1"><v>1</v></c><c r="XFD1"><v>1</v></c></row><row r="2"><c r="A2"><v>1</v></c></row></sheetData>');
    await fails(
      'a sheet with a cell at XFD1 (2 rows): too many columns',
      '/canteen/menu/read',
      { ...SB, method: 'POST', body: { name: 'bomb2.xlsx', data: durl(bomb2, XT) } },
      400,
      'Too many columns',
    );
    // files that lie about themselves (the review's bypasses): each answers 400 quickly, and the server keeps working afterwards
    const xmlHead = '<?xml version="1.0" encoding="UTF-8"?>',
      NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    const book = (sheets, wbSheets, rels) => ({
      // a workbook from its sheets: { 'xl/worksheets/sheet1.xml': xml, … }
      '[Content_Types].xml': strToU8(
        `${xmlHead}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${Object.keys(
          sheets,
        )
          .map(p => `<Override PartName="/${p}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
          .join('')}</Types>`,
      ),
      '_rels/.rels': strToU8(
        `${xmlHead}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      ),
      'xl/workbook.xml': strToU8(
        `${xmlHead}<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets>${wbSheets || '<sheet name="Menu" sheetId="1" r:id="rId1"/>'}</sheets></workbook>`,
      ),
      'xl/_rels/workbook.xml.rels': strToU8(
        `${xmlHead}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels || `<Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/>`}</Relationships>`,
      ),
      ...Object.fromEntries(Object.entries(sheets).map(([p, x]) => [p, typeof x === 'string' ? strToU8(x) : x])),
    });
    const ws = data => `${xmlHead}<worksheet xmlns="${NS}"><sheetData>${data}</sheetData></worksheet>`;
    // the central directory says the sheet unpacks to `size` bytes (the reader walks the local headers and unpacks all of it anyway)
    const understate = (zipBuf, name, size) => {
      const b = Buffer.from(zipBuf);
      for (let i = b.indexOf('PK\x01\x02'); i >= 0; i = b.indexOf('PK\x01\x02', i + 4))
        if (b.toString('utf8', i + 46, i + 46 + b.readUInt16LE(i + 28)) === name) b.writeUInt32LE(size, i + 24);
      return b;
    };
    const S1 = 'xl/worksheets/sheet1.xml',
      bombRows = '<row r="1"><c r="A1"><v>1</v></c></row><row r="200000"><c r="XFD200000" t="inlineStr"><is><t>x</t></is></c></row>';
    // 600 MB of one inline string, deflated as it is made (never 600 MB in this process): about 600 KB on disk
    const bigString = () => {
      const out = [];
      const z = new Zip((err, d) => {
        if (err) throw err;
        out.push(d);
      });
      for (const [p, d] of Object.entries(book({}))) {
        const f = new ZipDeflate(p, { level: 9 });
        z.add(f);
        f.push(d, true);
      }
      const f = new ZipDeflate(S1, { level: 9 });
      z.add(f);
      f.push(strToU8(`${xmlHead}<worksheet xmlns="${NS}"><sheetData><row r="1"><c r="A1"><v>1</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>`));
      const mb = strToU8('x'.repeat(1 << 20));
      for (let i = 0; i < 600; i++) f.push(mb);
      f.push(strToU8('</t></is></c></row></sheetData></worksheet>'), true);
      z.end();
      return understate(Buffer.concat(out), S1, 100);
    };
    const hostile = [
      ['(a) one cell at XFD200000, the central directory saying the sheet is 60 bytes', () => understate(zipSync(book({ [S1]: ws(bombRows) })), S1, 60)],
      ['(g) the same cell with single-quoted attributes', () => zipSync(book({ [S1]: ws(bombRows.replaceAll('"', "'")) }))],
      [
        '(j) the same cell written as a character reference (&#88;FD200000)',
        () => zipSync(book({ [S1]: ws(bombRows.replace('r="XFD200000"', 'r="&#88;FD200000"')) })),
      ],
      [
        '(n) a commented-out decoy sheet in workbook.xml',
        () =>
          zipSync(
            book(
              { [S1]: ws(bombRows), 'xl/worksheets/sheet2.xml': ws('<row r="1"><c r="A1" t="inlineStr"><is><t>name</t></is></c></row>') },
              '<!--<sheet name="x" sheetId="9" r:id="rId2"/>--><sheet name="Menu" sheetId="1" r:id="rId1"/>',
              `<Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/worksheet" Target="worksheets/sheet2.xml"/>`,
            ),
          ),
      ],
      [
        '(h) 400,000 rows in about 4 MB, the central directory saying 200 bytes',
        () =>
          understate(
            zipSync(
              book({
                [S1]: ws(
                  Array.from({ length: 400000 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i + 1}</v></c><c r="B${i + 1}"><v>1</v></c></row>`).join(
                    '',
                  ),
                ),
              }),
              { level: 9 },
            ),
            S1,
            200,
          ),
      ],
      ['(i) a 600 MB inline string in about 600 KB, the central directory saying 100 bytes', bigString],
    ];
    const honest = { name: 'menu.xlsx', data: durl(XLSX, XT) };
    for (const [what, make] of hostile) {
      const f = make();
      await sleep(100); // building (i) blocks for seconds: let the client notice a keep-alive socket the server closed meanwhile
      const t1 = Date.now();
      const r = await api('/canteen/menu/read', { ...SB, method: 'POST', body: { name: 'hostile.xlsx', data: durl(f, XT) } }),
        ms = Date.now() - t1;
      const after =
        (await fetch(API + '/health').then(
          x => x.ok,
          () => false,
        )) && (await api('/canteen/menu/read', { ...SB, method: 'POST', body: honest })).data?.total === 4;
      check(
        `${what} (${Math.round(f.length / 1024)} KB): 400 in under 8 s, then the server still answers and reads a good file`,
        r.status === 400 && /too large/i.test(r.error?.message || '') && ms < 8000 && after,
        `${r.status} ${r.error?.message || ''} ${ms} ms, after: ${after}`,
      );
    }
    const m400 = await ok('a 400-row workbook saved by openpyxl still reads', '/canteen/menu/read', {
      ...SB,
      method: 'POST',
      body: { name: 'm400.xlsx', data: durl(fs.readFileSync(path.join(ROOT, 'test/fixtures/menu-400.xlsx')), XT) },
    });
    check('…all 400 rows', m400?.total === 400 && m400.columns.length === 5, JSON.stringify(m400?.columns));
    // round 3: one 10 MB shared string used by 500 cells (copied once per cell on its way back, it was 5 GB), five hostile files at once,
    // and the server's memory after them (production restarts the process at 400 MB)
    const rssMb = () =>
      Math.round(
        +execFileSync('ps', ['-o', 'rss=', '-p', String(server.pid)])
          .toString()
          .trim() / 1024,
      );
    const sstAmp = zipSync(
      {
        ...book(
          {
            [S1]: ws(
              Array.from(
                { length: 10 },
                (_, r) => `<row r="${r + 1}">${Array.from({ length: 50 }, (_, c) => `<c r="${colName(c)}${r + 1}" t="s"><v>0</v></c>`).join('')}</row>`,
              ).join(''),
            ),
          },
          null,
          `<Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/>`,
        ),
        'xl/sharedStrings.xml': strToU8(`${xmlHead}<sst xmlns="${NS}" count="1" uniqueCount="1"><si><t>${'x'.repeat(10 * 1024 * 1024 - 200)}</t></si></sst>`),
      },
      { level: 9 },
    );
    await sleep(100);
    let t3 = Date.now();
    await fails(
      `one 10 MB shared string in 500 cells (${Math.round(sstAmp.length / 1024)} KB)`,
      '/canteen/menu/read',
      { ...SB, method: 'POST', body: { name: 'sst.xlsx', data: durl(sstAmp, XT) } },
      400,
      'too large',
    );
    const rssAfter = rssMb();
    check(
      '…quickly; the server still answers and stays under 350 MB',
      Date.now() - t3 < 8000 &&
        (await fetch(API + '/health').then(
          x => x.ok,
          () => false,
        )) &&
        rssAfter < 350,
      `${Date.now() - t3} ms, ${rssAfter} MB`,
    );
    const bombA = durl(hostile[0][1](), XT);
    t3 = Date.now();
    const five = await Promise.all([0, 1, 2, 3, 4].map(() => api('/canteen/menu/read', { ...SB, method: 'POST', body: { name: 'a.xlsx', data: bombA } })));
    check(
      'five hostile files at once: each 400 (read one at a time) or 429 (busy), within 15 s; the server still answers and stays under 350 MB',
      five.every(r => r.status === 400 || (r.status === 429 && /busy/i.test(r.error?.message || ''))) &&
        five.some(r => r.status === 400) &&
        Date.now() - t3 < 15000 &&
        (await fetch(API + '/health').then(
          x => x.ok,
          () => false,
        )) &&
        rssMb() < 350,
      `${five.map(r => r.status).join(',')} in ${Date.now() - t3} ms, ${rssMb()} MB`,
    );
    check('…and a good file reads right after', (await api('/canteen/menu/read', { ...SB, method: 'POST', body: honest })).data?.total === 4);
    // CSV limits count what is kept: blank lines and empty trailing columns are free
    const sampleText = SAMPLE.toString('utf8'),
      [sHead, ...sRows] = sampleText.replace(/\r?\n$/, '').split(/\r?\n/);
    const blanks = await ok('a 29-row CSV followed by 6,000 blank lines reads', '/canteen/menu/read', {
      ...SB,
      method: 'POST',
      body: { name: 'b.csv', data: durl(sampleText + '\n'.repeat(6000)) },
    });
    check('…29 rows', blanks?.total === 29 && blanks.columns.length === 11);
    const rows500 = Array.from({ length: 500 }, (_, i) => sRows[i % 29].replace(/^([^,]*),([^,]*),/, `$1,$2 ${i},`) + ','.repeat(200));
    const trail = await ok('a 500-row CSV with 200 empty columns at the end of every row reads', '/canteen/menu/read', {
      ...SB,
      method: 'POST',
      body: { name: 't.csv', data: durl([sHead + ','.repeat(200), ...rows500].join('\n')) },
    });
    check('…500 rows, 11 columns', trail?.total === 500 && trail.columns.length === 11, JSON.stringify(trail?.columns?.length));
    // ---- one name, one item across the whole menu (case and spacing ignored); the current menu as a file; the round trip ----
    const act = async n =>
      q(
        'SELECT i.*, c.name cat FROM canteen_items i LEFT JOIN canteen_categories c ON c.id=i.category_id WHERE i.tenant_id=? AND i.active=1 AND lower(i.name)=lower(?) ORDER BY i.created_at, i.id',
        B,
        n,
      );
    const sam0 = (await act('Samosa'))[0],
      catsN = async () => (await q('SELECT count(*)::int n FROM canteen_categories WHERE tenant_id=?', B))[0].n;
    const mv = [{ row: 2, category: 'Desserts', name: '  samosa ', price: '16' }];
    const mvDry = await ok('a file row for "  samosa " under Desserts (Samosa is under Snacks): preview', '/canteen/menu/import', {
      ...SB,
      method: 'POST',
      body: { rows: mv, dry_run: true },
    });
    check(
      '…the same item: 0 added, 1 updated, of which 1 moved; nothing saved',
      mvDry.added === 0 && mvDry.updated === 1 && mvDry.moved === 1 && mvDry.rejected.length === 0 && (await act('Samosa'))[0].cat === 'Snacks',
      JSON.stringify(mvDry),
    );
    const mvImp = await ok('…import', '/canteen/menu/import', { ...SB, method: 'POST', body: { rows: mv, dry_run: false } });
    const sam1 = await act('Samosa');
    check(
      '…one Samosa, the same id, now under Desserts at ₹16',
      mvImp.added === 0 &&
        mvImp.moved === 1 &&
        sam1.length === 1 &&
        sam1[0].id === sam0.id &&
        sam1[0].created_at === sam0.created_at &&
        sam1[0].cat === 'Desserts' &&
        sam1[0].price_paise === 1600,
      JSON.stringify(sam1),
    );
    const keep = await ok('a matching row with an empty category cell', '/canteen/menu/import', {
      ...SB,
      method: 'POST',
      body: { rows: [{ row: 2, category: '', name: 'SAMOSA', price: '17' }], dry_run: false },
    });
    const sam2 = await act('Samosa');
    check(
      '…updates the price and leaves the item in its category',
      keep.updated === 1 && keep.moved === 0 && sam2.length === 1 && sam2[0].cat === 'Desserts' && sam2[0].price_paise === 1700,
      JSON.stringify(sam2),
    );
    const nc0 = await catsN();
    await ok('a matching row under a category that does not exist yet', '/canteen/menu/import', {
      ...SB,
      method: 'POST',
      body: { rows: [{ row: 2, category: 'Chaat', name: 'Samosa', price: '17' }], dry_run: false },
    });
    check(
      '…creates the category and moves the item there',
      (await catsN()) === nc0 + 1 && (await act('Samosa')).length === 1 && (await act('Samosa'))[0].cat === 'Chaat',
    );
    const twin = await ok('one file, the same name in two categories (different case and spacing)', '/canteen/menu/import', {
      ...SB,
      method: 'POST',
      body: {
        rows: [
          { row: 2, category: 'Alpha Cat', name: 'Twin Item', price: '5' },
          { row: 3, category: 'Beta Cat', name: ' twin   ITEM', price: '6' },
        ],
        dry_run: true,
      },
    });
    check(
      '…the second row is rejected: same item as row 2',
      twin.added === 1 && twin.rejected.length === 1 && twin.rejected[0].row === 3 && /Same item as row 2/.test(twin.rejected[0].reason),
      JSON.stringify(twin),
    );
    const vp0 = (await act('Veg Puff'))[0];
    await ok('a matching row spelled "veg   PUFF" (repeated spaces)', '/canteen/menu/import', {
      ...SB,
      method: 'POST',
      body: { rows: [{ row: 2, name: 'veg   PUFF', price: String(vp0.price_paise / 100) }], dry_run: false },
    });
    check(
      "…updates the same item and stores the file's spelling with the spaces collapsed",
      (await act('veg PUFF')).length === 1 && (await act('veg PUFF'))[0].id === vp0.id && (await act('veg PUFF'))[0].name === 'veg PUFF',
    );
    // Add item and Edit item
    const cats = await q('SELECT id, name FROM canteen_categories WHERE tenant_id=? ORDER BY sort_order', B);
    await fails(
      'Add item: a name already on the menu, in another category, other case and spacing, is refused',
      '/canteen/items',
      { ...SB, method: 'POST', body: { name: ' masala   DOSA ', price: '50', category_id: cats.find(c => c.name === 'Snacks').id } },
      400,
      '"Masala Dosa" is already on the menu',
    );
    check('…and nothing added', (await act('Masala Dosa')).length === 1);
    const same = await Promise.all([0, 1].map(() => api('/canteen/items', { ...SB, method: 'POST', body: { name: 'Same  Time Dish', price: '20' } })));
    const sameRows = await q("SELECT name FROM canteen_items WHERE tenant_id=? AND active=1 AND lower(name) LIKE 'same%time dish'", B);
    check(
      'two Add item requests with the same name at once: one item (spaces collapsed), one 400',
      same
        .map(r => r.status)
        .sort()
        .join() === '200,400' &&
        sameRows.length === 1 &&
        sameRows[0].name === 'Same Time Dish',
      JSON.stringify(sameRows),
    );
    await ok('Add item "Cafe\u0301 Latte" (e + combining accent)', '/canteen/items', {
      ...SB,
      method: 'POST',
      body: { name: 'Cafe\u0301 Latte', price: '40' },
    });
    await fails(
      '…then "Caf\u00e9 latte" (one composed é) is the same name',
      '/canteen/items',
      { ...SB, method: 'POST', body: { name: 'Caf\u00e9 latte', price: '40' } },
      400,
      'is already on the menu',
    );
    const nw = await ok('Add item with a new name works', '/canteen/items', { ...SB, method: 'POST', body: { name: 'Pani Puri', price: '30' } });
    const plain = (await act('Plain Dosa'))[0],
      md = (await act('Masala Dosa'))[0];
    await fails(
      'Edit item: renaming Plain Dosa to "masala dosa" is refused',
      '/canteen/items/' + plain.id,
      { ...SB, method: 'PATCH', body: { name: 'masala dosa' } },
      400,
      'is already on the menu',
    );
    await ok('…saving an item with its own name and a new price works', '/canteen/items/' + md.id, {
      ...SB,
      method: 'PATCH',
      body: { name: 'Masala Dosa', price: '56', category_id: md.category_id, description: md.description, is_veg: true },
    });
    await ok('…a price-only change works', '/canteen/items/' + md.id, { ...SB, method: 'PATCH', body: { price: '57' } });
    await ok('…changing only the capitals of its own name works', '/canteen/items/' + md.id, { ...SB, method: 'PATCH', body: { name: 'MASALA dosa' } });
    check(
      '…one Masala Dosa at ₹57, renamed',
      (await act('Masala Dosa')).length === 1 && (await act('Masala Dosa'))[0].price_paise === 5700 && (await act('Masala Dosa'))[0].name === 'MASALA dosa',
    );
    await api('/canteen/items/' + nw.id, { ...SB, method: 'DELETE' }); // hidden: the name is free again
    const nw2 = await ok("a removed item's name can be used again", '/canteen/items', { ...SB, method: 'POST', body: { name: 'pani puri', price: '32' } });
    await fails(
      '…but bringing the removed one back while the new one is on the menu is refused',
      '/canteen/items/' + nw.id,
      { ...SB, method: 'PATCH', body: { active: true } },
      400,
      'is already on the menu',
    );
    await api('/canteen/items/' + nw2.id, { ...SB, method: 'DELETE' });
    await ok('…once the new one is removed, the old one comes back', '/canteen/items/' + nw.id, { ...SB, method: 'PATCH', body: { active: true } });
    const [r1, r2] = await Promise.all(
      [plain.id, (await act('Upma'))[0].id].map(id => api('/canteen/items/' + id, { ...SB, method: 'PATCH', body: { name: 'Race Dish' } })),
    );
    check(
      'two renames to the same new name at once: one wins, the other is refused',
      [r1.status, r2.status].sort().join() === '200,400' && (await act('Race Dish')).length === 1,
      `${r1.status} ${r2.status}`,
    );
    // the current menu as a file: the template columns, rupees, running deals only, quoted where needed, in menu order
    await run(`UPDATE canteen_items SET description=? WHERE id=?`, 'Hot, "fresh"\nand crisp', (await act('Veg Puff'))[0].id);
    await run(
      `UPDATE canteen_items SET deal_pct=30, deal_kind='flash', deal_until=? WHERE id=?`,
      new Date(Date.now() - 6e4).toISOString(),
      (await act('Coffee'))[0].id,
    ); // ended a minute ago
    const exB = await api('/canteen/menu-export.csv', { ...SB, raw: true }),
      exBuf = Buffer.from(await exB.arrayBuffer()),
      exB_ = exBuf.toString('utf8');
    const exRows = exB_.slice(1).split('\r\n'),
      live = await q('SELECT count(*)::int n FROM canteen_items WHERE tenant_id=? AND active=1', B);
    const lineOf = n => exRows.find(l => l.split(',')[1] === n) || '';
    check(
      'the current menu downloads: BOM, the header, prices in rupees (45.5, 1200, 57)',
      exB.status === 200 &&
        exB_.startsWith('﻿') &&
        exRows[0] === FIELDS.join(',') &&
        /^,Egg Roll,45\.5,/.test(lineOf('Egg Roll')) &&
        /^Rolls,Chicken Roll,1200,/.test(lineOf('Chicken Roll')) &&
        /^Breakfast,MASALA dosa,57,/.test(lineOf('MASALA dosa')),
      exB_.slice(0, 400),
    );
    check('…a comma, quote or newline is quoted', exB_.includes('"Hot, ""fresh""\nand crisp"') && exB_.includes('"Rice, 2 curries, dal, curd, pickle"'));
    check(
      '…a running deal is written, an ended one is not',
      /,20,eod,\d+$/.test(lineOf('Mirchi Bajji (4 pcs)')) && /,1,0,1,\d+,,,$/.test(lineOf('Coffee')),
      lineOf('Mirchi Bajji (4 pcs)') + ' | ' + lineOf('Coffee'),
    );
    const catOrder = (await q('SELECT name FROM canteen_categories WHERE tenant_id=? ORDER BY sort_order, name', B)).map(c => c.name);
    const exCats = exRows
      .slice(1)
      .filter(Boolean)
      .map(l => l.split(',')[0])
      .filter((c, i, a) => a.indexOf(c) === i);
    check(
      '…one row per item on the menu, by category order (no category last), then item order',
      exRows.slice(1).filter(Boolean).length === live[0].n &&
        JSON.stringify(exCats.filter(Boolean)) === JSON.stringify(catOrder.filter(c => exCats.includes(c))) &&
        exCats.indexOf('') === exCats.length - 1,
      JSON.stringify(exCats),
    );
    // the round trip: upload the same bytes; nothing added, nothing rejected, nothing visible changes
    const snap = async () =>
      JSON.stringify(
        await q(
          'SELECT id, created_at, category_id, name, description, price_paise, is_veg, sold_out, active, sort_order, deal_pct, deal_kind, deal_until FROM canteen_items WHERE tenant_id=? ORDER BY id',
          B,
        ),
      );
    const before1 = await snap(),
      cats1 = JSON.stringify(await q('SELECT id, name, sort_order FROM canteen_categories WHERE tenant_id=? ORDER BY id', B));
    const rt = await ok('round trip: the downloaded menu reads back', '/canteen/menu/read', {
      ...SB,
      method: 'POST',
      body: { name: 'canteen-menu.csv', data: durl(exBuf) },
    });
    const rtRows = mapRows(rt, byName(rt));
    const rtDry = await ok('…dry run', '/canteen/menu/import', { ...SB, method: 'POST', body: { rows: rtRows, dry_run: true } });
    check(
      '…added 0, rejected none, every item updated, none moved',
      rtDry.added === 0 && rtDry.rejected.length === 0 && rtDry.updated === live[0].n && rtDry.moved === 0 && rtDry.categories_created === 0,
      JSON.stringify({ ...rtDry, live: live[0].n }),
    );
    const rtImp = await ok('…import', '/canteen/menu/import', { ...SB, method: 'POST', body: { rows: rtRows, dry_run: false } });
    check(
      '…the items (ids, created_at, prices, deals) and categories are exactly as before',
      rtImp.added === 0 &&
        rtImp.rejected.length === 0 &&
        (await snap()) === before1 &&
        JSON.stringify(await q('SELECT id, name, sort_order FROM canteen_categories WHERE tenant_id=? ORDER BY id', B)) === cats1,
    );
    // a deal in a re-uploaded file with the item's own % and type keeps the item's end time, running or ended (an edit in Excel can take a while)
    const mb = (await act('Mirchi Bajji (4 pcs)'))[0],
      cc = (await act('Cold Coffee'))[0],
      iso = ms => new Date(Date.now() + ms).toISOString();
    await run(`UPDATE canteen_items SET deal_pct=20, deal_kind='eod', deal_until=? WHERE id=?`, iso(60 * 6e4), mb.id);
    await run(`UPDATE canteen_items SET deal_pct=10, deal_kind='flash', deal_until=? WHERE id=?`, iso(30 * 6e4), cc.id);
    const exD = Buffer.from(await (await api('/canteen/menu-export.csv', { ...SB, raw: true })).arrayBuffer());
    const mbEnd = iso(50 * 6e4),
      ccEnd = iso(-6e4); // 10 minutes of editing later: Mirchi's sale has 50 minutes left, Cold Coffee's flash sale has ended
    await run('UPDATE canteen_items SET deal_until=? WHERE id=?', mbEnd, mb.id);
    await run('UPDATE canteen_items SET deal_until=? WHERE id=?', ccEnd, cc.id);
    const rdD = await ok('a downloaded menu with two deals, uploaded back after the deals moved on', '/canteen/menu/read', {
      ...SB,
      method: 'POST',
      body: { name: 'm.csv', data: durl(exD) },
    });
    await ok('…import', '/canteen/menu/import', { ...SB, method: 'POST', body: { rows: mapRows(rdD, byName(rdD)), dry_run: false } });
    const endOf = async id => (await q('SELECT deal_pct, deal_kind, deal_until FROM canteen_items WHERE id=?', id))[0];
    check(
      '…the same % and type: the running sale keeps its end, the ended one stays ended',
      (await endOf(mb.id)).deal_until === mbEnd && (await endOf(cc.id)).deal_until === ccEnd && (await endOf(cc.id)).deal_pct === 10,
      JSON.stringify([await endOf(mb.id), await endOf(cc.id), mbEnd, ccEnd]),
    );
    await ok('a row with another % for Mirchi Bajji', '/canteen/menu/import', {
      ...SB,
      method: 'POST',
      body: {
        rows: [{ row: 2, name: 'Mirchi Bajji (4 pcs)', price: String(mb.price_paise / 100), deal_pct: '25', deal_kind: 'eod', deal_minutes: '45' }],
        dry_run: false,
      },
    });
    const mb2 = await endOf(mb.id);
    check(
      "…starts a new sale from the file's minutes",
      mb2.deal_pct === 25 && Math.abs(Date.parse(mb2.deal_until) - Date.now() - 45 * 6e4) < 2 * 6e4,
      JSON.stringify(mb2),
    );
    await run('UPDATE canteen_items SET description=? WHERE id=?', '\t=cmd', cc.id); // only a direct database change can store a leading tab
    check(
      'the download guards text starting with a tab as it does = + - @',
      (await (await api('/canteen/menu-export.csv', { ...SB, raw: true })).text()).includes(",'\t=cmd,"),
    );
    await run('UPDATE canteen_items SET description=NULL WHERE id=?', cc.id);
    // names that were on the menu twice before this rule: nothing breaks, nothing is deleted, the oldest one is updated, the preview says so
    await run(
      `INSERT INTO canteen_items (id, tenant_id, name, price_paise, created_at) VALUES ('legacy-a', ?, 'Legacy Twin', 1000, '2020-01-01T00:00:00.000Z'), ('legacy-b', ?, 'legacy  twin', 1100, '2021-01-01T00:00:00.000Z')`,
      B,
      B,
    );
    const catIds = (await q('SELECT id FROM canteen_categories WHERE tenant_id=? ORDER BY sort_order, name', B)).map(c => c.id); // the newer copy in the first category, so it comes first in menu order
    await run("UPDATE canteen_items SET category_id=? WHERE id='legacy-a'", catIds.at(-1));
    await run("UPDATE canteen_items SET category_id=? WHERE id='legacy-b'", catIds[0]);
    const exL = Buffer.from(await (await api('/canteen/menu-export.csv', { ...SB, raw: true })).arrayBuffer()),
      twins = exL
        .toString('utf8')
        .split('\r\n')
        .filter(l => /,legacy\s+twin,/i.test(l));
    check(
      'a name on the menu twice: the download has one row for it, the oldest copy (the one an upload updates)',
      twins.length === 1 && /,Legacy Twin,10,/.test(twins[0]),
      JSON.stringify(twins),
    );
    const beforeL = await snap(),
      rdL = await ok('…uploading that file back', '/canteen/menu/read', { ...SB, method: 'POST', body: { name: 'm.csv', data: durl(exL) } });
    const impL = await ok('…import', '/canteen/menu/import', { ...SB, method: 'POST', body: { rows: mapRows(rdL, byName(rdL)), dry_run: false } });
    check(
      '…changes nothing: both copies keep their category and price',
      impL.added === 0 && impL.rejected.length === 0 && (await snap()) === beforeL,
      JSON.stringify(impL),
    );
    const lg = await ok('a menu that already has "Legacy Twin" twice: preview', '/canteen/menu/import', {
      ...SB,
      method: 'POST',
      body: { rows: [{ row: 2, name: 'Legacy Twin', price: '33' }], dry_run: true },
    });
    check(
      '…no error: 1 to update, and a note naming the repeated name',
      lg.updated === 1 && lg.added === 0 && lg.rejected.length === 0 && lg.duplicates?.count === 1 && lg.duplicates.names.join() === 'Legacy Twin',
      JSON.stringify(lg),
    );
    await ok('…import', '/canteen/menu/import', { ...SB, method: 'POST', body: { rows: [{ row: 2, name: 'Legacy Twin', price: '33' }], dry_run: false } });
    const lgi = await q("SELECT id, price_paise, active FROM canteen_items WHERE id LIKE 'legacy-%' ORDER BY id");
    check(
      '…the oldest one is updated, the other kept as it was',
      lgi.length === 2 && lgi[0].price_paise === 3300 && lgi[1].price_paise === 1100 && lgi.every(i => i.active === 1),
      JSON.stringify(lgi),
    );
    await ok('…a price-only edit of the newer twin still works', '/canteen/items/legacy-b', { ...SB, method: 'PATCH', body: { price: '12' } });
    await ok('…and saving it with its own name too', '/canteen/items/legacy-b', { ...SB, method: 'PATCH', body: { name: 'legacy  twin', price: '12' } });
    await run("DELETE FROM canteen_items WHERE id LIKE 'legacy-%'");
    // ---- inventory spreadsheets on Beta (a clean inventory): the template with dropdowns, the sample, Upload stock ----
    {
      const { unzipSync, strFromU8 } = await import('fflate'),
        { readSheet } = await import('read-excel-file/node');
      const HEAD = ['Category', 'Item', 'Unit', 'Stock now', 'Minimum level', 'Cost per unit (₹)'],
        XT = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      const get = async (p, tk = SB) => {
        const r = await api(p, { ...tk, raw: true });
        return { r, buf: Buffer.from(await r.arrayBuffer()) };
      };
      const tp = await get('/canteen/inventory-template.xlsx'),
        z = unzipSync(new Uint8Array(tp.buf)),
        X = k => (z[k] ? strFromU8(z[k]) : '');
      check(
        'inventory template: an .xlsx (a zip with the workbook, two sheets, styles)',
        tp.r.status === 200 &&
          tp.r.headers.get('content-type') === XT &&
          tp.buf.subarray(0, 2).toString() === 'PK' &&
          [
            '[Content_Types].xml',
            '_rels/.rels',
            'xl/workbook.xml',
            'xl/_rels/workbook.xml.rels',
            'xl/styles.xml',
            'xl/worksheets/sheet1.xml',
            'xl/worksheets/sheet2.xml',
            'xl/sharedStrings.xml',
          ].every(k => z[k]),
        Object.keys(z).join(),
      );
      const wellFormed = xml => {
        const st = [];
        for (const m of xml.replace(/<\?xml[^>]*\?>/, '').matchAll(/<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>|<|>/g)) {
          if (m[0] === '<' || m[0] === '>') return false;
          if (m[4]) continue;
          if (m[1]) {
            if (st.pop() !== m[2]) return false;
          } else st.push(m[2]);
        }
        return !st.length;
      };
      check(
        '…every part is well-formed XML',
        Object.keys(z).every(k => wellFormed(X(k))),
        Object.keys(z)
          .filter(k => !wellFormed(X(k)))
          .join(),
      );
      const s1 = X('xl/worksheets/sheet1.xml'),
        wb = X('xl/workbook.xml'),
        lists = X('xl/worksheets/sheet2.xml'),
        sst = X('xl/sharedStrings.xml');
      check(
        '…sheet "Stock" first, "Lists" hidden; a frozen header row in bold',
        /<sheet name="Stock" sheetId="1"/.test(wb) &&
          /<sheet name="Lists" sheetId="2" state="hidden"/.test(wb) &&
          /<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"\/>/.test(s1) &&
          /<row r="1">(<c r="[A-F]1" t="s" s="1">)/.test(s1) &&
          /<cellXfs count="3"><xf[^>]*\/><xf numFmtId="0" fontId="1"/.test(X('xl/styles.xml')) &&
          /<font><b\/>/.test(X('xl/styles.xml')) &&
          /<cols>(<col [^>]*customWidth="1"\/>){6}<\/cols>/.test(s1),
      );
      check(
        '…real dropdowns: Unit from the units list, Category from the categories list; numbers 0 or more with messages',
        /<dataValidation type="list" allowBlank="1" [^>]*sqref="C2:C501"><formula1>Lists!\$B\$2:\$B\$14<\/formula1>/.test(s1) &&
          /<dataValidation type="list" errorStyle="warning" [^>]*sqref="A2:A501"><formula1>Lists!\$A\$2:\$A\$7<\/formula1>/.test(s1) &&
          ['D', 'E', 'F'].every(c =>
            new RegExp(
              `<dataValidation type="decimal" operator="between" allowBlank="1" showInputMessage="1" showErrorMessage="1" [^>]*prompt="[^"]+" [^>]*error="[^"]+" sqref="${c}2:${c}501"><formula1>0</formula1>`,
            ).test(s1),
          ) &&
          /<dataValidations count="6">/.test(s1) &&
          ['kg', 'litre', 'cylinder', 'Grains', 'Oil &amp; spices', 'Gas &amp; fuel'].every(v => sst.includes(`<t>${v}</t>`)) &&
          /<row r="14">/.test(lists),
        s1.slice(s1.indexOf('<dataValidations'), s1.indexOf('<dataValidations') + 400),
      );
      const grid = await readSheet(tp.buf, 1);
      check(
        '…reads back with read-excel-file: the header and 10 dummy rows, numbers as numbers',
        grid[0].join() === HEAD.join() &&
          grid.length === 11 &&
          grid[1].join() === 'Grains,Rice (sona masoori),kg,50,20,52' &&
          grid.slice(1).every(r => typeof r[3] === 'number' && typeof r[5] === 'number') &&
          grid.some(r => r[1] === 'Gas cylinder (19 kg)' && r[2] === 'cylinder') &&
          grid.some(r => r[1] === 'Milk' && r[2] === 'litre'),
        JSON.stringify(grid.slice(0, 3)),
      );
      const sm = await get('/canteen/inventory-sample.csv'),
        smText = sm.buf.toString('utf8'),
        smLines = smText.slice(1).split('\r\n').filter(Boolean);
      check(
        "the sample CSV: the template's header and the same dummy rows (BOM, CRLF)",
        sm.r.status === 200 &&
          smText.startsWith('﻿') &&
          smLines[0] === HEAD.join(',') &&
          smLines.length === 11 &&
          smLines.slice(1).join('|') ===
            grid
              .slice(1)
              .map(r => r.join(','))
              .join('|'),
        smLines.join(' | '),
      );
      check(
        '…counter staff get 403 on the template and the sample',
        (await get('/canteen/inventory-template.xlsx', { token: T.kavya })).r.status === 403 &&
          (await get('/canteen/inventory-sample.csv', { token: T.kavya })).r.status === 403,
      );
      const csvB = t => ({ name: 'stock.csv', data: 'data:text/csv;base64,' + Buffer.from(t).toString('base64') });
      const pre = b => api('/canteen/inventory/upload/preview', { ...SB, method: 'POST', body: b }),
        imp = b => api('/canteen/inventory/upload/import', { ...SB, method: 'POST', body: b });
      const nInv = async () => (await q('SELECT count(*)::int n FROM canteen_inv_items WHERE tenant_id=?', B))[0].n;
      check('(Beta has no stock yet)', (await nInv()) === 0);
      const p1 = (await pre({ name: 'canteen-inventory-sample.csv', data: 'data:text/csv;base64,' + sm.buf.toString('base64') })).data;
      check(
        'Upload stock: the sample previews as 10 to add in 6 new categories, nothing saved',
        p1?.added === 10 &&
          p1.updated === 0 &&
          p1.unchanged === 0 &&
          p1.refused === 0 &&
          p1.categories_created.length === 6 &&
          p1.rows.every(r => r.action === 'add') &&
          (await nInv()) === 0,
        JSON.stringify(p1),
      );
      const px = (await pre({ name: 'canteen-inventory-template.xlsx', data: `data:${XT};base64,` + tp.buf.toString('base64') })).data;
      check(
        '…the downloaded Excel template previews exactly the same',
        JSON.stringify(px?.rows) === JSON.stringify(p1.rows) && px.added === 10 && px.categories_created.join() === p1.categories_created.join(),
        JSON.stringify(px),
      );
      const i1 = await imp({
        name: 'canteen-inventory-sample.csv',
        data: 'data:text/csv;base64,' + sm.buf.toString('base64'),
        expect: { added: 10, updated: 0, unchanged: 0, refused: 0 },
      });
      const bInv = await q(
        'SELECT i.name, i.unit, i.qty, i.min_qty, i.cost_paise, c.name cat FROM canteen_inv_items i LEFT JOIN canteen_inv_categories c ON c.id=i.category_id WHERE i.tenant_id=? AND i.active=1 ORDER BY i.name',
        B,
      );
      const open = await q("SELECT count(*)::int n FROM canteen_inv_moves WHERE tenant_id=? AND kind='count' AND note='Opening stock'", B);
      check(
        '…import creates the 10 items in their categories, opening stock as counts',
        i1.status === 200 &&
          i1.data.added === 10 &&
          bInv.length === 10 &&
          open[0].n === 10 &&
          bInv.find(i => i.name === 'Sunflower oil')?.cat === 'Oil & spices' &&
          bInv.find(i => i.name === 'Milk').qty === 40 &&
          bInv.find(i => i.name === 'Tea powder (Assam)' || i.name === 'Tea powder').min_qty === 1.5 &&
          bInv.find(i => i.name === 'Gas cylinder (19 kg)').cost_paise === 185000,
        JSON.stringify(bInv),
      );
      const p2 = (await pre({ name: 's.xlsx', data: `data:${XT};base64,` + tp.buf.toString('base64') })).data;
      check('…uploading it again: all 10 unchanged', p2?.unchanged === 10 && p2.added === 0 && p2.updated === 0 && p2.refused === 0, JSON.stringify(p2));
      await fails(
        '…importing a file with nothing to change is refused',
        '/canteen/inventory/upload/import',
        { ...SB, method: 'POST', body: { name: 's.xlsx', data: `data:${XT};base64,` + tp.buf.toString('base64') } },
        400,
        'Nothing to import',
      );
      const changed = smText.replace('Rice (sona masoori),kg,50,20,52', ' rice  (SONA masoori) ,kg,45,20,52');
      const p3 = (await pre(csvB(changed))).data;
      check(
        '…a changed Stock now (name in other case and spacing): 1 update, a count, 9 unchanged',
        p3?.updated === 1 && p3.unchanged === 9 && /stock 50 → 45 kg/.test(p3.rows[0].reason) && p3.rows[0].item === 'Rice (sona masoori)',
        JSON.stringify(p3?.rows?.[0]),
      );
      await fails(
        '…the import checks again: a preview that no longer holds is refused',
        '/canteen/inventory/upload/import',
        { ...SB, method: 'POST', body: { ...csvB(changed), expect: { added: 0, updated: 2, unchanged: 8, refused: 0 } } },
        409,
        'changed since the preview',
      );
      const i3 = await imp({ ...csvB(changed), expect: { added: 0, updated: 1, unchanged: 9, refused: 0 } });
      const mv = await q(
        "SELECT m.qty, m.before_qty, m.after_qty, m.note, m.cost_paise FROM canteen_inv_moves m JOIN canteen_inv_items i ON i.id=m.item_id WHERE m.tenant_id=? AND i.name='Rice (sona masoori)' ORDER BY m.created_at DESC LIMIT 1",
        B,
      );
      check(
        '…import: a count of −5 noted "Upload" (cost of the 5 kg)',
        i3.status === 200 && mv[0]?.qty === -5 && mv[0].before_qty === 50 && mv[0].after_qty === 45 && mv[0].note === 'Upload' && mv[0].cost_paise === 26000,
        JSON.stringify(mv),
      );
      const bh = (await get('/canteen/inventory.csv')).buf.toString('utf8');
      check('…and in the history CSV: Count, -5, 50 → 45, Upload', /,Grains,kg,Count,-5,50,45,260\.00,Upload,/.test(bh), bh.slice(-300));
      const bad = (
        await pre(
          csvB(
            ' category ,ITEM, unit ,stock now,minimum_level,Cost per unit (Rs)\nGrains,Salt,bucket,1,1,20\nGrains,Jaggery,kg,-2,1,60\nGrains,Poha,kg,5,1,40\nGrains, poha ,kg,6,1,40\nGrains,Ragi,kg,,1,30\nGrains,Bajra,Kgs,3,1,abc\nGrains,Semolina,Kgs,3,1,38\n',
          ),
        )
      ).data;
      const why = r => bad.rows.find(x => x.row === r)?.reason || '';
      check(
        '…header names are matched loosely; a bad unit, a negative number, a blank or text number and a name twice are refused with reasons',
        bad?.refused === 5 &&
          bad.added === 2 &&
          /Unit “bucket” is not one we use/.test(why(2)) &&
          /Stock now can't be below 0/.test(why(3)) &&
          /Same item as row 4/.test(why(5)) &&
          /Stock now is empty/.test(why(6)) &&
          /Cost per unit: “abc” is not a number/.test(why(7)) &&
          bad.rows.find(x => x.row === 8)?.action === 'add',
        JSON.stringify(bad),
      );
      await fails(
        '…a file without the needed columns says which are missing',
        '/canteen/inventory/upload/preview',
        { ...SB, method: 'POST', body: csvB('Item,Qty\nRice,5\n') },
        400,
        'Missing: Unit, Minimum level, Cost per unit',
      );
      await fails(
        '…an old .xls is refused as for the menu',
        '/canteen/inventory/upload/preview',
        { ...SB, method: 'POST', body: { name: 'x.xls', data: 'data:application/octet-stream;base64,AAAA' } },
        400,
        '.xls',
      );
      const tp2 = await get('/canteen/inventory-template.xlsx'),
        l2 = strFromU8(unzipSync(new Uint8Array(tp2.buf))['xl/sharedStrings.xml']);
      check(
        "…the template's category list now starts with this campus's categories",
        /<formula1>Lists!\$A\$2:\$A\$7<\/formula1>/.test(strFromU8(unzipSync(new Uint8Array(tp2.buf))['xl/worksheets/sheet1.xml'])) &&
          l2.includes('<t>Oil &amp; spices</t>'),
      );
      await run('DELETE FROM canteen_inv_moves WHERE tenant_id=?', B);
      await run('DELETE FROM canteen_inv_items WHERE tenant_id=?', B);
      await run('DELETE FROM canteen_inv_categories WHERE tenant_id=?', B);
    }
    // ---- the menu template with dropdowns: the sample's columns and rows, and it uploads like the sample CSV ----
    {
      const { unzipSync, strFromU8 } = await import('fflate'),
        { readSheet } = await import('read-excel-file/node'),
        XT = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      const mt = await api('/canteen/menu-template.xlsx', { token: T.pavan, raw: true }),
        mbuf = Buffer.from(await mt.arrayBuffer()),
        mz = unzipSync(new Uint8Array(mbuf)),
        ms1 = strFromU8(mz['xl/worksheets/sheet1.xml']);
      const F = k => String.fromCharCode(65 + FIELDS.indexOf(k));
      check(
        'menu template: an .xlsx with a frozen header and the sample columns',
        mt.status === 200 &&
          mt.headers.get('content-type') === XT &&
          /state="frozen"/.test(ms1) &&
          /<sheet name="Lists" sheetId="2" state="hidden"/.test(strFromU8(mz['xl/workbook.xml'])),
      );
      check(
        '…dropdowns for category, veg, sold out, on the menu and deal type; price a number 0 or more',
        ['category', 'is_veg', 'sold_out', 'active', 'deal_kind'].every(k =>
          new RegExp(`<dataValidation type="list"[^>]*sqref="${F(k)}2:${F(k)}501"><formula1>Lists!`).test(ms1),
        ) &&
          new RegExp(`<dataValidation type="decimal" operator="between"[^>]*sqref="${F('price')}2:${F('price')}501"><formula1>0</formula1>`).test(ms1) &&
          ['Veg', 'Non-veg', 'Yes', 'No', 'flash', 'eod'].every(v => strFromU8(mz['xl/sharedStrings.xml']).includes(`<t>${v}</t>`)),
        ms1.slice(ms1.indexOf('<dataValidations'), ms1.indexOf('<dataValidations') + 300),
      );
      const mg = await readSheet(mbuf, 1);
      check(
        '…reads back with read-excel-file: the sample header and its 29 rows',
        mg[0].join() === FIELDS.join() && mg.length === 30 && mg[7][3] === 'Rice, 2 curries, dal, curd, pickle' && mg[8][4] === 'Non-veg' && mg[1][2] === 30,
        JSON.stringify(mg.slice(0, 2)),
      );
      const rc = await ok('…the sample CSV reads', '/canteen/menu/read', { token: T.pavan, method: 'POST', body: readBody }),
        rxl = await ok('…the template reads', '/canteen/menu/read', {
          token: T.pavan,
          method: 'POST',
          body: { name: 'canteen-menu-template.xlsx', data: durl(mbuf, XT) },
        });
      check(
        '…to the same columns and rows as the sample CSV',
        JSON.stringify([rxl.columns, rxl.rows]) === JSON.stringify([rc.columns, rc.rows]),
        JSON.stringify(rxl.rows[0]) + ' vs ' + JSON.stringify(rc.rows[0]),
      );
      const dc = await ok('…preview the CSV', '/canteen/menu/import', { ...SB, method: 'POST', body: { rows: mapRows(rc, byName(rc)), dry_run: true } }),
        dx = await ok('…preview the template', '/canteen/menu/import', { ...SB, method: 'POST', body: { rows: mapRows(rxl, byName(rxl)), dry_run: true } });
      check(
        '…the same preview, nothing refused',
        JSON.stringify(dx) === JSON.stringify(dc) && dx.rejected.length === 0 && dx.added + dx.updated === 29,
        JSON.stringify(dx),
      );
      check('…counter staff get 403 on the menu template', (await api('/canteen/menu-template.xlsx', { token: T.kavya, raw: true })).status === 403);
    }
    await run('UPDATE tenants SET canteen_on=0 WHERE id=?', B);
  }

  // ======================= Leads (WhatsApp bot → tele-callers) =======================
  {
    sec('Leads: set up and the WhatsApp leads link');
    const mkCaller = async (name, email, pw) => {
      const r = await ok(`add tele-caller ${name}`, '/users', { token: T.asha, method: 'POST', body: { name, email, role: 'provider' } });
      const t0 = await login(email, r.temp_password);
      await api('/me/password', { token: t0, method: 'POST', body: { current: r.temp_password, password: pw } });
      return { id: r.id, tok: await login(email, pw) };
    };
    const ravi = await mkCaller('Ravi Caller', 'ravi@example.com', 'Ravi2026ok'),
      uma = await mkCaller('Uma Caller', 'uma@example.com', 'Uma2026ok');
    T.ravi = ravi.tok;
    T.uma = uma.tok;
    const ashaId = (await q("SELECT id FROM users WHERE email='asha@example.com'"))[0].id,
      pavanId = (await q("SELECT id FROM users WHERE email='pavan@example.com'"))[0].id;
    {
      const a0 = (await api('/leads/access', { token: T.ravi })).data,
        a1 = (await api('/leads/access', { token: T.asha })).data;
      check('Leads are off at first: a provider cannot use them, the campus admin can set them up', a0.use === false && a1.admin === true && a1.on === false);
    }
    await fails('a provider cannot open the Leads set up', '/leads/setup', { token: T.ravi }, 403);
    await fails('a provider cannot use Leads that are off', '/leads?view=tocall', { token: T.ravi }, 403);
    await fails(
      'switching on needs at least one tele-caller',
      '/leads/setup',
      { token: T.asha, method: 'PUT', body: { on: true, callers: [] } },
      400,
      'at least one',
    );
    await fails(
      'a campus admin cannot be a tele-caller (desk providers only)',
      '/leads/setup',
      { token: T.asha, method: 'PUT', body: { on: true, callers: [ashaId] } },
      400,
      'service providers',
    );
    await fails(
      '…nor someone from another campus',
      '/leads/setup',
      { token: T.asha, method: 'PUT', body: { on: true, callers: [(await q("SELECT id FROM users WHERE email='bina@example.com'"))[0].id] } },
      400,
    );
    await fails(
      'first-call target is checked',
      '/leads/setup',
      { token: T.asha, method: 'PUT', body: { on: true, callers: [ravi.id], first_call_min: 1 } },
      400,
      'First call',
    );
    await ok('campus admin switches Leads on with Ravi and Uma as tele-callers', '/leads/setup', {
      token: T.asha,
      method: 'PUT',
      body: { on: true, callers: [ravi.id, uma.id], first_call_min: 60, retry_min: 120 },
    });
    const su = await ok('set up shows the leads link and key', '/leads/setup', { token: T.asha });
    check(
      '…a link for this campus and a long random key; both tele-callers saved',
      su.link.endsWith('/api/leads/in/alpha') && su.key.length >= 30 && su.callers.length === 2 && su.on === true,
    );
    const KEY = su.key,
      IN = API + '/leads/in/alpha';
    const push = async (body, { key = KEY, query = '', headers = {}, form } = {}) => {
      const r = await fetch(IN + query, {
        method: 'POST',
        headers: { 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json', ...(key ? { 'x-leads-key': key } : {}), ...headers },
        body: form ? new URLSearchParams(body).toString() : JSON.stringify(body),
      });
      const j = await r.json().catch(() => ({}));
      return { status: r.status, data: j.data, error: j.error };
    };
    check(
      'the link refuses a missing or wrong key',
      (await push({ phone: '9876500001' }, { key: '' })).status === 401 && (await push({ phone: '9876500001' }, { key: 'wrong-key' })).status === 401,
    );
    check(
      "…and another campus's link does not take this campus's key",
      [401, 404].includes(
        (
          await fetch(API + '/leads/in/beta', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-leads-key': KEY },
            body: '{"phone":"9876500001"}',
          })
        ).status,
      ),
    ); // Beta is switched off by now
    const dry = await push({ phone: '98765 00001', name: 'Ravi Kumar' }, { query: '?dry=1' });
    check(
      'a dry run shows what is read and saves nothing',
      dry.status === 200 && dry.data.leads[0].phone === '919876500001' && !(await q('SELECT 1 FROM leads')).length,
    );
    const p1 = await push({
      phone: '98765 00001',
      name: 'Sita Devi',
      message: 'Hi, fees for BPT?',
      course: 'BPT',
      city: 'Guntur',
      id: 'msg-1',
      source_page: 'Instagram ad',
    });
    check(
      'a lead from the bot (any JSON with a phone number) becomes lead L0001',
      p1.status === 200 && p1.data.created === 1 && p1.data.results[0].lead === 'L0001',
      JSON.stringify(p1),
    );
    const L1 = (await q('SELECT * FROM leads WHERE lead_no=1'))[0];
    check(
      '…with the number in full (country code), name, course, city, message and the other answers',
      L1.phone === '919876500001' &&
        L1.name === 'Sita Devi' &&
        L1.course === 'BPT' &&
        L1.city === 'Guntur' &&
        L1.message === 'Hi, fees for BPT?' &&
        JSON.parse(L1.extra)['source_page'] === 'Instagram ad',
    );
    check(
      '…given to a tele-caller, due within the first-call target',
      [ravi.id, uma.id].includes(L1.assigned_to) && L1.status === 'new' && !!L1.due_at && L1.source === 'whatsapp',
    );
    const p2 = await push({ mobile: '+91 98765 00002', full_name: 'Kiran' });
    const L2 = (await q('SELECT * FROM leads WHERE lead_no=2'))[0];
    check('the next lead goes to the other tele-caller (fewest open leads)', p2.data.created === 1 && L2.assigned_to && L2.assigned_to !== L1.assigned_to);
    const again = await push({ phone: '9876500001', message: 'Also hostel?', id: 'msg-2' });
    check(
      'the same number again joins its lead (no second lead), marked as a new message',
      again.data.added === 1 &&
        (await q('SELECT count(*)::int n FROM leads'))[0].n === 2 &&
        (await q('SELECT unread FROM leads WHERE lead_no=1'))[0].unread === 1,
    );
    {
      const dup = await push({ phone: '9876500001', message: 'Also hostel?', id: 'msg-2' }),
        ev = await q('SELECT kind, ext_id FROM lead_events WHERE body=?', 'Also hostel?'); // (a ? inside the SQL text would be read as a parameter)
      check('the same message sent twice (bot retry) is saved once', dup.data?.duplicate === 1 && ev.length === 1, JSON.stringify({ dup, ev }));
    }
    const meta = {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'WABA',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                contacts: [{ wa_id: '919876500003', profile: { name: 'Meta Person' } }],
                messages: [
                  {
                    from: '919876500003',
                    id: 'wamid.ABC',
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    type: 'interactive',
                    interactive: { type: 'button_reply', button_reply: { id: 'b1', title: 'Admissions 2027' } },
                  },
                ],
              },
            },
          ],
        },
      ],
    };
    const pm = await push(meta, { key: '', query: '?key=' + encodeURIComponent(KEY) });
    check(
      "Meta's WhatsApp Cloud API format, with the key in the link (?key=)",
      pm.status === 200 &&
        pm.data.created === 1 &&
        (await q("SELECT name, message FROM leads WHERE phone='919876500003'"))[0]?.message === 'Admissions 2027' &&
        (await q("SELECT name FROM leads WHERE phone='919876500003'"))[0].name === 'Meta Person',
    );
    check(
      '…a delivery with only read/sent statuses adds nothing',
      (await push({ object: 'whatsapp_business_account', entry: [{ changes: [{ value: { statuses: [{ id: 'wamid.ABC', status: 'read' }] } }] }] })).data
        .received === 0,
    );
    const tw = await push(
      { From: 'whatsapp:+919876500004', Body: 'hello from twilio', ProfileName: 'Twilio Person', MessageSid: 'SM123' },
      { form: true, key: '', headers: { authorization: 'Bearer ' + KEY } },
    );
    check(
      'a form post (Twilio) with the key as a Bearer token',
      tw.status === 200 && tw.data.created === 1 && (await q("SELECT name FROM leads WHERE phone='919876500004'"))[0]?.name === 'Twilio Person',
      JSON.stringify(tw),
    );
    const nested = await push({
      type: 'message_received',
      data: { customer: { id: 'cust-1', phone_number: '9876500005', traits: { name: 'Nested Name' } }, message: { id: 'm-55', message: 'BBA details' } },
    });
    check(
      'nested formats (Interakt-style) are read too',
      nested.data.created === 1 && (await q("SELECT name, message FROM leads WHERE phone='919876500005'"))[0]?.message === 'BBA details',
    );
    const np = await push({ name: 'No Number', message: 'hi' });
    check('no phone number: skipped, with the reason', np.data.skipped === 1 && /phone/.test(np.data.results[0].why));
    {
      const v = await fetch(`${IN}?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(KEY)}&hub.challenge=8641`),
        w = await fetch(`${IN}?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=8641`);
      check(
        'Meta\'s "Verify and save" gets its challenge back with the right verify token, and 403 without',
        v.status === 200 && (await v.text()) === '8641' && w.status === 403,
      );
    }
    await ok('admin saves a Meta app secret', '/leads/setup', { token: T.asha, method: 'PUT', body: { app_secret: 'meta-app-secret-1' } });
    {
      const body = JSON.stringify({
        ...meta,
        entry: [
          { changes: [{ value: { ...meta.entry[0].changes[0].value, messages: [{ ...meta.entry[0].changes[0].value.messages[0], id: 'wamid.SIG' }] } }] },
        ],
      });
      const sig = 'sha256=' + crypto.createHmac('sha256', 'meta-app-secret-1').update(body).digest('hex');
      const bad1 = await fetch(IN + '?key=' + encodeURIComponent(KEY), { method: 'POST', headers: { 'content-type': 'application/json' }, body });
      const good = await fetch(IN + '?key=' + encodeURIComponent(KEY), {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig },
        body,
      });
      check("with an app secret, Meta deliveries need Meta's signature", bad1.status === 401 && good.status === 200);
    }
    check('…other bots (no signature) still work with the key', (await push({ phone: '9876500006', name: 'Plain Bot' })).data.created === 1);
    await ok('(app secret removed)', '/leads/setup', { token: T.asha, method: 'PUT', body: { app_secret: '' } });
    const parsed = await ok('admin checks a sample from the bot (nothing saved)', '/leads/parse', {
      token: T.asha,
      method: 'POST',
      body: { sample: '{"waId":"919876599999","senderName":"Sample","text":"Fees?"}' },
    });
    check(
      '…and sees the number, name and message read from it',
      parsed.leads[0].phone_text === '+91 98765 99999' &&
        parsed.leads[0].name === 'Sample' &&
        !(await q("SELECT 1 FROM leads WHERE phone='919876599999'")).length,
    );
    await fails('…a sample that is not JSON says so', '/leads/parse', { token: T.asha, method: 'POST', body: { sample: 'hello' } }, 400, 'not JSON');
    const oldKey = KEY,
      nk = await ok('a new key can be made', '/leads/setup/key', { token: T.asha, method: 'POST' });
    check(
      '…the old key stops working at once',
      (await push({ phone: '9876500007' }, { key: oldKey })).status === 401 && (await push({ phone: '9876500007' }, { key: nk.key })).status === 200,
    );
    const KEY2 = nk.key;

    sec("Leads: the tele-caller's day");
    {
      const a = (await api('/leads/access', { token: T.ravi })).data;
      check('a tele-caller in no ticket team opens straight on Leads (no desk)', a.use === true && a.caller === true && a.desk === false && a.due >= 1);
    }
    check('Pavan (in a ticket team, not a tele-caller) has no Leads', (await api('/leads/access', { token: T.pavan })).data.use === false);
    const mine = (await ok("Ravi's To call list", '/leads?view=tocall', { token: T.ravi })).rows,
      theirs = (await api('/leads?view=tocall', { token: T.uma })).data.rows;
    check(
      '…only his own leads; Uma has hers; none is on both lists',
      mine.length >= 1 &&
        mine.every(l => l.assigned_to === ravi.id) &&
        theirs.every(l => l.assigned_to === uma.id) &&
        !mine.some(l => theirs.find(x => x.id === l.id)),
    );
    const ul = theirs[0];
    await fails("a tele-caller cannot open another tele-caller's lead", '/leads/' + ul.id, { token: T.ravi }, 403);
    const sita = (await q('SELECT id, assigned_to FROM leads WHERE lead_no=1'))[0],
      sitaTok = sita.assigned_to === ravi.id ? T.ravi : T.uma,
      sitaOther = sita.assigned_to === ravi.id ? T.uma : T.ravi;
    const det = await ok("the tele-caller opens Sita's lead", '/leads/' + sita.id, { token: sitaTok });
    check(
      '…with every message and the bot\'s answers; opening it clears "new message"',
      det.events.filter(e => ['created', 'message'].includes(e.kind)).length === 2 &&
        det.lead.extra.source_page === 'Instagram ad' &&
        (await q('SELECT unread FROM leads WHERE id=?', sita.id))[0].unread === 0,
    );
    const CALL = id => `/leads/${id}/call`,
      inH = h => new Date(Date.now() + h * 3600e3).toISOString();
    await fails('a call needs what happened', CALL(sita.id), { token: sitaTok, method: 'POST', body: {} }, 400, 'Pick what happened');
    await fails('"call back" needs a time', CALL(sita.id), { token: sitaTok, method: 'POST', body: { outcome: 'callback' } }, 400, 'call back');
    await fails('…in the future', CALL(sita.id), { token: sitaTok, method: 'POST', body: { outcome: 'callback', next_call_at: inH(-3) } }, 400, 'future');
    const c1 = await ok('no answer: saved, tried again later by itself', CALL(sita.id), { token: sitaTok, method: 'POST', body: { outcome: 'no_answer' } });
    check(
      '…status "not reached yet", a next try set, one call counted',
      c1.status === 'trying' && !!c1.next_call_at && c1.next_call_at > new Date().toISOString() && c1.attempts === 1 && !!c1.first_call_at,
    );
    const cb = await ok('she asks to be called back tomorrow', CALL(sita.id), {
      token: sitaTok,
      method: 'POST',
      body: { outcome: 'callback', next_call_at: inH(24), note: 'Busy in class, call after 4' },
    });
    check(
      '…call back at that time; the note is in the history',
      cb.status === 'callback' &&
        Math.abs(Date.parse(cb.next_call_at) - Date.parse(inH(24))) < 5000 &&
        (await q("SELECT body FROM lead_events WHERE lead_id=? AND kind='call' ORDER BY created_at DESC LIMIT 1", sita.id))[0].body ===
          'Busy in class, call after 4',
    );
    check("…and leaves today's list (it is for tomorrow)", !(await api('/leads?view=tocall', { token: sitaTok })).data.rows.some(l => l.id === sita.id));
    await fails('"interested" needs a follow-up time', CALL(sita.id), { token: sitaTok, method: 'POST', body: { outcome: 'interested' } }, 400, 'follow up');
    await ok('interested, follow up in 2 days', CALL(sita.id), { token: sitaTok, method: 'POST', body: { outcome: 'interested', next_call_at: inH(48) } });
    const won = await ok('she joins: converted', CALL(sita.id), { token: sitaTok, method: 'POST', body: { outcome: 'won', note: 'Paid the BPT fee' } });
    check('…closed, no next call, 4 calls counted', won.status === 'won' && !won.open && !won.next_call_at && !!won.closed_at && won.attempts === 4);
    await fails('a note must have words', `/leads/${sita.id}/note`, { token: sitaTok, method: 'POST', body: { note: ' ' } }, 400);
    await ok('a note on the lead', `/leads/${sita.id}/note`, { token: sitaTok, method: 'POST', body: { note: 'Sent the hostel brochure' } });
    await fails('details: a bad email is refused', '/leads/' + sita.id, { token: sitaTok, method: 'PATCH', body: { email: 'not-an-email' } }, 400);
    const ed = await ok('details learnt on the call are saved', '/leads/' + sita.id, {
      token: sitaTok,
      method: 'PATCH',
      body: { email: 'sita@example.com', course: 'BPT (2027)' },
    });
    check('…and shown', ed.email === 'sita@example.com' && ed.course === 'BPT (2027)');
    const kiran = (await q('SELECT id, assigned_to FROM leads WHERE lead_no=2'))[0],
      kTok = kiran.assigned_to === ravi.id ? T.ravi : T.uma;
    await ok('Kiran is not interested (reason: fees)', CALL(kiran.id), { token: kTok, method: 'POST', body: { outcome: 'lost', reason: 'Fees too high' } });
    check(
      '…closed as not interested, with the reason',
      (await q('SELECT status, close_reason FROM leads WHERE id=?', kiran.id))[0].close_reason === 'Fees too high',
    );
    const back = await push({ phone: '9876500002', message: 'Is there a scholarship?' }, { key: KEY2 });
    check(
      'when someone closed as "not interested" writes again, the lead opens again as new',
      back.data.added === 1 &&
        (await q('SELECT status FROM leads WHERE id=?', kiran.id))[0].status === 'new' &&
        (await q("SELECT 1 FROM lead_events WHERE lead_id=? AND kind='reopened'", kiran.id)).length === 1,
    );
    const m1 = await ok('a tele-caller adds a lead from a phone call', '/leads', {
      token: T.ravi,
      method: 'POST',
      body: { phone: '9876500010', name: 'Walk In', course: 'MBA' },
    });
    check('…it is theirs, marked "added by hand"', m1.result === 'created' && m1.lead.assigned_to === ravi.id && m1.lead.source === 'manual');
    await fails('…a phone number is needed', '/leads', { token: T.ravi, method: 'POST', body: { phone: '12', name: 'X' } }, 400, 'phone');
    const m2 = await ok('adding a number that is already a lead', '/leads', {
      token: T.uma,
      method: 'POST',
      body: { phone: '09876500010', message: 'Called the office too' },
    });
    check('…joins that lead instead of making a second one', m2.result === 'added' && m2.lead.id === m1.lead.id);
    await fails(
      'a tele-caller cannot move leads to someone else',
      `/leads/${m1.lead.id}/assign`,
      { token: T.ravi, method: 'POST', body: { user_id: uma.id } },
      403,
    );
    await ok('the admin moves a lead from Ravi to Uma', `/leads/${m1.lead.id}/assign`, { token: T.asha, method: 'POST', body: { user_id: uma.id } });
    check(
      '…Uma has it now, Ravi no longer sees it',
      (await api('/leads/' + m1.lead.id, { token: T.uma })).status === 200 && (await api('/leads/' + m1.lead.id, { token: T.ravi })).status === 403,
    );
    await fails('…only to a tele-caller', `/leads/${m1.lead.id}/assign`, { token: T.asha, method: 'POST', body: { user_id: pavanId } }, 400, 'tele-callers');
    await ok('the admin puts it in the pool (nobody has it)', `/leads/${m1.lead.id}/assign`, { token: T.asha, method: 'POST', body: { user_id: null } });
    const pool1 = (await api('/leads?view=tocall', { token: T.ravi })).data.pool;
    check(
      '…both tele-callers see it in the pool',
      pool1.some(l => l.id === m1.lead.id) && (await api('/leads?view=tocall', { token: T.uma })).data.pool.some(l => l.id === m1.lead.id),
    );
    await ok('Ravi takes it', `/leads/${m1.lead.id}/assign`, { token: T.ravi, method: 'POST', body: { user_id: 'me' } });
    await fails('…and Uma cannot take it from him', `/leads/${m1.lead.id}/assign`, { token: T.uma, method: 'POST', body: { user_id: 'me' } }, 403);
    await run('UPDATE leads SET due_at=? WHERE id=?', new Date(Date.now() - 2 * 3600e3).toISOString(), m1.lead.id);
    const late = (await api('/leads?view=tocall', { token: T.ravi })).data;
    check(
      'a first call past its target is late, and late leads come first',
      late.rows[0].id === m1.lead.id && late.rows[0].late === true && late.counts.late >= 1,
    );
    check(
      'the "late" filter finds it',
      (await api('/leads?view=all&status=late', { token: T.asha })).data.rows.some(l => l.id === m1.lead.id),
    );
    check(
      'search finds leads by phone digits, name and lead number',
      (await api('/leads?view=all&q=500010', { token: T.asha })).data.rows[0]?.id === m1.lead.id &&
        (await api('/leads?view=all&q=walk', { token: T.asha })).data.total === 1 &&
        (await api('/leads?view=all&q=L0001', { token: T.asha })).data.rows[0]?.id === sita.id,
    );
    check("a tele-caller's search covers only their own leads (and the pool)", (await api('/leads?view=all&q=Sita', { token: sitaOther })).data.total === 0);
    check(
      "another campus cannot see this campus's leads",
      (await api('/leads/' + sita.id, { token: T.bina })).status !== 200 && (await api('/leads?view=all', { token: T.bina })).status === 403,
    );
    {
      const fsc = (await api('/fair', { token: T.asha })).data,
        lb = (await api('/points', { token: T.pavan })).data;
      check(
        'tele-callers with no ticket team are not in the desk Fair Score or the points board',
        !JSON.stringify(fsc || {}).includes('Ravi Caller') && !JSON.stringify(lb || {}).includes('Uma Caller'),
      );
    }

    sec('Leads: tele-callers leaving, old leads from a spreadsheet, reports');
    const umaOpen = (await q("SELECT count(*)::int n FROM leads WHERE assigned_to=? AND status IN ('new','trying','callback','interested')", uma.id))[0].n;
    await ok('Uma is deactivated', '/users/' + uma.id, { token: T.asha, method: 'PATCH', body: { is_active: 0 } });
    check(
      '…her open leads move to Ravi, and she is no longer a tele-caller',
      umaOpen > 0 &&
        (await q("SELECT count(*)::int n FROM leads WHERE assigned_to=? AND status IN ('new','trying','callback','interested')", uma.id))[0].n === 0 &&
        !(await q('SELECT 1 FROM lead_callers WHERE user_id=?', uma.id)).length &&
        (await q("SELECT 1 FROM lead_events WHERE kind='assigned' AND body LIKE 'Moved from Uma Caller to Ravi Caller%'")).length > 0,
    );
    const swap = await ok('the admin swaps Ravi for Pavan', '/leads/setup', { token: T.asha, method: 'PUT', body: { callers: [pavanId] } });
    check(
      "…Ravi's open leads go to Pavan",
      swap.moved > 0 &&
        (await q("SELECT count(*)::int n FROM leads WHERE assigned_to=? AND status IN ('new','trying','callback','interested')", ravi.id))[0].n === 0,
    );
    check(
      'Pavan (also in a ticket team) keeps his desk and gets Leads',
      (await api('/leads/access', { token: T.pavan })).data.use === true && (await api('/leads/access', { token: T.pavan })).data.desk === true,
    );
    await ok('(Ravi back as a tele-caller with Pavan)', '/leads/setup', { token: T.asha, method: 'PUT', body: { callers: [ravi.id, pavanId] } });
    await fails('import needs a file', '/leads/import', { token: T.asha, method: 'POST', body: { csv: '' } }, 400, 'CSV');
    await fails('…with a phone column', '/leads/import', { token: T.asha, method: 'POST', body: { csv: 'Name,Course\nA,B\n' } }, 400, 'Phone');
    await fails('a tele-caller cannot import', '/leads/import', { token: T.ravi, method: 'POST', body: { csv: 'Phone\n9876500020\n' } }, 403);
    const csv =
      '﻿Name,Phone Number,Course,Date,Remarks\r\n"Rao, K",+91 98765 00020,BSc Nursing,15/10/2026 2:05 pm,"said ""call in Dec"""\r\nSita again,9876500001,,,\r\nNo Number,,MBA,,\r\nLatha,98765-00021,BPT,2026-10-20,\r\n';
    const imp = await ok('old leads come in from a CSV export', '/leads/import', { token: T.asha, method: 'POST', body: { csv, mode: 'spread' } });
    check(
      '…2 new, 1 joined its lead, 1 skipped (row 4: no number)',
      imp.created === 2 && imp.merged === 1 && imp.skipped === 1 && imp.skipped_rows[0].row === 4,
      JSON.stringify(imp),
    );
    const rao = (await q("SELECT * FROM leads WHERE phone='919876500020'"))[0];
    check(
      '…an imported lead keeps the date it first came in, its answers and is shared to a tele-caller',
      rao.source === 'import' &&
        rao.created_at.startsWith('2026-10-15T08:35') &&
        rao.name === 'Rao, K' &&
        JSON.parse(rao.extra).Remarks === 'said "call in Dec"' &&
        [ravi.id, pavanId].includes(rao.assigned_to),
      JSON.stringify(rao),
    );
    check(
      '…each went to the tele-caller with the fewest open leads (Ravi, just added back with none)',
      (await q("SELECT assigned_to FROM leads WHERE source='import'")).every(r => r.assigned_to === ravi.id),
    );
    check(
      'importing the same file again adds no new leads',
      (await api('/leads/import', { token: T.asha, method: 'POST', body: { csv, mode: 'spread' } })).data.created === 0,
    );
    const imp2 = await ok('a CSV kept in the pool', '/leads/import', {
      token: T.asha,
      method: 'POST',
      body: { csv: 'Mobile;Name\n9876500030;Pool One\n9876500031;Pool Two\n', mode: 'pool' },
    });
    check(
      '…(semicolons work too) nobody has them yet',
      imp2.created === 2 && (await q("SELECT count(*)::int n FROM leads WHERE phone IN ('919876500030','919876500031') AND assigned_to IS NULL"))[0].n === 2,
    );
    const sp = await ok('the admin shares the pool among the tele-callers', '/leads/spread', { token: T.asha, method: 'POST' });
    check(
      '…both given out',
      sp.given >= 2 && !(await q("SELECT 1 FROM leads WHERE assigned_to IS NULL AND status IN ('new','trying','callback','interested')")).length,
    );
    const rep = await ok('campus Leads report', '/leads-report', { token: T.asha });
    check(
      '…counts the leads in, the converted one and the calls; a row per tele-caller',
      rep.received >= 9 &&
        rep.won === 1 &&
        rep.calls >= 5 &&
        rep.status.won === 1 &&
        rep.callers.some(c => c.name === 'Ravi Caller') &&
        rep.first_call.called >= 1 &&
        rep.lost_reasons.length === 0,
      JSON.stringify({ r: rep.received, w: rep.won, c: rep.calls }),
    );
    check(
      '…by course and by source',
      rep.courses.some(c => c.course === 'BPT (2027)' && c.won === 1) && rep.by_source.whatsapp >= 6 && rep.by_source.manual === 1,
    );
    const rr = await ok("a tele-caller's report: only their own numbers", '/leads-report', { token: T.ravi });
    check('…scope mine, one row (theirs)', rr.scope === 'mine' && rr.callers.length === 1 && rr.callers[0].name === 'Ravi Caller');
    const old = await ok('report for October (the imported leads)', '/leads-report?from=2026-10-01&to=2026-10-31', { token: T.asha });
    check(
      '…imported leads count on their own dates, not in the first-call timing',
      old.received === 2 && old.by_source.import === 2 && old.first_call.of === 0 && old.days.length === 31,
    );
    await fails('a period that ends before it starts', '/leads-report?from=2026-10-31&to=2026-10-01', { token: T.asha }, 400);
    const cr = await fetch(API + '/leads.csv?from=2026-10-01&to=2026-12-31', { headers: { authorization: 'Bearer ' + T.asha } }),
      ct = await cr.text();
    check(
      'leads download as a spreadsheet (CSV), one row per lead',
      cr.status === 200 &&
        /text\/csv/.test(cr.headers.get('content-type')) &&
        ct.split('\r\n')[0].includes('Tele-caller') &&
        ct.includes('"Rao, K"') &&
        ct.includes(',91 98765 00020,'),
    );
    const rc = await (await fetch(API + '/leads.csv?from=2026-10-01&to=2026-12-31', { headers: { authorization: 'Bearer ' + T.ravi } })).text();
    check(
      "…a tele-caller's download has only their own leads",
      rc.split('\r\n').length - 1 === (await q("SELECT count(*)::int n FROM leads WHERE assigned_to=? AND created_at>='2026-10-01'", ravi.id))[0].n,
    );
    await ok('Leads can be switched off', '/leads/setup', { token: T.asha, method: 'PUT', body: { on: false } });
    check(
      '…the link then refuses leads, and the tele-callers lose the screens; the leads stay',
      (await push({ phone: '9876500099' }, { key: KEY2 })).status === 403 &&
        (await api('/leads?view=tocall', { token: T.ravi })).status === 403 &&
        (await q('SELECT count(*)::int n FROM leads'))[0].n > 5,
    );
    await ok('(Leads on again for the screens below)', '/leads/setup', { token: T.asha, method: 'PUT', body: { on: true } });
    await run('UPDATE users SET is_active=1 WHERE id=?', uma.id); // back for the screens: not a tele-caller any more
  }

  // ======================= H. UI smoke test =======================
  await uiSmoke(
    { pavan: T.pavan, asha: T.asha, sa: T.sa, lata: T.lata, kavya: T.kavya, owner: T.owner, store: T.store, mira: T.mira, ravi: T.ravi },
    {
      t1: ids.t1,
      alpha: ids.alpha,
      beta: ids.beta,
      joinerNo: ids.joinerNo,
      sharedId: ids.sharedId,
      closedId: ids.closedId,
      joinedId: ids.joinedId,
      device: dev.device,
      tea: tea.id,
    },
  );
} catch (e) {
  failed++;
  failures.push(`${section}: test crashed — ${e.stack || e}`);
  console.error('\nTest crashed:', e);
} finally {
  await stop();
  flowServer.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  await testDb.end();
  await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME}`);
  await admin.end();
}
console.log(`\n${passed} passed, ${failed} failed`);
if (failures.length) console.log('Failures:\n  ' + failures.join('\n  '));
process.exit(failed ? 1 : 0);

// ---------- screens in headless Chrome ----------
async function uiSmoke(tok, id) {
  const CHROME =
    process.env.CHROME ||
    ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium-browser', '/usr/bin/chromium'].find(p =>
      fs.existsSync(p),
    );
  if (!CHROME) {
    console.log('\n== UI smoke test skipped (no Chrome found; set CHROME=/path/to/chrome)');
    return;
  }
  sec('Screens in headless Chrome');
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'onedesk-ui-')),
    port = 9350 + Math.floor(Math.random() * 100);
  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${prof}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--mute-audio',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  try {
    let page;
    for (let i = 0; i < 50 && !page; i++) {
      await sleep(200);
      try {
        page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page');
      } catch {
        /* starting */
      }
    }
    if (!page) {
      check('Chrome started', false, 'debugging port not reachable');
      return;
    }
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise(r => (ws.onopen = r));
    let seq = 0;
    const pend = new Map(),
      errors = [];
    ws.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.id && pend.has(m.id)) {
        pend.get(m.id)(m);
        pend.delete(m.id);
      } else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
      else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map(a => a.value || a.description).join(' '));
    };
    const send = (method, params = {}) =>
      new Promise((res, rej) => {
        const i = ++seq;
        pend.set(i, m => (m.error ? rej(new Error(m.error.message)) : res(m.result)));
        ws.send(JSON.stringify({ id: i, method, params }));
      });
    const js = async src => (await send('Runtime.evaluate', { expression: `(async()=>{${src}})()`, awaitPromise: true, returnByValue: true })).result.value;
    await send('Page.enable');
    await send('Page.addScriptToEvaluateOnNewDocument', { source: FAKE_TTS }); // the guide's voice is the stand-in
    // anything the site's Content-Security-Policy blocks (a script, a handler, a picture, a frame) counts as an error on that screen
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: "document.addEventListener('securitypolicyviolation', e => console.error('CSP blocked ' + e.violatedDirective + ' ' + e.blockedURI))",
    });
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url: APP + '/' });
    await sleep(600);
    const pwa =
      await js(`const sw = await Promise.race([navigator.serviceWorker.ready.then(r => !!r.active), new Promise(z => setTimeout(() => z(false), 6000))]);
      const m = await (await fetch('manifest.webmanifest')).json(); return { sw, name: m.short_name, display: m.display, icons: m.icons.length };`);
    check(
      'installable app: service worker active, manifest with icons',
      pwa.sw && pwa.name === 'ONE Desk' && pwa.display === 'standalone' && pwa.icons >= 2,
      JSON.stringify(pwa),
    );
    await send('Network.enable');
    await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await send('Page.navigate', { url: APP + '/' });
    await sleep(1200);
    check('app opens without a connection (from the offline cache)', await js(`return document.title === 'ONE Desk' && !!document.querySelector('#app')`));
    await send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    const visit = async (name, route, token, probe, who = 'student') => {
      await js(`localStorage.clear(); sessionStorage.clear(); ${token ? `localStorage.setItem('tok', ${JSON.stringify(token)});` : ''}`);
      errors.length = 0;
      await send('Page.navigate', { url: `${APP}/?t=${Date.now()}#${route}` });
      let found = false; // wait for the screen to render (up to 6 s), then give late script errors a moment to arrive
      for (let i = 0; i < 24 && !found; i++) {
        await sleep(250);
        found = await js(`return !!document.querySelector(${JSON.stringify(probe)});`).catch(() => false);
        if (!found && probe !== '#wf') await js(`const c = document.querySelector('#wf [value=${who}]'); if (c) c.click();`).catch(() => {});
      } // a team picked: "I'm" comes first
      await sleep(400);
      const tags = found ? await js(`return (document.body.innerText.match(/\\((optional|required)\\)/gi) || []).join(' ')`) : '';
      check(`${name}`, found && !errors.length && !tags, !found ? `missing ${probe}` : tags ? `shows ${tags}` : errors.join(' | ').slice(0, 200));
    };
    await visit('campus picker', '/', null, 'a.svc');
    await visit('campus intro, with the first-visit guide card', '/d/alpha', null, '.guidecard a[href="guide/requestor.html"]');
    await visit('service list', '/d/alpha/raise', null, 'a.svc[href*="ELEC"]');
    await visit('raise form (location type)', '/d/alpha/raise/ELEC', null, '#f [name=fd_loc_block]');
    const badPat = await js(
      `return [...document.querySelectorAll('[pattern]')].filter(i => { try { new RegExp(i.pattern, 'v'); return false; } catch { return true; } }).map(i => i.name + ': ' + i.pattern);`,
    );
    check('every pattern attribute is a regular expression the browser accepts (else it is silently ignored)', !badPat.length, badPat.join(' | '));
    check(
      'other teams open straight into the problem form: no suggestion choice (that is Food only)',
      await js(
        `return !document.querySelector('.kindcard') && !document.querySelector('.kindsw:not([hidden])') && !/suggestion/i.test(document.querySelector('.wrap').innerText.replace(/\\s+/g, ' ').split('Your name')[0]) && /Raise ticket/.test(document.querySelector('#raiseBtn').textContent)`,
      ),
    );
    await visit('raise form (student type)', '/d/alpha/raise/EXAM', null, '#f [name=fd_stu_id]');
    await visit('track page', '/d/alpha/track', null, '#f [name=no]');
    check(
      '…a number with the wrong email opens nothing, and says so',
      await js(`document.querySelector('#f [name=no]').value = '0001'; document.querySelector('#f [name=c]').value = 'nobody@example.com'; document.querySelector('#f').requestSubmit();
      for (let i = 0; i < 30 && !document.querySelector('#err').textContent; i++) await new Promise(r => setTimeout(r, 200));
      return /No ticket with that number and that email or phone/.test(document.querySelector('#err').textContent) && /track/.test(location.hash)`),
    );
    check(
      '…the number with the email it was raised with opens the ticket page, key in the address',
      await js(`document.querySelector('#f [name=c]').value = 'r1@example.com'; document.querySelector('#f').requestSubmit();
      for (let i = 0; i < 40 && !document.querySelector('.stamps li'); i++) await new Promise(r => setTimeout(r, 200));
      return /#\\/d\\/alpha\\/t\\/0001\\?k=/.test(location.hash) && !!document.querySelector('.stamps li')`),
    );
    await visit('requestor ticket page', `/d/alpha/t/0001?k=${await keyOf('alpha', '0001')}`, null, '.stamps li');
    await visit("a joiner's own ticket page", `/d/alpha/t/${id.joinerNo}?k=${await keyOf('alpha', id.joinerNo)}`, null, '.mine');
    await visit('staff login', '/login', null, '#f [name=password]');
    await visit('provider home with ticket cards', '/c', tok.pavan, '.tcard');
    check('staff screens offer no guide card (the guide is for requestors)', !(await js("return !!document.querySelector('.guidecard')")));
    await visit('provider ticket workspace', '/c/t/' + id.t1, tok.pavan, '#act #to');
    await visit('workspace: requesters with their own numbers', '/c/t/' + id.sharedId, tok.pavan, '.rqrow [data-split]');
    await visit('workspace: a closed shared ticket lists the numbers', '/c/t/' + id.closedId, tok.pavan, '.rqrow .mono');
    check('…and offers no Split out on a closed ticket', await js("return !document.querySelector('[data-split]')"));
    await visit('workspace: Join ticket dialog', '/c/t/' + id.sharedId, tok.pavan, '#joinbtn');
    await js("document.querySelector('#joinbtn').click()");
    check('…opens with a number field', await js("return !!document.querySelector('dialog[open] input[name=ticket_no]')"));
    await visit('workspace: Split out dialog', '/c/t/' + id.sharedId, tok.pavan, '.rqrow [data-split]');
    await js("document.querySelector('.rqrow [data-split]').click()");
    check('…asks for confirmation', await js("return !!document.querySelector('dialog[open]')"));
    await visit('I1: workspace of a joined ticket shows the banner', '/c/t/' + id.joinedId, tok.pavan, '.joinedto');
    check(
      'I1: …and no update form, Join or Transfer',
      await js(
        "return document.querySelector('#act').hidden && document.querySelector('#updOpen').hidden && !document.querySelector('#joinbtn') && !document.querySelector('#tr')",
      ),
    );
    await visit('new ticket form', '/c/new', tok.pavan, '#f [name=channel]');
    await visit('provider profile', '/c/me', tok.pavan, '.profile');
    await visit('admin services', '/c/services', tok.asha, 'div.svc [data-e]');
    await visit('admin people', '/c/users', tok.asha, '.trow .uact');
    await visit('admin SLA & points', '/c/sla', tok.asha, '#sf [name=esc_days]');
    await visit('admin attention', '/c/attention', tok.asha, '#main .attp .att');
    await visit('a campus admin typing #/c/tenants is sent Home', '/c/tenants', tok.asha, '#main');
    check('…the address is #/c and there is no New tenant button', await js(`return location.hash === '#/c' && !/New tenant/.test(document.body.innerText);`));
    await visit('a provider typing #/c/users is sent Home', '/c/users', tok.pavan, '.tcard');
    check('…the address is #/c', await js(`return location.hash === '#/c';`));
    await visit('admin reports', '/c/reports', tok.asha, '.kpi2');
    await visit('admin audit', '/c/audit', tok.asha, '#main .au-list .au-row');
    await visit('super admin email page', '/c/email', tok.sa, '#cf [name=url]');
    await js(`document.querySelector('[data-tab=events]').click();`);
    await sleep(1200); // the "Emails sent" tab lists every event
    check(
      'email page lists joined_into and split_out',
      await js(`return !!document.querySelector('[data-ev=joined_into]') && !!document.querySelector('[data-ev=split_out]');`),
    );
    await visit('campus admin: the Email page has the morning brief card and its “send now” button', '/c/email', tok.asha, '#briefNow');
    // a staff link from an email (it carries the campus) opens the ticket for a super admin who had another campus selected
    await js(
      `localStorage.clear(); sessionStorage.clear(); localStorage.setItem('tok', ${JSON.stringify(tok.sa)}); localStorage.setItem('tid', ${JSON.stringify(id.beta)});`,
    );
    await send('Page.navigate', { url: `${APP}/?t=${Date.now()}#/c/t/${id.t1}?c=${id.alpha}` });
    let opened = false;
    for (let i = 0; i < 24 && !opened; i++) {
      await sleep(250);
      opened = await js(`return !!document.querySelector('#act #to') && localStorage.getItem('tid') === ${JSON.stringify(id.alpha)};`).catch(() => false);
    }
    check('a super admin with another campus selected: the ticket link from an email switches to the ticket’s campus and opens it', opened);
    await visit('super admin tenants', '/c/tenants', tok.sa, '#main table');
    // Tenants → Features: the Mail desk switch (off until turned on); turned on, the Mail tab shows and Mail → Settings has the Microsoft 365 card
    {
      await js(`localStorage.setItem('tid', ${JSON.stringify(id.alpha)});`);
      errors.length = 0;
      await send('Page.navigate', { url: `${APP}/?t=${Date.now()}#/c/tenants` });
      let ready = false;
      for (let i = 0; i < 24 && !ready; i++) {
        await sleep(250);
        ready = await js(`return !!document.querySelector('[data-feat="${id.alpha}"]');`).catch(() => false);
      }
      check(
        'Tenants: while the Mail desk is off, the super admin still has AI Mail (to turn it on there)',
        ready && (await js(`return !!document.querySelector('a[href="#/c/mail"]');`)),
      );
      await js(`document.querySelector('[data-feat="${id.alpha}"]').click();`);
      await sleep(300);
      const mf = await js(
        `const i = document.querySelector('dialog[open] [name=cf][value=mail]'); return i ? { on: i.checked, text: i.closest('label').innerText } : null;`,
      );
      check(
        '…Features lists the Mail desk switch, off, with its hint',
        mf &&
          !mf.on &&
          /Mail desk/.test(mf.text) &&
          /Shared mailboxes \(reach@, hr@ …\) — connect Microsoft 365 in Mail → Settings after turning on/.test(mf.text),
        JSON.stringify(mf),
      );
      await js(`document.querySelector('dialog[open] [name=cf][value=mail]').click(); document.querySelector('dialog[open] button[value=ok]').click();`);
      let tab = false;
      for (let i = 0; i < 24 && !tab; i++) {
        await sleep(250);
        tab = await js(`return !document.querySelector('dialog[open]') && !!document.querySelector('a[href="#/c/mail"]');`).catch(() => false);
      }
      check('…turned on: the Mail tab shows at once, with no reload or restart', tab && !errors.length, errors.join(' | ').slice(0, 200));
      await js(`document.querySelector('a[href="#/c/mail"]').click();`);
      let inMail = false;
      for (let i = 0; i < 24 && !inMail; i++) {
        await sleep(250);
        inMail = await js(`return !!document.querySelector('a.tab[href="#/c/mail/settings"]');`).catch(() => false);
      }
      check('…Mail opens, with a Settings tab', inMail);
      await js(`document.querySelector('a.tab[href="#/c/mail/settings"]').click();`);
      let card = false;
      for (let i = 0; i < 24 && !card; i++) {
        await sleep(250);
        card = await js(`return !!document.querySelector('#c365 #f365 [name=tenant_id]') && !!document.querySelector('#f365 [name=client_secret]');`).catch(
          () => false,
        );
      }
      check('…Mail → Settings: the Microsoft 365 card to connect it (super admin)', card && !errors.length, errors.join(' | ').slice(0, 200));
      await visit('…the campus admin sees the Mail tab and opens Mail → Settings', '/c/mail/settings', tok.asha, 'a.tab.on[href="#/c/mail/settings"]');
      check(
        '…with the mailboxes and Connections cards',
        await js(`return !!document.querySelector('a[href="#/c/mail"]') && /Connections/.test(document.querySelector('#main').innerText);`),
      );
      await api(`/tenants/${id.alpha}`, { token: tok.sa, method: 'PATCH', body: { features_off: ['mail'] } });
      await visit('…turned off again: the campus admin is back to the desk without a Mail tab', '/c', tok.asha, '#main');
      check('…no Mail tab', await js(`return !document.querySelector('a[href="#/c/mail"]');`));
    }
    // the guide inside the app: Voice on/off, a close button back to the app, and Start opens step 1 with room around the outline
    errors.length = 0;
    await send('Page.navigate', { url: `${APP}/guide/requestor.html` });
    let gok = false;
    for (let i = 0; i < 24 && !gok; i++) {
      await sleep(250);
      gok = await js(`return !!document.querySelector('.card[data-id="start"] [data-voice="on"]') && !!document.querySelector('a.closeg[href="../"]');`).catch(
        () => false,
      );
    }
    const g1 =
      gok &&
      (await js(`document.querySelector('[data-voice="off"]').click(); document.querySelector('.card[data-id="start"] .big').click(); await new Promise(r => setTimeout(r, 700));
      const c = document.querySelector('.card[data-id="open"]'), h = c.querySelector('.hl'), img = c.querySelector('.frame img').getBoundingClientRect(), b = h.getBoundingClientRect();
      const shot = { shown: !c.hidden, on: h.classList.contains('on'), roomy: b.height > img.height * 0.22 + 8 };
      return shot;`));
    check(
      'guide in the app opens; Start shows step 1 with the outline clear of the words',
      gok && g1?.shown && g1.on && g1.roomy && !errors.length,
      JSON.stringify(g1) + errors.join(' | ').slice(0, 200),
    );
    // every kind of email button, opened the way Gmail opens it: the address travels encoded in a redirect link
    const mails = await q('SELECT recipient, html FROM notifications ORDER BY created_at, id'),
      hrefsOf = h => [...String(h || '').matchAll(/href="([^"]+)"/g)].map(m => m[1].replace(/&amp;/g, '&'));
    const hrefs = [...new Set(mails.flatMap(n => hrefsOf(n.html)))],
      big = Math.max(...mails.map(n => String(n.html || '').length));
    const ours = h => h.startsWith(APP + '/') || h === 'https://claude.ai/artifact/XwZ2wYi78wQ7t8PcCMpHhv'; // the provider guide is a shared claude.ai page
    check(
      'every link in every email is a full address of this site (or the provider guide)',
      hrefs.length > 0 && hrefs.every(ours),
      hrefs
        .filter(h => !ours(h))
        .slice(0, 3)
        .join(' '),
    );
    check("every email stays under Gmail's 102 KB clipping limit", big < 100000, big);
    const find = re => hrefs.find(h => re.test(h)),
      mine = mails
        .filter(n => n.recipient === 'pavan@example.com')
        .flatMap(n => hrefsOf(n.html))
        .find(h => /#\/c\/t\//.test(h));
    const open = async (href, probe, token) => {
      await js(`localStorage.clear(); sessionStorage.clear(); ${token ? `localStorage.setItem('tok', ${JSON.stringify(token)});` : ''}`);
      errors.length = 0;
      await send('Page.navigate', { url: GMAIL(href) });
      for (let i = 0; i < 24; i++) {
        await sleep(250);
        if (await js(`return !!document.querySelector(${JSON.stringify(probe)});`).catch(() => false)) return !errors.length;
      }
      return false;
    };
    // links of the active campus (the other one is switched off earlier, so its links rightly stop opening)
    const tk = find(/#\/d\/alpha\/t\/[^?]+\?k=/),
      pt = find(/#\/d\/alpha$/),
      gd = find(/\/guide\/\w+\.html$/),
      lg = find(/#\/login$/);
    check('Gmail click: "View your ticket" opens the requestor\'s ticket', !!tk && (await open(tk, '.stamps li')), tk);
    check('Gmail click: "Raise a new ticket" opens the campus page', !!pt && (await open(pt, 'a.svc[href*="raise"]')), pt);
    check('Gmail click: the guide button opens the guide', !!gd && (await open(gd, '.card[data-id="start"]')), gd);
    check(
      'Gmail click: "Sign in" opens sign-in, or the desk when already signed in',
      !!lg && (await open(lg, '#f [name=password]')) && (await open(lg, '.home .greet', tok.pavan)),
      lg,
    );
    check('Gmail click: "Open the ticket" opens it for a signed-in provider', !!mine && (await open(mine, '#act #to', tok.pavan)), mine);
    const via =
      !!mine &&
      (await open(mine, '#f [name=password]')) &&
      (await js(`const f = document.querySelector('#f'); f.email.value = 'pavan@example.com'; f.password.value = 'Pavan2026ok'; f.requestSubmit();
      for (let i = 0; i < 40 && !document.querySelector('#act #to'); i++) await new Promise(r => setTimeout(r, 150));
      return !!document.querySelector('#act #to') && location.hash === ${JSON.stringify(mine.slice(mine.indexOf('#')))};`));
    check('Gmail click: "Open the ticket" when signed out → sign in → that ticket, not Home', via, mine);
    // the guide talks by itself in English, in step with the screens (?tts=ok = arriving from the app with a tap)
    await js('localStorage.clear(); sessionStorage.clear();');
    errors.length = 0;
    await send('Page.navigate', { url: `${APP}/guide/requestor.html?tts=ok` });
    let talk = null;
    for (let i = 0; i < 60 && !talk?.done; i++) {
      await sleep(250);
      talk = await js(`const s = window.__said || [];
      return { first: s[0]?.t, openSubs: s.filter(x => x.at === '#open').map(x => x.sub), open: [...document.querySelectorAll('.card[data-id="open"] [data-line]')].map(b => b.textContent),
        cards: [...new Set(s.map(x => x.at))].length, list: [...new Set(s.map(x => x.at))].join(' '), done: s.at(-1)?.at === '#done' && !speechSynthesis.speaking };`).catch(
        () => null,
      );
    }
    check(
      'the guide starts talking on its own: the opening line, then step 1',
      /^Raise and track a ticket\./.test(talk?.first || '') && talk.openSubs.length === talk.open.length,
      JSON.stringify(talk)?.slice(0, 300),
    );
    check(
      'each sentence is read while its own line shows; the steps move on with the voice to the end',
      !!talk?.done && JSON.stringify(talk.openSubs) === JSON.stringify(talk.open) && talk.cards >= 15 && !errors.length,
      JSON.stringify({
        list: talk?.list,
        done: talk?.done,
        cards: talk?.cards,
        subs: talk?.openSubs?.length,
        lines: talk?.open?.length,
        same: JSON.stringify(talk?.openSubs) === JSON.stringify(talk?.open),
        errors,
      }).slice(0, 400),
    );
    // in Telugu: a Telugu voice reads the Telugu text, its English words said the Telugu way (Tenglish), in step line by line
    await js("localStorage.clear(); localStorage.setItem('guide-lang', 'te');");
    errors.length = 0;
    await send('Page.navigate', { url: `${APP}/guide/requestor.html?tts=ok` });
    let te = null;
    for (let i = 0; i < 60 && !te?.done; i++) {
      await sleep(250);
      te = await js(`const s = window.__said || [];
      return { first: s[0]?.t, open: s.filter(x => x.at === '#open'), lines: [...document.querySelectorAll('.card[data-id="open"] [data-line]')].map(b => b.textContent),
        done: s.at(-1)?.at === '#done' && !speechSynthesis.speaking };`).catch(() => null);
    }
    const latin = (te?.open || []).filter(x => /[A-Za-z]/.test(x.t));
    check(
      'in Telugu the guide talks in Telugu, its English words said the Telugu way',
      !!te?.done && /[\u0C00-\u0C7F]/.test(te.first || '') && te.open.length === te.lines.length && !latin.length && te.open.some(x => x.t.includes('వన్ డెస్క్')),
      JSON.stringify({ first: te?.first, latin: latin.map(x => x.t).slice(0, 2) }),
    );
    check(
      'each Telugu sentence is read while its own line shows',
      !!te && JSON.stringify(te.open.map(x => x.sub)) === JSON.stringify(te.lines) && !errors.length,
      JSON.stringify(te?.open?.map(x => x.sub))?.slice(0, 200),
    );
    // a phone without a Telugu voice: a note says how to add one (or listen in English), and nothing is read
    await send('Page.navigate', { url: `${APP}/guide/requestor.html?tts=ok&te=none` });
    await sleep(2500);
    const nov =
      await js(`const r = { note: document.querySelector('.vnote')?.textContent || '', said: window.__said.length, listen: !document.querySelector('#listen').hidden };
      localStorage.removeItem('guide-lang'); return r;`);
    check(
      'no Telugu voice on the phone: a note explains, and nothing is read',
      /తెలుగు వాయిస్ లేదు/.test(nov.note) && nov.said === 0 && nov.listen,
      JSON.stringify(nov),
    );
    // where sound needs a tap first (iPhone, a page opened from an email): the guide waits, and one tap starts the voice
    await send('Page.navigate', { url: `${APP}/guide/requestor.html` });
    await sleep(3200);
    const wait1 = await js(`const t = document.querySelector('#tapvoice'); return { pill: !!t && !t.hidden, said: window.__said.length, at: location.hash };`);
    const [px, py] = await js(`const r = document.querySelector('#tapvoice').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2];`);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: px, y: py, button: 'left', clickCount: 1 });
    await sleep(700);
    const wait2 = await js(`return { pill: !document.querySelector('#tapvoice').hidden, said: window.__said.length };`);
    check(
      'if sound needs a tap first: a "Tap to hear the guide" button, and the guide waits',
      wait1.pill && wait1.said === 0 && wait1.at === '#start',
      JSON.stringify(wait1),
    );
    check('one tap on it starts the voice', !wait2.pill && wait2.said > 0, JSON.stringify(wait2));
    await send('Page.navigate', { url: `${APP}/guide/` });
    let gi = false;
    for (let i = 0; i < 20 && !gi; i++) {
      await sleep(250);
      gi = await js(`return location.pathname.endsWith('/guide/requestor.html') && !!document.querySelector('.card[data-id="start"]');`).catch(() => false);
    }
    check('/guide/ opens the requestor guide', gi);
    // the bot window: on the campus page, a tap on a quick choice gets an answer
    await visit('campus page with the bot button', '/d/alpha', null, '#botbtn');
    const chat = await js(`document.querySelector('#botbtn').click();
      for (let i = 0; i < 20 && !document.querySelector('.bchips [data-q]'); i++) await new Promise(r => setTimeout(r, 150));
      document.querySelector('.bchips [data-q="How to raise a ticket"]').click();
      for (let i = 0; i < 20 && !/To raise a ticket/.test(document.querySelector('#botlog').textContent); i++) await new Promise(r => setTimeout(r, 150));
      return { open: !document.querySelector('#botp').hidden, answered: /To raise a ticket/.test(document.querySelector('#botlog').textContent) };`);
    check('the bot opens and answers a quick choice', chat.open && chat.answered, JSON.stringify(chat));
    await visit('staff desk with the bot', '/c', tok.pavan, '#botbtn');
    check(
      'staff get their own bot (queue questions)',
      await js(`document.querySelector('#botbtn').click();
      for (let i = 0; i < 20 && !document.querySelector('.bchips [data-q]'); i++) await new Promise(r => setTimeout(r, 150));
      return !!document.querySelector('.bchips [data-q="Overdue"]');`),
    );
    // a merged ticket: the requestor sees the known-issue note; the provider sees every requestor
    const mt = (await q("SELECT id, ticket_no, affected_count FROM tickets WHERE location_key='hostel block:203' AND problem_key='fan'"))[0];
    await visit('requestor ticket page of a merged ticket', `/d/alpha/t/${mt.ticket_no}?k=${await keyOf('alpha', mt.ticket_no)}`, null, '.stamps li');
    check(
      'it says how many others reported it',
      await js(`return /Known issue: ${mt.affected_count - 1} others reported this too/.test(document.querySelector('.knownissue')?.textContent || '')`),
    );
    await visit('provider workspace of a merged ticket', '/c/t/' + mt.id, tok.pavan, '#act #to');
    check(
      'the provider sees every requestor, and a "close earlier" choice when closing',
      await js(`document.querySelector('#to').value = 'closed'; document.querySelector('#to').dispatchEvent(new Event('change'));
      return document.querySelectorAll('.rqrow').length === ${mt.affected_count} && !document.querySelector('#earlyrow').hidden;`),
    );
    // photos: a converted HEIC shows as a picture on the ticket page; photos picked in the form are shrunk on the phone
    const ht = (
      await q("SELECT t.ticket_no, t.tracking_token FROM tickets t JOIN attachments a ON a.ticket_id=t.id WHERE a.file_name='IMG20261029145618.jpg'")
    )[0];
    await visit('requestor ticket page with photos', `/d/alpha/t/${ht.ticket_no}?k=${ht.tracking_token}`, null, '.thumbs img');
    await sleep(500);
    check(
      'photos show as pictures on the ticket (no broken images)',
      await js(
        `const i = [...document.querySelectorAll('.thumbs img')]; return i.length >= 2 && i.every(x => x.complete && x.naturalWidth > 0) && !document.querySelector('.thumbs .fchip');`,
      ),
    );
    const bigW = 3000,
      bigH = 2250,
      pix = Buffer.alloc(bigW * bigH * 4);
    for (let i = 0; i < pix.length; i += 4) {
      const n = (i * 2654435761) >>> 24;
      pix[i] = n;
      pix[i + 1] = (n * 7) & 255;
      pix[i + 2] = (n * 13) & 255;
      pix[i + 3] = 255;
    }
    const bigFile = path.join(TMP, 'phone-photo.jpg');
    fs.writeFileSync(bigFile, jpeg.encode({ data: pix, width: bigW, height: bigH }, 92).data);
    // food screens
    await visit('food: the service list says "Rate meals or report a problem"', '/d/alpha/raise', null, 'a.svc[href*="FOODX"]');
    check('food card subtitle', await js(`return /Rate meals or report a problem/.test(document.querySelector('a.svc[href*="FOODX"]').textContent)`));
    await visit('food: one screen with two stacked cards', '/d/alpha/raise/FOODX', null, '.foodkind');
    check(
      '"Feedback / suggestion" first and open (its form below), "Report a complaint" stacked under it',
      await js(`const c = [...document.querySelectorAll('.foodkind label')];
      return c.length === 2 && /Share feedback/.test(c[0].textContent) && /Report a problem/.test(c[1].textContent) && c[1].getBoundingClientRect().top > c[0].getBoundingClientRect().bottom - 1
        && document.querySelector('[name=fkind]:checked').value === 'rate' && !!document.querySelector('#f .stars')`),
    );
    check(
      'tapping Report a complaint opens the complaint form on the same screen',
      await js(`document.querySelector('[name=fkind][value=report]').click(); await new Promise(r => setTimeout(r, 1500));
      return !!document.querySelector('#f .fcats') && document.querySelector('[name=fkind]:checked').value === 'report' && /optional/i.test(document.querySelector('#f').textContent)`),
    );
    await visit('food: rate your meal', '/d/alpha/raise/FOODX?flow=rate', null, '.stars');
    check(
      'the meal defaults to the one by the time of day',
      await js(`const m = await import('/shared.js'); const f = await (await fetch('/api/public/alpha/food')).json();
      const hm = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
      return document.querySelector('#fmeal').value === f.data.meal_now && document.querySelector('[name=dayk]:checked').value === f.data.day_now`),
    );
    await visit('food: report a serious problem', '/d/alpha/raise/FOODX?flow=report', null, '.fcats');
    check(
      '"Something else" shows the feedback-instead hint with Switch to feedback, carrying the text',
      await js(`const f = document.querySelector('#f'); const hidden = document.querySelector('#else').hidden;
      f.querySelector('[name=category][value=other]').click(); f.description.value = 'Too salty today';
      const shown = !document.querySelector('#else').hidden; document.querySelector('#toRate').click(); await new Promise(r => setTimeout(r, 1200));
      return hidden && shown && document.querySelector('[name=fkind]:checked')?.value === 'rate' && !!document.querySelector('#f .stars') && document.querySelector('[name=comment]').value === 'Too salty today'`),
    );
    const foodPng = path.join(TMP, 'food.png');
    fs.writeFileSync(foodPng, Buffer.from(PNG.split(',')[1], 'base64'));
    await visit('food: Report a complaint form', '/d/alpha/raise/FOODX?flow=report', null, '.fcats');
    {
      const { root: r0 } = await send('DOM.getDocument'),
        { nodeId: n0 } = await send('DOM.querySelector', { nodeId: r0.nodeId, selector: 'input.f-food[data-source="gallery"]' });
      await send('DOM.setFileInputFiles', { nodeId: n0, files: [foodPng] });
    }
    check(
      'Report a complaint raises a ticket straight away (same flow as other services, no "send as feedback" detour)',
      await js(`const f = document.querySelector('#f');
      f.location_id.value = f.location_id.options[1].value; f.querySelector('[name=category][value=spoiled]').click(); f.description.value = 'Curd smelled bad ticket';
      f.name.value = 'Ui ticket'; f.email.value = 'ui-ticket@food.example.com'; f.phone.value = '9000055555';
      f.querySelector('button.primary').click(); await new Promise(r => setTimeout(r, 2500));
      return !document.querySelector('dialog.sheet') && document.querySelector('h1').textContent === 'Ticket raised' && !!document.querySelector('.stub .no')`),
    );
    check('the complaint is a ticket', (await q("SELECT count(*)::int n FROM tickets WHERE description LIKE 'Curd smelled bad%'"))[0].n === 1);
    await visit('kitchen dashboard: Feedback & Scores', '/c/food', tok.pavan, '.fsplit .fov');
    check(
      'dashboard: overall + one card per meal, complaints apart, line chart, bars, and the Complaints tab',
      await js(`const ok = document.querySelectorAll('.fsplit .fmeal').length >= 3 && !!document.querySelector('.fcomp .fc-n') && !!document.querySelector('svg.fchart polyline') && document.querySelectorAll('.hbar').length >= 4;
      document.querySelector('.fmeal[data-meal]').click(); await new Promise(r => setTimeout(r, 1500)); const mv = !!document.querySelector('.mv-h') && !!document.querySelector('.mv-sum .sdist') && document.querySelectorAll('.mv-row').length >= 1;
      document.querySelector('#mvb').click(); await new Promise(r => setTimeout(r, 1500)); const backOk = !!document.querySelector('.fsplit');
      document.querySelector('[data-t=complaints]').click(); await new Promise(r => setTimeout(r, 1500)); return ok && mv && backOk && document.querySelectorAll('.tcard').length >= 1`),
    );
    await visit('admin: food settings', '/c/food', tok.asha, '.fsplit');
    check(
      'admin edits the feedback tags: add, remove, reorder, save; the form shows them',
      await js(`document.querySelector('[data-t=settings]').click(); await new Promise(r => setTimeout(r, 1500));
      const before = [...document.querySelectorAll('#tags .tagc')].map(x => x.dataset.tag);
      document.querySelector('#tagnew').value = 'Too spicy'; document.querySelector('#tagaddb').click();
      document.querySelector('#tags .tagc [data-x]').click(); // remove the first
      const last = [...document.querySelectorAll('#tags .tagc')].at(-1); last.querySelector('[data-l]').click(); // Too spicy one step left
      const want = [...document.querySelectorAll('#tags .tagc')].map(x => x.dataset.tag);
      document.querySelector('#fset button.primary').click(); await new Promise(r => setTimeout(r, 1500));
      const got = (await (await fetch('/api/public/alpha/food')).json()).data.chips;
      await fetch('/api/food/settings', { method: 'PUT', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + localStorage.getItem('tok') }, body: JSON.stringify({ chips: before }) });
      return before.length > 2 && want.includes('Too spicy') && !want.includes(before[0]) && want.at(-2) === 'Too spicy' && JSON.stringify(got) === JSON.stringify(want)`),
    );
    await visit('raise form for photo upload', '/d/alpha/raise/ELEC', null, '#f [name=fd_loc_block]');
    const { root } = await send('DOM.getDocument'),
      { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input.f-raise[data-source="gallery"]' });
    await send('DOM.setFileInputFiles', { nodeId, files: [bigFile, HEIC_FILE] });
    await js(`const f = document.querySelector('#f');
      for (let pass = 0; pass < 2; pass++) for (const el of f.querySelectorAll('input[required], select[required], textarea[required]')) {
        if (el.offsetParent === null || el.type === 'file') continue;
        if (el.tagName === 'SELECT') { if (!el.value) { el.value = [...el.options].find(o => o.value && !/^other/i.test(o.value))?.value || ''; el.dispatchEvent(new Event('change', { bubbles: true })); } }
        else if (!el.value) el.value = el.type === 'email' ? 'shrink@example.com' : el.name === 'phone' ? '9000077777' : 'Test value';
      }
      f.requestSubmit();`);
    let raised = false;
    for (let i = 0; i < 60 && !raised; i++) {
      await sleep(250);
      raised = await js(`return !!document.querySelector('.stub .no');`).catch(() => false);
    }
    const up = await q(
      "SELECT a.* FROM attachments a JOIN tickets t ON t.id=a.ticket_id JOIN requestors r ON r.id=t.requestor_id WHERE r.email='shrink@example.com' ORDER BY a.file_name",
    );
    const bigUp = up.find(a => a.file_name === 'phone-photo.jpg'),
      dims = bigUp && jpeg.decode(fs.readFileSync(path.join(UPLOADS, bigUp.storage_key)), { useTArray: true });
    check(
      `a ${(fs.statSync(bigFile).size / 1048576).toFixed(1)} MB phone photo goes up shrunk: JPEG, at most 1920 px, under 1.5 MB`,
      raised && bigUp?.mime_type === 'image/jpeg' && Math.max(dims.width, dims.height) <= 1920 && bigUp.size_bytes < 1.5e6,
      JSON.stringify({ raised, bigUp: bigUp && { size: bigUp.size_bytes, w: dims.width, h: dims.height } }) + errors.join(' | ').slice(0, 200),
    );
    check(
      'a HEIC picked in Chrome goes up as it is and comes back a JPEG',
      up.some(a => a.file_name === 'photo.jpg' && a.mime_type === 'image/jpeg'),
      JSON.stringify(up.map(a => [a.file_name, a.mime_type])),
    );
    // notice board: the card on the campus page, and the team's notice before a ticket
    const examId = (await q("SELECT id FROM services WHERE code='EXAM' AND tenant_id=(SELECT id FROM tenants WHERE slug='alpha')"))[0].id;
    const uiN = (
      await api('/notices', {
        token: tok.asha,
        method: 'POST',
        body: {
          service_id: examId,
          title: 'Hall tickets from Monday',
          body: 'Collect them at the exam cell from Monday.',
          important: true,
          status: 'published',
        },
      })
    ).data;
    await visit('campus page with the notice board', '/d/alpha', null, '.nboard .ntrow');
    check(
      'the notice board shows the notice, important on top, with its team',
      await js(
        `const r = document.querySelector('.nboard .ntrow'); return r.classList.contains('imp') && /Hall tickets from Monday/.test(r.textContent) && /Examination/i.test(r.textContent)`,
      ),
    );
    await api('/notices', {
      token: tok.asha,
      method: 'POST',
      body: { service_id: examId, title: 'Faculty duty roster', body: 'Invigilation duties are out.', audience: 'faculty', status: 'published' },
    });
    await visit('a team picked: "I\'m" is asked first', '/d/alpha/raise/EXAM', null, '#wf');
    check(
      'the "I\'m" step: five choices, no form yet',
      await js(`return document.querySelectorAll('#wf [name=requestor_type]').length === 5 && !document.querySelector('#f')`),
    );
    await visit('a faculty member sees the faculty notice', '/d/alpha/raise/EXAM', null, 'dialog.ngate', 'faculty');
    check(
      'faculty: both notices',
      await js(`const t = document.querySelector('dialog.ngate').textContent; return /Faculty duty roster/.test(t) && /Hall tickets/.test(t)`),
    );
    check(
      'the form opens with "I\'m" already Faculty',
      await js(`document.querySelector('dialog.ngate [data-a=raise]').click(); await new Promise(r => setTimeout(r, 1500));
      return document.querySelector('#f [name=requestor_type]:checked')?.value === 'faculty'`),
    );
    await visit('raising for that team: its notice pops up first', '/d/alpha/raise/EXAM', null, 'dialog.ngate');
    check(
      'the pop-up: the notice, “This answers my question” and “I still need to raise a ticket”',
      await js(`const d = document.querySelector('dialog.ngate');
      return /Hall tickets from Monday/.test(d.textContent) && !/Faculty duty roster/.test(d.textContent) && !!d.querySelector('[data-a=answered]') && !!d.querySelector('[data-a=raise]') && !document.querySelector('#f')`),
    );
    check(
      '“I still need to raise a ticket” opens the form',
      await js(`document.querySelector('dialog.ngate [data-a=raise]').click(); await new Promise(r => setTimeout(r, 1500));
      return !document.querySelector('dialog.ngate') && !!document.querySelector('#f [name=fd_stu_id]')`),
    );
    await js(`const f = document.querySelector('#f');
      for (let pass = 0; pass < 2; pass++) for (const el of f.querySelectorAll('input[required], select[required], textarea[required]')) {
        if (el.offsetParent === null || el.type === 'file') continue;
        if (el.tagName === 'SELECT') { if (!el.value) { el.value = [...el.options].find(o => o.value && !/^other/i.test(o.value))?.value || ''; el.dispatchEvent(new Event('change', { bubbles: true })); } }
        else if (!el.value) el.value = el.type === 'email' ? 'notice-ui@example.com' : el.name === 'phone' ? '9000066001' : 'Notice test';
      }
      f.requestSubmit();`);
    let raisedN = false;
    for (let i = 0; i < 60 && !raisedN; i++) {
      await sleep(250);
      raisedN = await js(`return !!document.querySelector('.stub .no');`).catch(() => false);
    }
    const seenEv = await q(
      "SELECT e.body, e.is_internal FROM ticket_events e JOIN tickets t ON t.id=e.ticket_id JOIN requestors r ON r.id=t.requestor_id WHERE r.email='notice-ui@example.com' AND e.event_type='notice_seen'",
    );
    check(
      'the ticket records that the requester read the notice (staff only), and the notice counts it',
      raisedN &&
        seenEv.length === 1 &&
        seenEv[0].is_internal === 1 &&
        /Hall tickets from Monday/.test(seenEv[0].body) &&
        (await q('SELECT views, raised FROM notices WHERE id=?', uiN.id))[0].raised === 1,
      JSON.stringify({ raisedN, seenEv }) + errors.join(' | ').slice(0, 200),
    );
    await visit('staff Notices page', '/c/notices', tok.pavan, '#main .tabs');
    check(
      'a provider outside the team sees no notices of that team and can post for their own',
      await js(`return !/Hall tickets from Monday/.test(document.querySelector('#main').textContent) && !!document.querySelector('#ntNew')`),
    );
    // canteen screens (the canteen was switched on and opened in the API section)
    await visit('student: canteen menu, no login', '/d/alpha/canteen', null, '.cn-item [data-inc]');
    check(
      'adding an item shows the cart bar',
      await js(
        `document.querySelector('.cn-item [data-inc]').click(); await new Promise(r => setTimeout(r, 200)); const b = document.querySelector('#cnbar'); return !b.hidden && /1 item/.test(b.textContent)`,
      ),
    );
    check(
      'student: the cart asks to verify the email first',
      await js(
        `document.querySelector('#cnbar a').click(); for (let i = 0; i < 30 && !document.querySelector('#cnf [name=email]'); i++) await new Promise(r => setTimeout(r, 200)); return !!document.querySelector('#cnf [name=email]') && /Place order/.test(document.querySelector('#cnf').textContent)`,
      ),
    );
    const co = (await q('SELECT id, view_key FROM canteen_orders ORDER BY created_at LIMIT 1'))[0];
    await visit('student: order page shows the token', `/d/alpha/canteen/o/${co.id}?k=${co.view_key}`, null, '.cn-token b');
    const rcx = (await q("SELECT id, view_key FROM canteen_orders WHERE name='Receipt' ORDER BY created_at DESC LIMIT 1"))[0];
    if (rcx) {
      await visit('student: the live receipt', `/d/alpha/canteen/o/${rcx.id}?k=${rcx.view_key}`, null, '.cn-rc');
      check(
        '…ticking clock, check code, the canteen name in the colour band and the COLLECTED stamp',
        await js(`await new Promise(r => setTimeout(r, 1300)); const t1 = document.querySelector('#rcclock').textContent; await new Promise(r => setTimeout(r, 1100));
        return /^\\d{2}:\\d{2}:\\d{2}$/.test(t1) && document.querySelector('#rcclock').textContent !== t1 && /^\\d{4}$/.test(document.querySelector('.cn-rcbig .mono').textContent) && /Hilltop/.test(document.querySelector('.cn-rcband b').textContent) && !!document.querySelector('.cn-rcstamp')`),
      );
    }
    await visit('student: menu shows category, price and description', '/d/alpha/canteen', null, '.cn-cat h2');
    check(
      '…with filters; "Veg only" and price sorting work',
      await js(`const d = document.querySelector('.cn-item .cn-price'); document.querySelector('[data-f=sort]').click(); await new Promise(r => setTimeout(r, 100));
      const p = [...document.querySelector('.cn-list').querySelectorAll('.cn-item')].map(r => +r.dataset.price); document.querySelector('[data-f=sort]').click();
      return !!d && /₹/.test(d.textContent) && p.every((x, i) => !i || p[i - 1] <= x)`),
    );
    await visit('canteen desk: order board', '/c/canteen', tok.pavan, '.cn-board');
    await api('/canteen/items/' + (await q("SELECT id FROM canteen_items WHERE name='Masala dosa'"))[0].id, {
      token: tok.pavan,
      method: 'PATCH',
      body: { deal_pct: 25, deal_kind: 'flash', deal_minutes: 30 },
    });
    await visit('student: a flash sale pops up with its badge and price', '/d/alpha/canteen', null, '.cn-popup');
    check(
      '…the badge and the struck-out price are on the item',
      await js(`return !!document.querySelector('.cn-deal.flash') && !!document.querySelector('.cn-price s')`),
    );
    await api('/canteen/deals', { token: tok.pavan, method: 'DELETE' });
    await visit('canteen desk again', '/c/canteen', tok.pavan, '[data-t=report]');
    check(
      'canteen reports show the charts',
      await js(`document.querySelector('[data-t=report]').click(); for (let i = 0; i < 30 && !document.querySelector('.cn-donut'); i++) await new Promise(r => setTimeout(r, 200));
      const ok = document.querySelectorAll('.cn-donut svg').length >= 4 && document.querySelectorAll('.cn-chart .cn-hb').length >= 1 && !!document.querySelector('.cn-bars em'); document.querySelector('[data-t=orders]').click(); return ok`),
    );
    await js(`localStorage.clear(); sessionStorage.clear(); localStorage.setItem('tok', ${JSON.stringify(tok.kavya)});`);
    await send('Page.navigate', { url: `${APP}/?t=${Date.now()}#/c/canteen` });
    let posOk = false;
    for (let i = 0; i < 60 && !posOk; i++) {
      await sleep(250);
      posOk = await js(`return !!document.querySelector('.cn-posg')`).catch(() => false);
    }
    check('counter staff land on the Counter (POS)', posOk, await js(`return document.querySelector('#main')?.innerHTML.slice(0, 900)`).catch(e => String(e)));
    const kotBefore = (await q('SELECT coalesce(sum(kot_prints),0)::int n FROM canteen_orders'))[0].n;
    check(
      'a walk-in sale from the screen: tap item, cash, charge → token, change, KOT',
      await js(`window.print = () => {}; HTMLIFrameElement.prototype.focus = () => {};
      document.querySelector('.cn-pb[data-add]').click(); await new Promise(r => setTimeout(r, 100));
      const f = document.querySelector('#posf'); f.tendered.value = '500'; f.tendered.dispatchEvent(new Event('input', { bubbles: true })); const change = /Give change/.test(document.querySelector('#posch').textContent);
      f.requestSubmit(); for (let i = 0; i < 30 && !/token/.test(document.querySelector('#toast').textContent); i++) await new Promise(r => setTimeout(r, 200));
      return change && /sent to the kitchen/.test(document.querySelector('#toast').textContent)`),
    );
    check(
      '…the bill and the KOT both print at the counter',
      !!(await waitFor(async () => (await q('SELECT coalesce(sum(kot_prints),0)::int n FROM canteen_orders'))[0].n > kotBefore, 6000)),
    );
    await visit('super admin: canteen Set up', '/c/canteen', tok.sa, '[data-t]');
    check(
      '…the Set up tab lists staff with one job each, no error',
      await js(`document.querySelector('[data-t=setup]').click(); for (let i = 0; i < 30 && !document.querySelector('#cnset'); i++) await new Promise(r => setTimeout(r, 200));
      return !!document.querySelector('#cnset select[name=job]') && !document.querySelector('#main .err:not(:empty), #main .cn-warn')`),
      await js(`return document.querySelector('#main').innerHTML.slice(0, 700)`),
    );
    for (const t of ['orders', 'counter', 'kitchen', 'menu', 'report'])
      check(
        `…super admin's ${t} tab opens without an error`,
        await js(
          `document.querySelector('[data-t=${t}]').click(); await new Promise(r => setTimeout(r, 1500)); return !document.querySelector('#main p.err, #main .cn-warn')`,
        ),
      );
    await js(`localStorage.clear(); localStorage.setItem('tok', ${JSON.stringify(tok.kavya)});`);
    await send('Page.navigate', { url: `${APP}/?t=${Date.now()}#/c/canteen` });
    for (let i = 0; i < 40 && !(await js(`return !!document.querySelector('.cn-pb[data-add]')`).catch(() => false)); i++) await sleep(250);
    check(
      'counter: categories on the left, items split into Veg and Non-veg',
      await js(`const cats = [...document.querySelectorAll('.cn-poscats [data-cat]')].map(b => b.textContent);
      const snack = document.querySelector('.cn-poscats [data-cat]:not([data-cat=all])'); snack.click(); await new Promise(r => setTimeout(r, 100));
      const heads = [...document.querySelectorAll('#posgrid .cn-pss h3')].map(h => h.className); const veg = [...document.querySelectorAll('#posgrid .cn-pss h3.v + .cn-posg .cn-pb')].every(b => b.classList.contains('v'));
      document.querySelector('.cn-poscats [data-cat=all]').click(); return cats.length >= 2 && /All items/.test(cats[0]) && heads.includes('v') && veg`),
    );
    const ordersBefore = (await q('SELECT count(*)::int n FROM canteen_orders'))[0].n;
    check(
      'walk-in UPI on screen: Charge shows the QR; Cancel makes no order',
      (await js(`window.print = () => {}; window.confirm = () => true;
      document.querySelector('.cn-pb[data-add]').click(); document.querySelector('#posf [name=pm][value=upi]').click(); document.querySelector('#posf').dispatchEvent(new Event('change'));
      document.querySelector('#posf').requestSubmit(); for (let i = 0; i < 30 && !document.querySelector('.cn-upid #upiimg[src^="blob:"]'); i++) await new Promise(r => setTimeout(r, 200));
      const shown = !!document.querySelector('.cn-upid #upiimg[src^="blob:"]'); document.querySelector('.cn-upid button[value=no]').click(); await new Promise(r => setTimeout(r, 600)); return shown && !document.querySelector('.cn-upid')`)) &&
        (await q('SELECT count(*)::int n FROM canteen_orders'))[0].n === ordersBefore,
    );
    check(
      '…Payment received with the UTR: billed, KOT to the kitchen',
      (await js(`document.querySelector('#posf').requestSubmit(); for (let i = 0; i < 30 && !document.querySelector('.cn-upid #upiimg[src^="blob:"]'); i++) await new Promise(r => setTimeout(r, 200));
      document.querySelector('.cn-upid [name=ref]').value = 'WALKIN7788'; document.querySelector('.cn-upid button[value=yes]').click();
      for (let i = 0; i < 30 && !/token/.test(document.querySelector('#toast').textContent); i++) await new Promise(r => setTimeout(r, 200)); return /sent to the kitchen/.test(document.querySelector('#toast').textContent)`)) &&
        (await q("SELECT pay_mode, pay_status, status, bill_no FROM canteen_orders WHERE upi_ref='WALKIN7788'")).some(
          r => r.pay_mode === 'upi' && r.pay_status === 'paid' && r.status === 'accepted' && r.bill_no,
        ),
    );
    // a counter person without "confirm payments": the order shows on the board, but with no Cash received / UPI verified button
    await run(
      `UPDATE canteen_managers SET perms='{"v":2,"f":["pos","print_bill","orders","reject","ready","handover","openclose","stock"]}' WHERE user_id='u-cashier'`,
    );
    const npU = (await api('/public/alpha/canteen/orders', { method: 'POST', body: { device: id.device, name: 'No pay UI', items: [{ id: id.tea, qty: 1 }] } }))
      .data;
    await js(
      `localStorage.clear(); sessionStorage.clear(); sessionStorage.setItem('canteen-go', 'orders'); localStorage.setItem('tok', ${JSON.stringify(tok.kavya)});`,
    );
    await send('Page.navigate', { url: `${APP}/?t=${Date.now()}#/c/canteen` });
    let npOk = false;
    for (let i = 0; i < 40 && !npOk; i++) {
      await sleep(250);
      npOk = await js(`return !!document.querySelector('.cn-om[data-tk="${npU?.token_no}"]')`).catch(() => false);
    }
    check(
      '…without "confirm payments" the order shows with no Cash received / UPI verified button (Reject stays)',
      npOk &&
        true ===
          (await js(
            `document.querySelector('.cn-om[data-tk="${npU?.token_no}"]').click(); const c = document.querySelector('dialog.cn-odlg .cn-oc'); const r = !!c && !c.querySelector('[data-a=accepted]') && !!c.querySelector('[data-a=rejected]'); document.querySelector('dialog.cn-odlg')?.close(); return r`,
          )),
    );
    await run(`UPDATE canteen_managers SET perms=NULL WHERE user_id='u-cashier'`);
    if (npU?.id) await api(`/canteen/orders/${npU.id}/rejected`, { token: tok.pavan, method: 'POST', body: { reason: 'UI test order' } });
    await js(`localStorage.clear(); localStorage.setItem('tok', ${JSON.stringify(tok.owner)});`);
    await send('Page.navigate', { url: `${APP}/?t=${Date.now()}#/c/canteen` });
    let ownOk = false;
    for (let i = 0; i < 40 && !ownOk; i++) {
      await sleep(250);
      ownOk = await js(`return !!document.querySelector('.cn-donut') && !document.querySelector('[data-t=counter], [data-t=orders], [data-t=menu]')`).catch(
        () => false,
      );
    }
    check('the owner lands on the reports, with no counter, orders or menu tabs', ownOk);
    await js(`localStorage.clear(); localStorage.setItem('tok', ${JSON.stringify(tok.store)});`);
    await send('Page.navigate', { url: `${APP}/?t=${Date.now()}#/c/inventory` });
    let invOk = false;
    for (let i = 0; i < 40 && !invOk; i++) {
      await sleep(250);
      invOk = await js(`return !!document.querySelector('.cn-inv') && !document.querySelector('[data-t]')`).catch(() => false);
    }
    check('#/c/inventory: inventory staff see only the inventory', invOk);
    check(
      '…searching finds rice',
      await js(
        `const q = document.querySelector('#invq'); q.value = 'rice'; q.dispatchEvent(new Event('input')); return [...document.querySelectorAll('.cn-inv')].filter(r => !r.hidden).length === 1`,
      ),
    );
    check(
      'stock is grouped by category, and the Categories window lists them',
      await js(`const q = document.querySelector('#invq'); q.value = ''; q.dispatchEvent(new Event('input'));
      const groups = [...document.querySelectorAll('.cn-invg summary b')].map(b => b.textContent); document.querySelector('#invcats').click(); await new Promise(r => setTimeout(r, 300));
      const rows = document.querySelectorAll('dialog .cn-icr').length; document.querySelector('dialog')?.close(); return groups.includes('Grains') && rows >= 1`),
    );
    check(
      'inventory: Upload stock and a Download window with the stock list, history, Excel template and sample',
      true ===
        (await js(`const dl = document.querySelector('#invdl'), up = document.querySelector('#invup'); if (!dl || !up) return 'no buttons';
      dl.click(); await new Promise(r => setTimeout(r, 300)); let d = document.querySelector('dialog[open]'); const ks = [...d.querySelectorAll('[data-ivdl]')].map(b => b.dataset.ivdl).join(), dates = !!d.querySelector('input[type=date][name=from]'); d.close();
      up.click(); await new Promise(r => setTimeout(r, 300)); d = document.querySelector('dialog[open]'); const file = !!d?.querySelector('input[type=file][accept*=".xlsx"]') && !!d.querySelector('[data-iudl=template]') && /can't hold dropdowns/.test(d.textContent);
      const csv = 'Category,Item,Unit,Stock now,Minimum level,Cost per unit (₹)\\nGrains,Rice,kg,1,10,50\\nGrains,Rice,kg,1,10,50\\n', dt = new DataTransfer(); dt.items.add(new File([csv], 's.csv', { type: 'text/csv' }));
      const inp = d.querySelector('input[type=file]'); inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true }));
      for (let i = 0; i < 30 && !d.querySelector('.iu-tab'); i++) await new Promise(r => setTimeout(r, 200));
      const rows = [...d.querySelectorAll('.iu-tab tbody tr')].map(r => r.className).join(); d.close();
      return ks === 'stock,history,template,sample' && dates && file && rows === 'iu-update,iu-refused' ? true : ks + ' ' + dates + ' ' + file + ' ' + rows`)),
    );
    // a phone (390 px; with mobile on, innerWidth grows with anything too wide, so compare with 390): no sideways scroll
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    check(
      'on a phone: the Download window (dates included) and the upload preview fit, no sideways scroll',
      true ===
        (await js(`await new Promise(r => setTimeout(r, 300));
      const fits = d => [...d.querySelectorAll('input, button, table')].every(x => x.getBoundingClientRect().right <= d.getBoundingClientRect().right + 1);
      document.querySelector('#invdl').click(); await new Promise(r => setTimeout(r, 300)); let d = document.querySelector('dialog[open]'); const dl = fits(d); d.close();
      document.querySelector('#invup').click(); await new Promise(r => setTimeout(r, 300)); d = document.querySelector('dialog[open]');
      const csv = 'Category,Item,Unit,Stock now,Minimum level,Cost per unit (₹)\\nGrains,Rice,kg,1,10,50\\nGrains,Rice,kg,1,10,50\\n', dt = new DataTransfer(); dt.items.add(new File([csv], 's.csv', { type: 'text/csv' }));
      const inp = d.querySelector('input[type=file]'); inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true }));
      for (let i = 0; i < 30 && !d.querySelector('.iu-tab'); i++) await new Promise(r => setTimeout(r, 200));
      const up = !!d.querySelector('.iu-tab') && fits(d) && d.scrollWidth <= d.clientWidth + 1; d.close();
      const page = document.documentElement.scrollWidth <= 390 && innerWidth <= 390; return dl && up && page ? true : { dl, up, page, sw: document.documentElement.scrollWidth }`)),
    );
    await visit('super admin: Tenants on a phone', '/c/tenants', tok.sa, '[data-feat]');
    check(
      '…each campus shows with its Features button (the table is not hidden on a phone), no sideways scroll',
      await js(
        `const b = document.querySelector('[data-feat]'); return !!b.offsetParent && b.getBoundingClientRect().height >= 44 && document.documentElement.scrollWidth <= 390 && innerWidth <= 390`,
      ),
    );
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await visit('super admin: Set up with search and features', '/c/canteen', tok.sa, '[data-t]');
    check(
      "…searching people and opening a person's features",
      await js(`document.querySelector('[data-t=setup]').click(); for (let i = 0; i < 30 && !document.querySelector('#stq'); i++) await new Promise(r => setTimeout(r, 200));
      const q = document.querySelector('#stq'); q.value = 'kavya'; q.dispatchEvent(new Event('input')); const shown = [...document.querySelectorAll('[data-row]')].filter(r => !r.hidden);
      return shown.length === 1 && shown[0].querySelectorAll('.cn-feat [data-f]').length === 29`),
    );
    check(
      "…the Features are in groups with headings, and a group's All tick ticks its boxes",
      true ===
        (await js(`const row = [...document.querySelectorAll('[data-row]')].find(r => !r.hidden); row.querySelector('.cn-feat').open = true;
      const heads = [...row.querySelectorAll('.cn-fgh b')].map(b => b.textContent), g = row.querySelector('[data-grp=Inventory]'), all = g.querySelector('[data-fall]');
      all.checked = true; all.dispatchEvent(new Event('change')); const on = [...g.querySelectorAll('[data-f]')].every(c => c.checked), sum = row.querySelector('[data-fsum]').textContent;
      all.checked = false; all.dispatchEvent(new Event('change')); const off = [...g.querySelectorAll('[data-f]')].every(c => !c.checked);
      row.querySelector('[data-reset]').click(); const back = row.querySelector('[data-fsum]').textContent;
      return ['Counter', 'Orders', 'Kitchen', 'Menu', 'Settings', 'Reports', 'Inventory'].every(h => heads.includes(h)) && on && off && /custom · \\d+ of 29/.test(sum) && back === "the job's defaults"`)),
    );
    await visit('kitchen staff land straight on the KOT screen', '/c/canteen', tok.lata, '.cn-kh');
    check('…with no other canteen tabs', await js(`return !document.querySelector('[data-t=orders]') && !document.querySelector('[data-t=menu]')`));
    check('…and no role switcher for a one-role person', await js(`return !document.querySelector('.cn-roles, [data-role]')`));
    await visit('Kitchen + Inventory: a role switcher', '/c/canteen', tok.mira, '.cn-roles [data-role]');
    check(
      '…with exactly Kitchen and Inventory, Kitchen first and pressed, its KOT screen shown',
      await js(
        `const b = [...document.querySelectorAll('[data-role]')]; return b.map(x => x.dataset.role).join() === 'kitchen,inventory' && b[0].getAttribute('aria-pressed') === 'true' && b[0].offsetHeight >= 44 && !!document.querySelector('.cn-kh')`,
      ),
    );
    check(
      '…Inventory shows the inventory and hides the kitchen',
      true ===
        (await js(`document.querySelector('[data-role=inventory]').click(); for (let i = 0; i < 30 && !document.querySelector('.cn-inv, .cn-invg, .card.empty'); i++) await new Promise(r => setTimeout(r, 200));
      return !!document.querySelector('.cn-inv, .card.empty') && !document.querySelector('.cn-kh') && document.querySelector('[data-role=inventory]').getAttribute('aria-pressed') === 'true'`)),
    );
    await send('Page.navigate', { url: `${APP}/?t=${Date.now()}#/c/canteen` });
    let keep = false;
    for (let i = 0; i < 40 && !keep; i++) {
      await sleep(250);
      keep = await js(
        `return !!document.querySelector('.cn-inv') && !document.querySelector('.cn-kh') && document.querySelector('[data-role=inventory]')?.getAttribute('aria-pressed') === 'true'`,
      ).catch(() => false);
    }
    check('…a reload keeps Inventory', keep && !errors.length, errors.join(' | ').slice(0, 200));
    await send('Emulation.setDeviceMetricsOverride', { width: 375, height: 800, deviceScaleFactor: 1, mobile: true });
    check(
      '…the switcher fits a phone (no sideways scroll)',
      await js(
        `await new Promise(r => setTimeout(r, 300)); return document.documentElement.scrollWidth <= window.innerWidth && document.querySelector('.cn-roles').getBoundingClientRect().right <= window.innerWidth`,
      ),
    );
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await visit('counter staff: no role switcher', '/c/canteen', tok.kavya, '[data-t=counter]');
    check('…none', await js(`return !document.querySelector('.cn-roles')`));
    await visit('super admin: Set up shows "Also works as"', '/c/canteen', tok.sa, '[data-t]');
    check(
      "…ticks under a person's job (Inventory ticked for Mira, her own job hidden), Kitchen + Inventory in her line; ticking resets her features",
      true ===
        (await js(`document.querySelector('[data-t=setup]').click(); for (let i = 0; i < 30 && !document.querySelector('#stq'); i++) await new Promise(r => setTimeout(r, 200));
      const row = document.querySelector('[data-row=u-chef]'), al = row.querySelector('.cn-also'), inv = al.querySelector('[data-also=inventory]'), kit = al.querySelector('[data-also=kitchen]');
      const ok1 = !al.hidden && inv.checked && kit.closest('label').hidden && al.querySelectorAll('[data-also]').length === 5 && row.querySelector('[data-rsum]').textContent === 'Kitchen + Inventory';
      inv.checked = false; inv.dispatchEvent(new Event('change')); const off = !row.querySelector('[data-f=inv_use]').checked && row.querySelector('[data-f=kitchen]').checked && row.querySelector('[data-rsum]').textContent === '';
      inv.checked = true; inv.dispatchEvent(new Event('change')); const on = row.querySelector('[data-f=inv_use]').checked && row.querySelector('[data-fsum]').textContent === "the job's defaults";
      document.querySelector('[data-sf=inventory]').click(); const filt = !row.hidden; document.querySelector('[data-sf=""]').click();
      const none = [...document.querySelectorAll('[data-row]')].find(r => !r.querySelector('[name=job]').value);
      return ok1 && off && on && filt && (!none || none.querySelector('.cn-also').hidden)`)),
    );
    check(
      'the Kitchen (KOT) tab opens for the manager',
      await js(
        `document.querySelector('[data-t=kitchen]').click(); for (let i = 0; i < 20 && !document.querySelector('.cn-kh'); i++) await new Promise(r => setTimeout(r, 200)); const ok = !!document.querySelector('.cn-kh'); document.querySelector('[data-t=orders]')?.click(); return ok`,
      ),
    );
    // menu upload in the real dialog: choose the sample → columns guessed → preview → Import (last of the canteen screens: it adds 29 items to Alpha). `true ===`: a script that throws comes back as {}
    await visit('canteen desk for the menu upload', '/c/canteen', tok.pavan, '[data-t=menu]');
    const sampleCsv = fs.readFileSync(path.join(ROOT, 'test/fixtures/canteen-menu-sample.csv'), 'utf8');
    check(
      'the Menu tab shows Upload menu for the manager',
      true ===
        (await js(
          `document.querySelector('[data-t=menu]').click(); for (let i = 0; i < 30 && !document.querySelector('#upmenu'); i++) await new Promise(r => setTimeout(r, 200)); return !!document.querySelector('#upmenu')`,
        )),
    );
    check(
      '…the dialog opens with a file picker and the three downloads',
      true ===
        (await js(`document.querySelector('#upmenu').click(); await new Promise(r => setTimeout(r, 300)); const d = document.querySelector('dialog[open]');
      return !!d?.querySelector('input[type=file][accept*=".xlsx"]') && !!d.querySelector('[data-dl=template]') && !!d.querySelector('[data-dl=sample]') && /current menu/i.test(d.querySelector('[data-dl=current]')?.textContent || '')`)),
    );
    const uiNames = (await q("SELECT i.name FROM canteen_items i JOIN tenants t ON t.id=i.tenant_id WHERE t.slug='alpha' AND i.active=1")).map(r =>
      r.name.trim().replace(/\s+/g, ' ').toLowerCase(),
    );
    const uiSame = [
        ...new Set(
          sampleCsv
            .replace(/^\ufeff/, '')
            .trim()
            .split(/\r?\n/)
            .slice(1)
            .map(l => l.split(',')[1].toLowerCase()),
        ),
      ].filter(n => uiNames.includes(n)).length,
      uiAdd = 29 - uiSame; // names already on Alpha's menu are updates
    check(
      '…choosing the sample shows the mapping step with name and price guessed',
      true ===
        (await js(`const inp = document.querySelector('dialog[open] input[type=file]'), dt = new DataTransfer();
      dt.items.add(new File([${JSON.stringify(sampleCsv)}], 'canteen-menu-sample.csv', { type: 'text/csv' })); inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true }));
      for (let i = 0; i < 30 && !document.querySelector('dialog[open] select[data-map=name]'); i++) await new Promise(r => setTimeout(r, 200));
      const s = f => document.querySelector('dialog[open] select[data-map=' + f + ']'); return !!s('name') && s('name').selectedOptions[0].textContent.trim() === 'name' && s('price').selectedOptions[0].textContent.trim() === 'price'`)),
    );
    check(
      '…Preview counts what will happen, nothing saved yet',
      true ===
        (await js(`document.querySelector('dialog[open] #mugo').click(); for (let i = 0; i < 30 && !document.querySelector('dialog[open] .mu-sum'); i++) await new Promise(r => setTimeout(r, 200));
      const t = document.querySelector('dialog[open] .mu-sum')?.textContent || ''; return new RegExp('${uiAdd}\\\\s*to add', 'i').test(t) && new RegExp('${uiSame}\\\\s*to update', 'i').test(t)`)) &&
        !(await q("SELECT 1 FROM canteen_items i JOIN tenants t ON t.id=i.tenant_id WHERE t.slug='alpha' AND i.name='Gulab Jamun (2 pcs)'")).length,
    );
    check(
      '…Import adds the items to the list',
      true ===
        (await js(`document.querySelector('dialog[open] #mugo').click(); for (let i = 0; i < 40 && !/Gulab Jamun/.test(document.querySelector('#main').textContent); i++) await new Promise(r => setTimeout(r, 200));
      return !document.querySelector('dialog[open]') && /Gulab Jamun/.test(document.querySelector('#main').textContent) && /Added ${uiAdd}, updated ${uiSame}/.test(document.querySelector('#toast').textContent)`)) &&
        (await q("SELECT count(*)::int n FROM canteen_items i JOIN tenants t ON t.id=i.tenant_id WHERE t.slug='alpha' AND i.name='Gulab Jamun (2 pcs)'"))[0]
          .n === 1,
    );
    check('the Canteen tab is in the desk header', await js(`return !!document.querySelector('header nav a[href="#/c/canteen"]')`));
    // Leads: a tele-caller lands on To call, opens a lead, logs a call; the admin's team view, set up, reports, search; a phone
    await visit('a tele-caller (no ticket team) lands straight on Leads: To call', '/c', tok.ravi, '.ld-card');
    check(
      '…only Leads in the header, no ticket tabs or tab bar',
      await js(
        `const n = [...document.querySelectorAll('header nav a')].map(a => a.getAttribute('href')); return n.length === 1 && n[0] === '#/c/leads' && document.querySelector('.bnav').hidden`,
      ),
    );
    check(
      '…a lead opens with Call, WhatsApp and the six ways a call can go',
      await js(`document.querySelector('.ld-card .ld-sub').click(); for (let i = 0; i < 20 && !document.querySelector('dialog .ld-oc'); i++) await new Promise(r => setTimeout(r, 200));
      const d = document.querySelector('dialog'), ok = !!d?.querySelector('a[href^="tel:+91"]') && !!d.querySelector('a[href^="https://wa.me/91"]') && d.querySelectorAll('[name=outcome]').length === 6; d?.close(); return ok`),
    );
    check(
      '…"Asked to call back" with a quick time, saved from the screen',
      (await js(`await new Promise(r => setTimeout(r, 300)); document.querySelector('.ld-card [data-log]').click(); for (let i = 0; i < 20 && !document.querySelector('dialog .ld-oc'); i++) await new Promise(r => setTimeout(r, 200));
      const d = document.querySelector('dialog'); d.querySelector('[name=outcome][value=callback]').click(); d.querySelector('[data-qk]').click(); d.querySelector('#ldnote').value = 'from the screen'; d.querySelector('button[value=ok]').click();
      for (let i = 0; i < 25 && document.querySelector('dialog'); i++) await new Promise(r => setTimeout(r, 200)); return !document.querySelector('dialog') && /Call saved/.test(document.querySelector('#toast').textContent)`)) &&
        (await q("SELECT count(*)::int n FROM lead_events WHERE kind='call' AND body='from the screen'"))[0].n === 1,
    );
    check('…no script errors on the Leads screens', !errors.length, errors.join(' | ').slice(0, 200));
    await visit('campus admin: Leads with every tele-caller', '/c/leads', tok.asha, '.ld-bar #ldcf');
    check('…Leads is in the desk header while it is on', await js(`return !!document.querySelector('header nav a[href="#/c/leads"]')`));
    // Appointments (OAMS): off until the campus turns it on; then in the header for a campus admin, unless their feature is off
    check('…no Appointments in the header while the campus has it off', await js(`return !document.querySelector('header nav a[href="#/c/appointments"]')`));
    const apOn = (await q("SELECT features_on FROM tenants WHERE slug='alpha'"))[0].features_on,
      ashaOff = (await q("SELECT perm_off FROM users WHERE email='asha@example.com'"))[0].perm_off;
    await q("UPDATE tenants SET features_on=? WHERE slug='alpha'", JSON.stringify([...JSON.parse(apOn || '[]'), 'appointments']));
    await visit('campus admin: Appointments opens the OAMS app', '/c/appointments', tok.asha, '#oamsCopy');
    check(
      '…Appointments is in the desk header and opens OAMS in a new tab',
      await js(`const a = document.querySelector('#main a.btn.primary');
      return !!document.querySelector('header nav a[href="#/c/appointments"]') && a?.href === 'https://stmarys-oams.supercxo.ai/login' && a.target === '_blank' && a.rel === 'noopener'`),
    );
    await visit('provider: no Appointments, a typed link goes Home', '/c/appointments', tok.pavan, '.tcard');
    check('…provider is sent Home without the item', await js(`return location.hash === '#/c' && !document.querySelector('a[href="#/c/appointments"]')`));
    await q("UPDATE users SET perm_off=? WHERE email='asha@example.com'", JSON.stringify([...JSON.parse(ashaOff || '[]'), 'appointments']));
    await visit('campus admin with Appointments turned off', '/c/appointments', tok.asha, 'header nav');
    check('…is sent Home without the Appointments item', await js(`return location.hash === '#/c' && !document.querySelector('a[href="#/c/appointments"]')`));
    await q("UPDATE users SET perm_off=? WHERE email='asha@example.com'", ashaOff);
    await q("UPDATE tenants SET features_on=? WHERE slug='alpha'", apOn);
    check(
      '…Set up shows the link, the key (hidden until Show), the tele-callers and the CSV import',
      await js(`document.querySelector('[data-t=setup]').click(); for (let i = 0; i < 25 && !document.querySelector('#ldimp'); i++) await new Promise(r => setTimeout(r, 200));
      return /\\/api\\/leads\\/in\\/alpha$/.test(document.querySelector('#ldlink')?.textContent || '') && document.querySelector('#ldkey').classList.contains('ld-mask') && !!document.querySelector('#ldset [name=caller]:checked')`),
    );
    check(
      '…the key is not shown in plain in the example command or the Meta link, but Copy copies it whole',
      await js(`const k = document.querySelector('#ldkey').textContent, c = document.querySelector('#ldcurl'), m = document.querySelector('#ldmeta');
      return k.length > 20 && !c.textContent.includes(k) && !m.textContent.includes(k) && c.dataset.full.includes(k) && m.dataset.full.endsWith(k)`),
    );
    check(
      '…the sample checker reads a bot delivery',
      await js(`document.querySelector('#ldsample').value = '{"waId":"919811111111","senderName":"Screen Test","text":"hi"}'; document.querySelector('#ldparse').click();
      for (let i = 0; i < 20 && !document.querySelector('#ldparsed table'); i++) await new Promise(r => setTimeout(r, 200)); return /\\+91 98111 11111/.test(document.querySelector('#ldparsed').textContent)`),
    );
    check(
      '…Reports show the numbers and a row per tele-caller',
      await js(
        `document.querySelector('[data-t=report]').click(); for (let i = 0; i < 25 && !document.querySelector('.ld-tab'); i++) await new Promise(r => setTimeout(r, 200)); return !!document.querySelector('.kpis2 .kpi2') && !!document.querySelector('.ld-tab .rtable tbody tr')`,
      ),
    );
    check(
      '…All leads lists and searches',
      await js(`document.querySelector('[data-t=all]').click(); for (let i = 0; i < 25 && !document.querySelector('.ld-row'); i++) await new Promise(r => setTimeout(r, 200));
      const s = document.querySelector('#ldq'); s.value = 'Rao'; s.dispatchEvent(new Event('input')); await new Promise(r => setTimeout(r, 1200)); return document.querySelectorAll('.ld-row').length === 1`),
    );
    check('…no script errors on the admin Leads screens', !errors.length, errors.join(' | ').slice(0, 200));
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await visit('a tele-caller on a phone', '/c/leads', tok.ravi, '.ld-card');
    check('…the list fits the phone (no sideways scrolling)', await js(`return document.documentElement.scrollWidth <= innerWidth + 1`));
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await api('/notices/' + uiN.id, { token: tok.asha, method: 'DELETE' });
    ws.close();
  } finally {
    chrome.kill();
    await sleep(400);
    fs.rmSync(prof, { recursive: true, force: true });
  }
}
