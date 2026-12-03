// AI Mail under a burst: hundreds of mails reach several mailboxes at once (with repeated notifications, follow-ups in the
// same conversation and senders who write twice) while officers take, reply to and close mail. Microsoft Graph and the AI
// are stand-ins with realistic delays. Then every number is checked: each mail read once, mail numbers unique and gap-free,
// follow-ups in their thread, one auto-reply per sender a day, every reply sent exactly once, no stuck or failed jobs.
// Run: TEST_DATABASE_URL=postgres://user:pass@localhost/postgres npm run test:load-mail [mails]   (default 400)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url))),
  TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'onedesk-mload-'));
const BASE = process.env.TEST_DATABASE_URL || 'postgres://postgres:pg@localhost/postgres',
  DB = 'onedesk_mload',
  DB_URL = BASE.replace(/\/[^/]*$/, '/' + DB);
const N = +(process.argv[2] || 400),
  PORT = 4391,
  API = `http://localhost:${PORT}/api`,
  GRAPH_MS = +(process.env.GRAPH_MS || 120),
  AI_MS = +(process.env.AI_MS || 700);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0;
const ok = (name, c, d = '') => {
  if (!c) failed++;
  console.log(`${c ? '  ✓' : '  ✗'} ${name}${c ? '' : ' — ' + d}`);
};

// ---- stand-ins: Microsoft Graph (mail) and an OpenAI-style AI, each with a delay like the real one ----
const G = { messages: {}, drafts: {}, replies: [], sent: [], subs: [], tagged: 0, aiCalls: 0, aiNow: 0, aiMax: 0 };
const stub = http.createServer((req, res) => {
  let b = '';
  req.on('data', c => (b += c));
  req.on('end', async () => {
    const u = new URL(req.url, 'http://x'),
      send = (s, o) => {
        res.writeHead(s, { 'content-type': 'application/json' });
        res.end(JSON.stringify(o));
      };
    if (u.pathname.endsWith('/oauth2/v2.0/token')) return send(200, { access_token: 'tok', expires_in: 3600 });
    if (u.pathname === '/ai/chat/completions') {
      G.aiCalls++;
      G.aiNow++;
      G.aiMax = Math.max(G.aiMax, G.aiNow);
      await sleep(AI_MS);
      G.aiNow--;
      const txt = JSON.parse(b).messages[1].content;
      return send(200, {
        choices: [
          {
            message: {
              content: JSON.stringify({
                lane: /urgent/i.test(txt) ? 'important' : 'needs_reply',
                category: 'Admissions',
                name: null,
                course: null,
                campus: null,
                post: null,
                urgency: 'normal',
                summary: 'A question',
                confidence: 0.9,
              }),
            },
          },
        ],
        usage: { prompt_tokens: 500, completion_tokens: 60 },
      });
    }
    await sleep(GRAPH_MS);
    if (u.pathname === '/g/subscriptions' && req.method === 'POST') {
      const s = { id: 'sub-' + (G.subs.length + 1), ...JSON.parse(b) };
      G.subs.push(s);
      return send(201, { id: s.id, expirationDateTime: s.expirationDateTime });
    }
    if (u.pathname.startsWith('/g/subscriptions/')) return send(200, {});
    const cr = /^\/g\/users\/([^/]+)\/messages\/([^/]+)\/(createReply|send)$/.exec(u.pathname);
    if (cr && cr[3] === 'createReply') {
      const id = decodeURIComponent(cr[2]);
      if (!G.messages[id]) return send(404, { error: { message: 'not found' } });
      const d = {
        id: 'draft' + Object.keys(G.drafts).length + '-' + Math.random().toString(36).slice(2),
        replyTo: id,
        ...JSON.parse(b).message,
        subject: 'RE: ' + G.messages[id].subject,
        body: { content: '<p>quoted</p>' },
      };
      G.drafts[d.id] = d;
      return send(201, d);
    }
    if (cr && cr[3] === 'send') {
      const d = G.drafts[decodeURIComponent(cr[2])];
      if (!d) return send(404, {});
      G.replies.push(d);
      delete G.drafts[d.id];
      return send(202, {});
    }
    const m = /^\/g\/users\/([^/]+)\/messages\/([^/]+)$/.exec(u.pathname);
    if (m && G.drafts[decodeURIComponent(m[2])] && req.method === 'PATCH') {
      Object.assign(G.drafts[decodeURIComponent(m[2])], JSON.parse(b));
      return send(200, {});
    }
    if (m && G.drafts[decodeURIComponent(m[2])] && req.method === 'DELETE') {
      delete G.drafts[decodeURIComponent(m[2])];
      res.writeHead(204);
      return res.end();
    }
    if (m && req.method === 'PATCH') {
      G.tagged++;
      return send(200, {});
    }
    if (m) {
      const msg = G.messages[decodeURIComponent(m[2])];
      return msg ? send(200, msg) : send(404, { error: { message: 'not found' } });
    }
    if (/\/attachments$/.test(u.pathname)) return send(200, { value: [] });
    if (/^\/g\/users\/[^/]+\/sendMail$/.test(u.pathname)) {
      G.sent.push(JSON.parse(b));
      return send(202, {});
    }
    if (/\/mailFolders\/inbox\/messages$/.test(u.pathname)) return send(200, { value: [] });
    if (/\/mailFolders\/inbox$/.test(u.pathname)) return send(200, { displayName: 'Inbox', totalItemCount: 0, unreadItemCount: 0 });
    send(404, { error: { message: 'stub: ' + u.pathname } });
  });
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));
const STUB = `http://127.0.0.1:${stub.address().port}`;

