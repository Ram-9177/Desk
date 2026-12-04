// Leads: enquiries that come in on the campus WhatsApp bot, for tele-callers to call back.
// The WhatsApp bot (WATI, Interakt, AiSensy, Gupshup, Twilio, Meta's own WhatsApp Cloud API or any other) sends each lead
// to the campus's leads link with the campus's leads key. The lead lands on a tele-caller's "To call" list; the tele-caller
// calls, logs what happened and sets the next call. Old leads come in once from a spreadsheet (CSV) exported from the bot.
// A campus admin (or the super admin) switches Leads on, picks the tele-callers (desk providers), imports old leads and
// sees the reports. Tele-callers in no ticket team open straight on Leads and are not ranked in the desk's points.
// Self-contained: own tables, own routes; wired from server.js with one call.
import crypto from 'node:crypto';
import { pool, one, all, run, uid, now, tx, SAME_ORG } from '../../db.js';
import { calendar, addWorking } from '../../lib/sla.js';

await pool.query(`
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS leads_on INT DEFAULT 0;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS leads_key TEXT;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS leads_cfg TEXT;
CREATE TABLE IF NOT EXISTS lead_callers (tenant_id TEXT NOT NULL REFERENCES tenants(id), user_id TEXT NOT NULL REFERENCES users(id), created_at TEXT, PRIMARY KEY (tenant_id, user_id));
CREATE TABLE IF NOT EXISTS leads (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), lead_no INT NOT NULL,
  name TEXT, phone TEXT NOT NULL, email TEXT, course TEXT, city TEXT, message TEXT, source TEXT NOT NULL DEFAULT 'whatsapp', extra TEXT DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','trying','callback','interested','won','lost','invalid')),
  assigned_to TEXT REFERENCES users(id), assigned_at TEXT, due_at TEXT, next_call_at TEXT, attempts INT DEFAULT 0, first_call_at TEXT, last_call_at TEXT,
  last_message_at TEXT, unread INT DEFAULT 0, closed_at TEXT, closed_by TEXT, close_reason TEXT, created_at TEXT, updated_at TEXT, UNIQUE (tenant_id, lead_no));
CREATE INDEX IF NOT EXISTS leads_ph ON leads(tenant_id, phone);
CREATE INDEX IF NOT EXISTS leads_as ON leads(tenant_id, assigned_to, status);
CREATE INDEX IF NOT EXISTS leads_cr ON leads(tenant_id, created_at);
CREATE TABLE IF NOT EXISTS lead_events (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, lead_id TEXT NOT NULL REFERENCES leads(id),
  kind TEXT NOT NULL, outcome TEXT, body TEXT, actor_id TEXT, actor_name TEXT, ext_id TEXT, next_call_at TEXT, created_at TEXT);
CREATE INDEX IF NOT EXISTS le_l ON lead_events(lead_id, created_at);
CREATE INDEX IF NOT EXISTS le_t ON lead_events(tenant_id, kind, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS le_ext ON lead_events(tenant_id, ext_id) WHERE ext_id IS NOT NULL;
`);

export const LEAD_STATUS = {
  new: 'New',
  trying: 'Not reached yet',
  callback: 'Call back',
  interested: 'Interested',
  won: 'Converted',
  lost: 'Not interested',
  invalid: 'Wrong number',
};
export const OUTCOMES = {
  no_answer: 'No answer / busy / switched off',
  callback: 'Asked to call back',
  interested: 'Interested',
  won: 'Converted (joined / paid)',
  lost: 'Not interested',
  invalid: 'Wrong number / not a lead',
};
export const LOST_REASONS = ['Fees too high', 'Joined somewhere else', 'Course not offered', 'Only asking for information', 'Too far / location', 'Other'];
export const OPEN = ['new', 'trying', 'callback', 'interested'],
  CLOSED = ['won', 'lost', 'invalid'];
