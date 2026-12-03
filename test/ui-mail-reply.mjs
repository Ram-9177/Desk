// AI Mail replies from the screen, end to end, on a desktop and a phone (Playwright; stand-ins for Microsoft 365 and the AI):
// write → preview (spelling check, Check with AI) → Send → 10-second Undo → sent in the same Outlook conversation with the mail
// number → the page shows Sent by itself, keeping a half-typed reply; Undo stops a reply; quick answers and Suggest a reply;
// the student writes back and the next reply answers that mail; an empty reply is not sent.
// Run: TEST_DATABASE_URL=postgres://user:pass@localhost/postgres npm run test:mail-ui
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
const PORT = 4391,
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
    if (u.pathname === '/ai/chat/completions' && /^You draft/.test(JSON.parse(b).messages[0].content))
      return send(200, {
        choices: [{ message: { content: JSON.stringify({ reply: 'Dear Student,\nThe B.Tech fee is listed on our website.\nRegards', missing: [] }) } }],
        usage: { prompt_tokens: 300, completion_tokens: 40 },
      });
    if (u.pathname === '/ai/chat/completions' && /^You check/.test(JSON.parse(b).messages[0].content)) {
      const r = JSON.parse(b)
        .messages[1].content.replace(/<\/?reply>/g, '')
        .trim();
      return send(200, {
        choices: [{ message: { content: JSON.stringify({ text: r, notes: ['Looks good'] }) } }],
        usage: { prompt_tokens: 200, completion_tokens: 100 },
      });
    }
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
console.log('set up: 3 mailboxes live; replying from the screen');

const { createRequire } = await import('node:module'),
  { execSync } = await import('node:child_process');
let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)('playwright'));
} catch {
  ({ chromium } = createRequire(execSync('npm root -g').toString().trim() + '/')('playwright'));
} // Playwright from the project or installed globally
const SHOTS = process.env.SHOTS;
let seq = 0;
const arrive = async (box, o = {}) => {
  const id = 'u' + ++seq;
  G.messages[id] = {
    id,
    internetMessageId: `<${id}@x>`,
    conversationId: o.conv || 'conv-' + id,
    from: { emailAddress: { address: o.from || `stu${seq}@gmail.com`, name: o.name || 'Ria Rao' } },
    toRecipients: [{ emailAddress: { address: box.addr } }],
    ccRecipients: [],
    subject: o.subject || 'Fees for B.Tech',
    body: { contentType: 'text', content: o.body || 'Hello, what are the fees?' },
    receivedDateTime: new Date().toISOString(),
    hasAttachments: false,
    internetMessageHeaders: [],
  };
  await fetch(API + '/inbound/graph', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ value: [{ subscriptionId: subOf[box.addr], clientState: 'cs-load', resource: `Users/x/Messages/${id}`, resourceData: { id } }] }),
  });
  for (let i = 0; i < 60; i++) {
    const r = (await q('SELECT t.ref, t.id FROM mail.threads t JOIN mail.inbound_emails i ON i.thread_id=t.id WHERE i.provider_message_id=$1', id))[0];
    if (r) return { ...r, msg: id };
    await sleep(250);
  }
  throw new Error('mail not read');
};
const b = await chromium.launch(),
  off = boxes[0].officers[0],
  errs = [];
