// Reading what comes in: phone numbers, any JSON (or form) a WhatsApp bot sends, Meta's own WhatsApp Cloud API format,
// and a CSV exported from a bot. Pure functions: nothing here touches the database.
import type { Item } from './types.ts';

export const MAX_EXTRA = 30;
export const str = (v: unknown, max: number) =>
  String(v ?? '')
    .trim()
    .slice(0, max);

// ---------- phone numbers: digits with the country code, e.g. 919876543210 ----------
export const normPhone = (v: unknown, cc = '91'): string | null => {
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
export const phoneText = (p: string | null | undefined) => (!p ? '' : /^91\d{10}$/.test(p) ? `+91 ${p.slice(2, 7)} ${p.slice(7)}` : '+' + p);

// ---------- the names a bot may give each answer ----------
const nk = (k: unknown) =>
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
// bot bookkeeping, never an answer of the person's
const NOISE = new Set(
  (
    'object entry event eventtype type direction channel status statusstring campus slug tenant accountsid apiversion numsegments nummedia smsstatus to ' +
    'tonumber waba wabaid businessnumber conversationid ticketid owner avatarurl assignedid operatorname operatoremail sourceid sourceurl replycontextid ' +
    'whatsappmessageid app version source countrycode dialcode isbot isowner'
  ).split(' '),
);
const LISTS = ['customparams', 'customfields', 'attributes', 'answers', 'fields', 'params', 'variables', 'formdata', 'responses'];
type Scalar = string | number | boolean;
type Obj = Record<string, unknown>;
const scalar = (v: unknown): v is Scalar => ['string', 'number', 'boolean'].includes(typeof v);
const SECRETISH = /key|token|secret|signature|password|passwd|auth/;
interface Answer {
  key: string;
  value: Scalar;
  own: boolean;
}
// Every answer the bot sent, as one flat list, shallow first. A nested answer is also kept under its parent's name
// (customer.id → "customerid", message.id → "messageid"), and a nested plain "id" counts only that way, so a contact's id is
// never taken for a message's id. Lists of {name, value} (custom fields, form answers) become answers of their own.
function flatten(o: Obj) {
  const flat = new Map<string, Answer>(),
    put = (n: string, key: string, v: unknown, own: boolean) => {
      if (n && !flat.has(n) && scalar(v) && String(v).trim() !== '') flat.set(n, { key, value: v, own });
    };
  const inner = (v: Obj) => (scalar(v.body) ? v.body : scalar(v.text) ? v.text : scalar(v.value) ? v.value : null);
  let level: [Obj, string][] = [[o, '']];
  for (let depth = 0; depth < 4 && level.length; depth++) {
    const next: [Obj, string][] = [];
    for (const [obj, parent] of level)
      for (const [k, v] of Object.entries(obj)) {
        const n = nk(k);
        if (v == null || !n) continue;
        if (scalar(v)) {
          if (!parent || n !== 'id') put(n, k, v, true);
          if (parent) put(parent + n, k, v, false);
          continue;
        }
        if (Array.isArray(v)) {
          if (LISTS.includes(n))
            for (const x of v as Obj[])
              if (x && typeof x === 'object') {
                const kk = x.name ?? x.key ?? x.question ?? x.label ?? x.field ?? x.title,
                  vv = x.value ?? x.answer ?? x.response;
                if (scalar(kk) && scalar(vv)) put(nk(kk), String(kk), vv, true);
              }
          continue;
        }
        if (typeof v === 'object') {
          const i = inner(v as Obj);
          if (i != null && (!parent || n !== 'id')) put(n, k, i, true);
          next.push([v as Obj, n]);
        }
      }
    level = next;
  }
  return flat;
}
// a time from a bot or a spreadsheet: epoch seconds or ms, ISO, or Indian day-first "28/11/2026 14:05" / "28-11-2026 2:05 pm"
export function parseAt(v: unknown): string | null {
  if (v == null || v === '') return null;
  let t: number;
  if (typeof v === 'number' || /^\d{9,13}$/.test(String(v).trim())) {
    const n = Number(v);
    t = n < 1e12 ? n * 1000 : n;
  } else {
    const s = String(v).trim(),
      m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})(?:[ ,T]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]\.?m\.?)?)?$/i);
    if (m) {
      const [, d, mo, yy, h = '0', mi = '0', se = '0', ap] = m;
      const y = yy.length === 2 ? '20' + yy : yy;
      let hh = +h;
      if (ap) {
        const pm = /^p/i.test(ap);
        if (pm && hh < 12) hh += 12;
        if (!pm && hh === 12) hh = 0;
      }
      t = Date.UTC(+y, +mo - 1, +d, hh, +mi, +se) - 330 * 6e4; // read as India time
    } else t = Date.parse(s);
  }
  if (!Number.isFinite(t) || t < Date.UTC(2000, 0, 1) || t > Date.now() + 864e5) return null;
  return new Date(Math.min(t, Date.now())).toISOString();
}
export function parseItem(o: unknown): Item {
  const flat = flatten(o && typeof o === 'object' ? (o as Obj) : {}),
    get = (list: string[]) => {
      for (const a of list) {
        const e = flat.get(a);
        if (e && String(e.value).trim() !== '') return String(e.value).trim();
      }
      return '';
    };
  const name = get(ALIAS.name) || [get(ALIAS.first), get(ALIAS.last)].filter(Boolean).join(' ');
  const message = get(ALIAS.message),
    seen = new Set([message, name].filter(Boolean)); // the same words twice (a nested copy of the message) are not an answer of their own
  const extra: Record<string, string> = {};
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

// ---------- Meta's WhatsApp Cloud API ----------
export const isMeta = (b: unknown): boolean => {
  const o = b as Obj | null;
  return (
    !!o && typeof o === 'object' && (o.object === 'whatsapp_business_account' || (Array.isArray(o.entry) && Array.isArray((o.entry as Obj[])[0]?.changes)))
  );
};
const metaText = (m: any): string =>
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
function metaItems(body: any): Item[] {
  const out: Item[] = [];
  for (const e of body.entry || [])
    for (const c of e.changes || []) {
      const v = c.value || {},
        names: Record<string, string> = Object.fromEntries((v.contacts || []).map((x: any) => [x.wa_id, x.profile?.name || '']));
      for (const m of v.messages || []) {
        let form: Obj = {};
        try {
          form = JSON.parse(m.interactive?.nfm_reply?.response_json || '{}'); // WhatsApp Flows: the form's answers
          delete form.flow_token;
        } catch {
          form = {};
        }
        out.push(parseItem({ ...form, from: m.from, profile_name: names[m.from] || '', message: metaText(m), message_id: m.id, timestamp: m.timestamp }));
      }
    }
  return out;
}
// one delivery from a bot: one lead, a list of them ({leads: […]}, {data: […]}, […]) or Meta's format
export function itemsOf(body: unknown): Item[] {
  if (!body || typeof body !== 'object') return [];
  if (isMeta(body)) return metaItems(body);
  const b = body as Obj;
  const arr = Array.isArray(body) ? body : Array.isArray(b.leads) ? b.leads : Array.isArray(b.data) ? b.data : [body];
  return (arr as unknown[]).filter(x => x && typeof x === 'object' && !Array.isArray(x)).map(parseItem);
}

// CSV from a bot's export (or Excel "Save as CSV"): commas, semicolons or tabs, quoted cells, first row = headings
export function parseCsv(input: string) {
  const text = String(input || '').replace(/^﻿/, '');
  const first = text.split(/\r?\n/, 1)[0] || '';
  const sep = [',', ';', '\t'].map(s => [s, first.split(s).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [],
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
    rows: rows
      .filter(r => r.some(x => x.trim() !== ''))
      .map(r => Object.fromEntries(head.map((h, i) => [h || `Column ${i + 1}`, (r[i] ?? '').trim()])) as Record<string, string>),
  };
}