export const OPEN_SQL = `('new','trying','callback','interested')`;
export const SOURCES = { whatsapp: 'WhatsApp', import: 'Imported', manual: 'Added by hand' };
const CFG = { first_call_min: 60, retry_min: 120, country_code: '91', app_secret: '' }; // first call within 60 working minutes; no answer: try again 2 working hours later
export const MAX_BATCH = 500,
  MAX_IMPORT = 5000,
  MAX_CALLERS = 50,
  MAX_EXTRA = 30;
export const cfgOf = tn => {
  try {
    return { ...CFG, ...JSON.parse(tn.leads_cfg || '{}') };
  } catch {
    return { ...CFG };
  }
};
export const str = (v, max) =>
  String(v ?? '')
    .trim()
    .slice(0, max);
export const json = v => {
  try {
    return JSON.parse(v || '{}') || {};
  } catch {
    return {};
  }
};
const sha = v => crypto.createHash('sha256').update(String(v)).digest();
export const sameKey = (a, b) => !!a && !!b && crypto.timingSafeEqual(sha(a), sha(b)); // equal-length digests: no length leak
export const leadRef = n => 'L' + String(n).padStart(4, '0');

// ---------- phone numbers: digits with the country code, e.g. 919876543210 ----------
export const normPhone = (v, cc = '91') => {
  let d = String(v ?? '')
    .replace(/^\s*whatsapp:/i, '')
    .replace(/[^\d+]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  else if (d.startsWith('00')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0') && cc)
    d = cc + d.slice(1); // 09876543210
  else if (d.length === 10 && cc) d = cc + d; // 9876543210
  d = d.replace(/\D/g, '');
  return /^\d{8,15}$/.test(d) ? d : null;
};
export const phoneText = p => (!p ? '' : /^91\d{10}$/.test(p) ? `+91 ${p.slice(2, 7)} ${p.slice(7)}` : '+' + p);

// ---------- reading what a bot sends: any JSON (or form) with a phone number, plus Meta's WhatsApp Cloud API format ----------
const nk = k =>
  String(k)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
const ALIAS = {
  phone: [
    'phone',
    'phonenumber',
    'mobile',
    'mobilenumber',
    'mobileno',
    'phoneno',
    'contactnumber',
    'contactno',
    'whatsapp',
    'whatsappnumber',
    'whatsappno',
    'waid',
    'wanumber',
    'from',
    'msisdn',
    'number',
    'senderphone',
    'customerphone',
    'userphone',
    'cellphone',
    'contact',
  ],
  name: ['name', 'fullname', 'contactname', 'customername', 'profilename', 'sendername', 'username', 'studentname', 'leadname', 'displayname', 'pushname'],
  first: ['firstname', 'fname'],
  last: ['lastname', 'lname', 'surname'],
  message: [
    'message',
    'text',
    'body',
    'msg',
    'lastmessage',
    'query',
    'enquiry',
    'inquiry',
    'question',
    'comments',
    'comment',
    'requirement',
    'messagetext',
    'content',
    'firstmessage',
  ],
  course: ['course', 'program', 'programme', 'interestedin', 'interest', 'coursename', 'branch', 'stream', 'department', 'specialization', 'specialisation'],
  email: ['email', 'emailid', 'emailaddress', 'mail'],
  city: ['city', 'location', 'place', 'town', 'district', 'address'],
  id: ['messageid', 'msgid', 'wamid', 'messagesid', 'smsmessagesid', 'payloadid', 'eventid', 'submissionid', 'leadid', 'id'],
  at: [
    'createdat',
    'timestamp',
    'time',
    'date',
    'receivedat',
    'created',
    'datetime',
    'submittedat',
    'createdon',
    'receivedon',
    'lastmessageat',
    'receivedatutc',
    'createdatutc',
  ],
};
const USED = new Set(Object.values(ALIAS).flat());
const NOISE = new Set([
  'object',
  'entry',
  'event',
  'eventtype',
  'type',
  'direction',
  'channel',
  'status',
  'statusstring',
  'campus',
  'slug',
  'tenant',
  'accountsid',
  'apiversion',
  'numsegments',
  'nummedia',
  'smsstatus',
  'to',
  'tonumber',
  'waba',
  'wabaid',
  'businessnumber',
  'conversationid',
  'ticketid',
  'owner',
  'avatarurl',
  'assignedid',
  'operatorname',
  'operatoremail',
  'sourceid',
  'sourceurl',
  'replycontextid',
  'whatsappmessageid',
  'app',
  'version',
  'source',
  'countrycode',
  'dialcode',
  'isbot',
  'isowner',
]);
const LISTS = ['customparams', 'customfields', 'attributes', 'answers', 'fields', 'params', 'variables', 'formdata', 'responses'];
const scalar = v => ['string', 'number', 'boolean'].includes(typeof v);
const SECRETISH = /key|token|secret|signature|password|passwd|auth/;
// Every answer the bot sent, as one flat list, shallow first. A nested answer is also kept under its parent's name
// (customer.id → "customerid", message.id → "messageid"), and a nested plain "id" counts only that way, so a contact's id is
// never taken for a message's id. Lists of {name, value} (custom fields, form answers) become answers of their own.
function flatten(o) {
  const flat = new Map(),
    put = (n, key, v, own) => {
      if (n && !flat.has(n) && v != null && String(v).trim() !== '') flat.set(n, { key, value: v, own });
    };
  const inner = v => (scalar(v.body) ? v.body : scalar(v.text) ? v.text : scalar(v.value) ? v.value : null);
  let level = [[o, '']];
  for (let depth = 0; depth < 4 && level.length; depth++) {
    const next = [];
    for (const [obj, parent] of level)
      for (const [k, v] of Object.entries(obj)) {
        const n = nk(k);
        if (v == null || !n) continue;
        if (scalar(v)) {
          if (!parent || n !== 'id') put(n, String(k), v, true);
          if (parent) put(parent + n, String(k), v, false);
          continue;
        }
        if (Array.isArray(v)) {
          if (LISTS.includes(n))
            for (const x of v)
              if (x && typeof x === 'object') {
                const kk = x.name ?? x.key ?? x.question ?? x.label ?? x.field ?? x.title,
                  vv = x.value ?? x.answer ?? x.response;
                if (scalar(kk) && scalar(vv)) put(nk(kk), String(kk), vv, true);
              }
          continue;
        }
        if (typeof v === 'object') {
          const i = inner(v);
          if (i != null && (!parent || n !== 'id')) put(n, String(k), i, true);
          next.push([v, n]);
        }
      }
    level = next;
  }
  return flat;
}
// a time from a bot or a spreadsheet: epoch seconds or ms, ISO, or Indian day-first "28/11/2026 14:05" / "28-11-2026 2:05 pm"
export function parseAt(v) {
  if (v == null || v === '') return null;
  let t = null;
  if (typeof v === 'number' || /^\d{9,13}$/.test(String(v).trim())) {
    const n = Number(v);
    t = n < 1e12 ? n * 1000 : n;
  } else {
    const s = String(v).trim(),
      m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})(?:[ ,T]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]\.?m\.?)?)?$/i);
    if (m) {
      let [, d, mo, y, h = '0', mi = '0', se = '0', ap] = m;
      y = y.length === 2 ? '20' + y : y;
      let hh = +h;
      if (ap) {
        const pm = /^p/i.test(ap);
        if (pm && hh < 12) hh += 12;
        if (!pm && hh === 12) hh = 0;
      }
      t = Date.UTC(+y, +mo - 1, +d, hh, +mi, +se) - 330 * 6e4;
    } // read as India time
    else t = Date.parse(s);
  }
  if (!Number.isFinite(t) || t < Date.UTC(2000, 0, 1) || t > Date.now() + 864e5) return null;
  return new Date(Math.min(t, Date.now())).toISOString();
}
export function parseItem(o) {
  const flat = flatten(o || {}),
    get = list => {
      for (const a of list) {
        const e = flat.get(a);
        if (e && String(e.value).trim() !== '') return String(e.value).trim();
      }
      return '';
    };
  const name = get(ALIAS.name) || [get(ALIAS.first), get(ALIAS.last)].filter(Boolean).join(' ');
  const message = get(ALIAS.message),
    seen = new Set([message, name].filter(Boolean)); // the same words twice (a nested copy of the message) are not an answer of their own
  const extra = {};
  for (const [n, e] of flat) {
    if (!e.own || USED.has(n) || NOISE.has(n) || SECRETISH.test(n) || seen.has(String(e.value).trim()) || Object.keys(extra).length >= MAX_EXTRA) continue;
    extra[str(e.key, 60)] = str(e.value, 300);
  }
  return {
    phone: get(ALIAS.phone),
    name: str(name, 80),
    message: str(message, 2000),
    course: str(get(ALIAS.course), 120),
    email: str(get(ALIAS.email), 120).toLowerCase(),
    city: str(get(ALIAS.city), 120),
    id: str(get(ALIAS.id), 120),
    at: parseAt(get(ALIAS.at)),
    extra,
  };
}
export const isMeta = b =>
  !!b && typeof b === 'object' && (b.object === 'whatsapp_business_account' || (Array.isArray(b.entry) && Array.isArray(b.entry[0]?.changes)));