const admin = new pg.Client({ connectionString: BASE });
await admin.connect();
await admin.query(`DROP DATABASE IF EXISTS ${DB}`);
await admin.query(`CREATE DATABASE ${DB}`);
const db = new pg.Pool({ connectionString: DB_URL }),
  q = async (s, ...a) => (await db.query(s, a)).rows;
let serr = '';
const srv = spawn(process.execPath, ['--no-warnings', path.join(ROOT, 'server.js')], {
  cwd: TMP,
  stdio: ['ignore', 'ignore', 'pipe'],
  env: {
    ...process.env,
    DATABASE_URL: DB_URL,
    PORT: String(PORT),
    UPLOAD_DIR: path.join(TMP, 'up'),
    PROVISION_DIR: path.join(TMP, 'prov'),
    JWT_SECRET: 'x'.repeat(40),
    SUPER_ADMIN_EMAIL: 'super@example.com',
    SUPER_ADMIN_PASSWORD: 'SuperSecret123',
    OWNER_EMAIL: '',
    NODE_ENV: 'production',
    MAIL_ENABLED: 'true',
    GRAPH_BASE: STUB + '/g',
    MS_LOGIN_BASE: STUB,
    MS_TENANT_ID: 'tid',
    MS_CLIENT_ID: 'cid',
    MS_CLIENT_SECRET: 'csecret',
    GRAPH_CLIENT_STATE: 'cs-load',
    MAIL_ALLOW_HTTP_APPS: '1',
    ALLOW_PRIVATE_URLS: '1',
    MAIL_NOTIFY_URL: 'https://desk.example/api/inbound/graph',
  },
});
srv.stderr.on('data', d => {
  serr += d;
});
for (let i = 0; i < 100; i++) {
  await sleep(150);
  try {
    if ((await fetch(API + '/health')).ok) break;
  } catch {
    /* starting */
  }
}

const bad = [],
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
  if (r.status >= 500) bad.push(`${p} ${r.status} ${j.error?.message}`);
  return { status: r.status, data: j.data, error: j.error };
};
const must = async (p, o) => {
  const r = await api(p, o);
  if (r.status >= 400) throw new Error(`${p} ${r.status} ${r.error?.message}`);
  return r.data;
};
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
const login = async (e, p) => {
  const t = (await must('/auth/login', { method: 'POST', body: { email: e, password: p } })).token;
  await db.query('UPDATE users SET must_change_pw=0 WHERE lower(email)=lower($1)', [e]);
  return t;
};

// ---- a campus with three mailboxes, three nodal officers each, an escalation officer, the AI ----
await db.query('UPDATE users SET must_change_pw=0');
const sa = await login('super@example.com', 'SuperSecret123');
const camp = await must('/tenants', { method: 'POST', token: sa, body: { code: 'SMRU', name: 'SMRU', slug: 'smru' } }),
  A = { token: sa, tenant: camp.id };