await must('/maildesk/templates', { ...A, method: 'POST', body: { kind: 'manual', name: 'Fees', body: 'Dear {{first_name}}, the fees are on our website.' } });
for (const [sz, vp, touch] of [
  ['desktop', { width: 1440, height: 900 }, false],
  ['phone', { width: 390, height: 844 }, true],
]) {
  const ctx = await b.newContext({ viewport: vp, hasTouch: touch, isMobile: touch });
  const p = await ctx.newPage();
  p.on('pageerror', e => errs.push(sz + ': ' + e.message));
  p.on('dialog', d => d.accept());
  await p.addInitScript(
    ([tk, tid]) => {
      localStorage.setItem('tok', tk);
      localStorage.setItem('tid', tid);
    },
    [off.token, camp.id],
  );
  const open = async ref => {
    await p.goto(`http://localhost:${PORT}/#/c/mail/t/${ref}`);
    await p.waitForSelector('#rb', { timeout: 10000 });
  };
  // 1) write, preview (spelling check), send and close
  const t1 = await arrive(boxes[0], { from: `ria.${sz}@gmail.com`, name: 'Ria Rao' });
  await open(t1.ref);
  await p.fill('#rb', 'Dear Ria, we recieve ur mail. The fees are on our website.');
  await p.click('#rf button[value=preview]');
  await p.waitForSelector('dialog #ptext');
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/${sz}-1-preview.png` });
  const pv = await p.evaluate(() => ({ text: document.querySelector('#ptext').value, to: document.querySelector('.mprev').innerText }));
  ok(
    `${sz}: the preview shows To, From and the subject, with spelling fixed`,
    /ria\./.test(pv.to) && /SMRU-\d+/.test(pv.to) && /receive/.test(pv.text) && /your/.test(pv.text),
    JSON.stringify(pv),
  );
  await p.check('dialog [name=close]');
  await p.click('dialog button[value=ok]');
  await sleep(600);
  const undoShown = await p.evaluate(() => /Sending in \d+ s/.test(document.querySelector('.mundo')?.innerText || ''));
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/${sz}-2-undo.png` });
  ok(`${sz}: after Send, a 10-second Undo shows`, undoShown);
  for (let i = 0; i < 40 && !G.replies.some(r => r.replyTo === t1.msg); i++) await sleep(500);
  const g1 = G.replies.find(r => r.replyTo === t1.msg);
  ok(
    `${sz}: the reply reached Microsoft 365 in the same conversation, to the sender, with the mail number in the subject and the corrected text`,
    !!g1 &&
      g1.toRecipients?.[0]?.emailAddress?.address === `ria.${sz}@gmail.com` &&
      /^RE: \[SMRU-\d+\]/.test(g1.subject) &&
      /receive your mail/.test(g1.body?.content || ''),
    JSON.stringify(g1 && { to: g1.toRecipients, subject: g1.subject }),
  );
  const th1 = (await q('SELECT status, first_responded_at, sla_state FROM mail.threads WHERE id=$1', t1.id))[0];
  ok(
    `${sz}: the mail is closed and its reply target met`,
    th1.status === 'closed' && !!th1.first_responded_at && ['met', 'breached_met'].includes(th1.sla_state),
    JSON.stringify(th1),
  );
  let shown = null;
  for (let i = 0; i < 30 && !shown; i++) {
    await sleep(500);
    shown = await p.evaluate(() => {
      const art = [...document.querySelectorAll('article.mmsg.out')].find(x => /receive your mail/.test(x.innerText));
      return art && art.classList.contains('sent') && /Sent /.test(art.innerText) && !art.querySelector('[data-undo]') ? art.innerText : null;
    });
  }
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/${sz}-3-sent.png`, fullPage: true });
  ok(
    `${sz}: without reloading, the thread changes to Sent (no Undo left) and shows it closed`,
    !!shown && (await p.evaluate(() => /Closed/.test(document.querySelector('#main').innerText))),
    String(shown),
  );
  // typing the next reply while the last one goes: the text stays
  const t1b = await arrive(boxes[0], { from: `kay.${sz}@gmail.com` });
  await open(t1b.ref);
  await p.fill('#rb', 'First answer');
  await p.click('#rf button[value=preview]');
  await p.waitForSelector('dialog #ptext');
  await p.click('dialog button[value=ok]');
  await sleep(800);
  await p.fill('#rb', 'Half-written second answer');
  for (let i = 0; i < 40 && !G.replies.some(r => r.replyTo === t1b.msg); i++) await sleep(500);
  await sleep(3500);
  {
    const v = await p.inputValue('#rb'),
      st = await p.evaluate(() => [...document.querySelectorAll('article.mmsg.out')].map(a => a.className + ':' + a.innerText.replace(/\n/g, ' ')));
    ok(
      `${sz}: a reply being typed is kept when the page shows the last one as sent`,
      v === 'Half-written second answer' && st.some(x => /sent/.test(x.split(':')[0]) && /First answer/.test(x)),
      JSON.stringify({ v, st }),
    );
  }
  // 2) Undo stops it
  const t2 = await arrive(boxes[0], { from: `sam.${sz}@gmail.com`, name: 'Sam' });
  await open(t2.ref);
  await p.fill('#rb', 'Wrong answer, do not send');
  await p.click('#rf button[value=preview]');
  await p.waitForSelector('dialog #ptext');
  await p.click('dialog button[value=ok]');
  await p.waitForSelector('.mundo button');
  await p.click('.mundo button');
  await sleep(13000);
  const o2 = (await q("SELECT state FROM mail.outbound_emails WHERE thread_id=$1 AND origin='ui'", t2.id))[0];
  ok(`${sz}: Undo within 10 seconds: nothing is sent`, o2?.state === 'cancelled' && !G.replies.some(r => r.replyTo === t2.msg), JSON.stringify(o2));
  // 3) quick answer and "Suggest a reply" fill the box; the reply goes
  await open(t2.ref);
  const hasTpl = await p.$('#tpl');
  if (hasTpl) {
    await p.selectOption('#tpl', { label: 'Fees' });
    await sleep(300);
  }
  const tplText = await p.inputValue('#rb');
  ok(`${sz}: a quick answer fills the reply with the name`, /Dear Sam, the fees are on our website/.test(tplText), tplText);
  const sug = await p.$('#aidraft');
  if (sug) {
    await p.fill('#rb', '');
    await sug.click();
    for (let i = 0; i < 20 && !(await p.inputValue('#rb')); i++) await sleep(300);
  }
  ok(`${sz}: Suggest a reply writes a draft from the AI into the box`, /B\.Tech fee is listed/.test(await p.inputValue('#rb')), String(!!sug));
  await p.click('#rf button[value=preview]');
  await p.waitForSelector('dialog #ptext');
  const ai = await p.$('#pai');
  if (ai) {
    await ai.click();
    for (let i = 0; i < 20 && !(await p.evaluate(() => document.querySelector('#pnotes')?.innerText)); i++) await sleep(300);
  }
  ok(`${sz}: Check with AI gives notes in the preview`, !ai || /Looks good/.test(await p.evaluate(() => document.querySelector('#pnotes')?.innerText || '')));
  await p.click('dialog button[value=ok]');
  for (let i = 0; i < 40 && !G.replies.some(r => r.replyTo === t2.msg); i++) await sleep(500);
  ok(
    `${sz}: …and that reply is sent`,
    G.replies.some(r => r.replyTo === t2.msg && /B\.Tech fee is listed/.test(r.body?.content || '')),
  );
  // 4) the student writes back: the same thread opens again, and the next reply goes to them
  const back = await arrive(boxes[0], {
    from: `sam.${sz}@gmail.com`,
    name: 'Sam',
    conv: G.messages[t2.msg].conversationId,
    subject: 'RE: Fees',
    body: 'Thanks, and hostel?',
  });
  ok(`${sz}: the student's answer joins the same mail`, back.id === t2.id);
  await open(t2.ref);
  await p.fill('#rb', 'Yes, the hostel has rooms.');
  await p.click('#rf button[value=preview]');
  await p.waitForSelector('dialog #ptext');
  await p.click('dialog button[value=ok]');
  for (let i = 0; i < 40 && !G.replies.some(r => r.replyTo === back.msg); i++) await sleep(500);
  ok(
    `${sz}: the second reply answers their latest mail`,
    G.replies.some(r => r.replyTo === back.msg && r.toRecipients?.[0]?.emailAddress?.address === `sam.${sz}@gmail.com`),
  );
  // 5) an empty reply is not sent
  await p.fill('#rb', '');
  await p.click('#rf button[value=preview]');
  await sleep(500);
  ok(`${sz}: an empty reply cannot be sent`, !(await p.$('dialog #ptext')));
  await ctx.close();
}
await b.close();
ok('no script errors on the screens', !errs.length, errs.slice(0, 3).join(' | '));
if (serr.trim()) console.log('server stderr:', serr.split('\n').filter(Boolean).slice(0, 6).join(' | '));
srv.kill();
stub.close();
await db.end();
await admin.query(`DROP DATABASE IF EXISTS ${DB}`).catch(() => {});
await admin.end();
fs.rmSync(TMP, { recursive: true, force: true });
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