const metaText = m =>
  m.text?.body ||
  m.button?.text ||
  m.interactive?.button_reply?.title ||
  [m.interactive?.list_reply?.title, m.interactive?.list_reply?.description].filter(Boolean).join(' – ') ||
  m.image?.caption ||
  m.video?.caption ||
  m.document?.caption ||
  (m.location ? [m.location.name, m.location.address].filter(Boolean).join(', ') || 'Shared a location' : '') ||
  (m.reaction ? m.reaction.emoji : '') ||
  (m.interactive?.nfm_reply ? 'Filled in the form' : '') ||
  `[${m.type || 'message'}]`;
function metaItems(body) {
  const out = [];
  for (const e of body.entry || [])
    for (const c of e.changes || []) {
      const v = c.value || {},
        names = Object.fromEntries((v.contacts || []).map(x => [x.wa_id, x.profile?.name || '']));
      for (const m of v.messages || []) {
        let form = {};
        try {
          form = JSON.parse(m.interactive?.nfm_reply?.response_json || '{}');
          delete form.flow_token;
        } catch {
          form = {};
        } // WhatsApp Flows: the form's answers
        out.push(parseItem({ ...form, from: m.from, profile_name: names[m.from] || '', message: metaText(m), message_id: m.id, timestamp: m.timestamp }));
      }
    }
  return out;
}
export function itemsOf(body) {
  if (!body || typeof body !== 'object') return [];
  if (isMeta(body)) return metaItems(body);
  const arr = Array.isArray(body) ? body : Array.isArray(body.leads) ? body.leads : Array.isArray(body.data) ? body.data : [body];
  return arr.filter(x => x && typeof x === 'object' && !Array.isArray(x)).map(parseItem);
}
// CSV from a bot's export (or Excel "Save as CSV"): commas, semicolons or tabs, quoted cells, first row = headings
export function parseCsv(text) {
  text = String(text || '').replace(/^﻿/, '');
  const first = text.split(/\r?\n/, 1)[0] || '';
  const sep = [',', ';', '\t'].map(s => [s, first.split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [],
    cell = '',
    q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else q = false;
      } else cell += c;
      continue;
    }
    if (c === '"' && cell === '') q = true;
    else if (c === sep) {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  const head = (rows.shift() || []).map(h => h.trim());
  return {
    head,
    rows: rows.filter(r => r.some(x => x.trim() !== '')).map(r => Object.fromEntries(head.map((h, i) => [h || `Column ${i + 1}`, (r[i] ?? '').trim()]))),
  };
}

// ---------- the leads engine ----------
export const dueFrom = (tn, iso, minutes) => {
  try {
    return addWorking(calendar(tn), iso, minutes);
  } catch {
    return new Date(Date.parse(iso) + minutes * 6e4).toISOString();
  }
};
export const lateOf = (l, t = now()) =>
  l.status === 'new'
    ? !!l.due_at && l.due_at < t
    : OPEN.includes(l.status) && !!l.next_call_at && l.next_call_at < new Date(Date.parse(t) - 3600e3).toISOString();
// the tele-caller with the fewest open leads (then the one who got a lead longest ago)
export async function pickCaller(tid, except = []) {
  return await one(
    `SELECT u.id, u.name FROM lead_callers c JOIN users u ON u.id=c.user_id AND u.is_active=1 AND u.role='provider' AND ${SAME_ORG('u.tenant_id', 'c.tenant_id')}
    WHERE c.tenant_id=? AND NOT (u.id = ANY(?::text[]))
    ORDER BY (SELECT count(*) FROM leads l WHERE l.tenant_id=c.tenant_id AND l.assigned_to=u.id AND l.status IN ${OPEN_SQL}),
      (SELECT max(assigned_at) FROM leads l WHERE l.tenant_id=c.tenant_id AND l.assigned_to=u.id) NULLS FIRST, u.name LIMIT 1`,
    tid,
    except,
  );
}
export const event = (l, kind, f = {}) =>
  run(
    'INSERT INTO lead_events (id, tenant_id, lead_id, kind, outcome, body, actor_id, actor_name, ext_id, next_call_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    uid(),
    l.tenant_id,
    l.id,
    kind,
    f.outcome || null,
    f.body || null,
    f.actor?.id || null,
    f.actor?.name || null,
    f.ext || null,
    f.next || null,
    f.at || now(),
  );
// one lead from the bot, an import or a tele-caller: the same phone number is the same person (their open lead gets the message)
export async function intake(tn, it, { source = 'whatsapp', caller, actor } = {}) {
  const cfg = cfgOf(tn),
    phone = normPhone(it.phone, cfg.country_code);
  if (!phone) return { result: 'skipped', why: it.phone ? `"${str(it.phone, 30)}" is not a phone number` : 'no phone number' };
  return await tx(async () => {
    await one('SELECT pg_advisory_xact_lock(hashtext(?))', 'leads:' + tn.id); // one intake at a time per campus: no twin leads, no twin numbers
    const ext = it.id ? `${source}:${it.id}` : null,
      t = now(),
      when = source === 'import' && it.at ? it.at : t;
    if (ext && (await one('SELECT 1 FROM lead_events WHERE tenant_id=? AND ext_id=?', tn.id, ext))) return { result: 'duplicate' }; // the bot sent the same message twice
    const ex = await one(`SELECT * FROM leads WHERE tenant_id=? AND phone=? ORDER BY (status IN ${OPEN_SQL}) DESC, created_at DESC LIMIT 1`, tn.id, phone);
    if (ex) {
      const fill = {};
      for (const k of ['name', 'email', 'course', 'city']) if (!ex[k] && it[k]) fill[k] = it[k];
      const extra = { ...json(ex.extra) };
      for (const [k, v] of Object.entries(it.extra || {})) if (Object.keys(extra).length < MAX_EXTRA || k in extra) extra[k] = v;
      const reopen = ['lost', 'invalid'].includes(ex.status) && source !== 'import'; // they wrote again: worth another call
      let to = ex.assigned_to;
      if (
        reopen &&
        to &&
        !(await one('SELECT 1 FROM lead_callers c JOIN users u ON u.id=c.user_id AND u.is_active=1 WHERE c.tenant_id=? AND c.user_id=?', tn.id, to))
      )
        to = (caller !== undefined ? caller : await pickCaller(tn.id))?.id || null;
      await run(
        `UPDATE leads SET name=?, email=?, course=?, city=?, extra=?, message=coalesce(nullif(message,''), ?), last_message_at=greatest(coalesce(last_message_at,''), ?), unread=?, updated_at=?
        ${reopen ? ", status='new', due_at=?, next_call_at=NULL, closed_at=NULL, closed_by=NULL, close_reason=NULL, assigned_to=?, assigned_at=coalesce(?, assigned_at)" : ''} WHERE id=?`,
        fill.name ?? ex.name,
        fill.email ?? ex.email,
        fill.course ?? ex.course,
        fill.city ?? ex.city,
        JSON.stringify(extra),
        it.message || null,
        when,
        source === 'whatsapp' ? 1 : ex.unread,
        t,
        ...(reopen ? [dueFrom(tn, t, cfg.first_call_min), to, to && to !== ex.assigned_to ? t : null] : []),
        ex.id,
      );
      await event(ex, 'message', {
        body: it.message || { import: 'Imported again', manual: 'Added again by hand' }[source] || 'Wrote again on WhatsApp',
        ext,
        at: when,
        actor,
        outcome: source,
      });
      if (reopen) await event(ex, 'reopened', { body: `Wrote again after being closed as "${LEAD_STATUS[ex.status]}"` });
      return { result: reopen ? 'reopened' : source === 'import' ? 'merged' : 'added', lead: await one('SELECT * FROM leads WHERE id=?', ex.id) };
    }
    const no = (await one('SELECT coalesce(max(lead_no),0)+1 n FROM leads WHERE tenant_id=?', tn.id)).n,
      c = caller !== undefined ? caller : await pickCaller(tn.id);
    const l = {
      id: uid(),
      tenant_id: tn.id,
      lead_no: no,
      name: it.name || null,
      phone,
      email: it.email || null,
      course: it.course || null,
      city: it.city || null,
      message: it.message || null,
      source,
      extra: JSON.stringify(it.extra || {}),
      status: 'new',
      assigned_to: c?.id || null,
      assigned_at: c ? t : null,
      due_at: dueFrom(tn, t, cfg.first_call_min),
      last_message_at: source === 'manual' ? null : when,
      unread: 0,
      created_at: when,
      updated_at: t,
    };
    await run(
      `INSERT INTO leads (${Object.keys(l).join(',')}) VALUES (${Object.keys(l)
        .map(() => '?')
        .join(',')})`,
      ...Object.values(l),
    );
    await event(l, 'created', { body: it.message || null, ext, at: when, actor, outcome: source });
    if (c) await event(l, 'assigned', { body: `Given to ${c.name}` });
    return { result: 'created', lead: l };
  });
}
// a tele-caller left (removed from Leads, deactivated, no longer a provider): their open leads go to the others
export async function moveLeadsOf(tid, userId, why) {
  const rows = await all(`SELECT * FROM leads WHERE tenant_id=? AND assigned_to=? AND status IN ${OPEN_SQL}`, tid, userId);
  const left = (await one('SELECT name FROM users WHERE id=?', userId))?.name || 'a tele-caller';
  for (const l of rows) {
    const c = await pickCaller(tid, [userId]);
    await run('UPDATE leads SET assigned_to=?, assigned_at=?, updated_at=? WHERE id=?', c?.id || null, c ? now() : null, now(), l.id);
    await event(l, 'assigned', {
      body: c ? `Moved from ${left} to ${c.name} (${why})` : `${left} is no longer a tele-caller (${why}); waiting for someone to take it`,
    });
  }
  return rows.length;
}
export async function dropCaller(userId, why = 'no longer a tele-caller') {
  await run('DELETE FROM lead_callers WHERE user_id=?', userId);
  for (const r of await all(`SELECT DISTINCT tenant_id FROM leads WHERE assigned_to=? AND status IN ${OPEN_SQL}`, userId))
    await moveLeadsOf(r.tenant_id, userId, why);
}
