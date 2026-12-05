// End-to-end test. Starts ONE Desk on a throwaway Postgres database (created and dropped here; set TEST_DATABASE_URL
// to a server you can CREATE DATABASE on, default postgres://localhost/postgres) and a temp uploads folder (no email flow connected, so
// nothing is sent), runs every role's flow through the API, then loads each screen in headless Chrome
// when one is installed. Run with: npm test
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import pg from 'pg';
import jpeg from 'jpeg-js';
// builds .xlsx files for the menu upload limits

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const PORT = 4397,
  APP = `http://localhost:${PORT}`,
  API = APP + '/api';
export const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'onedesk-e2e-'));
export const UPLOADS = path.join(TMP, 'uploads');
export const ADMIN_URL = process.env.TEST_DATABASE_URL || 'postgres://localhost/postgres',
  DB_NAME = `onedesk_e2e_${process.pid}`;
export const DB_URL = Object.assign(new URL(ADMIN_URL), { pathname: '/' + DB_NAME }).href;
export const admin = new pg.Client({ connectionString: ADMIN_URL });
await admin.connect();
await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME}`);
await admin.query(`CREATE DATABASE ${DB_NAME}`);
pg.types.setTypeParser(20, Number);
export const testDb = new pg.Pool({ connectionString: DB_URL, max: 2 });
const ENV = { NODE_ENV: 'production', JWT_SECRET: 'e2e-' + 'x'.repeat(40), OWNER_EMAIL: '', BCRYPT_COST: '4' }; // the built-in owner is tested on its own below
export const SUPER = { email: 'super@example.com', password: 'SuperSecret123' };
export const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
export const sleep = ms => new Promise(r => setTimeout(r, ms));
// A real zip (stored, not compressed), as Word and Excel files are inside: [[name, text], …]
export const zipOf = files => {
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
export const docxOf = (extra = [], type = DOCX_TYPE) =>
  zipOf([['[Content_Types].xml', officeTypes(type)], ['_rels/.rels', '<Relationships/>'], ['word/document.xml', '<w:document/>'], ...extra]);
export const xlsxOf = (extra = []) => zipOf([['[Content_Types].xml', officeTypes(XLSX_TYPE)], ['xl/workbook.xml', '<workbook/>'], ...extra]);
// A phone camera's JPEG: the picture, and what the phone hides in it: Exif with the orientation (turned), the phone's make
// and a GPS position, a Photoshop/IPTC block, a comment, and a video clip stuck on after the end (a "motion photo")
export const cameraJpeg = (turn = 6) => {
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
export const HIDDEN = ['SECRETPHONE', 'Photoshop', 'GPS-PLACE', 'taken-at-home', 'MOTIONCLIP'],
  hides = b => HIDDEN.some(x => b.includes(Buffer.from(x, 'latin1')));
export const jpgData = b => 'data:image/jpeg;base64,' + b.toString('base64');
export const HEIC_FILE = path.join(ROOT, 'test/fixtures/photo.heic'); // a real HEIC photo, as phone cameras save them

// ---------- tiny harness ----------
export let passed = 0,
  failed = 0,
  section = '';
export const failures = [];
export const sec = s => {
  section = s;
  console.log(`\n== ${s}`);
};
// the run stopped on an error: counted as a failure, with where it happened
export function crashed(e) {
  failed++;
  failures.push(`${section}: test crashed — ${e.stack || e}`);
  console.error('\nTest crashed:', e);
}
export function check(name, cond, detail = '') {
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
export const keyOf = async (slug, no) => {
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
export async function api(p, { method = 'GET', body, token, tenant, raw, bare, ip } = {}) {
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
export const ok = async (name, p, opts) => {
  const r = await api(p, opts);
  check(name, r.status < 400, `${r.status} ${r.error?.message || ''}`);
  return r.data;
};
// expect a specific failure
export const fails = async (name, p, opts, status, msg) => {
  const r = await api(p, opts);
  const good = r.status === status && (!msg || (r.error?.message || '').toLowerCase().includes(msg.toLowerCase()));
  check(name, good, `got ${r.status} ${r.error?.message || JSON.stringify(r.data) || ''}`);
  return r;
};
export const login = async (email, password) => (await api('/auth/login', { method: 'POST', body: { email, password } })).data?.token;
const toPg = sql => {
  let i = 0;
  return sql.replace(/\?/g, () => '$' + ++i);
};
export const q = async (sql, ...a) => (await testDb.query(toPg(sql), a)).rows;
export const run = (sql, ...a) => testDb.query(toPg(sql), a);
export const mailsFor = no =>
  q(`SELECT template_key k, recipient, status, subject, last_error FROM notifications WHERE subject LIKE ? ORDER BY created_at`, `%[${no}]%`);
export const waitFor = async (fn, ms = 4000) => {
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
export let server = null;
export async function start(extra = {}, { expectExit } = {}) {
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
export const stop = () =>
  new Promise(r => {
    if (!server) return r();
    const p = server;
    server = null;
    if (p.exitCode !== null || p.signalCode) return r();
    p.on('exit', () => r());
    p.kill();
  });

// ---------- a stand-in for the Power Automate flow ----------
export const flow = { key: 'test-secret-key-0123456789abcdef', received: [] };
export const flowServer = http.createServer((req, res) => {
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
export const FLOW_URL = `http://localhost:${flowServer.address().port}/flow`;
export const GMAIL = href => `http://localhost:${flowServer.address().port}/url?q=${encodeURIComponent(href)}&source=gmail`;
// A stand-in device voice for the guide: each sentence takes 40 ms, and it refuses ('not-allowed') like a browser that wants
// a tap first. ?tts=ok stands for arriving from the app with a tap (Chrome counts that); a real tap on the page counts too.
export const FAKE_TTS = `(() => {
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

export const T = {},
  ids = {}; // tokens and ids shared across sections