await must(`/tenants/${camp.id}`, { ...A, method: 'PATCH', body: { features_on: ['mail'] } });
const people = [];
for (let i = 0; i < 10; i++) {
  const u = await must('/users', { ...A, method: 'POST', body: { name: 'Officer ' + i, email: `o${i}@smru.test`, role: 'provider' } });
  people.push({ ...u, token: await login(`o${i}@smru.test`, u.temp_password) });
}
await must('/maildesk/integrations', {
  ...A,
  method: 'POST',
  body: { name: 'AI', baseURL: STUB + '/ai', model: 'm', apiKey: 'sk-load', priority: 1, active: true },
});
const boxes = [];
for (const [k, addr] of ['reach@smru.test', 'admissions@smru.test', 'exams@smru.test'].entries()) {
  const ch = await must('/maildesk/channels', { ...A, method: 'POST', body: { address: addr, display_name: addr.split('@')[0] } });
  const off = [0, 1, 2].map(j => ({ user_id: people[k * 3 + j].id, role: 'nodal' })).concat([{ user_id: people[9].id, role: 'escalation' }]);
  await must(`/maildesk/channels/${ch.id}/officers`, { ...A, method: 'PUT', body: { officers: off } });
  await must(`/maildesk/channels/${ch.id}`, { ...A, method: 'PATCH', body: { mode: 'live' } });
  boxes.push({ ...ch, addr, officers: [0, 1, 2].map(j => people[k * 3 + j]) });
}
for (let i = 0; i < 40 && G.subs.length < 3; i++) await sleep(100);
const subOf = Object.fromEntries(G.subs.map(s => [s.resource.match(/users\/([^/]+)\//)[1], s.id]));
console.log(`set up: 3 mailboxes live, ${N} mails coming; Graph ${GRAPH_MS} ms, AI ${AI_MS} ms a call`);

// ---- the burst: N mails (a fifth are follow-ups in an earlier conversation; 100 senders write more than once) ----
let seq = 0;
const plan = [];
for (let i = 0; i < N; i++) {
  const box = boxes[i % 3],
    follow = i >= 30 && i % 5 === 0 ? plan[i - 30] : null,
    id = 'm' + ++seq;
  const from = follow ? follow.from : `s${i % (N - 100)}@gmail.com`;
  G.messages[id] = {
    id,
    internetMessageId: `<${id}@x>`,
    conversationId: follow ? follow.conv : 'conv-' + id,
    from: { emailAddress: { address: from, name: 'Student ' + i } },
    toRecipients: [{ emailAddress: { address: (follow ? follow.box : box).addr } }],
    ccRecipients: [],
    subject: (follow ? 'RE: ' : '') + (i % 7 === 0 ? 'URGENT ' : '') + 'Question ' + i,
    body: { contentType: 'text', content: 'Hello, a question about fees. Call 98765 43210.' },
    receivedDateTime: new Date().toISOString(),
    hasAttachments: false,
    internetMessageHeaders: [],
  };
  plan.push({ id, from, conv: G.messages[id].conversationId, box: follow ? follow.box : box, follow: !!follow });
}
const T0 = Date.now();
const notes = plan.flatMap(p => [p, p]); // every notification arrives twice, as Graph sometimes does
for (let i = notes.length - 1; i > 0; i--) {
  const j = Math.floor(Math.random() * (i + 1));
  [notes[i], notes[j]] = [notes[j], notes[i]];
}
const batches = [];
for (let i = 0; i < notes.length; i += 10) batches.push(notes.slice(i, i + 10));
await pool(batches, 20, async b => {
  const r = await fetch(API + '/inbound/graph', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      value: b.map(p => ({ subscriptionId: subOf[p.box.addr], clientState: 'cs-load', resource: `Users/x/Messages/${p.id}`, resourceData: { id: p.id } })),
    }),
  });
  if (r.status !== 202) bad.push('webhook ' + r.status);
});
console.log(`notifications accepted in ${Date.now() - T0} ms`);

// ---- officers at work while mail keeps arriving: each takes mail and replies (a third close it) ----
let working = true;
const replied = new Set(),
  claimFights = { won: 0, lost: 0 };
const officer = async o => {
  while (working) {
    const mw = await api('/maildesk/my-work', { token: o.token });
    const open = (mw.data || []).filter(t => !replied.has(t.ref));
    for (const t of open.slice(0, 3)) {
      const c = await api(`/maildesk/threads/${t.ref}/claim`, { token: o.token, method: 'POST', body: {} });
      if (c.status === 409) {
        claimFights.lost++;
        continue;
      }
      if (c.status >= 400) continue;
      claimFights.won++;
      if (replied.has(t.ref)) continue;
      replied.add(t.ref);
      const r = await api(`/maildesk/threads/${t.ref}/reply`, {
        token: o.token,
        method: 'POST',
        body: { body: `Dear student, thank you for writing (${t.ref}).`, close: Math.random() < 0.33 },
      });
      if (r.status >= 400) {
        replied.delete(t.ref);
        bad.push(`reply ${r.status} ${r.error?.message}`);
      }
    }
    await sleep(400);
  }
};
const team = boxes.flatMap(b => b.officers.map(o => officer(o, b)));

// wait until every mail is read (or 15 minutes)
const readCount = async () => (await q('SELECT count(*)::int n FROM mail.inbound_emails'))[0].n;
let lastN = -1,
  lastT = Date.now();
for (;;) {
  const n = await readCount();
  if (n !== lastN) {
    lastN = n;
    lastT = Date.now();
  }
  if (n >= N || Date.now() - lastT > 90e3 || Date.now() - T0 > 15 * 60e3) break;
  await sleep(1000);
}
const readMs = Date.now() - T0;
console.log(
  `read ${lastN}/${N} mails in ${(readMs / 1000).toFixed(1)} s (${(lastN / (readMs / 1000)).toFixed(1)} mails a second; AI calls at once at most ${G.aiMax})`,
);
// let the officers finish, then the undo window and sending
for (let i = 0; i < 60; i++) {
  const open = (await q("SELECT count(*)::int n FROM mail.threads WHERE status='open'"))[0].n;
  if (!open) break;
  await sleep(1000);
}
working = false;
await Promise.all(team);
for (let i = 0; i < 90; i++) {
  const w = (await q("SELECT count(*)::int n FROM mail.outbound_emails WHERE state IN ('queued','sending')"))[0].n;
  if (!w) break;
  await sleep(1000);
}

// ---- the checks ----
const threads = await q('SELECT * FROM mail.threads'),
  inb = await q('SELECT * FROM mail.inbound_emails'),
  out = await q('SELECT * FROM mail.outbound_emails');
ok('no server errors (5xx) and no lost connections', !bad.filter(b => / 5\d\d |network/.test(b)).length, bad.slice(0, 4).join(' | '));
ok(
  'every mail read, once (repeated notifications add nothing)',
  inb.length === N && new Set(inb.map(i => i.provider_message_id)).size === N,
  `${inb.length} rows, ${new Set(inb.map(i => i.provider_message_id)).size} mails`,
);
const firsts = plan.filter(p => !p.follow).length;
ok('one thread per conversation: follow-ups joined their mail', threads.length === firsts, `${threads.length} threads for ${firsts} conversations`);
const nums = threads.map(t => +t.ref.split('-')[1]).sort((a, b) => a - b);
ok(
  'mail numbers SMRU-#### unique and without gaps',
  new Set(threads.map(t => t.ref)).size === threads.length &&
    nums[0] === 1 &&
    nums[nums.length - 1] === threads.length &&
    threads.every(t => /^SMRU-\d{4,}$/.test(t.ref)),
  `max ${nums[nums.length - 1]} for ${threads.length}`,
);
ok(
  'every follow-up is in the thread of its first mail',
  plan
    .filter(p => p.follow)
    .every(p => {
      const a = inb.find(i => i.provider_message_id === p.id),
        f = inb.find(i => i.conversation_id === p.conv && i.provider_message_id !== p.id);
      return a && f && a.thread_id === f.thread_id;
    }),
);
const acks = out.filter(o => o.origin === 'auto_ack' && o.state !== 'cancelled'),
  perSender = {};
for (const a of acks) {
  const t = threads.find(x => x.id === a.thread_id);
  perSender[t.requester_email] = (perSender[t.requester_email] || 0) + 1;
}
ok(
  'at most one auto-reply per sender a day (some senders wrote two new mails)',
  Object.values(perSender).every(n => n <= 1),
  JSON.stringify(
    Object.entries(perSender)
      .filter(([, n]) => n > 1)
      .slice(0, 3),
  ),
);
ok(
  'every thread has a reply target and the right SLA state',
  threads.every(t => t.first_response_due_at && t.sla_state),
);
const ui = out.filter(o => o.origin === 'ui');
ok(
  'every reply an officer sent went out, exactly once',
  ui.length === replied.size && ui.every(o => o.state === 'sent') && G.replies.length + G.sent.length >= ui.length,
  `${ui.length} replies, states ${JSON.stringify(ui.reduce((m, o) => ((m[o.state] = (m[o.state] || 0) + 1), m), {}))}, Graph got ${G.replies.length}`,
);
ok(
  'a mail already answered by an officer has no auto-reply still waiting (it would arrive after the answer)',
  !out.some(a => a.origin === 'auto_ack' && a.state === 'pending_approval' && ui.some(u => u.thread_id === a.thread_id && u.state === 'sent')),
);
ok('no mail got two replies from two officers at once', new Set(ui.map(o => o.thread_id)).size === ui.length);
ok('two officers taking the same mail: one gets it, the other is told', claimFights.won >= replied.size, JSON.stringify(claimFights));
const jobs = await q("SELECT state, kind, last_error FROM mail.jobs WHERE state IN ('queued','running','failed')");
ok('no job left stuck or failed', !jobs.length, JSON.stringify(jobs.slice(0, 3)));
ok('every mail was tagged in Outlook', G.tagged >= N, `${G.tagged}`);
lat.sort((a, b) => a - b);
console.log(
  `requests ${lat.length} · p50 ${lat[Math.floor(lat.length * 0.5)].toFixed(0)} ms · p95 ${lat[Math.floor(lat.length * 0.95)].toFixed(0)} ms · max ${lat[lat.length - 1].toFixed(0)} ms`,
);
if (serr.trim()) console.log('server stderr:', serr.split('\n').filter(Boolean).slice(0, 6).join(' | '));
srv.kill();
stub.close();
await db.end();
await admin.query(`DROP DATABASE IF EXISTS ${DB}`).catch(() => {});
await admin.end();
fs.rmSync(TMP, { recursive: true, force: true });
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
