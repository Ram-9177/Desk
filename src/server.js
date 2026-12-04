import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { pool, uid, now, one, all, run, tx, insert, hashPw, checkPw, trgm, afterCommit, SAME_ORG, sameOrg } from './db.js';
import { SIMILARITY_STRICT, MERGE_MODES, MERGEABLE, RANK, locationKey, problemOf, dayIn, priorityFor, similarity } from './lib/merge.js';
import { polish } from './lib/polish.js';
import { food, foodService, feedbackIn, summarize, mealsFor, goodChipsOf } from './modules/food/food.js';
import { canteen } from './modules/canteen/canteen.js';
import { leads, dropCaller } from './modules/leads/leads.js';
import { kindOf, heicToJpeg, SHOWN, MIME, docKindOf, DOC_MIME, safeName, jpegClean } from './lib/images.js';
import {
  BRAND_DEFAULTS,
  brandOf,
  PROVIDER_GUIDE,
  getSettings,
  MAIL_EVENTS,
  loadSettings,
  mailConfig,
  eventOn,
  renderEmail,
  postToFlow,
  setSetting,
  renderTemplate,
  toText,
  eventByKey,
  VARS,
  sampleVars,
  unknownVars,
  templateFor,
  BLOCKS,
  forRequestor,
  maskSecret,
  HOW_IT_WORKS,
  cleanBase,
} from './lib/mailer.js';
import { urlAllowed, allowPrivateUrls } from './lib/netguard.js';
import { calendar, addWorking, workingBetween, closePoints, POINTS, POINT_RULES, DEFAULT_HOLD_REASONS, localDay, dateStart } from './lib/sla.js';
import {
  CAMPUS_FEATURES,
  CAMPUS_OPT_IN,
  isFood,
  campusOn,
  ADMIN_FEATURES,
  ADMIN_FEATURE_KEYS,
  canUse,
  assertTransition,
  PRIORITIES,
  DEFAULT_HOURS,
  REQUESTOR_TYPES,
  DAILY_LIMITS,
  MAX_FILES,
  isOtherAnswer,
  CHANNELS,
  FIELD_TYPES,
  STATUS_WORDS,
  ACTIVE,
  FORM_TYPES,
  fieldsOf,
  hasLocation,
  hasStudent,
  isGeneral,
  isEmail,
} from '../public/shared.js';

const PORT = process.env.PORT || 4300;
if (process.env.NODE_ENV === 'production' && (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32)) {
  console.error('Set JWT_SECRET (32+ random characters) before running in production.');
  process.exit(1);
}
// No JWT_SECRET (a development start): a key made for this run. It used to be a fixed word in this file, so on a server whose
// .env had lost NODE_ENV and JWT_SECRET anyone could sign themselves in. With a made-up key sessions simply end at each restart.
const SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.JWT_SECRET)
  console.warn('JWT_SECRET is not set: using a key made for this run (everyone is signed out at each restart). Set JWT_SECRET in .env on a real server.');
const BASE = `http://localhost:${PORT}`;
const base = () => mailConfig(BASE).base; // public address used in email links (Email page → Connection)
const UPLOAD_DIR = process.env.UPLOAD_DIR || 'data/uploads';
await loadSettings(); // mailConfig() reads these from memory
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'); // the app's own folder (this file is in src/), whatever the working directory

const app = express();
// Behind nginx on the same host: take the client IP from X-Forwarded-For so per-IP rate limits work.
// Behind a hosting proxy that is not on this host (Railway, Render), set TRUST_PROXY=1: trust one hop.
// Otherwise every visitor looks like the proxy and shares one set of rate limits.
const trustProxy = process.env.TRUST_PROXY?.trim() || 'loopback';
app.set('trust proxy', /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy === 'true' ? true : trustProxy);
app.disable('x-powered-by');
// What a page of this site may load and run: its own scripts only, so no script written into a page (by a bug, or by someone's
// typed text) can run, and nothing can be sent to another site. Fonts come from Google Fonts. Pictures: this site's own (item
// photos, QR codes, ticket photos), the ones a page makes itself (data:, blob:), and https pictures inside email previews and
// printed bills. A same-origin frame (the hidden print frame, a PDF opened from the mail desk) may show this site's pages and
// blob: files. The guide pages are static and carry their own small script.
const cspOf = req => {
  const guide = /^\/(desk\/)?guide\//.test(req.path);
  return (
    `default-src 'self'; script-src 'self'${guide ? " 'unsafe-inline'" : ''}; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; ` +
    "img-src 'self' data: blob: https:; media-src 'self' blob: data:; connect-src 'self'; frame-src 'self' blob: data:; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'"
  );
};
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', 'Content-Security-Policy': cspOf(req) });
  next();
});
// the leads link keeps the body as it came, to check Meta's X-Hub-Signature-256 (leads.js)
// PostgreSQL can't store a NUL character. JSON writes one as \u0000: note a request that carries it and drop it from the text.
// Photos and files travel inside the JSON (as data URLs), so signed-in staff and the public routes that take photos accept a
// large body. Every other request without a sign-in (sign-in itself, the bot, counters, canteen orders, leads…) takes a
// smaller one: nobody can make the server hold tens of MB by posting junk to an open address.
const jsonBody = limit =>
  express.json({
    limit,
    verify: (req, _res, buf) => {
      if (req.originalUrl.startsWith('/api/leads/in/')) req.rawBody = buf;
      req.hasNul = buf.includes('\\u0000');
    },
  });
const bigBody = jsonBody('40mb'),
  smallBody = jsonBody('1mb');
const WITH_FILES = /^\/api\/public\/[^/]+\/(tickets(\/[^/]+\/notes)?|food\/complaint)\/?$/;
// "signed in" here means a session token whose signature and date are right (checked before a byte of the body is read): a
// made-up "Bearer x" gets the small limit like anyone else. Whether the account still stands is the routes' own check.
const signedIn = req => {
  const a = req.headers.authorization || '';
  if (!/^Bearer \S/.test(a)) return false;
  try {
    return !!verify(a.slice(7));
  } catch {
    return false;
  }
};
app.use((req, res, next) => (signedIn(req) || (req.method === 'POST' && WITH_FILES.test(req.path)) ? bigBody : smallBody)(req, res, next));
const noNul = v =>
  typeof v === 'string'
    ? v.replace(/\u0000/g, '')
    : Array.isArray(v)
      ? v.map(noNul)
      : v && typeof v === 'object'
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, noNul(x)]))
        : v;
app.use((req, _res, next) => {
  if (req.hasNul) req.body = noNul(req.body);
  next();
});
// Email buttons need the site's public address: PUBLIC_BASE_URL in .env, or the Email page (which warns while it is missing).
// It is never taken from a request: a made-up Host header must not decide where emails (and their password links) point.

// The Fair Score board is asked for often (Home, Reports, the profile, the bot) and costs a pass over every closed ticket: one
// answer per campus is kept for a minute, and dropped at once when a ticket, the points, the people or the settings change.
const fairKept = new Map(),
  FAIR_KEEP_MS = 60e3;
const fairStale = tid => {
  if (tid) fairKept.delete(tid);
};
// any change by anyone (staff, a requester, a canteen or leads page, a campus switch): every campus's board is worked out afresh
app.use((req, res, next) => {
  if (req.method !== 'GET') {
    fairKept.clear();
    res.on('finish', () => fairKept.clear());
  }
  next();
});

// ---------- helpers ----------
class HttpErr extends Error {
  constructor(status, code, message, details) {
    super(message);
    Object.assign(this, { status, code, details });
  }
}
const bad = (m, d) => new HttpErr(400, 'VALIDATION', m, d);
const notFound = () => new HttpErr(404, 'NOT_FOUND', 'Not found');
const forbid = () => new HttpErr(403, 'FORBIDDEN', 'Forbidden');
const wrap = fn => (req, res, next) => {
  try {
    const r = fn(req, res);
    if (r instanceof Promise) r.then(v => v !== undefined && res.json({ data: v }), next);
    else if (r !== undefined) res.json({ data: r });
  } catch (e) {
    next(e);
  }
};
// async middleware / raw handlers: send rejections to the error handler (Express 4 does not)
const mw = fn => (req, res, next) => fn(req, res, next).catch(next);
const audit = async (req, action, entity, entity_id, meta = {}) =>
  await insert('audit_logs', {
    id: uid(),
    tenant_id: req.tenantId || null,
    actor_id: req.user?.id,
    action,
    entity,
    entity_id,
    meta: JSON.stringify(meta),
    created_at: now(),
  });
// The jobs that run every minute (escalations, the queue, reminders, the morning brief). None starts once the server is
// closing, and closing waits for the one that is running: a restart in the middle of a job used to lose its emails.
let closing = false,
  jobsRunning = 0;
const job = (name, fn) => async () => {
  if (closing) return;
  jobsRunning++;
  try {
    await fn();
  } catch (e) {
    console.error(name, e.message);
  } finally {
    jobsRunning--;
  }
};
const req_ = (v, m) => {
  if (v === undefined || v === null || String(v).trim() === '') throw bad(m);
  return v;
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// A change to a setting of the whole installation (the mail connection, email wording, how duplicates merge): it belongs to no
// campus, so it is kept apart from every campus's own log (only super admins see it).
const auditAll = (req, ...a) => audit({ user: req.user }, ...a);
const tzOk = tz => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: String(tz) });
    return typeof tz === 'string' && tz.trim() !== '';
  } catch {
    return false;
  }
};
// The one address an email goes to: trimmed and lower-cased once; '' when it is not exactly one address.
const oneEmail = raw => {
  const e = String(raw ?? '')
    .trim()
    .toLowerCase();
  return isEmail(e) ? e : '';
};
// Text that must stay on one line (a name, a subject): control characters and line breaks become a space.
const oneLine = (raw, max) =>
  String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
const safeEq = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

// JWT HS256 (minimal)
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const sign = p => {
  const h = b64({ alg: 'HS256', typ: 'JWT' }),
    b = b64({ ...p, exp: Date.now() / 1000 + 12 * 3600 });
  return `${h}.${b}.${crypto.createHmac('sha256', SECRET).update(`${h}.${b}`).digest('base64url')}`;
};
const verify = t => {
  const [h, b, s] = (t || '').split('.');
  if (!s) return null;
  if (!safeEq(s, crypto.createHmac('sha256', SECRET).update(`${h}.${b}`).digest('base64url'))) return null;
  const p = JSON.parse(Buffer.from(b, 'base64url'));
  return p.exp > Date.now() / 1000 ? p : null;
};

// in-memory rate limiter
const hits = new Map();
function limit(key, max, ms = 3600e3) {
  key = String(key).slice(0, 200); // never keep more than a line per key, whatever was typed
  const t = Date.now(),
    arr = (hits.get(key) || []).filter(x => t - x < ms);
  if (arr.length >= max) throw new HttpErr(429, 'RATE_LIMIT', 'Too many requests, try again later');
  arr.push(t);
  hits.set(key, arr);
}
// wrong tries (a password): looked at before the check, counted only when the try was wrong
const tooMany = (key, max, ms = 900e3) => (hits.get(String(key).slice(0, 200)) || []).filter(x => Date.now() - x < ms).length >= max;
const strike = key => {
  key = String(key).slice(0, 200);
  const arr = hits.get(key) || [];
  arr.push(Date.now());
  hits.set(key, arr.slice(-50));
};
// for counters: past the limit the hit is simply not counted (the page must not break)
const allow = (key, max, ms) => {
  try {
    limit(key, max, ms);
    return true;
  } catch {
    return false;
  }
};
// drop keys idle for over an hour (the longest window) so the map doesn't grow forever
setInterval(() => {
  const t = Date.now();
  for (const [k, arr] of hits) if (t - arr[arr.length - 1] > 3600e3) hits.delete(k);
}, 600e3).unref();

// ---------- auth + tenant scope ----------
const MUST_CHANGE_OK = new Set(['GET /api/me', 'POST /api/me/password']);
const tokenFor = u => sign({ sub: u.id, role: u.role, tid: u.tenant_id, v: u.token_v || 0 });
const auth = mw(async (req, _res, next) => {
  const p = verify((req.headers.authorization || '').replace('Bearer ', ''));
  if (!p) return next(new HttpErr(401, 'UNAUTHORIZED', 'Please sign in'));
  const u = await one('SELECT * FROM users WHERE id=? AND is_active=1', p.sub);
  // a session ends when the password is changed or reset, or the account was switched off (even if it is on again)
  if (!u || (p.v || 0) !== (u.token_v || 0)) return next(new HttpErr(401, 'UNAUTHORIZED', 'Please sign in'));
  // signed in with a temporary password: the only things open are "who am I" and "choose my own password"
  if (u.must_change_pw && !MUST_CHANGE_OK.has(`${req.method} ${req.baseUrl}${req.path}`.replace(/\/$/, '')))
    return next(new HttpErr(403, 'PASSWORD_CHANGE_REQUIRED', 'Choose your own password first.'));
  req.user = u;
  const hdr = req.headers['x-tenant-id'];
  if (u.role === 'super_admin') req.tenantId = hdr || null;
  // a provider works on any active campus of their tenant (the tenant of their home campus); a campus admin on their own campus
  else if (hdr && hdr !== u.tenant_id) {
    if (u.role !== 'provider' || !(await one(`SELECT 1 x FROM tenants WHERE id=? AND is_active=1 AND ${SAME_ORG('id')}`, hdr, u.tenant_id)))
      return next(forbid());
    req.tenantId = hdr;
  } else req.tenantId = u.tenant_id;
  next();
});
const needTenant = mw(async (req, _r, next) =>
  next(req.tenantId && (await one('SELECT 1 FROM tenants WHERE id=?', req.tenantId)) ? undefined : bad('Pick a campus first')),
);
const role =
  (...r) =>
  (req, _r, next) =>
    next(r.includes(req.user.role) ? undefined : forbid());
const isAdmin = u => u.role !== 'provider';
// a campus-admin feature (People → Edit → Features): the super admin always may; a campus admin unless it was turned off for them
const featureName = k => ADMIN_FEATURES.find(f => f[0] === k)?.[1] || k;
const noFeature = k => new HttpErr(403, 'FORBIDDEN', `${featureName(k)} is turned off for your account. Ask the super admin if you need it.`);
const may = k => (req, _r, next) => next(canUse(req.user, k) ? undefined : req.user.role === 'provider' ? forbid() : noFeature(k));
// for routes that providers also use: a campus admin without the feature is stopped, providers carry on
const adminMay = (req, k) => {
  if (req.user.role === 'tenant_admin' && !canUse(req.user, k)) throw noFeature(k);
};
// the campuses a person works on: their home campus first, then every campus where they are on a team, an escalation
// person, a lead caller, canteen staff or a mailbox officer (a provider may be put on any campus of their tenant)
const workOf = async u => {
  if (!u.tenant_id) return [];
  const rows = await all(
    `SELECT tenant_id id FROM service_members WHERE user_id=? UNION SELECT s.tenant_id FROM service_escalations e JOIN services s ON s.id=e.service_id WHERE e.user_id=?
    UNION SELECT tenant_id FROM lead_callers WHERE user_id=? UNION SELECT tenant_id FROM canteen_managers WHERE user_id=?
    UNION SELECT c.tenant_id FROM mail.mailbox_officers o JOIN mail.channels c ON c.id=o.channel_id WHERE o.user_id=? OR o.backup_user_id=?`,
    u.id,
    u.id,
    u.id,
    u.id,
    u.id,
    u.id,
  ).catch(() => []);
  const live = new Set((await all(`SELECT id FROM tenants WHERE is_active=1 AND ${SAME_ORG('id')}`, u.tenant_id)).map(r => r.id));
  return [u.tenant_id, ...new Set(rows.map(r => r.id).filter(id => id !== u.tenant_id && live.has(id)))];
};
const myServiceIds = async (u, tenantId) =>
  isAdmin(u)
    ? (await all('SELECT id FROM services WHERE tenant_id=?', tenantId)).map(r => r.id)
    : (
        await all(
          `SELECT service_id id FROM service_members WHERE tenant_id=? AND user_id=?
      UNION SELECT s.id FROM services s JOIN service_members m ON m.service_id=s.parent_id WHERE s.tenant_id=? AND m.user_id=?`,
          tenantId,
          u.id,
          tenantId,
          u.id,
        )
      ).map(r => r.id); // a team's providers also see its sub-teams

// ---------- domain ----------
const tenantBySlug = async slug => {
  const t = await one('SELECT * FROM tenants WHERE slug=? AND is_active=1', slug);
  if (!t) throw notFound();
  return t;
};
// A team takes new tickets (and shows on the portal) when it is active and, for a sub-team, its main team is active too.
const OPEN_TEAM = a => `${a}.is_active=1 AND (${a}.parent_id IS NULL OR EXISTS (SELECT 1 FROM services mp WHERE mp.id=${a}.parent_id AND mp.is_active=1))`;
const providersFor = async (tenantId, serviceId) =>
  await all(
    `SELECT u.id,u.name,u.email,u.phone FROM service_members m JOIN users u ON u.id=m.user_id
  WHERE m.tenant_id=? AND m.service_id=? AND u.is_active=1`,
    tenantId,
    serviceId,
  );
// The people who work a team's tickets: its own members. A sub-team with no members of its own is worked by its main team's.
const handlersOf = async (tenantId, serviceId) => {
  const own = await providersFor(tenantId, serviceId);
  if (own.length) return own;
  const parent = (await one('SELECT parent_id FROM services WHERE id=?', serviceId))?.parent_id;
  return parent ? await providersFor(tenantId, parent) : [];
};
// Who is emailed about a team's ticket: the people who work it. With nobody at all, the campus admins, so no ticket waits unseen.
const teamEmails = async (tenantId, serviceId) => {
  const h = await handlersOf(tenantId, serviceId);
  return (h.length ? h : await all("SELECT email FROM users WHERE tenant_id=? AND is_active=1 AND role='tenant_admin'", tenantId)).map(p => p.email);
};
async function targetHours(tenantId, serviceId, priority) {
  const parent = serviceId ? (await one('SELECT parent_id FROM services WHERE id=?', serviceId))?.parent_id : null; // a sub-team uses its main team's SLA when it has none
  const r =
    (await one('SELECT target_hours h FROM sla_policies WHERE tenant_id=? AND service_id=? AND priority=?', tenantId, serviceId, priority)) ||
    (parent && (await one('SELECT target_hours h FROM sla_policies WHERE tenant_id=? AND service_id=? AND priority=?', tenantId, parent, priority))) ||
    (await one('SELECT target_hours h FROM sla_policies WHERE tenant_id=? AND service_id IS NULL AND priority=?', tenantId, priority));
  return r ? r.h : DEFAULT_HOURS[priority];
}
const fmtIST = iso => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
const addH = (iso, h) => new Date(new Date(iso).getTime() + h * 3600e3).toISOString();
const tenantRow = async id => await one('SELECT * FROM tenants WHERE id=?', id);
// A campus row as the browser may have it: without the keys kept on it (the leads webhook key and Meta app secret, the print key's hash).
// Those have their own screens, for the people who manage them; every other answer that carries a campus row goes through here.
const TENANT_SECRETS = ['leads_key', 'leads_cfg', 'canteen_print_key_hash'];
const tenantOut = t => (t ? Object.fromEntries(Object.entries(t).filter(([k]) => !TENANT_SECRETS.includes(k))) : t);
// A department's working hours: its own, else its main team's, else the campus's
const teamHours = (tn, s) =>
  s?.work_days
    ? { ...tn, work_start: s.work_start, work_end: s.work_end, work_days: s.work_days }
    : s?.p_work_days
      ? { ...tn, work_start: s.p_work_start, work_end: s.p_work_end, work_days: s.p_work_days }
      : tn;
const svcHoursRow = id =>
  one(
    `SELECT s.id, s.work_start, s.work_end, s.work_days, s.escalate_holds, p.work_start p_work_start, p.work_end p_work_end, p.work_days p_work_days, p.escalate_holds p_escalate_holds
  FROM services s LEFT JOIN services p ON p.id=s.parent_id WHERE s.id=?`,
    id,
  );
const calFor = async (tn, serviceId) => calendar(teamHours(tn, serviceId ? await svcHoursRow(serviceId) : null));
const calOf = async (tenantId, serviceId) => calFor(await tenantRow(tenantId), serviceId);
const holdReasons = tn => {
  try {
    return JSON.parse(tn.hold_reasons) || DEFAULT_HOLD_REASONS;
  } catch {
    return DEFAULT_HOLD_REASONS;
  }
};
const dueFrom = async (tenantId, startIso, minutes, serviceId) => addWorking(await calOf(tenantId, serviceId), startIso, minutes);
async function award(t, userId, points, reason) {
  if (userId) {
    await insert('provider_points', { id: uid(), tenant_id: t.tenant_id, user_id: userId, ticket_id: t.id, points, reason, created_at: now() });
    fairStale(t.tenant_id);
  }
}
// Leaving hold: shift the due time by the working time held, and penalise a hold that ran past its own SLA.
async function leaveHold(t, ts) {
  const held = workingBetween(await calOf(t.tenant_id, t.service_id), t.hold_started_at, ts);
  if (t.hold_due_at && ts > t.hold_due_at) await award(t, t.hold_by, POINTS.holdBreach, 'Hold ran past its hold SLA');
  // a suggestion has no target to move; a hold of no working time (put on hold and resumed outside working hours) leaves the target where it is
  return { held, due: t.due_at ? (held > 0 ? addWorking(await calOf(t.tenant_id, t.service_id), t.due_at, held) : t.due_at) : null };
}

// Validate and normalise a service's custom form (built in the admin's field builder).
function cleanSchema(fs) {
  const fields = Array.isArray(fs?.fields) ? fs.fields : [],
    keys = new Set();
  if (fields.length > 30) throw bad('At most 30 questions per service');
  const out = fields.map((f, i) => {
    const label = String(f.label || '')
      .trim()
      .slice(0, 80);
    if (!label) throw bad(`Question ${i + 1} needs a label`);
    if (!FIELD_TYPES.includes(f.type)) throw bad(`"${label}" has an unknown answer type`);
    const key =
      String(f.key || label)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 40) || 'q' + (i + 1);
    if (keys.has(key)) throw bad(`Two questions share the key "${key}"`);
    keys.add(key);
    if (/^(loc|stu)_/.test(key)) throw bad(`"${label}" uses a reserved name; rename the question`);
    const o = { key, label, type: f.type, required: !!f.required };
    if (['select', 'multi_select'].includes(f.type)) {
      o.options = [...new Set((f.options || []).map(x => String(x).trim()).filter(Boolean))].slice(0, 50);
      if (o.options.length < 2) throw bad(`"${label}" needs at least two choices`);
    } else if (f.placeholder) o.placeholder = String(f.placeholder).trim().slice(0, 120);
    return o;
  });
  const list = a => [...new Set((Array.isArray(a) ? a : []).map(x => String(x).trim()).filter(Boolean))].slice(0, 100);
  const form_type = FORM_TYPES[fs?.form_type] ? fs.form_type : 'general';
  return {
    ...(fs?.icon ? { icon: String(fs.icon).slice(0, 20) } : {}),
    form_type,
    lists: {
      block: list(fs?.lists?.block),
      floor: list(fs?.lists?.floor ?? ['Ground floor', '1st floor', '2nd floor', '3rd floor', '4th floor']),
      branch: list(fs?.lists?.branch),
    },
    fields: out,
  };
}

function buildFormCheck(schema, data = {}, skip = () => false) {
  const errs = {},
    missing = [];
  for (const f of fieldsOf(schema)) {
    if (skip(f)) continue;
    const v = data[f.key];
    const empty = v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
    if (f.required && empty) {
      missing.push(f.label);
      errs[f.key] = `Please fill in: ${f.label}`;
      continue;
    }
    if (empty) continue;
    const why =
      f.type === 'number' && isNaN(Number(v))
        ? 'must be a number'
        : f.type === 'email' && !isEmail(String(v).trim())
          ? 'not a valid email'
          : f.type === 'select' && !(f.options || []).includes(v) && !isOtherAnswer(f.options, v)
            ? 'pick one of the options'
            : f.type === 'multi_select' && (!Array.isArray(v) || v.some(x => !(f.options || []).includes(x)))
              ? 'pick from the options'
              : '';
    if (why) errs[f.key] = `${f.label}: ${why}`;
  }
  if (!Object.keys(errs).length) return;
  // one line the person can act on: the boxes still empty, then anything filled in wrongly
  const wrong = Object.values(errs).filter(m => !m.startsWith('Please fill in: '));
  throw bad([missing.length ? `Please fill in: ${missing.join(', ')}` : '', ...wrong].filter(Boolean).join('. '), errs);
}

// Plain running number per campus: 0001, 0002, ... (year 0 = one counter that never resets)
const normNo = no => {
  const s = String(no).trim();
  return /^\d+$/.test(s) ? s.padStart(4, '0') : s.toUpperCase();
};
async function nextTicketNo(tenant) {
  const r = await one(
    `INSERT INTO ticket_counters (tenant_id,year,last_number) VALUES (?,0,1)
    ON CONFLICT (tenant_id,year) DO UPDATE SET last_number=ticket_counters.last_number+1 RETURNING last_number`,
    tenant.id,
  );
  return String(r.last_number).padStart(4, '0');
}

async function addEvent(t, actor, type, o = {}) {
  fairStale(t.tenant_id); // whatever happened to a ticket, the Fair Score board is worked out afresh next time
  return (
    await insert('ticket_events', {
      tenant_id: t.tenant_id,
      ticket_id: t.id,
      actor_type: actor.type,
      actor_id: actor.id,
      actor_name: actor.name,
      event_type: type,
      from_value: o.from,
      to_value: o.to,
      body: o.body,
      is_internal: o.internal ? 1 : 0,
      meta: JSON.stringify(o.meta || {}),
      created_at: now(),
    })
  ).id;
}

// files arrive as [{name, type, data(base64 dataURL), source}]
const TICKET_FILES = ['jpeg', 'png', 'gif', 'webp', 'heic', 'pdf'];
async function saveFiles(t, eventId, files = [], byType) {
  if (!Array.isArray(files)) return;
  if (files.length > MAX_FILES) throw bad(`You can attach at most ${MAX_FILES} photos or files`);
  for (const f of files) {
    if (!f || typeof f !== 'object' || typeof f.data !== 'string') throw bad('Only photos or PDF files');
    // the bytes decide what a file is (not its name or the browser's word); HEIC photos become JPEG, so every browser and email app shows them
    let buf = Buffer.from(String(f.data).split(',').pop(), 'base64'),
      kind = kindOf(buf),
      name = String(f.name || 'file').slice(0, 120);
    // photos and PDFs only. A file that merely starts like a TIFF, BMP or AVIF used to be kept and offered for download under
    // whatever name it came with (timetable.html, fix.bat): those kinds are not taken any more.
    if (!kind || !TICKET_FILES.includes(kind)) throw bad('Only photos (JPG, PNG, GIF, WebP, HEIC) or PDF files');
    const max = kind === 'heic' ? 12 : 5; // the app shrinks other photos on the phone; HEIC is shrunk here
    if (buf.length > max * 1024 * 1024) throw new HttpErr(413, 'TOO_LARGE', `${name} is too large: each file must be under ${max} MB`);
    if (kind === 'heic')
      try {
        buf = await heicToJpeg(buf);
        kind = 'jpeg';
      } catch (e) {
        console.error(`photo ${name}: ${e.message}`);
      }
    else if (kind === 'jpeg') buf = jpegClean(buf); // without the place it was taken and the phone's details
    name = safeName(name, kind); // the name always ends the way the file really is (photo.jpg, never photo.jpg.exe)
    const key = crypto.randomBytes(18).toString('hex') + '.' + (kind === 'jpeg' ? 'jpg' : kind);
    fs.writeFileSync(path.join(UPLOAD_DIR, key), buf);
    await insert('attachments', {
      id: uid(),
      tenant_id: t.tenant_id,
      ticket_id: t.id,
      event_id: eventId,
      uploaded_by_type: byType,
      source: ['camera', 'gallery', 'file'].includes(f.source) ? f.source : 'file',
      file_name: name,
      mime_type: MIME[kind],
      size_bytes: buf.length,
      stamped_at: f.source === 'camera' ? now() : null,
      storage_key: key,
      created_at: now(),
    });
  }
}

// ---------- notifications (outbox + worker) ----------
const queue = [];
// Queue one email per recipient, written from that step's template (Email page → Emails sent) and these values.
async function notify(t, recipients, key, vars = {}, { hold } = {}) {
  // hold: write it but don't send (Resend later)
  const cfg = mailConfig(BASE),
    on = eventOn(cfg, key); // events switched off on the Email page are logged as skipped
  if (eventByKey(key)?.who === 'Requestor') vars = forRequestor(vars); // the priority is the team's own call: requestors never see it
  const v = { login_link: `${base()}/#/login`, ...vars },
    { subject, body } = renderTemplate(cfg, key, v);
  const blocks = Object.fromEntries(BLOCKS.filter(b => v[b]).map(b => [b, v[b]]));
  const requester = eventByKey(key)?.who === 'Requestor';
  const html = renderEmail({ subject, body, campus: t.tenant_id ? (await tenantRow(t.tenant_id))?.name : '', blocks, requester }),
    text_body = toText(body, blocks, requester);
  // an email that carries a password remembers it only until it is handed over (see scrub)
  const secret = PW_MAILS.includes(key) ? String(v.password || v.temp_password || '') || null : null;
  let queued = 0;
  for (const to of [...new Set(recipients.filter(Boolean))]) {
    const id = uid();
    await insert('notifications', {
      id,
      tenant_id: t.tenant_id,
      ticket_id: t.id || null,
      recipient: to,
      template_key: key,
      subject,
      body,
      html,
      text_body,
      secret,
      status: hold ? 'logged' : on ? 'queued' : 'skipped',
      last_error: hold ? 'Held: account added from provision/ at start-up. Use Resend to send it.' : null,
      created_at: now(),
    });
    if (on && !hold) {
      afterCommit(() => queue.push(id));
      queued++;
    } // inside a transaction the sender must not look before the row is there
  }
  return queued; // how many are on their way (0: this email is switched off, or held)
}
// Emails that carry a password. The stored copy keeps it only while the email may still have to go out: once it is handed
// over, the password is replaced by dots. A copy that never went is masked when the password in it has stopped working:
// a "forgot password" one after its hour, an invite or reset once the person has chosen their own password (or the
// temporary one ran out, TEMP_PW_DAYS after an admin issued it), a "password changed" notice as soon as it is not waiting.
const PW_MAILS = ['invite', 'password_reset', 'password_forgot', 'password_changed'],
  TEMP_PW_DAYS = 14;
const tempPwDead = iso => !!iso && iso < addH(now(), -24 * TEMP_PW_DAYS);
async function scrub(n) {
  if (!n?.secret) return;
  await run(
    'UPDATE notifications SET body=?, html=?, text_body=?, secret=NULL WHERE id=?',
    maskSecret(n.body, n.secret),
    maskSecret(n.html, n.secret),
    maskSecret(n.text_body, n.secret),
    n.id,
  );
}
async function scrubOld() {
  for (const n of await all(
    `SELECT n.id, n.body, n.html, n.text_body, n.secret FROM notifications n WHERE n.secret IS NOT NULL AND (n.status='sent'
    OR (n.template_key='password_forgot' AND n.created_at<?) OR (n.template_key='password_changed' AND n.status<>'queued')
    OR (n.template_key IN ('invite','password_reset') AND NOT EXISTS (SELECT 1 FROM users u WHERE lower(u.email)=lower(n.recipient) AND u.is_active=1 AND u.must_change_pw=1 AND (u.pw_issued_at IS NULL OR u.pw_issued_at>=?))))
    LIMIT 500`,
    addH(now(), -1),
    addH(now(), -24 * TEMP_PW_DAYS),
  ))
    await scrub(n);
}
setInterval(() => scrubOld().catch(e => console.error('mask passwords', e.message)), Number(process.env.SCRUB_TICK_MS) || 600e3);
setTimeout(() => scrubOld().catch(e => console.error('mask passwords', e.message)), 8000);
// A ticket waiting in its team's daily queue: its place in the line (1 = next), how many wait, and the day it reaches the team.
async function queueInfo(t) {
  if (!t.queued) return null;
  const svc = await one('SELECT name, daily_cap FROM services WHERE id=?', t.service_id);
  const { pos, waiting } = await one(
    `SELECT count(*) FILTER (WHERE queue_day<? OR (queue_day=? AND (created_at<? OR (created_at=? AND id<=?))))::int pos, count(*)::int waiting
    FROM tickets WHERE service_id=? AND queued=1`,
    t.queue_day,
    t.queue_day,
    t.created_at,
    t.created_at,
    t.id,
    t.service_id,
  );
  const lands_on = new Date(t.lands_at).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
  return { queue_no: pos, ahead: Math.max(0, pos - 1), waiting, daily_cap: svc?.daily_cap || 0, service: svc?.name || '', lands_at: t.lands_at, lands_on };
}
const queueNote = q =>
  q
    ? `${q.service} takes ${q.daily_cap} tickets a day and today's are full, so your ticket is in the queue. Queue number: ${q.queue_no}` +
      ` (${q.ahead ? `${q.ahead} ticket${q.ahead === 1 ? '' : 's'} ahead of you` : 'you are next'}). It reaches the team on ${q.lands_on}.`
    : '';
// The questions of a service's form a ticket email lists (the place fields go in Location), and one report's answers to them.
const answerFields = schema => fieldsOf(schema).filter(f => !f.key.startsWith('loc_'));
const formAnswers = (fields, fd) =>
  fields.map(f => [f.label, Array.isArray(fd[f.key]) ? fd[f.key].join(', ') : fd[f.key]]).filter(([, a]) => a !== undefined && a !== '');
// Everything a ticket email can show; `extra` adds the values for one step (note, hold reason…).
// sim = { ticket, event }: a change that is about to happen (the reply preview shows the email as it will be once it is saved)
async function ticketVars(t, extra = {}, sim = null) {
  t = (await one('SELECT * FROM tickets WHERE id=?', t.id)) || t;
  if (sim?.ticket) t = { ...t, ...sim.ticket };
  const tn = await tenantRow(t.tenant_id),
    svc = await one('SELECT name FROM services WHERE id=?', t.service_id),
    r = await one('SELECT name FROM requestors WHERE id=?', t.requestor_id);
  const svcRow = await one('SELECT name, form_schema FROM services WHERE id=?', t.service_id),
    fd = JSON.parse(t.form_data || '{}'),
    held = t.status === 'hold';
  const fields = answerFields(JSON.parse(svcRow?.form_schema || '{}')),
    answers = formAnswers(fields, fd);
  const provs = await handlersOf(t.tenant_id, t.service_id),
    provNames = provs.map(p => p.name).join(', ');
  const escName = t.escalated_to ? (await one('SELECT name FROM users WHERE id=?', t.escalated_to))?.name || '' : '';
  const q = t.status === 'open' ? await queueInfo(t) : null;
  const sug = t.kind === 'suggestion';
  const progress = {
    suggestion: sug,
    ...(q ? { queue_no: q.queue_no, queue_ahead: q.ahead, lands_on: q.lands_on, daily_cap: q.daily_cap } : {}),
    escalated_to: [...ACTIVE, 'hold'].includes(t.status) ? escName : '',
    status: t.status,
    service: svc?.name,
    due: sug ? '' : fmtIST(t.due_at),
    reopen_days: tn.reopen_window_days,
    closed_at: t.closed_at ? fmtIST(t.closed_at) : '',
    hold_reason: held && t.hold_reason ? holdReasons(tn).find(x => x.key === t.hold_reason)?.label || '' : '',
    resume_by: held && t.hold_due_at ? fmtIST(t.hold_due_at) : '',
  };
  const ticket_details = [
    ['Ticket', t.ticket_no],
    ['Service', svc?.name],
    ['Subject', t.subject],
    ['Description', t.description],
    ['Location', t.location],
    ...answers,
    ['Priority', t.priority[0].toUpperCase() + t.priority.slice(1)],
    ['Raised on', fmtIST(t.created_at)],
    ...(q ? [['Queue number', `${q.queue_no} · reaches the team on ${q.lands_on}`]] : []),
    ...(!sug && [...ACTIVE, 'hold'].includes(t.status) ? [['Target', fmtIST(t.due_at)]] : []),
    ['Handled by', provNames || 'Being assigned'],
  ]
    .filter(([, x]) => x !== undefined && x !== null && String(x).trim() !== '')
    .map(([k, x]) => [k, String(x)]);
  // photos: the ones sent with the ticket go with its details, later ones with the update they came with
  const files = await all('SELECT event_id, file_name, mime_type, storage_key FROM attachments WHERE ticket_id=? ORDER BY created_at', t.id);
  const pics = id =>
    files
      .filter(f => f.event_id === id && Object.values(SHOWN).includes(f.mime_type))
      .map(f => ({ url: `${base()}/api/files/${f.storage_key}`, name: f.file_name }));
  const first = await one("SELECT id FROM ticket_events WHERE ticket_id=? AND event_type='created' ORDER BY id LIMIT 1", t.id);
  if (first && pics(first.id).length) ticket_details.push(['Photos', pics(first.id)]);
  // Latest updates: the last 5, newest first. Each says who did it, what happened (coloured by step) and the note.
  // (staff emails: every public update; one requester's email: what they may see, see requestorVars)
  const SW = { hold: 'On hold', in_progress: 'Work started', open: 'Work resumed', closed: 'Resolved', rejected: 'Not accepted' };
  const TONE = {
    created: '#17B26A',
    landed: '#2E90FA',
    escalated: '#D92D20',
    hold: '#F79009',
    in_progress: '#7A5AF8',
    open: '#7A5AF8',
    closed: '#039855',
    rejected: '#667085',
    note: '#1e4b8f',
    reopened: '#0E9384',
    reopen_requested: '#0E9384',
    reopen_declined: '#667085',
    transferred: '#6172F3',
    separated: '#6172F3',
  };
  const inTeam = new Set(provs.map(p => p.id));
  const evs = [
    ...(sim?.event ? [sim.event] : []),
    ...(await all('SELECT * FROM ticket_events WHERE ticket_id=? AND is_internal=0 ORDER BY id DESC LIMIT 40', t.id)),
  ];
  const events = evs.map(e => {
    const m = JSON.parse(e.meta || '{}'),
      staff = e.actor_type === 'user',
      st = e.event_type === 'status_changed';
    const title =
      {
        created: 'Ticket received',
        separated: 'Handled separately',
        landed: `Reached the ${e.to_value} team`,
        escalated: `Escalated to ${e.to_value}`,
        note: staff ? 'Reply from the team' : 'Note added',
        reopened: 'Reopened',
        reopen_requested: 'Asked to reopen',
        reopen_declined: 'Kept closed',
        transferred: `Moved to the ${e.to_value} team`,
        status_changed: `${e.from_value === 'hold' && e.to_value === 'in_progress' ? 'Work resumed' : SW[e.to_value] || e.to_value}${m.hold_reason ? ` · ${m.hold_reason}` : ''}`,
      }[e.event_type] || e.event_type.replace(/_/g, ' ');
    const auto = /^Escalated automatically: the ticket passed (.+?)\.?$/.exec(e.body || ''); // rows written before the wording changed
    return {
      id: e.id,
      event_type: e.event_type,
      actor_type: e.actor_type,
      requestor_row: m.requestor_row || null,
      item: {
        at: new Date(e.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }),
        title,
        tone: e.event_type === 'note' && !staff ? '#0BA5EC' : TONE[st ? e.to_value : e.event_type] || '#1e4b8f',
        by:
          staff || e.actor_type === 'requestor'
            ? {
                id: e.actor_id || (staff ? null : t.requestor_id),
                name: e.actor_name || '',
                requestor: !staff,
                team: staff && inTeam.has(e.actor_id) ? svc?.name || '' : '',
              }
            : null,
        body: ['created', 'landed'].includes(e.event_type)
          ? ''
          : auto
            ? `The ticket passed ${auto[1]}, so a senior officer is now following it up.`
            : e.body || '',
        photos: e.event_type === 'created' || !e.id ? [] : pics(e.id),
      },
    };
  });
  const ticket_link = await trackUrl(t),
    staff_link = `${base()}/#/c/t/${t.id}?c=${t.tenant_id}`; // ?c=: a super admin lands in the ticket's campus
  const timeline = { more: events.length > 5, ticket_link, staff_link, items: events.slice(0, 5).map(x => x.item) };
  return {
    progress,
    ticket_details,
    timeline,
    _events: events,
    _fields: fields,
    _slug: tn.slug,
    escalated_to_name: escName,
    ticket_no: t.ticket_no,
    subject: t.subject,
    description: t.description || '',
    location: t.location || '',
    service: svc?.name || '',
    campus: tn.name,
    requestor_name: r?.name || '',
    status: STATUS_WORDS[t.status] || t.status,
    priority: t.priority[0].toUpperCase() + t.priority.slice(1),
    kind: sug ? 'Suggestion' : 'Ticket',
    due: sug ? 'No target (suggestion)' : fmtIST(t.due_at),
    providers: provNames,
    ticket_link,
    staff_link,
    portal_link: `${base()}/#/d/${tn.slug}`,
    reopen_days: tn.reopen_window_days,
    queue_no: q?.queue_no ?? '',
    lands_on: q?.lands_on || '',
    queue_note: queueNote(q),
    ...extra,
  };
}
const ROLE_NAMES = { provider: 'Service provider', tenant_admin: 'Campus admin', super_admin: 'Super admin' },
  UNIVERSITY = "St. Mary's Rehabilitation University";
// The requestor's step-by-step guide the app serves (public/guide), linked from a requestor's first ticket email.
const guideLink = kind => ({ kind, url: `${base()}/guide/${kind}.html` });
const staffVars = async (u, pw) => {
  const svcs = (
    await all('SELECT s.name FROM service_members m JOIN services s ON s.id=m.service_id WHERE m.user_id=? AND s.is_active=1 ORDER BY s.name', u.id)
  ).map(r => r.name);
  // each role reads what is true for it: a campus admin gets no "new ticket" emails, a super admin has every campus
  return {
    staff_name: u.name,
    staff_email: u.email,
    temp_password: pw,
    campus: u.tenant_id ? (await tenantRow(u.tenant_id))?.name : UNIVERSITY,
    role_name: ROLE_NAMES[u.role] || 'Staff',
    how_it_works: HOW_IT_WORKS[u.role] || HOW_IT_WORKS.provider,
    ...(u.role === 'super_admin' ? {} : { guide: { kind: 'provider', url: PROVIDER_GUIDE } }), // the welcome email links the provider guide (how tickets are worked)
    services: svcs.length
      ? svcs.join(', ')
      : u.role === 'provider'
        ? 'Not assigned yet. Your admin will add you to a service.'
        : u.role === 'super_admin'
          ? 'All campuses'
          : 'All services of your campus',
  };
};
// A ticket's public page; given a person's row on it, that person's own number and link (every row has its own: db.js gives one to rows from before).
// `slug`: the campus's, when the caller already has it (one email per person on a ticket looks it up once).
// A request between staff (Internal) is not on the public side: its "View your ticket" opens it in the staff app.
const trackUrl = async (t, row = null, slug = null) => {
  if (t.is_internal) return `${base()}/#/c/t/${t.id}?c=${t.tenant_id}`;
  slug ||= (await one('SELECT slug FROM tenants WHERE id=?', t.tenant_id)).slug;
  const k = row?.ticket_no ? row : t;
  return `${base()}/#/d/${slug}/t/${k.ticket_no}?k=${k.tracking_token}`;
};
// Statuses: queued → sent | failed (after 4 tries); 'logged' = no flow connected or sending paused (printed to the server log only).
const RETRY_MS = [60e3, 300e3, 1800e3],
  sending = new Set(),
  waiting = new Set(); // sending: being handed over now · waiting: a retry is timed
const retryLater = (id, a) => {
  waiting.add(id);
  setTimeout(
    () => {
      waiting.delete(id);
      queue.push(id);
    },
    RETRY_MS[Math.min(a, RETRY_MS.length) - 1],
  );
};
async function sendOne(id) {
  if (sending.has(id)) return; // the same email asked for twice (two taps on Resend): it goes once
  sending.add(id);
  try {
    const n = await one('SELECT * FROM notifications WHERE id=?', id);
    if (!n || n.status !== 'queued') return;
    const cfg = mailConfig(BASE);
    if (!cfg.url || !cfg.sending) {
      console.log(`✉  ${n.recipient} — ${n.subject}`);
      return await run(
        "UPDATE notifications SET status='logged', last_error=? WHERE id=?",
        cfg.url ? 'Sending is paused' : 'No Power Automate flow connected',
        id,
      );
    }
    const campus = n.tenant_id ? (await one('SELECT name FROM tenants WHERE id=?', n.tenant_id))?.name : '';
    const r = await postToFlow(cfg, {
      to: n.recipient,
      subject: n.subject,
      html: n.html || renderEmail({ subject: n.subject, body: n.body, campus }),
      text: n.text_body || toText(n.body),
    });
    if (r.ok) {
      // sent and masked in one step: nobody ever sees a sent copy with the password still in it
      if (n.secret)
        await run(
          "UPDATE notifications SET status='sent', sent_at=?, attempts=attempts+1, last_error=NULL, body=?, html=?, text_body=?, secret=NULL WHERE id=?",
          now(),
          maskSecret(n.body, n.secret),
          maskSecret(n.html, n.secret),
          maskSecret(n.text_body, n.secret),
          id,
        );
      else await run("UPDATE notifications SET status='sent', sent_at=?, attempts=attempts+1, last_error=NULL WHERE id=?", now(), id);
      await setSetting('mail_last_ok_at', now());
      return;
    }
    const a = n.attempts + 1;
    await run(
      'UPDATE notifications SET attempts=?, last_error=?, status=? WHERE id=?',
      a,
      `${r.status || 'network'}: ${r.hint}`,
      a >= 4 ? 'failed' : 'queued',
      id,
    );
    if (a < 4) retryLater(id, a);
  } catch (e) {
    // something went wrong on this side (the database, most likely): it counts as a try, so the email is retried or shown as failed, never left waiting unseen
    console.error('mail', e.message);
    try {
      const n = await one('SELECT attempts, status FROM notifications WHERE id=?', id);
      if (n?.status === 'queued') {
        const a = n.attempts + 1;
        await run(
          'UPDATE notifications SET attempts=?, last_error=?, status=? WHERE id=?',
          a,
          `server: ${String(e.message).slice(0, 200)}`,
          a >= 4 ? 'failed' : 'queued',
          id,
        );
        if (a < 4) retryLater(id, a);
      }
    } catch (e2) {
      console.error('mail', e2.message);
      retryLater(id, 1);
    } // even that failed: try again in a minute
  } finally {
    sending.delete(id);
  }
}
setInterval(() => {
  while (queue.length) sendOne(queue.shift());
}, 1000);
// Emails still waiting: after a restart, and every few minutes any that fell out of the line (nothing in memory knows them any more)
const requeue = async () => {
  for (const r of await all("SELECT id FROM notifications WHERE status='queued'"))
    if (!queue.includes(r.id) && !sending.has(r.id) && !waiting.has(r.id)) queue.push(r.id);
};
await requeue();
setInterval(() => requeue().catch(e => console.error('mail', e.message)), 300e3);

// ---------- morning brief (08:30 campus time, working days) ----------
// Campus admins: counts + every open ticket of the campus, by team. Service providers: the same for the tickets of their
// own team(s) only (a main team includes its sub-teams). Sent once a day per campus (remembered across restarts);
// a team with nothing open gets no email. Admins can also send it now from the Email page.
const DIGEST_MAX = Number(process.env.BRIEF_MAX_LINES) || 150; // lines per email; the rest is summed up at the end
// "Yesterday" in the brief is the last working day (and any days off after it): after a weekend it reads "Since Saturday",
// so what was raised and closed on the last working day and on the days off is never left out.
function briefSince(tn, day) {
  const cal = calendar(tn),
    wdOf = iso => new Date(new Intl.DateTimeFormat('en-CA', { timeZone: cal.tz }).format(new Date(iso)) + 'T12:00:00Z').getUTCDay();
  let d = localDay(cal.tz, new Date(Date.parse(day.start) - 3600e3).toISOString()),
    back = 1;
  while (back < 7 && cal.days.size && !cal.days.has(wdOf(d.start))) {
    d = localDay(cal.tz, new Date(Date.parse(d.start) - 3600e3).toISOString());
    back++;
  }
  return { start: d.start, label: back === 1 ? 'Yesterday' : `Since ${new Date(d.start).toLocaleDateString('en-IN', { timeZone: cal.tz, weekday: 'long' })}` };
}
async function briefFor(tn, sids) {
  // sids: null = whole campus
  const n = now(),
    day = localDay(tn.timezone || 'Asia/Kolkata', n),
    since = briefSince(tn, day);
  const w = `t.tenant_id=? AND t.joined_into IS NULL${sids ? ` AND t.service_id IN (${sids.map(() => '?').join()})` : ''}`,
    a = [tn.id, ...(sids || [])];
  const open = await all(
    `SELECT t.ticket_no, t.subject, t.status, t.due_at, t.hold_due_at, t.location, t.kind, t.queued, s.name team, t.created_at
    FROM tickets t JOIN services s ON s.id=t.service_id WHERE ${w} AND t.status IN ('open','in_progress','hold') ORDER BY s.name, t.due_at NULLS LAST, t.created_at`,
    ...a,
  );
  const y = await one(
    `SELECT count(*) FILTER (WHERE t.created_at>=? AND t.created_at<?)::int raised, count(*) FILTER (WHERE t.status='closed' AND t.closed_at>=? AND t.closed_at<?)::int closed FROM tickets t WHERE ${w}`,
    since.start,
    day.start,
    since.start,
    day.start,
    ...a,
  );
  const live = open.filter(t => !t.queued),
    sug = live.filter(t => t.kind === 'suggestion'),
    work = live.filter(t => t.kind !== 'suggestion');
  const stuck = t => t.status === 'hold' && !!t.hold_due_at && t.hold_due_at < n; // on hold past the limit its reason allows
  const group = t => (t.status === 'hold' ? 'hold' : !t.due_at ? 'open' : t.due_at < n ? 'overdue' : t.due_at < day.next ? 'today' : 'open');
  const by = { overdue: [], today: [], hold: [], open: [] };
  for (const t of work) by[group(t)].push(t);
  by.hold.sort((x, z) => stuck(z) - stuck(x)); // the ones past their limit first
  const c = {
    open: work.filter(t => t.status === 'open').length,
    in_progress: work.filter(t => t.status === 'in_progress').length,
    hold: by.hold.length,
    stuck: by.hold.filter(stuck).length,
    overdue: by.overdue.length,
    today: by.today.length,
    queued: open.filter(t => t.queued).length,
    suggestions: sug.length,
    raised: y.raised,
    closed: y.closed,
  };
  const counts = `${work.length} open · Overdue ${c.overdue} · Due today ${c.today} · In progress ${c.in_progress} · On hold ${c.hold}${c.stuck ? ` (${c.stuck} past the hold limit)` : ''}${c.queued ? ` · In queue ${c.queued}` : ''}${c.suggestions ? ` · Suggestions ${c.suggestions}` : ''}\n${since.label}: ${c.raised} raised, ${c.closed} closed`;
  const line = t =>
    `#${t.ticket_no} · ${t.subject}${t.location ? ` · ${t.location}` : ''}${sids && sids.length < 2 ? '' : ` · ${t.team}`} · ${t.status === 'hold' ? (stuck(t) ? `hold limit passed ${fmtIST(t.hold_due_at)}` : `resume by ${t.hold_due_at ? fmtIST(t.hold_due_at) : '—'}`) : t.due_at ? `${t.due_at < n ? 'was due' : 'due'} ${fmtIST(t.due_at)}` : 'no target'}`;
  // at most DIGEST_MAX lines in one email: a heading is printed only above lines that are shown, and the rest is summed up at the end
  let left = DIGEST_MAX;
  const out = [],
    rest = [];
  const add = (label, list, text, noun) => {
    const show = list.slice(0, left);
    left -= show.length;
    if (show.length) out.push(`\n${label.toUpperCase()} (${list.length}${show.length < list.length ? `, first ${show.length} shown` : ''})`, ...show.map(text));
    if (show.length < list.length) rest.push(`${list.length - show.length} ${noun}`);
  };
  for (const [k, label, noun] of [
    ['overdue', 'Overdue', 'overdue'],
    ['today', 'Due today', 'due today'],
    ['hold', 'On hold', 'on hold'],
    ['open', 'Other open', 'other open'],
  ])
    if (by[k].length) add(label, by[k], line, noun);
  if (sug.length) add('Suggestions waiting', sug, t => `#${t.ticket_no} · ${t.subject} · ${t.team}`, `suggestion${sug.length === 1 ? '' : 's'}`);
  if (rest.length) out.push(`\n…and more in ONE Desk: ${rest.join(', ')}.`);
  return {
    count: work.length,
    open_text: work.length ? `${work.length} open ticket${work.length === 1 ? '' : 's'}` : 'nothing open',
    counts,
    list: out.join('\n') || 'Nothing open. All clear!',
    any: work.length + sug.length + c.queued + c.raised + c.closed > 0,
  };
}
// Returns { written, sent }: emails written to the log, and how many of them are on their way (0 when this email is switched off).
async function sendBriefs(tn, { force } = {}) {
  const dayKey = localDay(tn.timezone || 'Asia/Kolkata').start.slice(0, 10),
    date = new Date().toLocaleDateString('en-IN', { timeZone: tn.timezone || 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' });
  // the day is marked before the first email: whatever goes wrong half-way, nobody gets this morning's brief a second time
  if (!force) await setSetting('digest:' + tn.id, dayKey);
  let written = 0,
    sent = 0;
  const post = async (u, key, vars) => {
    try {
      sent += await notify({ tenant_id: tn.id }, [u.email], key, vars);
      written++;
    } catch (e) {
      console.error('morning brief', tn.code, u.email, e.message);
    }
  }; // one person's failure never stops the others
  // campus admins: the whole campus
  const admins = await all("SELECT * FROM users WHERE tenant_id=? AND is_active=1 AND role='tenant_admin'", tn.id);
  if (admins.length) {
    const b = await briefFor(tn, null);
    if (b.any || force)
      for (const u of admins)
        await post(u, 'digest_admin', {
          staff_name: u.name,
          campus: tn.name,
          date,
          count: b.count,
          open_text: b.open_text,
          counts: b.counts,
          ticket_list: b.list,
        });
  }
  // service providers: their own team(s) only
  for (const u of await all(
    `SELECT DISTINCT u.* FROM users u JOIN service_members m ON m.user_id=u.id WHERE m.tenant_id=? AND u.is_active=1 AND u.role='provider'`,
    tn.id,
  )) {
    try {
      const sids = await myServiceIds(u, tn.id);
      if (!sids.length) continue;
      const b = await briefFor(tn, sids);
      if (!b.count && !force) continue;
      const teams = (
        await all(`SELECT s.name FROM service_members m JOIN services s ON s.id=m.service_id WHERE m.user_id=? AND s.tenant_id=? ORDER BY s.name`, u.id, tn.id)
      ).map(r => r.name);
      await post(u, 'digest', {
        staff_name: u.name,
        campus: tn.name,
        team: teams.join(', ') || 'Your team',
        date,
        count: b.count,
        open_text: b.open_text,
        counts: b.counts,
        ticket_list: b.list,
      });
    } catch (e) {
      console.error('morning brief', tn.code, u.email, e.message);
    }
  }
  return { written, sent };
}
// Sent between 08:30 and BRIEF_UNTIL campus time. A server that was down all morning does not send "Good morning" in the evening.
const BRIEF_FROM = '08:30',
  BRIEF_UNTIL = '11:00';
async function digest() {
  for (const tn of await all('SELECT * FROM tenants WHERE is_active=1')) {
    try {
      // one campus's trouble (a wrong setting, a database hiccup) never holds up the campuses after it
      const cal = calendar(tn),
        hm = new Intl.DateTimeFormat('en-GB', { timeZone: cal.tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
      const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: cal.tz }).format(new Date()),
        wd = new Date(ymd + 'T12:00:00Z').getUTCDay();
      if (hm < BRIEF_FROM || hm >= BRIEF_UNTIL || !cal.days.has(wd) || getSettings()['digest:' + tn.id] === localDay(cal.tz).start.slice(0, 10)) continue;
      await sendBriefs(tn);
    } catch (e) {
      console.error('morning brief', tn.code, e.message);
    }
  }
}
setInterval(job('digest', digest), Number(process.env.BRIEF_TICK_MS) || 60e3); // (the tests look every second)

// ---------- escalation ----------
// A ticket goes to its service's providers first. When it misses its target (or a hold passes its limit) by the
// campus's "escalate after" working days, it escalates to the service's escalation person (else a campus admin, else the super admin).
// The team's own time (hours, Services → Escalate after) wins over the campus's (days, SLA & points); a sub-team without one uses its main team's.
function escalationDue(t, tn, team = {}) {
  const cal = calendar(teamHours(tn, team.row)),
    hours = team.hours ?? null,
    holds = team.holds ?? tn.escalate_holds;
  const mins = hours != null ? Math.round(hours * 60) : Math.round((tn.escalate_after_days || 0) * (cal.end - cal.start));
  const from = ACTIVE.includes(t.status) ? t.due_at : holds ? t.hold_due_at : null;
  if (!from) return null;
  return mins > 0 ? addWorking(cal, from, mins) : from; // 0 days = the moment the target is missed
}
const escalationOfficers = sid =>
  all(
    `SELECT u.id, u.name, u.email FROM service_escalations e JOIN users u ON u.id=e.user_id
  WHERE e.service_id=? AND u.is_active=1 ORDER BY u.name`,
    sid,
  );
async function escalate(t) {
  // the service's escalation officers (any number), else its parent team's, else a campus admin, else the super admin
  const svc = await one('SELECT parent_id FROM services WHERE id=?', t.service_id);
  let officers = await escalationOfficers(t.service_id);
  if (!officers.length && svc?.parent_id) officers = await escalationOfficers(svc.parent_id);
  const target =
    officers[0] ||
    (await one("SELECT id, name, email FROM users WHERE tenant_id=? AND role='tenant_admin' AND is_active=1 ORDER BY name LIMIT 1", t.tenant_id)) ||
    (await one("SELECT id, name, email FROM users WHERE role='super_admin' AND is_active=1 ORDER BY name LIMIT 1")); // no campus admin: the super admin
  if (!target) return; // nobody to escalate to: the ticket stays on the attention list as overdue
  const ts = now(),
    missed = t.status === 'hold' ? `its hold limit of ${fmtIST(t.hold_due_at)}` : `its target of ${fmtIST(t.due_at)}`;
  const done = await tx(async () => {
    if (!(await run('UPDATE tickets SET escalated_at=?, escalated_to=?, updated_at=? WHERE id=? AND escalated_at IS NULL', ts, target.id, ts, t.id)).changes)
      return false;
    await addEvent(t, { type: 'system', name: 'ONE Desk' }, 'escalated', {
      to: officers.length ? officers.map(o => o.name).join(', ') : target.name,
      body: `The ticket passed ${missed}, so a senior officer is now following it up.`,
    });
    return true;
  });
  if (!done) return;
  const names = officers.length ? officers.map(o => o.name).join(', ') : target.name;
  const v = await ticketVars(t, { escalated_to_name: names, note: `The ticket passed ${missed}.` });
  await notify(t, officers.length ? officers.map(o => o.email) : [target.email], 'escalated', v); // only the escalation officers (or the admin when the team has none)
  await notifyRequestors(t, 'escalated_requestor', v);
}
async function runEscalations() {
  const n = now();
  for (const tn of await all('SELECT * FROM tenants WHERE is_active=1')) {
    const due = await all(
      `SELECT * FROM tickets WHERE tenant_id=? AND escalated_at IS NULL AND joined_into IS NULL AND ((status IN ('open','in_progress') AND due_at<?) OR (status='hold' AND hold_due_at<?))`,
      tn.id,
      n,
      n,
    );
    const teams = Object.fromEntries(
      (
        await all(
          `SELECT s.id, coalesce(s.escalate_after_hours, p.escalate_after_hours) h, coalesce(s.escalate_holds, p.escalate_holds) holds,
      s.work_start, s.work_end, s.work_days, p.work_start p_work_start, p.work_end p_work_end, p.work_days p_work_days FROM services s LEFT JOIN services p ON p.id=s.parent_id WHERE s.tenant_id=?`,
          tn.id,
        )
      ).map(r => [r.id, { hours: r.h, holds: r.holds, row: r }]),
    );
    for (const t of due) {
      try {
        const at = escalationDue(t, tn, teams[t.service_id]);
        if (at && at <= n) await escalate(t);
      } catch (e) {
        console.error('escalation', t.ticket_no, e.message);
      }
    }
  }
}
const escalations = job('escalation', runEscalations);
setInterval(escalations, 60e3);
setTimeout(escalations, 3000);

// ---------- team daily intake (Services → Tickets a day) ----------
// A service may take N tickets a day. Past that, a portal ticket gets a place in the service's queue and lands on the next
// working day that still has room, at the start of working hours: only then do the providers see it and get the email.
const nextDay = ymd => {
  const d = new Date(ymd + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};
async function queueSlot(tn, svc, today) {
  await one('SELECT pg_advisory_xact_lock(hashtext(?)) AS x', 'cap|' + svc.id); // tickets for one team take their places one at a time
  const cal = await calFor(tn, svc.id),
    cap = svc.daily_cap;
  let d = today;
  for (let i = 0; i < 1000; i++) {
    if (d === today || cal.days.has(new Date(d + 'T00:00:00Z').getUTCDay())) {
      const { n } = await one(
        'SELECT count(*)::int n FROM tickets WHERE service_id=? AND joined_into IS NULL AND (queue_day=? OR (queue_day IS NULL AND created_date=?))',
        svc.id,
        d,
        d,
      );
      if (n < cap) return d === today ? { day: d } : { day: d, queued: true, lands_at: addWorking(cal, dateStart(cal.tz, d), 0) };
    }
    d = nextDay(d);
  }
  throw new HttpErr(429, 'QUEUE_FULL', "This team's queue is full for the coming months. Please contact the help desk.");
}
async function releaseQueued() {
  for (const t of await all('SELECT * FROM tickets WHERE queued=1 AND joined_into IS NULL AND lands_at<=? ORDER BY queue_day, created_at LIMIT 1000', now())) {
    const svc = await one('SELECT name FROM services WHERE id=?', t.service_id);
    const done = await tx(async () => {
      if (!(await run('UPDATE tickets SET queued=0, updated_at=? WHERE id=? AND queued=1', now(), t.id)).changes) return false;
      await addEvent(t, { type: 'system', name: 'ONE Desk' }, 'landed', { to: svc?.name, body: 'Your ticket has reached the team from the queue.' });
      return true;
    });
    if (!done) continue;
    const v = await ticketVars(t);
    await notify(t, await teamEmails(t.tenant_id, t.service_id), 'new_ticket', v);
    await notifyRequestors(t, 'queue_landed', v);
  }
}
// due reminders: email the provider once; they stay on Home until marked done
async function fireReminders() {
  for (const m of await all(
    'SELECT m.*, u.email, u.name, u.is_active FROM ticket_reminders m JOIN users u ON u.id=m.user_id WHERE m.fired_at IS NULL AND m.done_at IS NULL AND m.remind_at<=? ORDER BY m.remind_at LIMIT 500',
    now(),
  )) {
    await tx(async () => {
      // the mark and the email are saved together: a restart in between can neither lose the reminder nor send it twice
      if (!(await run('UPDATE ticket_reminders SET fired_at=? WHERE id=? AND fired_at IS NULL', now(), m.id)).changes) return;
      const t = await one('SELECT * FROM tickets WHERE id=?', m.ticket_id);
      if (!t || !m.is_active) return;
      // the ticket moved to a team this person is not in (or they left the team): they can no longer open it, so its details are not mailed to them
      if (!(await canOpen(await one('SELECT * FROM users WHERE id=?', m.user_id), t))) {
        await run('UPDATE ticket_reminders SET done_at=? WHERE id=?', now(), m.id);
        return;
      }
      await notify(t, [m.email], 'reminder', await ticketVars(t, { note: m.note, actor_name: m.name }));
    });
  }
}
const reminders = job('reminders', fireReminders);
setInterval(reminders, 60e3);
setTimeout(reminders, 5000);
const releases = job('queue', releaseQueued);
setInterval(releases, 60e3);
setTimeout(releases, 4000);

// ---------- ticket creation (shared by portal and staff) ----------
const dailyLimits = tn => ({ ...DAILY_LIMITS, ...(tn.daily_limits ? JSON.parse(tn.daily_limits) : {}) });
// Public form: each email may raise N tickets per local day (5 by default, 9 for faculty). Staff-entered tickets don't count.
async function checkDailyLimit(tn, b) {
  const type = b.requestor_type || 'student',
    max = dailyLimits(tn)[type] ?? DAILY_LIMITS.student,
    day = localDay(tn.timezone || 'Asia/Kolkata');
  const { n } = await one(
    `SELECT count(*)::int n FROM tickets t JOIN requestors r ON r.id=t.requestor_id
    WHERE t.tenant_id=? AND t.channel='portal' AND lower(r.email)=? AND t.created_at>=?
      AND NOT EXISTS (SELECT 1 FROM ticket_events e WHERE e.ticket_id=t.id AND e.event_type='created' AND e.meta LIKE '%"split_from"%')`,
    tn.id,
    String(b.email).toLowerCase().trim(),
    day.start,
  );
  if (n < max) return;
  const when = new Date(day.next).toLocaleString('en-IN', { timeZone: tn.timezone || 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
  throw new HttpErr(
    429,
    'DAILY_LIMIT',
    `Daily limit reached: ${{ student: 'students', faculty: 'faculty', staff: 'staff', parent: 'parents', visitor: 'visitors' }[type] || 'each person'} can raise ${max} tickets a day, and ${String(b.email).trim()} has raised ${n} today. ` +
      `You can raise a new ticket after ${when}. For something urgent, add a note to one of today's tickets or contact the help desk.`,
  );
}
const DESC_MAX = 5000; // characters in a ticket's description
// The team's notices the requester read before raising the ticket: noted for the team (an internal line) and counted on
// the notice. Only published, started notices of the ticket's own team or its main team count: those are the ones the pop-up shows.
async function noticesRead(t, svc, ids) {
  const seen = Array.isArray(ids) ? [...new Set(ids.map(String))].filter(x => UUID.test(x)).slice(0, 10) : [],
    n = now();
  for (const nid of seen) {
    const nt = await one(
      `SELECT id, title, kind FROM notices WHERE id=? AND tenant_id=? AND service_id IN (?, ?) AND deleted_at IS NULL AND status='published' AND (starts_at IS NULL OR starts_at<=?)`,
      nid,
      t.tenant_id,
      svc.id,
      svc.parent_id || svc.id,
      n,
    );
    if (!nt) continue;
    await run('UPDATE notices SET raised=raised+1 WHERE id=?', nt.id);
    await addEvent(t, { type: 'system', name: 'ONE Desk' }, 'notice_seen', {
      body: `The requester read the ${nt.kind === 'policy' ? 'policy' : 'notice'} "${nt.title}" and still raised this ticket.`,
      internal: true,
      meta: { notice_id: nt.id },
    });
  }
}
async function createTicket(tenant, b, opts) {
  const svc = await one(`SELECT * FROM services s WHERE s.id=? AND s.tenant_id=? AND ${OPEN_TEAM('s')}`, b.service_id, tenant.id);
  if (!svc || (isFood(JSON.parse(svc.form_schema || '{}')) && !campusOn(await tenantRow(tenant.id), 'canteen'))) throw notFound(); // Canteen switched off
  // a name and a subject are one line each (they go into email subjects); the description has a length limit
  b.name = oneLine(b.name, 120);
  b.subject = oneLine(b.subject, 200);
  req_(b.name, opts.actor?.type === 'user' ? 'Please fill in the requester’s name' : 'Please fill in your name');
  req_(b.subject, 'Please fill in the subject');
  if (b.description !== undefined && b.description !== null && opts.channel !== 'mail') {
    // a forwarded mail keeps the whole mail (the mail desk limits it)
    if (!['string', 'number'].includes(typeof b.description)) throw bad('The description must be text');
    b.description = String(b.description).replace(/\u0000/g, '');
    if (b.description.length > DESC_MAX)
      throw bad(
        `Please keep the description under ${DESC_MAX.toLocaleString('en-IN')} characters (it has ${b.description.length.toLocaleString('en-IN')}). A photo or a second note can carry the rest.`,
      );
  }
  // exactly one address, trimmed and lower-cased once: every email about this ticket goes to it (a forwarded mail keeps its sender's address)
  b.email =
    oneEmail(b.email) ||
    (opts.channel === 'mail'
      ? String(b.email || '')
          .trim()
          .toLowerCase()
      : '');
  if (!b.email) throw bad('Please enter a valid email address, so we can send you updates');
  if (b.requestor_type && !REQUESTOR_TYPES.includes(b.requestor_type)) throw bad('Bad requestor type');
  const schema = JSON.parse(svc.form_schema || '{}'),
    portal = opts.channel === 'portal';
  // Suggestion box (on the same form): an idea for the team, not a problem; no location, no service questions, no target time
  const suggestion = b.kind === 'suggestion';
  // a suggestion keeps only the student's own details (branch, ID, department); the service's problem questions are skipped
  const fd = suggestion ? Object.fromEntries(Object.entries(b.form_data || {}).filter(([k]) => k.startsWith('stu_'))) : b.form_data || {};
  if (suggestion) b.form_data = fd;
  // student details (branch, student ID, department) are asked only when the person says they are a student;
  // everyone else gives the ID and department that match who they are (faculty ID, staff ID, ward's ID…)
  const asStudent = hasStudent(schema) && (b.requestor_type || 'student') === 'student';
  if (!asStudent) for (const k of Object.keys(fd)) if (k.startsWith('stu_')) delete fd[k];
  // public form: the requestor's own details are required; the service's questions follow their Required setting
  if (portal) {
    if (!/^\+?[0-9 -]{7,15}$/.test(String(b.phone || '').trim())) throw bad('Please enter a valid phone number (7–15 digits)');
    if (!asStudent && !opts.food) {
      req_(b.identifier, 'Please fill in your ID (student ID, faculty ID, staff ID, or for visitors where you are from)');
      req_(b.department, 'Please fill in your department (or for visitors the purpose of the visit)');
    }
  }
  if (!opts.food) buildFormCheck(schema, fd, f => (f.key.startsWith('stu_') && !asStudent) || (suggestion && !f.key.startsWith('stu_'))); // a food complaint has its own questions (meal, problem, photo)
  // the form type's answers fill the ticket's location and the requestor's ID / department
  if (b.location !== undefined && b.location !== null) b.location = oneLine(b.location, 200); // one line, like the subject
  if (suggestion) {
    req_(b.description, 'Please write your suggestion');
    b.location = b.location || null;
  } else if (hasLocation(schema)) b.location = oneLine([fd.loc_block, fd.loc_floor, fd.loc_room].filter(Boolean).join(' · '), 200);
  else if (isGeneral(schema) && opts.channel !== 'internal') req_(b.location, 'Please fill in the location');
  if (asStudent) Object.assign(b, { identifier: fd.stu_id, department: fd.stu_dept, requestor_type: 'student' });
  if (b.idempotency_key) {
    const ex = await one('SELECT * FROM tickets WHERE tenant_id=? AND idempotency_key=?', tenant.id, b.idempotency_key);
    if (ex) return ex;
  }
  if (portal) await checkDailyLimit(tenant, b);
  // same-day duplicates: a report from the portal joins today's open ticket for the same place and problem (merge.js)
  const ts = now(),
    day = dayIn(tenant.timezone, ts),
    lkey = opts.channel === 'internal' ? null : locationKey(schema, fd, b.location),
    prob = problemOf(schema, fd);
  const mergeable = !suggestion && portal && lkey && prob && b.merge !== 'no';
  let t,
    first = false,
    merged = null; // first: this person's first report here, so the email also links the guide
  try {
    t = await tx(async () => {
      // every report for this place today waits its turn here, so 200 at once still make one ticket
      if (mergeable) await one('SELECT pg_advisory_xact_lock(hashtext(?)) AS x', `${tenant.id}|${svc.id}|${lkey}|${day}`);
      const email = b.email ? String(b.email).toLowerCase().trim() : null,
        phone = b.phone ? String(b.phone).trim() : null,
        contact = email || phone;
      // a person is found by their email; by phone only when no email was given. A phone number someone else also typed
      // must never hand that person's record (and the name on their older tickets) to the new person.
      let r = email
        ? await one('SELECT * FROM requestors WHERE tenant_id=? AND lower(email)=?', tenant.id, email)
        : phone
          ? await one('SELECT * FROM requestors WHERE tenant_id=? AND phone=?', tenant.id, phone)
          : null;
      first = !r || !(await one('SELECT 1 AS x FROM ticket_requestors WHERE requestor_id=? LIMIT 1', r.id));
      // anyone can type any email on the public form, so a new report only fills what the record lacks: it never changes the
      // name, phone or details on someone's older tickets (this report keeps the name typed here on its own requestor row)
      if (r)
        await run(
          'UPDATE requestors SET email=coalesce(email,?), phone=coalesce(phone,?), requestor_type=coalesce(requestor_type,?), identifier=coalesce(identifier,?), department=coalesce(department,?) WHERE id=?',
          email,
          phone,
          b.requestor_type || null,
          b.identifier || null,
          b.department || null,
          r.id,
        );
      else
        r = await insert('requestors', {
          id: uid(),
          tenant_id: tenant.id,
          name: b.name,
          email,
          phone,
          requestor_type: b.requestor_type,
          identifier: b.identifier,
          department: b.department,
        });
      const m = mergeable && (await findMatch(tenant, svc.id, lkey, prob, day));
      if (m) {
        if (mergeMode() === 'confirm' && b.merge !== 'yes') // the form asks "Same issue?" first
        {
          const n = m.affected_count || 1; // how many and the problem in the asker's own words: a number or subject would be another student's
          throw new HttpErr(409, 'POSSIBLE_DUPLICATE', `This problem was already reported here today (${n} ${n === 1 ? 'person' : 'people'}). Same issue?`, {
            affected_count: n,
            service: svc.name,
            problem: prob.label,
          });
        }
        merged = await joinTicket(m, r, b, contact, opts.actor, ts, tenant);
        if (merged) {
          if (!merged.again) await noticesRead(merged.ticket, svc, b.seen_notices);
          return merged.ticket;
        } // a report that joins an existing ticket counts too
      }
      const byStaff = PRIORITIES.includes(b.priority) && opts.actor.type === 'user',
        priority = byStaff ? b.priority : suggestion ? 'low' : 'medium';
      // the team's daily intake: past it, a portal ticket waits in the team's queue (staff-entered tickets always land now)
      const slot = !suggestion && portal && svc.daily_cap > 0 ? await queueSlot(tenant, svc, day) : { day };
      const t = await insert('tickets', {
        id: uid(),
        tenant_id: tenant.id,
        ticket_no: await nextTicketNo(tenant),
        service_id: svc.id,
        requestor_id: r.id,
        subject: String(b.subject).slice(0, 200),
        description: b.description,
        location: b.location,
        form_data: JSON.stringify(b.form_data || {}),
        priority,
        status: 'open',
        channel: opts.channel,
        is_internal: opts.channel === 'internal' ? 1 : 0,
        created_by_user_id: opts.actor.type === 'user' ? opts.actor.id : null,
        due_at: suggestion ? null : await dueFrom(tenant.id, slot.lands_at || ts, (await targetHours(tenant.id, svc.id, priority)) * 60, svc.id),
        kind: suggestion ? 'suggestion' : 'issue',
        tracking_token: crypto.randomBytes(24).toString('base64url'),
        idempotency_key: b.idempotency_key || null,
        created_at: ts,
        updated_at: ts,
        held_minutes: 0,
        reopen_count: 0,
        location_key: lkey,
        problem_key: prob?.key,
        problem_label: prob?.label,
        created_date: day,
        affected_count: 1,
        priority_by_staff: byStaff ? 1 : 0,
        not_merged: b.merge === 'no' ? 1 : 0,
        queued: slot.queued ? 1 : 0,
        queue_day: slot.day,
        lands_at: slot.lands_at || null,
      });
      await insert('ticket_requestors', {
        id: uid(),
        tenant_id: tenant.id,
        ticket_id: t.id,
        ticket_no: t.ticket_no,
        tracking_token: t.tracking_token,
        requestor_id: r.id,
        name: b.name,
        contact,
        raised_at: ts,
        is_first: 1,
        subject: t.subject,
        description: b.description,
        form_data: t.form_data,
      });
      const ev = await addEvent(t, opts.actor, 'created', { to: svc.name, meta: b.related_ticket_no ? { related_ticket_no: b.related_ticket_no } : {} });
      await saveFiles(t, ev, b.files, opts.actor.type);
      await noticesRead(t, svc, b.seen_notices);
      return t;
    });
  } catch (e) {
    // the same submission arriving twice at once: the unique index keeps one, return it
    const ex =
      e.code === '23505' && b.idempotency_key && (await one('SELECT * FROM tickets WHERE tenant_id=? AND idempotency_key=?', tenant.id, b.idempotency_key));
    if (ex) return ex;
    throw e;
  }
  if (merged) {
    // the person gets their own acknowledgement, under their own number and link; the providers already have it
    const others = merged.count - 1,
      guide = first ? { guide: guideLink('requestor') } : {},
      row = merged.row;
    const note = `Known issue: ${others} other${others === 1 ? '' : 's'} reported this too. The team is fixing it as one job. You will get every update by email, under your own number.`;
    if (merged.added)
      await notify(t, await teamEmails(t.tenant_id, t.service_id), 'requestor_note', await ticketVars(t, { note: merged.added, requestor_name: b.name }));
    if (!merged.again)
      await notify(t, [b.email || null], 'created', { ...(await requestorVars(t, await ticketVars(t, { affected_note: note }), row)), ...guide });
    return Object.assign(t, { merged: true, affected_count: merged.count, own_no: row.ticket_no, own_token: row.tracking_token });
  }
  const v = await ticketVars(t);
  await notify(t, [b.email || null], 'created', first ? { ...v, guide: guideLink('requestor') } : v);
  if (!t.queued) await notify(t, await teamEmails(tenant.id, svc.id), 'new_ticket', v); // a queued ticket reaches the providers on the day it lands
  return t;
}

// ---------- same-day duplicate reports (rules in merge.js) ----------
const mergeMode = () => [getSettings().merge_mode, process.env.DUPLICATE_MERGE_MODE].find(m => MERGE_MODES.includes(m)) || 'silent';
// The ticket a report joins: same campus, service, place and problem, raised the same day, not closed or rejected
async function findMatch(tn, svcId, lkey, prob, day) {
  const base = `tenant_id=? AND service_id=? AND location_key=? AND created_date=? AND status IN (${MERGEABLE.map(() => '?').join()})`,
    a = [tn.id, svcId, lkey, day, ...MERGEABLE];
  if (!prob.fuzzy) return one(`SELECT * FROM tickets WHERE ${base} AND problem_key=? ORDER BY created_at LIMIT 1`, ...a, prob.key);
  const typed = prob.key.slice(6); // "Other": the typed words, matched by similarity
  if (trgm)
    return one(
      `SELECT * FROM tickets WHERE ${base} AND problem_key LIKE 'other:%' AND similarity(substr(problem_key, 7), ?) >= ?
    ORDER BY similarity(substr(problem_key, 7), ?) DESC, created_at LIMIT 1`,
      ...a,
      typed,
      SIMILARITY_STRICT,
      typed,
    );
  return (await all(`SELECT * FROM tickets WHERE ${base} AND problem_key LIKE 'other:%' ORDER BY created_at`, ...a))
    .map(t => [t, similarity(t.problem_key.slice(6), typed)])
    .filter(([, x]) => x >= SIMILARITY_STRICT)
    .sort((x, y) => y[1] - x[1])[0]?.[0];
}
// A later report of the same problem: one more requestor (and their photos) on the ticket, under their own number and link
// from the campus counter, so no two students share a number. The same person never counts twice, and keeps the number they have.
// The match was read without a lock: a Join may have taken that ticket since. Locked and read again, a joined ticket hands the report to the
// one it went into (same service and place: the join checked both); a ticket closed meanwhile takes none (null: the caller raises a new one).
async function joinTicket(m, r, b, contact, actor, ts, tenant) {
  let t = await one('SELECT * FROM tickets WHERE id=? FOR UPDATE', m.id);
  for (let hop = 0; t?.joined_into && hop < 5; hop++) t = await one('SELECT * FROM tickets WHERE id=? FOR UPDATE', t.joined_into);
  if (!t || t.joined_into || !MERGEABLE.includes(t.status)) return null;
  const had = await one('SELECT * FROM ticket_requestors WHERE ticket_id=? AND contact=? AND detached_at IS NULL', t.id, contact);
  if (had) {
    // the same person reports it again: what is new (other words, a photo) is added as their own note, never dropped
    const words = String(b.description || '')
        .trim()
        .slice(0, 5000),
      files = Array.isArray(b.files) ? b.files.filter(Boolean) : [];
    const told =
      (words && [had.description, t.description].some(x => String(x || '').trim() === words)) ||
      (words &&
        (await all("SELECT body FROM ticket_events WHERE ticket_id=? AND event_type IN ('merged','note')", t.id)).some(e =>
          String(e.body || '').includes(words),
        ));
    if ((words && !told) || files.length) {
      const added = words && !told ? words : 'Sent another photo.';
      const ev = await addEvent(t, { type: 'requestor', id: r.id, name: had.name || b.name }, 'note', {
        body: words && !told ? `Reported again: ${words}` : added,
        meta: { requestor_row: had.id },
      });
      await saveFiles(t, ev, files, actor.type);
      await run('UPDATE tickets SET updated_at=? WHERE id=?', ts, t.id);
      return { ticket: t, again: true, added, count: t.affected_count, row: had };
    }
    return { ticket: t, again: true, count: t.affected_count, row: had };
  }
  const ev = await addEvent(t, actor, 'merged', {
    body: `Also reported by ${b.name}${b.description ? `: ${b.description}` : ''}`,
    internal: true,
    meta: { contact },
  });
  await saveFiles(t, ev, b.files, actor.type);
  const pic = await one('SELECT storage_key FROM attachments WHERE event_id=? ORDER BY created_at LIMIT 1', ev);
  const row = await insert('ticket_requestors', {
    id: uid(),
    tenant_id: tenant.id,
    ticket_id: t.id,
    ticket_no: await nextTicketNo(tenant),
    tracking_token: crypto.randomBytes(24).toString('base64url'),
    requestor_id: r.id,
    name: b.name,
    contact,
    photo_url: pic ? `/api/files/${pic.storage_key}` : null,
    event_id: ev,
    raised_at: ts,
    is_first: 0,
    subject: String(b.subject).slice(0, 200),
    description: b.description,
    form_data: JSON.stringify(b.form_data || {}),
  });
  const { n, priority, due_at } = await recount(t, ts);
  return { ticket: { ...t, affected_count: n, priority, due_at }, again: false, count: n, row };
}
// The people on a ticket changed: count the reports still on it, set the priority that count calls for and the target time that follows.
// More people always raise it; fewer lower it only when asked (allowDown, after a split), and a priority a provider set by hand is left alone.
async function recount(t, ts, { allowDown = false } = {}) {
  const { n } = await one('SELECT count(*)::int n FROM ticket_requestors WHERE ticket_id=? AND detached_at IS NULL', t.id),
    want = priorityFor(n);
  const p = !t.priority_by_staff && (RANK[want] > RANK[t.priority] || (allowDown && RANK[want] < RANK[t.priority])) ? want : t.priority;
  const due =
    p === t.priority
      ? t.due_at
      : await dueFrom(
          t.tenant_id,
          t.work_from || t.lands_at || t.created_at,
          (await targetHours(t.tenant_id, t.service_id, p)) * 60 + (t.work_from ? t.work_held || 0 : t.held_minutes),
          t.service_id,
        );
  await run('UPDATE tickets SET affected_count=?, priority=?, due_at=?, updated_at=? WHERE id=?', n, p, due, ts, t.id);
  if (p !== t.priority)
    await addEvent(t, { type: 'system', name: 'ONE Desk' }, 'priority_changed', {
      from: t.priority,
      to: p,
      internal: true,
      meta: { reason: `${n} people affected` },
    });
  return { n, priority: p, due_at: due };
}
// An update seen by one person on a shared ticket: everything the team does, but of the students' own notes and reopen requests
// only theirs (a requestor event from before notes carried their row is the first requestor's).
const ownEvent = (row, e) => (e.requestor_row ? e.requestor_row === row.id : !!row.is_first);
const visibleTo = row => e => (e.event_type !== 'note' && e.event_type !== 'reopen_requested') || e.actor_type !== 'requestor' || ownEvent(row, e);
// A shared ticket's timeline as one person sees it (their email, their page): another student's step they may see goes through `neutral`.
// The `created` step is the first report's, whoever recorded it (a provider can raise a ticket for a student).
const seenBy = (row, events, neutral) =>
  events.filter(visibleTo(row)).map(e => ((e.actor_type === 'requestor' || e.event_type === 'created') && !ownEvent(row, e) ? neutral(e) : e));
// One person's email on a shared ticket: the ticket's shared values, with their own number, link, name, complaint, answers, photos and notes.
async function requestorVars(t, vars, row) {
  const { _events = [], _fields = [], _slug, ...v } = vars,
    joiner = !row.is_first;
  const ticket_no = row.ticket_no || v.ticket_no,
    subject = row.subject || (joiner ? v.service : v.subject), // a joiner from before own complaints: never the first student's subject
    description = row.description ?? (joiner ? '' : v.description) ?? '';
  const files = joiner ? await all('SELECT file_name, mime_type, storage_key FROM attachments WHERE event_id=? ORDER BY created_at', row.event_id) : null;
  const photos =
    files && files.filter(f => Object.values(SHOWN).includes(f.mime_type)).map(f => ({ url: `${base()}/api/files/${f.storage_key}`, name: f.file_name }));
  let details = v.ticket_details;
  if (Array.isArray(details)) {
    // a joiner's own form answers stand where the ticket's were (the first row's are the ticket's)
    const asked = new Set(_fields.map(f => f.label)),
      mine = joiner ? formAnswers(_fields, JSON.parse(row.form_data || '{}')).map(([k, x]) => [k, String(x)]) : null,
      out = [];
    for (const [k, x] of details) {
      if (k === 'Subject' || k === 'Description' || (photos && k === 'Photos') || (mine && asked.has(k))) continue;
      if (mine && (k === 'Priority' || k === 'Raised on')) out.push(...mine.splice(0));
      out.push([k, k === 'Ticket' ? String(ticket_no) : k === 'Raised on' && joiner && row.raised_at ? fmtIST(row.raised_at) : x]);
    }
    const at =
      Math.max(
        out.findIndex(([k]) => k === 'Ticket'),
        out.findIndex(([k]) => k === 'Service'),
      ) + 1;
    out.splice(
      at,
      0,
      ...[
        ['Subject', subject],
        ['Description', description],
      ]
        .filter(([, x]) => x && String(x).trim())
        .map(([k, x]) => [k, String(x)]),
    );
    if (photos?.length) out.push(['Photos', photos]);
    details = out;
  }
  // "Latest updates" as this person sees it: their own steps read "You"; another reporter is not named, and their words and photos are left out
  const ticket_link = await trackUrl(t, row, _slug),
    mine = e => (e.actor_type === 'requestor' || e.event_type === 'created') && e.item.by?.requestor && ownEvent(row, e);
  const seen = seenBy(row, _events, e => ({
    ...e,
    item: { ...e.item, by: { requestor: true, name: 'Someone else who reported this' }, body: '', photos: [] },
  })).map(e => (mine(e) ? { ...e, item: { ...e.item, by: { ...e.item.by, id: 'me' } } } : e));
  return {
    ...v,
    ticket_no,
    ticket_link,
    requestor_name: row.name || v.requestor_name,
    subject,
    description: description || '',
    ticket_details: details,
    timeline: v.timeline && { ...v.timeline, ticket_link, reader: 'me', more: seen.length > 5, items: seen.slice(0, 5).map(e => e.item) },
  };
}
// One email per person who reported the ticket (and is still on it), each under their own number and link. A long list goes out after the reply (the outbox sends it).
async function notifyRequestors(t, key, vars) {
  const list = await all("SELECT * FROM ticket_requestors WHERE ticket_id=? AND detached_at IS NULL AND contact LIKE '%@%' ORDER BY raised_at", t.id);
  const send = async () => {
    for (const r of list) await notify(t, [r.contact], key, await requestorVars(t, vars, r));
  };
  if (list.length <= 25) return send();
  send().catch(e => console.error('requestor emails', e.message));
}
// "Also close earlier open tickets for the same problem and location": older days' tickets close with the same note.
// An internal note stays internal there too: those reporters see that their ticket was closed, never the words, and get no email.
const earlierOpen = t =>
  t.location_key && t.problem_key
    ? all(
        `SELECT * FROM tickets WHERE tenant_id=? AND service_id=? AND location_key=? AND problem_key=? AND id<>? AND created_date<? AND status IN (${MERGEABLE.map(() => '?').join()}) ORDER BY created_at`,
        t.tenant_id,
        t.service_id,
        t.location_key,
        t.problem_key,
        t.id,
        t.created_date,
        ...MERGEABLE,
      )
    : [];
async function closeEarlier(t, req, note, internal = false) {
  const olds = await earlierOpen(t);
  let n = 0;
  for (const o of olds) {
    const ts = now();
    let done = false;
    await tx(async () => {
      if (
        !(
          await run(
            'UPDATE tickets SET status=?, closed_at=?, closed_by=?, hold_started_at=NULL, hold_reason=NULL, hold_due_at=NULL, updated_at=? WHERE id=? AND status=?',
            'closed',
            ts,
            req.user.id,
            ts,
            o.id,
            o.status,
          )
        ).changes
      )
        return;
      await addEvent(o, actorOf(req), 'status_changed', { from: o.status, to: 'closed', body: internal ? '' : note, meta: { closed_with: t.ticket_no } });
      if (internal) await addEvent(o, actorOf(req), 'note', { body: note, internal: true });
      done = true;
    });
    if (done) {
      n++;
      if (!internal) await notifyRequestors(o, 'status_closed', await ticketVars(o, { note, actor_name: req.user.name }));
    }
  }
  return n;
}

// ---------- public view ----------
// A provider as the requestor sees them. Students never see the provider's mobile number (only the name and email).
const providerCard = ({ name, email, phone }, type) => ((type || 'student') === 'student' ? { name, email } : { name, email, phone });
// Whose page this is: the row a number belongs to, or the ticket's first requestor (a ticket from before the rows is theirs alone).
const viewerOf = async (t, viewer) =>
  viewer ||
  (await one('SELECT * FROM ticket_requestors WHERE ticket_id=? AND is_first=1', t.id)) || {
    id: null,
    is_first: 1,
    requestor_id: t.requestor_id,
    name: (await one('SELECT name FROM requestors WHERE id=?', t.requestor_id))?.name,
  };
// The public page as one person sees it: the shared progress, under the number they opened, with only their own complaint, notes and photos.
async function publicTicket(t, viewer, shown_no) {
  viewer = await viewerOf(t, viewer);
  const svc = await one('SELECT name, code FROM services WHERE id=?', t.service_id),
    tn = await one('SELECT * FROM tenants WHERE id=?', t.tenant_id);
  const ev = await all(
    'SELECT id,event_type,from_value,to_value,body,actor_type,actor_name,created_at,meta FROM ticket_events WHERE ticket_id=? AND is_internal=0 ORDER BY id',
    t.id,
  );
  const att = await all('SELECT event_id,file_name,mime_type,storage_key,source,stamped_at FROM attachments WHERE ticket_id=?', t.id);
  const r = viewer.requestor_id && (await one('SELECT requestor_type FROM requestors WHERE id=?', viewer.requestor_id)); // the viewer's type decides the provider card (none: a student's)
  // no priority here: the service provider sets it, for the team only
  const mine = viewer.is_first
    ? null
    : {
        subject: viewer.subject || svc.name,
        description: viewer.description || '',
        raised_at: viewer.raised_at || null, // never the ticket's: that is the first student's
        files: viewer.event_id
          ? await all('SELECT event_id,file_name,mime_type,storage_key,source,stamped_at FROM attachments WHERE event_id=?', viewer.event_id)
          : [],
      };
  const evs = ev.map(({ meta, ...e }) => {
    let m = {};
    try {
      m = JSON.parse(meta || '{}');
    } catch {
      /* none */
    } // only the shared notices / policies leave the server, not staff-only meta
    return {
      ...e,
      requestor_row: m.requestor_row || null,
      shared: (m.shared || []).map(x => ({ id: x.id, kind: x.kind, title: x.title, team: x.team })),
      actor_name: e.actor_type === 'requestor' ? 'You' : e.actor_name,
      files: att.filter(a => a.event_id === e.id),
    };
  });
  return {
    ticket_no: shown_no || viewer.ticket_no || t.ticket_no,
    subject: mine ? mine.subject : t.subject,
    description: mine ? mine.description : t.description,
    location: t.location,
    mine,
    status: t.status,
    affected_count: t.affected_count || 1,
    queue: t.status === 'open' ? await queueInfo(t) : null,
    kind: t.kind || 'issue',
    reopen_request:
      t.reopen_requested_at && t.status === 'closed'
        ? { at: t.reopen_requested_at, with: (await reopenDeciders(t)).map(x => x.name.split(' ')[0]).join(' or ') }
        : null,
    due_at: t.due_at,
    created_at: t.created_at,
    closed_at: t.closed_at,
    reopen_count: t.reopen_count,
    service: svc.name,
    hold_label: t.status === 'hold' && t.hold_reason ? holdReasons(tn).find(r => r.key === t.hold_reason)?.label : null,
    hold_due_at: t.status === 'hold' ? t.hold_due_at : null,
    reopen_until: t.status === 'closed' ? addH(t.closed_at, tn.reopen_window_days * 24) : null,
    // the page shows a provider's name (and, to staff and visitors, the phone): the email address stays out of the browser
    providers: tn.show_provider_contact
      ? (await handlersOf(t.tenant_id, t.service_id)).map(p => {
          const { email, ...c } = providerCard(p, r?.requestor_type);
          return c;
        })
      : [],
    events: seenBy(viewer, evs, e => ({ ...e, actor_name: '', body: '', files: [], shared: [] })).map(({ requestor_row, ...e }) => e),
  };
}
// A number opens the ticket it is on: the ticket's own (its first requestor), or a joiner's (viewer = their row). A ticket joined into
// another opens the one it went into, as the same person there. The number alone opens it; it stays in the header as opened.
// Who may open a ticket's public page: whoever holds its link (the key in every email about it, and given when it is raised), or
// whoever knows its number AND the email or phone it was raised with. A number alone opens nothing: numbers run 0001, 0002, …
// and a page carries what the person wrote, their photos and the team's replies. A wrong try is answered like a number that
// does not exist, and counted per address, so neither the numbers nor the contacts can be tried one after another.
const sameText = (a, b) => {
  const x = Buffer.from(String(a ?? '')),
    y = Buffer.from(String(b ?? ''));
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
};
const contactKey = c => {
  const v = String(c ?? '')
    .trim()
    .toLowerCase();
  return v.includes('@') ? v : v.replace(/\D/g, '').slice(-10);
};
const PUBLIC_MISSES = 40; // wrong numbers, keys or contacts per address per hour
const proofOf = req => ({ k: req.query.k ?? req.body?.k, c: req.query.c ?? req.body?.c, ip: req.ip });
async function findPublic(slug, no, proof) {
  const tn = await tenantBySlug(slug),
    shown_no = normNo(no),
    miss = () => {
      if (proof) limit('pub-miss:' + proof.ip, PUBLIC_MISSES);
      return notFound();
    };
  if (proof && tooMany('pub-miss:' + proof.ip, PUBLIC_MISSES, 3600e3)) throw new HttpErr(429, 'RATE_LIMIT', 'Too many tries. Please try again in an hour.');
  let t = await one('SELECT * FROM tickets WHERE tenant_id=? AND ticket_no=?', tn.id, shown_no),
    viewer = null;
  if (!t) {
    viewer = await one('SELECT * FROM ticket_requestors WHERE tenant_id=? AND ticket_no=? AND detached_at IS NULL', tn.id, shown_no);
    t = viewer && (await one('SELECT * FROM tickets WHERE id=?', viewer.ticket_id));
  }
  if (!t || t.is_internal) throw miss(); // a request between staff is not on the public side at all
  // the person this number belongs to: their key, and the contacts they gave
  const own = viewer || (await one('SELECT * FROM ticket_requestors WHERE ticket_id=? AND is_first=1', t.id)),
    key = (viewer ? viewer.tracking_token : t.tracking_token) || own?.tracking_token || null;
  if (proof) {
    const person = await one('SELECT email, phone FROM requestors WHERE id=?', own?.requestor_id || t.requestor_id),
      c = contactKey(proof.c),
      byContact = c.length >= 6 && [own?.contact, person?.email, person?.phone].some(x => x && contactKey(x) === c);
    if (!sameText(proof.k, key) && !byContact) throw miss();
  }
  if (!t.joined_into) return { t, viewer, shown_no, key };
  // joined away: the person is whoever the number was opened as, all the way along (never someone on a ticket in between)
  const opened =
    viewer ||
    (await one('SELECT * FROM ticket_requestors WHERE tenant_id=? AND ticket_no=? AND detached_at IS NULL', tn.id, shown_no)) || // its first student, wherever a join took them
    (await one('SELECT * FROM ticket_requestors WHERE ticket_id=? AND is_first=1', t.id));
  for (let hop = 0, to; t.joined_into && hop < 5 && (to = await one('SELECT * FROM tickets WHERE id=? AND tenant_id=?', t.joined_into, tn.id)); hop++) t = to;
  viewer = (opened &&
    (await one('SELECT * FROM ticket_requestors WHERE ticket_id=? AND tenant_id=? AND contact=? AND detached_at IS NULL', t.id, tn.id, opened.contact))) ||
    // not on it: the team's updates only, and their own complaint from the number they opened
    {
      id: null,
      is_first: 0,
      requestor_id: null,
      name: '',
      subject: opened?.subject,
      description: opened?.description,
      raised_at: opened?.raised_at,
      event_id: opened?.event_id,
    };
  return { t, viewer, shown_no, key };
}

const P = express.Router();
P.get(
  '/',
  wrap(async () => await all('SELECT name, code, slug FROM tenants WHERE is_active=1 ORDER BY name')),
);
P.get(
  '/:slug',
  wrap(async req => {
    const tn = await tenantBySlug(req.params.slug);
    return {
      tenant: { name: tn.name, code: tn.code, slug: tn.slug, features_off: tn.features_off || null },
      services: (
        await all(
          `SELECT id,code,name,description,form_schema,parent_id FROM services s WHERE s.tenant_id=? AND ${OPEN_TEAM('s')} ORDER BY sort_order,name`,
          tn.id,
        )
      )
        .map(s => ({ ...s, form_schema: JSON.parse(s.form_schema) }))
        .filter(s => campusOn(tn, 'canteen') || !isFood(s.form_schema)),
    }; // Canteen off: no food service. Provider names show only after a ticket is raised
  }),
);
P.post(
  '/:slug/tickets',
  wrap(async req => {
    const tn = await tenantBySlug(req.params.slug),
      b = req.body;
    if (b.website) throw bad('Rejected'); // honeypot
    limit('ip:' + req.ip, 300);
    limit('c:' + (b.email || b.phone || ''), 12); // a hostel on one campus Wi-Fi shares one address
    const t = await createTicket(tn, b, { channel: 'portal', actor: { type: 'requestor', name: b.name } });
    const type = (await one('SELECT requestor_type FROM requestors WHERE id=?', t.requestor_id))?.requestor_type;
    return {
      ticket_no: t.own_no || t.ticket_no,
      tracking_token: t.own_token || t.tracking_token,
      due_at: t.due_at,
      merged: !!t.merged,
      affected_count: t.affected_count || 1,
      kind: t.kind || 'issue', // a joiner gets their own
      queue: t.status === 'open' ? await queueInfo(t) : null,
      providers: (await handlersOf(tn.id, t.service_id)).map(p => {
        const { email, ...c } = providerCard(p, type);
        return c;
      }),
    };
  }),
);
P.get(
  '/:slug/tickets/:no',
  wrap(async req => {
    const { t, viewer, shown_no, key } = await findPublic(req.params.slug, req.params.no, proofOf(req));
    return { ...(await publicTicket(t, viewer, shown_no)), key }; // the key goes on in the page's address, so the page keeps opening
  }),
);
// What a student does from their page is theirs: their name on it, their row in its meta (so only they, and the team, see it).
const asViewer = viewer => ({ type: 'requestor', id: viewer.requestor_id, name: viewer.name });
// Someone whose ticket was joined into one they are not on can follow it, but a note or reopen there would not be theirs.
const notOnIt = viewer => {
  if (!viewer.id && !viewer.is_first)
    throw new HttpErr(409, 'NOT_ON_TICKET', 'This ticket was joined into another one. Raise a new ticket if you need to tell the team more.');
};
P.post(
  '/:slug/tickets/:no/notes',
  wrap(async req => {
    const { t, viewer: v, shown_no } = await findPublic(req.params.slug, req.params.no, proofOf(req)),
      viewer = await viewerOf(t, v);
    limit('note:' + t.id + ':' + (viewer.id || 'first'), 20); // per student: one busy student does not silence the others
    notOnIt(viewer);
    if (t.status === 'rejected') throw new HttpErr(409, 'BAD_TRANSITION', 'This ticket is rejected; raise a new one');
    await tx(async () => {
      const ev = await addEvent(t, asViewer(viewer), 'note', { body: noteText(req_(req.body.body, 'Write a note')), meta: { requestor_row: viewer.id } });
      await saveFiles(t, ev, req.body.files, 'requestor');
      await run('UPDATE tickets SET updated_at=? WHERE id=?', now(), t.id);
    });
    await notify(t, await teamEmails(t.tenant_id, t.service_id), 'requestor_note', await ticketVars(t, { note: req.body.body }));
    return await publicTicket(await one('SELECT * FROM tickets WHERE id=?', t.id), viewer, shown_no);
  }),
);
P.post(
  '/:slug/tickets/:no/reopen',
  wrap(async req => {
    const { t, viewer: v, shown_no } = await findPublic(req.params.slug, req.params.no, proofOf(req)),
      viewer = await viewerOf(t, v),
      tn = await one('SELECT * FROM tenants WHERE id=?', t.tenant_id);
    notOnIt(viewer);
    assertTransition(t.status, 'open', 'requestor');
    if (Date.now() > new Date(addH(t.closed_at, tn.reopen_window_days * 24)).getTime())
      throw new HttpErr(409, 'BAD_TRANSITION', 'The reopen window has passed; raise a new ticket');
    if (t.reopen_requested_at) {
      // one request per ticket: whoever asked, the team answers it for everyone
      const asked = await one("SELECT meta FROM ticket_events WHERE ticket_id=? AND event_type='reopen_requested' ORDER BY id DESC LIMIT 1", t.id),
        by = JSON.parse(asked?.meta || '{}').requestor_row || null;
      throw new HttpErr(
        409,
        'ALREADY_REQUESTED',
        ownEvent(viewer, { requestor_row: by })
          ? 'You already asked to reopen this ticket. The team will answer soon; you can add a note meanwhile.'
          : 'Someone already asked to reopen this ticket. The team will answer soon. You can add a note meanwhile.',
      );
    }
    limit('reopen:' + t.id, 5);
    const reason = noteText(req_(req.body.reason, 'Give a reason')),
      ts = now();
    // a request, not a reopen: the provider who closed it accepts (it reopens) or declines (it stays closed)
    await tx(async () => {
      stillAs(
        await run(
          'UPDATE tickets SET reopen_requested_at=?, reopen_request_note=?, updated_at=? WHERE id=? AND status=? AND reopen_requested_at IS NULL',
          ts,
          String(reason).slice(0, 2000),
          ts,
          t.id,
          'closed',
        ),
      );
      await addEvent(t, asViewer(viewer), 'reopen_requested', { body: reason, meta: { requestor_row: viewer.id } });
    });
    await notify(
      t,
      (await reopenDeciders(t)).map(u => u.email),
      'reopen_requested',
      await ticketVars(t, { note: reason, actor_name: viewer.name }),
    );
    return await publicTicket(await one('SELECT * FROM tickets WHERE id=?', t.id), viewer, shown_no);
  }),
);
// a conditional UPDATE that matched nothing: someone else changed the ticket since we read it
const stillAs = r => {
  if (!r.changes) throw new HttpErr(409, 'BAD_TRANSITION', 'This ticket was just changed by someone else. Reload it and try again.');
};
// Who decides a reopen request: the provider who closed the ticket; if they have left, the service's providers.
async function reopenDeciders(t) {
  const closer = t.closed_by && (await one('SELECT id, name, email FROM users WHERE id=? AND is_active=1', t.closed_by));
  if (closer) return [closer];
  const team = await handlersOf(t.tenant_id, t.service_id); // nobody on the team (or its main team): a campus admin decides
  return team.length ? team : await all("SELECT id, name, email FROM users WHERE tenant_id=? AND is_active=1 AND role='tenant_admin'", t.tenant_id);
}
// penalty: the requestor asked for it (the ticket was not fixed), so the closer loses the reopen points
// internal: the staff member's note is for the team only. The requester still sees that the ticket was reopened, without the note.
async function doReopen(t, actor, reason, { penalty = false, internal = false, meta = {}, files = null } = {}) {
  await tx(async () => {
    if (penalty) await award(t, t.closed_by, POINTS.reopened, 'Requestor reopened the ticket');
    // a new work period starts now: the days it sat closed are nobody's work time (Fair Score)
    stillAs(
      await run(
        'UPDATE tickets SET status=?, reopen_count=reopen_count+1, closed_at=NULL, closed_by=NULL, escalated_at=NULL, escalated_to=NULL, reopen_requested_at=NULL, reopen_request_note=NULL, due_at=?, work_from=?, work_held=0, updated_at=? WHERE id=? AND status=?',
        'open',
        t.kind === 'suggestion' ? null : await dueFrom(t.tenant_id, now(), (await targetHours(t.tenant_id, t.service_id, t.priority)) * 60, t.service_id),
        now(),
        now(),
        t.id,
        t.status,
      ),
    );
    const ev = await addEvent(t, actor, 'reopened', { from: 'closed', to: 'open', body: internal ? '' : reason, meta });
    const at = internal ? await addEvent(t, actor, 'note', { body: reason, internal: true }) : ev;
    if (files) await saveFiles(t, at, files, 'user'); // photos sent with the reopening go with its note (internal ones stay with the team)
  });
  await notify(
    t,
    await teamEmails(t.tenant_id, t.service_id),
    'reopened',
    await ticketVars(t, { note: reason, actor_name: actor.type === 'requestor' ? `the requestor (${actor.name})` : actor.name }),
  );
}
// ---------- ONE Desk Bot: answers from the app's own live data (no AI, nothing leaves the server) ----------
// Requestors (no sign-in) get what their ticket page shows; providers their own services; admins the whole campus.
const BOT_ST = { open: 'Open', in_progress: 'In progress', hold: 'On hold', closed: 'Closed', rejected: 'Rejected' };
const botNo = q => (q.match(/(?:#|\bno\.?\s*|\bticket\s*(?:no\.?|number)?\s*)(\d{1,6})\b/i) || q.match(/^\s*(\d{1,6})\s*$/))?.[1];
const said = (q, re) => re.test(q.toLowerCase());
const lastUpdate = async t =>
  await one("SELECT body, created_at FROM ticket_events WHERE ticket_id=? AND is_internal=0 AND coalesce(body,'')<>'' ORDER BY id DESC LIMIT 1", t.id);
const REQ_CHIPS = ['Track my ticket', 'How to raise a ticket', 'Which teams can help?', 'How long will it take?', 'Daily limit', 'Reopen a ticket'];
async function publicBot(tn, q) {
  const no = botNo(q),
    raiseLink = { title: 'Raise a ticket', href: `#/d/${tn.slug}/raise` };
  if (no) {
    // by its number alone the bot says where a ticket stands (status, team, target): nothing the person wrote, and no replies
    const { t, shown_no: tno } = await findPublic(tn.slug, no).catch(e => {
      if (e.status === 404) return {};
      throw e;
    });
    if (!t || t.is_internal)
      return {
        text: `I couldn't find ticket ${normNo(no)}. Check the number in your email, it looks like 0042.`,
        chips: ['Track my ticket', 'How to raise a ticket'],
      };
    const svc = await one('SELECT name FROM services WHERE id=?', t.service_id),
      names = (await handlersOf(tn.id, t.service_id)).map(p => p.name.split(' ')[0]).join(', ');
    const qi = t.status === 'open' ? await queueInfo(t) : null;
    const when =
      t.kind === 'suggestion'
        ? t.status === 'closed'
          ? `Your suggestion was closed on ${fmtIST(t.closed_at)}. Thank you!`
          : `Your suggestion is with the ${svc.name} team. Thank you!`
        : qi
          ? `It is in the ${svc.name} queue: number ${qi.queue_no}, reaching the team on ${qi.lands_on}. Target: ${fmtIST(t.due_at)}.`
          : ACTIVE.includes(t.status) && t.due_at < now()
            ? `It is taking longer than planned (the target was ${fmtIST(t.due_at)})${t.escalated_at ? ' and has been escalated for faster help' : ''}. We are sorry for the wait.`
            : t.status === 'hold'
              ? `It is on hold${t.hold_due_at ? `, expected to resume by ${fmtIST(t.hold_due_at)}` : ''}.`
              : ACTIVE.includes(t.status)
                ? `Target: ${fmtIST(t.due_at)}.`
                : t.status === 'closed'
                  ? `Closed on ${fmtIST(t.closed_at)}. Not fixed? You can reopen it within ${tn.reopen_window_days} days.`
                  : 'This ticket was not accepted. You can raise a new one.';
    return {
      text:
        `Ticket ${tno} is ${BOT_ST[t.status]}.\n${svc.name}\n${when}${names ? `\nHandled by ${names}.` : ''}` +
        `${t.affected_count > 1 ? `\nKnown issue: ${t.affected_count} people reported this.` : ''}\nTo see the team's replies, open the link in your email, or open the ticket with the email or phone you gave.`,
      items: [{ title: `Open ticket ${tno}`, href: `#/d/${tn.slug}/track?no=${tno}` }],
      chips: ['Reopen a ticket', 'How long will it take?'],
    };
  }
  if (said(q, /\b(food|meal|mess|canteen|breakfast|lunch|snacks|dinner|rate|rating)/)) {
    const fs = await foodService(tn.id);
    if (fs)
      return {
        text: "For food you can do two things:\n• Share feedback: pick the day and meal, give stars and a short review. It goes to the kitchen team's report; no ticket.\n• Report a problem (insect, spoiled food, hygiene, billing, staff behaviour): this raises a ticket you can track. A photo helps but is not needed.",
        items: [
          { title: 'Share feedback', href: `#/d/${tn.slug}/raise/${fs.code}?flow=rate` },
          { title: 'Report a problem', href: `#/d/${tn.slug}/raise/${fs.code}?flow=report` },
        ],
      };
  }
  if (said(q, /\b(track|status|where|find|check|my ticket)/))
    return { text: 'Type your ticket number, for example 0042. You find it on the screen after raising and in every email.' };
  if (said(q, /\b(raise|new|complain|report|problem|broken|not working|issue)/))
    return {
      text: 'To raise a ticket:\n1. Pick the team that can help.\n2. Fill in your details, where the problem is and what happened.\n3. Add up to 4 photos if you like, then tap Raise ticket.\nYou get a ticket number straight away, and an email at every step. No login needed.',
      items: [raiseLink, { title: 'Step-by-step guide (2 min, with voice)', href: 'guide/requestor.html' }],
    };
  if (said(q, /\b(team|service|which|who can|department)/)) {
    const svcs = await all(`SELECT code, name, description FROM services s WHERE s.tenant_id=? AND ${OPEN_TEAM('s')} ORDER BY sort_order, name`, tn.id);
    return {
      text: `${svcs.length} teams can help at ${tn.name}. Tap one to raise a ticket with it.`,
      items: svcs.map(s => ({ title: s.name, sub: s.description || '', href: `#/d/${tn.slug}/raise/${s.code}` })),
    };
  }
  if (said(q, /\b(limit|how many|per day|a day)/)) {
    const l = dailyLimits(tn);
    return {
      text: `Each email can raise ${l.student} tickets a day (faculty ${l.faculty}, staff ${l.staff}). After that, the form tells you when you can raise the next one. For something urgent, add a note to one of today's tickets.`,
    };
  }
  if (said(q, /\b(reopen|again|not fixed)/))
    return {
      text: `If a closed ticket is not fixed, open it (type its number here), tap Ask to reopen and say in a line what is still wrong. You can ask within ${tn.reopen_window_days} days of closing; after that, raise a new ticket.`,
    };
  if (said(q, /\b(photo|image|picture|camera|attach)/))
    return {
      text: 'You can add up to 4 photos from the camera or gallery, in any format, including iPhone HEIC. Big photos are made smaller on your phone before they upload.',
    };
  if (said(q, /\b(time|long|when|soon|sla|hours|target)/)) {
    const h = (await Promise.all(PRIORITIES.map(p => targetHours(tn.id, null, p)))).sort((a, b) => a - b);
    return {
      text:
        `Each ticket gets a target time in working hours (${tn.work_start}–${tn.work_end}), from ${h[0]} to ${h[h.length - 1]} working hours. The team decides how urgent each ticket is. Your ticket shows its own target time.` +
        '\nSome teams take a set number of tickets a day. When a day is full, your ticket gets a queue number and reaches the team on the next free day; the ticket page shows the date.',
    };
  }
  if (said(q, /\b(guide|learn|how does|how to use)/))
    return {
      text: 'The 2-minute guide shows every step, with voice in English or Telugu.',
      items: [{ title: 'Open the guide', href: 'guide/requestor.html' }],
    };
  if (said(q, /\b(hi|hello|hey|namaste|namaskaram|help|menu|start)\b/))
    return { text: `Hi! I'm the ONE Desk Bot for ${tn.name}. I can check your ticket, or tell you how ONE Desk works. What do you need?`, chips: REQ_CHIPS };
  return { text: "Sorry, I didn't get that. Type your ticket number (like 0042), or pick one of these:", chips: REQ_CHIPS };
}
P.post(
  '/:slug/bot',
  wrap(async req => {
    const tn = await tenantBySlug(req.params.slug);
    limit('bot:' + req.ip, 600);
    return await publicBot(tn, String(req.body.q || '').slice(0, 300));
  }),
);

// ---------- notice board (public side) ----------
// A notice belongs to a team (service) or the whole campus. Live = published, started, not ended, not deleted, and its
// team is still on the portal (a deactivated team's notices are kept, but students don't see them).
const NOTICE_AUD = ['all', 'student', 'faculty', 'staff', 'parent', 'visitor'];
const isNotice = n => `coalesce(${n}.kind,'notice')='notice'`,
  isPolicy = n => `${n}.kind='policy'`;
const liveNotice =
  n => `${n}.deleted_at IS NULL AND ${n}.status='published' AND (${n}.starts_at IS NULL OR ${n}.starts_at<=?) AND (${n}.ends_at IS NULL OR ${n}.ends_at>?)
  AND (${n}.service_id IS NULL OR EXISTS (SELECT 1 FROM services sv WHERE sv.id=${n}.service_id AND ${OPEN_TEAM('sv')}))`;
const NOTICE_ORDER = n => `${n}.important DESC, coalesce(${n}.starts_at, ${n}.published_at, ${n}.created_at) DESC`; // important first, then the newest (by when it went up, not when it was drafted)
const noticeFor = q => (NOTICE_AUD.includes(q) && q !== 'all' ? q : null); // "I'm a student": notices for everyone plus that group
// What the public sees of each notice, with its files (one query for all of them). Students see which team posted it,
// never the staff member's name; the team's own pages (staff = true) show the person.
const noticesOut = async (rows, staff = false) => {
  if (!rows.length) return [];
  const files = await all(
    'SELECT notice_id, file_name, mime_type, size_bytes, storage_key FROM notice_files WHERE notice_id = ANY(?::text[]) ORDER BY created_at',
    rows.map(r => r.id),
  );
  return rows.map(n => ({
    id: n.id,
    kind: n.kind || 'notice',
    title: n.title,
    body: n.body,
    audience: n.audience,
    important: !!n.important,
    starts_at: n.starts_at,
    ends_at: n.ends_at,
    team: n.team || 'Whole campus',
    team_code: n.team_code || null,
    service_id: n.service_id,
    posted_by: staff ? n.created_by_name : n.team ? `${n.team} team` : 'Campus administration',
    created_at: n.created_at,
    published_at: n.published_at,
    files: files
      .filter(f => f.notice_id === n.id)
      .map(f => ({
        name: f.file_name,
        type: f.mime_type,
        size: f.size_bytes,
        key: f.storage_key,
        url: staff ? `/api/notices/${n.id}/files/${f.storage_key}` : `/api/notice-files/${f.storage_key}`,
      })),
  }));
};
// the board: every live notice of the campus (optionally only those for one group of people), important first
P.get(
  '/:slug/notices',
  wrap(async req => {
    const tn = await tenantBySlug(req.params.slug),
      n = now(),
      aud = noticeFor(req.query.for);
    if (!campusOn(tn, 'notices')) return []; // Notice board switched off for this campus
    const rows = await all(
      `SELECT x.*, s.name team FROM notices x LEFT JOIN services s ON s.id=x.service_id WHERE x.tenant_id=? AND ${isNotice('x')} AND ${liveNotice('x')}${aud ? " AND x.audience IN ('all', ?)" : ''}
    ORDER BY ${NOTICE_ORDER('x')} LIMIT 100`,
      tn.id,
      n,
      n,
      ...(aud ? [aud] : []),
    );
    return noticesOut(rows);
  }),
);
// before raising a ticket for a team: its live notices (a sub-team also shows its main team's), for this kind of requester
P.get(
  '/:slug/notices/for/:serviceId',
  wrap(async req => {
    const tn = await tenantBySlug(req.params.slug),
      n = now();
    if (!campusOn(tn, 'notices')) return [];
    const sv = UUID.test(req.params.serviceId)
      ? await one(`SELECT id, parent_id FROM services s WHERE s.id=? AND s.tenant_id=? AND ${OPEN_TEAM('s')}`, req.params.serviceId, tn.id)
      : null;
    if (!sv) return [];
    const aud = noticeFor(req.query.for); // "I'm a student": notices for everyone and for students
    const rows = await all(
      `SELECT x.*, s.name team FROM notices x LEFT JOIN services s ON s.id=x.service_id WHERE x.tenant_id=? AND x.service_id IN (?, ?) AND ${isNotice('x')} AND ${liveNotice('x')}${aud ? " AND x.audience IN ('all', ?)" : ''}
    ORDER BY ${NOTICE_ORDER('x')} LIMIT 11`,
      tn.id,
      sv.id,
      sv.parent_id || sv.id,
      n,
      n,
      ...(aud ? [aud] : []),
    ); // the pop-up shows 10; the 11th only tells it that there are more
    return noticesOut(rows);
  }),
);
// a team's policies (its own, its main team's and the campus's), shown on the raise form; ?for=student narrows by group
P.get(
  '/:slug/policies/for/:serviceId',
  wrap(async req => {
    const tn = await tenantBySlug(req.params.slug),
      n = now();
    if (!campusOn(tn, 'policies')) return [];
    const sv = UUID.test(req.params.serviceId)
      ? await one(`SELECT id, parent_id FROM services s WHERE s.id=? AND s.tenant_id=? AND ${OPEN_TEAM('s')}`, req.params.serviceId, tn.id)
      : null;
    if (!sv) return [];
    const aud = noticeFor(req.query.for);
    const rows = await all(
      `SELECT x.*, s.name team FROM notices x LEFT JOIN services s ON s.id=x.service_id WHERE x.tenant_id=? AND (x.service_id IN (?, ?) OR x.service_id IS NULL) AND ${isPolicy('x')} AND ${liveNotice('x')}${aud ? " AND x.audience IN ('all', ?)" : ''}
    ORDER BY (x.service_id IS NULL), x.title LIMIT 30`,
      tn.id,
      sv.id,
      sv.parent_id || sv.id,
      n,
      n,
      ...(aud ? [aud] : []),
    );
    return noticesOut(rows);
  }),
);
P.get(
  '/:slug/notices/:id',
  wrap(async req => {
    const tn = await tenantBySlug(req.params.slug),
      n = now();
    const r = UUID.test(req.params.id)
      ? await one(
          `SELECT x.*, s.name team, s.code team_code FROM notices x LEFT JOIN services s ON s.id=x.service_id WHERE x.id=? AND x.tenant_id=? AND ${liveNotice('x')}`,
          req.params.id,
          tn.id,
          n,
          n,
        )
      : null;
    if (!r || !campusOn(tn, r.kind === 'policy' ? 'policies' : 'notices')) throw notFound();
    return (await noticesOut([r]))[0];
  }),
);
// Counts for the team: shown (views) and "This answers my question" (answered); "raised" is counted when the ticket is made.
// Only live notices count, each once per request, and never more answers than views. A whole hostel can share one
// address, so the limits per address are wide; past them a hit is quietly not counted.
P.post(
  '/:slug/notices/seen',
  wrap(async req => {
    const tn = await tenantBySlug(req.params.slug),
      n = now(),
      answered = req.body?.outcome === 'answered';
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).slice(0, 30).map(String))].filter(x => UUID.test(x)).slice(0, 10);
    if (!allow('nseen:' + req.ip, 1500)) return { ok: true };
    for (const id of ids) {
      if (!allow(`nseen:${answered ? 'a' : 'v'}:${id}:${req.ip}`, answered ? 40 : 200)) continue;
      await run(
        `UPDATE notices x SET ${answered ? 'answered=LEAST(x.answered+1, x.views)' : 'views=x.views+1'} WHERE x.id=? AND x.tenant_id=? AND ${liveNotice('x')}`,
        id,
        tn.id,
        n,
        n,
      );
    }
    return { ok: true };
  }),
);

app.use('/api/public', P);
// Send a stored upload: pictures and PDFs open in the browser, other files download. A file missing from the disk is a plain 404.
const dropFile = key => {
  try {
    fs.rmSync(path.join(UPLOAD_DIR, key), { force: true });
  } catch {
    /* already gone */
  }
}; // a stored upload nothing points to any more
const FILE_KEY = /^[a-f0-9]{36}(\.[a-z0-9]{0,12})?$/; // 18 random bytes, then the type (files from the first versions may have none)
const sendStored = (res, f, cache) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Cache-Control': cache });
  if (!Object.values(SHOWN).includes(f.mime_type) && f.mime_type !== 'application/pdf') res.attachment(f.file_name);
  res.type(f.mime_type).sendFile(path.resolve(UPLOAD_DIR, f.storage_key), err => {
    if (err && !res.headersSent) res.status(404).end();
  });
};
// A notice's (or policy's) file is public only while it is live, its campus is on and the campus has that feature on.
// Staff open the files of drafts, scheduled and ended ones through /api/notices/:id/files/:key, signed in.
app.get(
  '/api/notice-files/:key',
  mw(async (req, res) => {
    const n = now(),
      f = FILE_KEY.test(req.params.key)
        ? await one(
            `SELECT f.*, x.kind, x.tenant_id FROM notice_files f JOIN notices x ON x.id=f.notice_id JOIN tenants tn ON tn.id=x.tenant_id
    WHERE f.storage_key=? AND tn.is_active=1 AND ${liveNotice('x')}`,
            req.params.key,
            n,
            n,
          )
        : null;
    if (!f || !campusOn(await tenantRow(f.tenant_id), f.kind === 'policy' ? 'policies' : 'notices')) return res.status(404).end();
    sendStored(res, f, 'private, max-age=300'); // short: a notice that ends takes its files with it
  }),
);
app.get(
  '/api/files/:key',
  mw(async (req, res) => {
    const a = FILE_KEY.test(req.params.key) ? await one('SELECT * FROM attachments WHERE storage_key=?', req.params.key) : null;
    if (!a) return res.status(404).end();
    // the key is the permission (it is in the ticket and its emails); a stored file never changes, so it may be kept
    sendStored(res, a, 'private, max-age=31536000, immutable');
  }),
);
app.get(
  '/api/health',
  mw(async (_q, r) => {
    await one('SELECT 1');
    r.json({ ok: true });
  }),
); // also checks the database

// ---------- version: the commit this process started from, and the one checked out now ----------
// Reads .git directly (no process spawned per request). restart_needed = pulled but not restarted yet.
const gitHead = () => {
  try {
    const head = fs.readFileSync(path.join(ROOT, '.git/HEAD'), 'utf8').trim();
    if (!head.startsWith('ref: ')) return head; // detached, e.g. after a rollback checkout
    const ref = head.slice(5);
    try {
      return fs.readFileSync(path.join(ROOT, '.git', ref), 'utf8').trim();
    } catch {
      return (
        fs
          .readFileSync(path.join(ROOT, '.git/packed-refs'), 'utf8')
          .split('\n')
          .find(l => l.endsWith(' ' + ref))
          ?.split(' ')[0] || null
      );
    }
  } catch {
    return null;
  }
};
const RUNNING = (() => {
  let subject = null,
    committed_at = null;
  try {
    [subject, committed_at] = execFileSync('git', ['log', '-1', '--format=%s%n%cI'], { cwd: ROOT, encoding: 'utf8' }).trim().split('\n');
  } catch {
    /* not a git checkout */
  }
  return { commit: gitHead()?.slice(0, 7) ?? null, subject, committed_at, started_at: now() };
})();
app.get('/api/version', (_q, r) => {
  const on_disk = gitHead()?.slice(0, 7) ?? null;
  r.set('Cache-Control', 'no-store').json({ ...RUNNING, on_disk, restart_needed: !!on_disk && on_disk !== RUNNING.commit });
});

// ---------- auth ----------
const NO_ACCOUNT = hashPw(crypto.randomBytes(12).toString('hex')); // checked when no account matches, so a wrong email takes as long as a wrong password
// An account that becomes a super admin belongs to no campus: it leaves its teams and escalation roles (tickets escalated to it go back in line)
async function leaveTeams(userId) {
  await run('DELETE FROM service_members WHERE user_id=?', userId);
  await run('DELETE FROM service_escalations WHERE user_id=?', userId);
  await run('UPDATE services SET escalation_user_id=NULL WHERE escalation_user_id=?', userId);
  await run("UPDATE tickets SET escalated_at=NULL, escalated_to=NULL WHERE escalated_to=? AND status IN ('open','in_progress','hold')", userId);
}
// wrong passwords for one account from all addresses together, per hour (each address also gets 10 per 15 minutes)
const LOGIN_ACCOUNT_TRIES = Number(process.env.LOGIN_ACCOUNT_TRIES) || 50;
app.post(
  '/api/auth/login',
  wrap(async req => {
    // a whole campus often shares one address: the count per address is generous, and wrong tries are counted per account
    limit('login:' + req.ip, 300, 900e3);
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase().slice(0, 254) : '',
      pw = typeof req.body.password === 'string' ? req.body.password.slice(0, 200) : '';
    const tries = `login-bad:${req.ip}:${email}`,
      acct = `login-acct:${email}`; // the same account guessed from many addresses at once
    if (tooMany(tries, 10)) throw new HttpErr(429, 'RATE_LIMIT', 'Too many wrong tries for this account. Wait 15 minutes, or tap “Forgot password?”.');
    if (tooMany(acct, LOGIN_ACCOUNT_TRIES, 3600e3))
      throw new HttpErr(429, 'RATE_LIMIT', 'Too many wrong tries for this account. Wait an hour, or tap “Forgot password?”.');
    const u = email ? await one('SELECT * FROM users WHERE lower(email)=? AND is_active=1', email) : null;
    const own = checkPw(pw, u ? u.password_hash : NO_ACCOUNT) && !!u; // the same work whether or not the account exists
    const temp = !!u && !own && !!u.temp_pw_hash && u.temp_pw_expires > now() && checkPw(pw, u.temp_pw_hash);
    if (!own && !temp) {
      strike(tries);
      strike(acct);
      throw new HttpErr(401, 'UNAUTHORIZED', 'Wrong email or password');
    }
    // the temporary password an admin issued (new account, reset) works for TEMP_PW_DAYS days
    if (own && u.must_change_pw && tempPwDead(u.pw_issued_at))
      throw new HttpErr(
        401,
        'TEMP_EXPIRED',
        `This temporary password has run out (it works for ${TEMP_PW_DAYS} days). Tap “Forgot password?” to get a new one by email, or ask your admin to reset it.`,
      );
    // signed in with the emailed temporary password: they must choose a new one now
    if (temp) await run('UPDATE users SET must_change_pw=1 WHERE id=?', u.id);
    if (OWNER && u.email.toLowerCase() === OWNER && (u.role !== 'super_admin' || u.tenant_id)) {
      await run("UPDATE users SET role='super_admin', tenant_id=NULL WHERE id=?", u.id);
      await leaveTeams(u.id);
    } // the owner signs in as super admin
    await run('UPDATE users SET last_login_at=? WHERE id=?', now(), u.id);
    return { token: tokenFor(await one('SELECT * FROM users WHERE id=?', u.id)) };
  }),
);

// Forgot password: email a temporary password (valid 1 hour) to that address if it is a ONE Desk account. Their own password
// keeps working until they sign in with the temporary one, so a stranger typing their email can't lock them out.
// The answer is the same either way, so it doesn't reveal who has an account.
app.post(
  '/api/auth/forgot',
  wrap(async req => {
    const email = oneEmail(req.body.email);
    limit('forgot:' + req.ip, 10, 900e3);
    if (!email) throw bad('Enter your email');
    const msg = {
      ok: true,
      message:
        'If this email has a ONE Desk account, a temporary password is on its way. It works for 1 hour. Check your spam folder too. If you asked in the last hour, use the email you already have.',
    };
    const u = await one('SELECT * FROM users WHERE lower(email)=? AND is_active=1', email);
    if (!u) {
      hashPw('no such account');
      return msg;
    } // …and takes as long
    // one temporary password an hour: asking again (anyone can, with your address) never cancels the one already in your inbox
    if (u.temp_pw_hash && u.temp_pw_expires > now()) {
      hashPw('already sent');
      return msg;
    }
    try {
      limit('forgot-u:' + u.id, 3, 3600e3);
    } catch {
      return msg;
    } // at most 3 emails an hour per account
    const pw = tempPw(),
      exp = new Date(Date.now() + 3600e3).toISOString();
    await run('UPDATE users SET temp_pw_hash=?, temp_pw_expires=? WHERE id=?', hashPw(pw), exp, u.id);
    await notify({ tenant_id: u.tenant_id }, [u.email], 'password_forgot', await staffVars(u, pw));
    return msg;
  }),
);

const S = express.Router();
S.use(auth);
S.get(
  '/me',
  wrap(async req => {
    const { password_hash, temp_pw_hash, temp_pw_expires, token_v, pw_issued_at, ...u } = req.user; // never a password hash, in any form
    const ORGJ = 'SELECT t.*, o.name org_name, o.code org_code FROM tenants t LEFT JOIN orgs o ON o.id=t.org_id';
    // a provider sees every active campus of their tenant (and works on the ones in `work`); a campus admin their own campus
    const tenants =
      u.role === 'super_admin'
        ? await all(`${ORGJ} ORDER BY o.name, t.name`)
        : u.role === 'provider'
          ? await all(`${ORGJ} WHERE (t.is_active=1 AND ${SAME_ORG('t.id')}) OR t.id=? ORDER BY t.name`, u.tenant_id, u.tenant_id)
          : await all(`${ORGJ} WHERE t.id=?`, u.tenant_id);
    return {
      user: u,
      tenants: tenants.map(tenantOut),
      org: u.tenant_id ? (await one('SELECT o.* FROM orgs o JOIN tenants t ON t.org_id=o.id WHERE t.id=?', u.tenant_id)) || null : null,
      work: u.role === 'super_admin' ? [] : await workOf(u),
    };
  }),
);
S.post(
  '/me/password',
  wrap(async req => {
    const pw = String(req.body.password || '');
    // the current password is always required: the temporary one from the email on first sign-in, the own one afterwards
    const cur = String(req.body.current || ''),
      viaTemp = req.user.temp_pw_hash && req.user.temp_pw_expires > now() && checkPw(cur, req.user.temp_pw_hash);
    if (!checkPw(cur, req.user.password_hash) && !viaTemp) throw bad(req.user.must_change_pw ? 'Temporary password is wrong' : 'Current password is wrong');
    if (pw.length < 8 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) throw bad('Use at least 8 characters with letters and numbers');
    if (pw === cur || checkPw(pw, req.user.password_hash)) throw bad('Pick a password different from the current one');
    await run(
      'UPDATE users SET password_hash=?, must_change_pw=0, temp_pw_hash=NULL, temp_pw_expires=NULL, pw_issued_at=NULL, token_v=coalesce(token_v,0)+1 WHERE id=?',
      hashPw(pw),
      req.user.id,
    );
    await notify({ tenant_id: req.user.tenant_id }, [req.user.email], 'password_changed', { ...(await staffVars(req.user, pw)), password: pw });
    await audit(req, 'user.password_changed', 'user', req.user.id, {});
    return { ok: true, token: tokenFor(await one('SELECT * FROM users WHERE id=?', req.user.id)) }; // every other session of this account is signed out; this one goes on
  }),
);

// tenants (super admin)
// ---- tenants (organisations): each has campuses; people of a tenant work on any of its campuses ----
const orgCode = c => {
  const code = String(c || '')
    .trim()
    .toUpperCase();
  if (!/^[A-Z0-9]{2,10}$/.test(code)) throw bad('Tenant code: 2–10 letters or digits, e.g. SMRU');
  return code;
};
S.get(
  '/orgs',
  role('super_admin'),
  wrap(async () => {
    const orgs = await all('SELECT * FROM orgs ORDER BY name'),
      tns = await all('SELECT * FROM tenants ORDER BY name');
    return orgs.map(o => ({ ...o, campuses: tns.filter(t => t.org_id === o.id).map(tenantOut) }));
  }),
);
S.post(
  '/orgs',
  role('super_admin'),
  wrap(async req => {
    const b = req.body,
      code = orgCode(b.code),
      name = oneLine(b.name, 120);
    req_(name, 'Name required');
    if (await one('SELECT 1 FROM orgs WHERE code=?', code)) throw new HttpErr(409, 'CONFLICT', 'A tenant with that code already exists');
    const o = await insert('orgs', { id: uid(), code, name, is_active: 1, created_at: now() });
    await audit({ user: req.user, tenantId: null }, 'org.create', 'org', o.id, b);
    return o;
  }),
);
S.patch(
  '/orgs/:id',
  role('super_admin'),
  wrap(async req => {
    const o = await one('SELECT * FROM orgs WHERE id=?', req.params.id);
    if (!o) throw notFound();
    const b = req.body;
    const name = b.name !== undefined ? oneLine(b.name, 120) : o.name;
    req_(name, 'Name required');
    await run('UPDATE orgs SET name=? WHERE id=?', name, o.id);
    await audit({ user: req.user, tenantId: null }, 'org.update', 'org', o.id, b);
    return await one('SELECT * FROM orgs WHERE id=?', o.id);
  }),
);
const orgFor = async (b, code, name) => {
  // the tenant a new campus goes in: the one named, else a tenant of its own (same code and name)
  if (b.org_id) {
    if (!(await one('SELECT 1 FROM orgs WHERE id=?', b.org_id))) throw bad('Unknown tenant');
    return b.org_id;
  }
  let c = code,
    i = 1;
  while (await one('SELECT 1 FROM orgs WHERE code=?', c)) c = code.slice(0, 8) + ++i;
  return (await insert('orgs', { id: uid(), code: c, name, is_active: 1, created_at: now() })).id;
};
// A campus moves to another tenant only when nobody links it to its old tenant: people from its other campuses working here,
// or people whose home is here working on its other campuses (their home campus decides their tenant)
async function movable(t) {
  const here = await all(
    `SELECT DISTINCT u.name FROM users u WHERE u.tenant_id<>? AND u.id IN (SELECT user_id FROM service_members WHERE tenant_id=? UNION SELECT e.user_id FROM service_escalations e JOIN services s ON s.id=e.service_id WHERE s.tenant_id=?
      UNION SELECT user_id FROM lead_callers WHERE tenant_id=? UNION SELECT user_id FROM canteen_managers WHERE tenant_id=?)`,
    t.id,
    t.id,
    t.id,
    t.id,
    t.id,
  );
  const away = (
    await Promise.all(
      (await all("SELECT id, name, tenant_id FROM users WHERE tenant_id=? AND is_active=1 AND role='provider'", t.id)).map(async u =>
        (await workOf(u)).length > 1 ? u.name : null,
      ),
    )
  ).filter(Boolean);
  const names = [...new Set([...here.map(r => r.name), ...away])];
  if (names.length)
    throw new HttpErr(
      409,
      'CONFLICT',
      `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''} work${names.length === 1 ? 's' : ''} on this campus and another campus of its tenant. Take them off one of them first.`,
    );
}
S.post(
  '/tenants',
  role('super_admin'),
  wrap(async req => {
    const b = req.body;
    req_(b.code, 'Code required');
    req_(b.name, 'Name required');
    req_(b.slug, 'Slug required');
    const code = String(b.code).trim().toUpperCase(),
      slug = String(b.slug).trim().toLowerCase();
    if (!/^[A-Z0-9]{2,10}$/.test(code)) throw bad('Code: 2–10 letters or digits, e.g. SMRU');
    if (!/^[a-z0-9-]{2,30}$/.test(slug)) throw bad('Slug: lowercase letters, digits and hyphens, e.g. smru');
    if (await one('SELECT 1 FROM tenants WHERE code=? OR slug=?', code, slug))
      throw new HttpErr(409, 'CONFLICT', 'A campus with that code or slug already exists');
    b.code = code;
    b.slug = slug;
    if (b.timezone !== undefined && b.timezone !== null && !tzOk(b.timezone)) throw bad('Unknown time zone. Use a name like Asia/Kolkata.');
    if (b.org_id && !(await one('SELECT 1 FROM orgs WHERE id=?', b.org_id))) throw bad('Unknown tenant');
    return await tx(async () => {
      // the campus, its tenant and any reused departments: all or nothing
      const t = await insert('tenants', {
        id: uid(),
        org_id: await orgFor(b, code, String(b.name).trim()),
        code: b.code.toUpperCase(),
        name: b.name,
        slug: b.slug.toLowerCase(),
        timezone: b.timezone || 'Asia/Kolkata',
        show_provider_contact: b.show_provider_contact === false ? 0 : 1,
        reopen_window_days: Number(b.reopen_window_days) || 7,
        is_active: 1,
      });
      for (const [p, h] of Object.entries(DEFAULT_HOURS))
        await insert('sla_policies', { id: uid(), tenant_id: t.id, service_id: null, priority: p, target_hours: h });
      await audit({ user: req.user, tenantId: t.id }, 'tenant.create', 'tenant', t.id, b);
      if (b.copy_from && Array.isArray(b.service_ids) && b.service_ids.length) await copyDepts(req, b.copy_from, t.id, b.service_ids); // a new campus reusing another campus's departments
      return t; // (logged in the new campus's own log, not the one that happens to be selected)
    });
  }),
);
S.patch(
  '/tenants/:id',
  role('super_admin'),
  wrap(async req => {
    const b = req.body,
      t = await one('SELECT * FROM tenants WHERE id=?', req.params.id);
    if (!t) throw notFound();
    // a time zone the server does not know would stop every clock of this campus (targets, the morning brief, the food reports)
    if (b.timezone !== undefined && b.timezone !== null && !tzOk(b.timezone)) throw bad('Unknown time zone. Use a name like Asia/Kolkata.');
    if (b.org_id !== undefined && !(await one('SELECT 1 FROM orgs WHERE id=?', b.org_id))) throw bad('Unknown tenant');
    if (b.org_id !== undefined && b.org_id !== t.org_id) await movable(t);
    await run(
      'UPDATE tenants SET name=?, timezone=?, show_provider_contact=?, reopen_window_days=?, is_active=?, org_id=? WHERE id=?',
      b.name ?? t.name,
      b.timezone ?? t.timezone,
      b.show_provider_contact ?? t.show_provider_contact,
      b.reopen_window_days ?? t.reopen_window_days,
      b.is_active ?? t.is_active,
      b.org_id ?? t.org_id,
      t.id,
    );
    if (b.features_off !== undefined || b.features_on !== undefined) {
      // switch parts of the app on or off for this whole campus
      const list = v => [...new Set((Array.isArray(v) ? v : []).map(String))];
      const off = list(b.features_off),
        on = list(b.features_on);
      if ([...off, ...on].some(k => !CAMPUS_FEATURES.some(f => f[0] === k))) throw bad('Unknown feature');
      // most features are on unless in features_off; the ones off until turned on (Mail desk) are on only when in features_on,
      // so features_off: [] ("all back on") never turns the Mail desk on by accident; naming it in features_off turns it off
      if (b.features_off !== undefined) {
        const keep = off.filter(k => !CAMPUS_OPT_IN.includes(k));
        await run('UPDATE tenants SET features_off=? WHERE id=?', keep.length ? JSON.stringify(keep) : null, t.id);
      }
      let was = [];
      try {
        was = JSON.parse(t.features_on || '[]');
      } catch {
        /* none */
      }
      const nowOn = (b.features_on !== undefined ? on : was).filter(k => CAMPUS_OPT_IN.includes(k) && !off.includes(k));
      await run('UPDATE tenants SET features_on=? WHERE id=?', nowOn.length ? JSON.stringify(nowOn) : null, t.id);
    }
    if (b.org_id !== undefined && b.org_id !== t.org_id) await run('UPDATE services SET dept_key=id WHERE tenant_id=?', t.id); // its departments are no longer copies of the old tenant's
    await audit({ user: req.user, tenantId: t.id }, 'tenant.update', 'tenant', t.id, b);
    return tenantOut(await one('SELECT * FROM tenants WHERE id=?', t.id));
  }),
);

// everything below is tenant scoped
S.use(needTenant);
S.get(
  '/users',
  may('people'),
  wrap(
    async req =>
      await all(
        `SELECT u.id,u.name,u.email,u.phone,u.role,u.is_active,u.last_login_at,u.must_change_pw,u.perm_off,
    (SELECT string_agg(s.name, ', ' ORDER BY s.name) FROM service_members m JOIN services s ON s.id=m.service_id WHERE m.user_id=u.id AND m.tenant_id=?) services,
    (SELECT code FROM tenants h WHERE h.id=u.tenant_id) home_code
    FROM users u WHERE ${SAME_ORG('u.tenant_id')} AND (u.role='provider' OR u.tenant_id=?) ORDER BY u.is_active DESC, u.role DESC, u.name`,
        req.tenantId,
        req.tenantId,
        req.tenantId,
      ).then(async rows => {
        const codes = Object.fromEntries((await all('SELECT id, code FROM tenants')).map(t => [t.id, t.code]));
        for (const r of rows) {
          r.campuses = (await workOf({ id: r.id, tenant_id: (await one('SELECT tenant_id FROM users WHERE id=?', r.id)).tenant_id })).map(id => codes[id]);
          r.shared = r.campuses.length > 1;
        }
        return rows;
      }),
  ),
);
// A staff phone number is shown to requesters (not to students): digits, spaces and hyphens, with an optional + in front
const staffPhone = v => {
  const p = typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
  if (!/^\+?[0-9][0-9 -]{5,17}[0-9]$/.test(p)) throw bad('Phone: 7 to 15 digits (spaces and hyphens are fine), e.g. 98765 43210');
  return p;
};
const tempPw = () => crypto.randomBytes(6).toString('base64url').replace(/[-_]/g, 'x') + Math.floor(10 + Math.random() * 90);
// a tenant admin manages providers (and edits themselves); only the super admin manages tenant admins
async function managed(req) {
  const u = await one(
    `SELECT * FROM users WHERE id=? AND ${SAME_ORG('tenant_id')} AND (role='provider' OR tenant_id=?)`,
    req.params.id,
    req.tenantId,
    req.tenantId,
  );
  if (!u) throw notFound();
  if (req.user.role !== 'super_admin' && u.role !== 'provider' && u.id !== req.user.id) throw forbid();
  return u;
}
// a provider who also works on other campuses of the tenant: only the super admin switches them off, resets their password
// or changes their email or role (a campus admin takes them off their own campus's teams instead)
const notShared = async (req, u) => {
  if (req.user.role === 'super_admin' || u.id === req.user.id) return;
  if ((await workOf(u)).some(id => id !== req.tenantId))
    throw new HttpErr(
      403,
      'FORBIDDEN',
      `${u.name} also works on other campuses. Ask the super admin to change this; you can take them off your campus's teams.`,
    );
};
S.post(
  '/users',
  may('people'),
  wrap(async req => {
    const b = req.body;
    req_(b.name, 'Name required');
    req_(b.email, 'Email required');
    if (typeof b.name !== 'string' || typeof b.email !== 'string') throw bad('Name and email must be text');
    b.name = oneLine(b.name, 120);
    req_(b.name, 'Name required');
    b.phone = b.phone !== undefined && b.phone !== null && b.phone !== '' ? staffPhone(b.phone) : null;
    b.email = String(b.email).trim();
    if (!isEmail(b.email)) throw bad('Enter a valid email (one address)'); // the sign-in details go to this address
    const r = b.role === 'tenant_admin' ? 'tenant_admin' : 'provider';
    if (r === 'tenant_admin' && req.user.role !== 'super_admin') throw forbid();
    if (await one('SELECT 1 FROM users WHERE lower(email)=lower(?)', b.email)) throw new HttpErr(409, 'CONFLICT', 'Email already in use');
    const svcs = [];
    for (const id of new Set(Array.isArray(b.service_ids) ? b.service_ids : [])) {
      const s = await one('SELECT id, name FROM services WHERE id=? AND tenant_id=? AND is_active=1', id, req.tenantId);
      if (!s) throw bad('Unknown service');
      svcs.push(s.id);
    }
    const pw = tempPw();
    const off = r === 'tenant_admin' && Array.isArray(b.features_off) ? [...new Set(b.features_off.map(String))] : [];
    if (off.some(k => !ADMIN_FEATURE_KEYS.includes(k))) throw bad('Unknown feature');
    const u = await insert('users', {
      id: uid(),
      tenant_id: req.tenantId,
      name: b.name,
      email: String(b.email).trim(),
      phone: b.phone,
      role: r,
      password_hash: hashPw(pw),
      is_active: 1,
      must_change_pw: 1,
      pw_issued_at: now(),
      perm_off: off.length ? JSON.stringify(off) : null,
    });
    for (const sid of svcs) await insert('service_members', { id: uid(), tenant_id: req.tenantId, service_id: sid, user_id: u.id, created_at: now() });
    await notify({ tenant_id: req.tenantId }, [u.email], 'invite', await staffVars(u, pw));
    await audit(req, 'user.create', 'user', u.id, { email: u.email, role: r });
    return { id: u.id, temp_password: pw };
  }),
);
S.patch(
  '/users/:id',
  may('people'),
  wrap(async req => {
    const u = await managed(req),
      b = req.body;
    // on or off, as 1 or 0 (false or "0" used to slip past the checks below); a name is text; a new phone number looks like one
    if (b.is_active !== undefined) {
      if (![0, 1, true, false].includes(b.is_active)) throw bad('is_active must be 1 (active) or 0 (inactive)');
      b.is_active = b.is_active ? 1 : 0;
    }
    if (b.name !== undefined && (typeof b.name !== 'string' || !b.name.trim())) throw bad('Name required');
    if (b.name !== undefined) b.name = oneLine(b.name, 120);
    if (b.phone !== undefined && b.phone !== null && b.phone !== '' && String(b.phone).trim() !== String(u.phone || '').trim()) b.phone = staffPhone(b.phone);
    if (b.is_active === 0 && u.id === req.user.id) throw bad("You can't deactivate yourself");
    if (b.role && b.role !== u.role) {
      if (req.user.role !== 'super_admin' || !['provider', 'tenant_admin'].includes(b.role)) throw forbid();
    }
    const email = b.email ? String(b.email).trim() : u.email,
      emailChanged = email.toLowerCase() !== u.email.toLowerCase();
    if ((b.is_active !== undefined && b.is_active !== u.is_active) || (b.role && b.role !== u.role) || emailChanged) await notShared(req, u);
    // the email is how an account signs in and gets a new password: a session left open must not move it to another inbox
    if (emailChanged && u.id === req.user.id && !checkPw(String(b.current_password || ''), req.user.password_hash))
      throw bad('Enter your current password to change your email');
    if (b.email && !isEmail(email)) throw bad('Enter a valid email (one address)');
    if (emailChanged && (await one('SELECT 1 FROM users WHERE lower(email)=lower(?)', email))) throw new HttpErr(409, 'CONFLICT', 'Email already in use');
    await run(
      'UPDATE users SET name=?, email=?, phone=?, role=?, is_active=? WHERE id=?',
      String(b.name ?? u.name).trim() || u.name,
      email,
      b.phone ?? u.phone,
      b.role || u.role,
      b.is_active ?? u.is_active,
      u.id,
    );
    if (b.is_active === 0) {
      await run('DELETE FROM service_members WHERE user_id=?', u.id);
      await run('UPDATE users SET token_v=coalesce(token_v,0)+1 WHERE id=?', u.id);
    } // …and their sessions end for good
    if (b.is_active === 0 || (b.role && b.role !== 'provider')) await run('DELETE FROM canteen_managers WHERE user_id=?', u.id); // a canteen job ends with the account or when they stop being a provider
    // features of a campus admin: only the super admin sets them (a campus admin can't widen or narrow their own)
    if (b.features_off !== undefined) {
      if (req.user.role !== 'super_admin') throw new HttpErr(403, 'FORBIDDEN', 'Only the super admin changes what a campus admin can see');
      if ((b.role || u.role) !== 'tenant_admin') throw bad('Features are only for campus admins');
      const off = [...new Set((Array.isArray(b.features_off) ? b.features_off : []).map(String))];
      if (off.some(k => !ADMIN_FEATURE_KEYS.includes(k))) throw bad('Unknown feature');
      await run('UPDATE users SET perm_off=? WHERE id=?', off.length ? JSON.stringify(off) : null, u.id);
    }
    if (b.role === 'provider' && u.role === 'tenant_admin') await run('UPDATE users SET perm_off=NULL WHERE id=?', u.id); // back to provider: nothing to keep
    if (emailChanged) {
      // a forgot-password email already sent stops working, and the old address is told (it may be the real owner)
      await run('UPDATE users SET temp_pw_hash=NULL, temp_pw_expires=NULL WHERE id=?', u.id);
      await notify({ tenant_id: req.tenantId }, [u.email], 'email_changed', { ...(await staffVars(u)), new_email: email, changed_by: req.user.name });
    }
    if (b.role === 'tenant_admin' && u.role !== 'tenant_admin' && u.tenant_id !== req.tenantId)
      await run('UPDATE users SET tenant_id=? WHERE id=?', req.tenantId, u.id); // made campus admin of this campus
    if (b.is_active === 0 || (b.role && b.role !== 'provider'))
      await dropCaller(u.id, b.is_active === 0 ? 'account switched off' : 'no longer a service provider'); // so does a tele-caller's: their open leads go to the others
    const { current_password, ...logged } = b; // never a password in the audit log
    await audit(req, 'user.update', 'user', u.id, logged);
    return { ok: true };
  }),
);
S.post(
  '/users/:id/reset-password',
  may('people'),
  wrap(async req => {
    const u = await managed(req);
    await notShared(req, u);
    if (u.id === req.user.id) throw bad('Change your own password from Profile');
    if (!u.is_active) throw bad('Activate this account first');
    const pw = tempPw();
    await run(
      'UPDATE users SET password_hash=?, must_change_pw=1, pw_issued_at=?, temp_pw_hash=NULL, temp_pw_expires=NULL, token_v=coalesce(token_v,0)+1 WHERE id=?',
      hashPw(pw),
      now(),
      u.id,
    );
    await notify({ tenant_id: req.tenantId }, [u.email], 'password_reset', await staffVars(u, pw));
    await audit(req, 'user.reset_password', 'user', u.id, { email: u.email });
    return { temp_password: pw };
  }),
);

// The escalation person must be an active provider or campus admin of this campus.
async function escalationUser(req, id) {
  if (!id) return null;
  if (
    !(await one(
      `SELECT 1 FROM users WHERE id=? AND is_active=1 AND ((role='provider' AND ${SAME_ORG('tenant_id')}) OR (role='tenant_admin' AND tenant_id=?))`,
      id,
      req.tenantId,
      req.tenantId,
    ))
  )
    throw bad('Pick an escalation person from this campus’s providers');
  return id;
}
// A sub-team sits under one top-level team of the same campus (one level deep: Maintenance → Electrical)
async function parentTeam(req, id, selfId) {
  if (!id) return null;
  const p = await one('SELECT id, parent_id FROM services WHERE id=? AND tenant_id=?', id, req.tenantId);
  if (!p || p.id === selfId) throw bad('Pick a main team from this campus');
  if (p.parent_id) throw bad('A sub-team cannot have its own sub-teams; pick a main team');
  if (selfId && (await one('SELECT 1 AS x FROM services WHERE parent_id=?', selfId))) throw bad('This team has sub-teams, so it cannot become a sub-team');
  return p.id;
}
// Escalation officers: any number of this campus's providers or admins; the first is also kept as escalation_user_id
async function setEscalations(req, sid, ids) {
  ids = [...new Set(ids.filter(Boolean))];
  for (const id of ids) await escalationUser(req, id);
  await tx(async () => {
    await run('DELETE FROM service_escalations WHERE service_id=?', sid);
    for (const id of ids) await run('INSERT INTO service_escalations (service_id, user_id) VALUES (?, ?)', sid, id);
    await run('UPDATE services SET escalation_user_id=? WHERE id=?', ids[0] || null, sid);
  });
  // tickets of this team (and its sub-teams that have no officers of their own) already escalated and still open move to the new officers
  if (!ids.length) return;
  const to = await one('SELECT id, name, email FROM users WHERE id=?', ids[0]);
  const open = await all(
    `SELECT t.* FROM tickets t JOIN services s ON s.id=t.service_id WHERE t.escalated_at IS NOT NULL AND t.status IN ('open','in_progress','hold')
    AND t.escalated_to IS DISTINCT FROM ? AND (s.id=? OR (s.parent_id=? AND NOT EXISTS (SELECT 1 FROM service_escalations e WHERE e.service_id=s.id)))`,
    to.id,
    sid,
    sid,
  );
  for (const t of open) {
    await tx(async () => {
      await run('UPDATE tickets SET escalated_to=?, updated_at=? WHERE id=?', to.id, now(), t.id);
      await addEvent(t, actorOf(req), 'escalated', { to: to.name, body: 'Escalation officers changed by the admin.', internal: true });
    });
    const officers = await all(`SELECT u.email FROM users u WHERE u.id IN (${ids.map(() => '?').join()}) AND u.is_active=1`, ...ids);
    await notify(
      t,
      officers.map(o => o.email),
      'escalated',
      await ticketVars(t, { escalated_to_name: to.name, note: 'The escalation officers for this team were changed; this ticket is now with you.' }),
    );
  }
}
// Escalate after: working hours past the target (0 = the moment it is missed; empty = the campus setting)
const escHours = v => {
  if (v === '' || v == null) return null;
  const n = Number(v);
  if (!(n >= 0 && n <= 2000)) throw bad('Escalate after: working hours, 0 to 2000 (empty = campus setting)');
  return n;
};
// Tickets a day the team takes in (0 or empty = no limit); the rest wait in its queue
const dailyCap = v => {
  const n = v === '' || v == null ? 0 : Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 100000) throw bad('Tickets a day: a whole number (0 or empty = no limit)');
  return n;
};
S.get(
  '/services',
  wrap(async req =>
    Promise.all(
      (await all('SELECT * FROM services WHERE tenant_id=? ORDER BY sort_order,name', req.tenantId)).map(async s => ({
        ...s,
        form_schema: JSON.parse(s.form_schema),
        members: await providersFor(req.tenantId, s.id),
        queue: await one('SELECT count(*)::int waiting, min(queue_day) next_day FROM tickets WHERE service_id=? AND queued=1', s.id),
        escalation_users: await escalationOfficers(s.id),
        linked:
          (
            await one(
              `SELECT string_agg(t.code, ', ' ORDER BY t.code) c FROM services x JOIN tenants t ON t.id=x.tenant_id WHERE x.dept_key=? AND x.id<>? AND ${SAME_ORG('x.tenant_id')}`,
              s.dept_key || s.id,
              s.id,
              req.tenantId,
            )
          )?.c || '', // the same department on other campuses
        escalation_user: s.escalation_user_id ? (await one('SELECT id, name FROM users WHERE id=? AND is_active=1', s.escalation_user_id)) || null : null,
        sla: Object.fromEntries(
          (await all('SELECT priority,target_hours FROM sla_policies WHERE tenant_id=? AND service_id=?', req.tenantId, s.id)).map(x => [
            x.priority,
            x.target_hours,
          ]),
        ),
      })),
    ),
  ),
);
// One Food team per campus: the two cards, the kitchen dashboard and the food reports all belong to "the" Food team
const oneFoodTeam = async (req, schema, active, selfId) => {
  if (schema?.form_type !== 'food' || !Number(active)) return;
  const o = await one(
    `SELECT name FROM services WHERE tenant_id=? AND is_active=1 AND id<>? AND form_schema::jsonb->>'form_type'='food' LIMIT 1`,
    req.tenantId,
    selfId || '',
  );
  if (o) throw bad(`This campus already has a Food team (${o.name}). There can be only one: change that team, or deactivate it first.`);
};
S.post(
  '/services',
  may('services'),
  wrap(async req => {
    const b = req.body;
    req_(b.code, 'Code required');
    req_(b.name, 'Name required');
    b.code = String(b.code).trim().toUpperCase();
    if (!/^[A-Z0-9-]{2,12}$/.test(b.code)) throw bad('Code: 2–12 letters or digits (no spaces), e.g. ADM');
    if (await one('SELECT 1 FROM services WHERE tenant_id=? AND code=?', req.tenantId, b.code)) throw new HttpErr(409, 'CONFLICT', 'Code exists');
    await oneFoodTeam(req, cleanSchema(b.form_schema), 1, null);
    const sid = uid(),
      s = await insert('services', {
        id: sid,
        dept_key: sid,
        tenant_id: req.tenantId,
        code: b.code,
        name: b.name,
        description: b.description,
        form_schema: JSON.stringify(cleanSchema(b.form_schema)),
        is_active: 1,
        sort_order: Number(b.sort_order) || 0,
        escalation_user_id: await escalationUser(req, b.escalation_user_id),
        daily_cap: dailyCap(b.daily_cap),
        parent_id: await parentTeam(req, b.parent_id, null),
        escalate_after_hours: escHours(b.escalate_after_hours),
      });
    if (Array.isArray(b.escalation_user_ids)) await setEscalations(req, s.id, b.escalation_user_ids);
    else if (b.escalation_user_id) await setEscalations(req, s.id, [b.escalation_user_id]);
    if (b.sla)
      for (const p of PRIORITIES)
        if (Number(b.sla[p]) > 0)
          await insert('sla_policies', { id: uid(), tenant_id: req.tenantId, service_id: s.id, priority: p, target_hours: Number(b.sla[p]) });
    await audit(req, 'service.create', 'service', s.id, b);
    return s;
  }),
);
S.patch(
  '/services/:id',
  may('services'),
  wrap(async req => {
    const s = await one('SELECT * FROM services WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
    if (!s) throw notFound();
    const b = req.body;
    // on or off, nothing else (2 or -1 looked active to staff and hid the team from the portal); a name is never blank
    if (b.is_active !== undefined) {
      if (![0, 1, true, false].includes(b.is_active)) throw bad('is_active must be 1 (active) or 0 (inactive)');
      b.is_active = b.is_active ? 1 : 0;
    }
    if (b.name !== undefined) {
      if (typeof b.name !== 'string' || !b.name.trim()) throw bad('Name required');
      b.name = b.name.trim();
    }
    await oneFoodTeam(req, b.form_schema ? cleanSchema(b.form_schema) : JSON.parse(s.form_schema || '{}'), b.is_active ?? s.is_active, s.id);
    await run(
      'UPDATE services SET name=?, description=?, form_schema=?, is_active=?, sort_order=? WHERE id=?',
      b.name ?? s.name,
      b.description ?? s.description,
      b.form_schema ? JSON.stringify(cleanSchema(b.form_schema)) : s.form_schema,
      b.is_active ?? s.is_active,
      b.sort_order ?? s.sort_order,
      s.id,
    );
    if (b.escalation_user_id !== undefined && !Array.isArray(b.escalation_user_ids)) await setEscalations(req, s.id, [b.escalation_user_id]);
    if (b.daily_cap !== undefined) await run('UPDATE services SET daily_cap=? WHERE id=?', dailyCap(b.daily_cap), s.id);
    if (b.escalate_after_hours !== undefined) await run('UPDATE services SET escalate_after_hours=? WHERE id=?', escHours(b.escalate_after_hours), s.id);
    if (b.parent_id !== undefined) await run('UPDATE services SET parent_id=? WHERE id=?', await parentTeam(req, b.parent_id, s.id), s.id);
    if (Array.isArray(b.escalation_user_ids)) await setEscalations(req, s.id, b.escalation_user_ids);
    if (b.sla)
      for (const p of PRIORITIES) {
        await run('DELETE FROM sla_policies WHERE tenant_id=? AND service_id=? AND priority=?', req.tenantId, s.id, p);
        if (Number(b.sla[p]) > 0)
          await insert('sla_policies', { id: uid(), tenant_id: req.tenantId, service_id: s.id, priority: p, target_hours: Number(b.sla[p]) });
      }
    // a reused department: also give its copies on the tenant's other campuses the new name, description and form
    // (their people, SLA targets, hours and escalation stay each campus's own); super admin only
    if (b.sync_linked && req.user.role === 'super_admin') {
      const n = await one('SELECT name, description, form_schema FROM services WHERE id=?', s.id);
      await run(
        `UPDATE services SET name=?, description=?, form_schema=? WHERE dept_key=? AND id<>? AND ${SAME_ORG('tenant_id')}`,
        n.name,
        n.description,
        n.form_schema,
        s.dept_key || s.id,
        s.id,
        req.tenantId,
      );
    }
    await audit(req, 'service.update', 'service', s.id, b);
    return { ok: true };
  }),
);
// Reuse departments of another campus of the same tenant (super admin): each with its sub-teams, form, SLA targets, hours,
// daily cap and escalation timing, linked to the original by its dept_key. Not copied: the people, the escalation person, notices.
async function copyDepts(req, fromId, toId, ids) {
  if (req.user.role !== 'super_admin') throw forbid();
  if (!fromId || fromId === toId || !(await sameOrg(fromId, toId))) throw bad('Pick another campus of the same tenant to reuse departments from');
  const want = [...new Set(Array.isArray(ids) ? ids.map(String) : [])];
  if (!want.length) throw bad('Pick the departments to reuse');
  const tops = await all('SELECT * FROM services WHERE tenant_id=? AND id = ANY(?::text[]) AND parent_id IS NULL', fromId, want);
  if (tops.length !== want.length) throw bad('Pick main departments of that campus (their sub-teams come with them)');
  const subs = await all(
      'SELECT * FROM services WHERE tenant_id=? AND parent_id = ANY(?::text[])',
      fromId,
      tops.map(t => t.id),
    ),
    list = [...tops, ...subs];
  const taken = await all(
    'SELECT code FROM services WHERE tenant_id=? AND code = ANY(?::text[])',
    toId,
    list.map(x => x.code),
  );
  if (taken.length) throw new HttpErr(409, 'CONFLICT', `This campus already has ${taken.map(x => x.code).join(', ')}. Rename or remove it there first.`);
  const food = list.find(x => isFood(JSON.parse(x.form_schema || '{}')) && x.is_active);
  if (food && (await one(`SELECT 1 FROM services WHERE tenant_id=? AND is_active=1 AND form_schema::jsonb->>'form_type'='food'`, toId)))
    throw bad(`This campus already has a Food team, so ${food.name} can't be added`);
  const made = [],
    map = {};
  await tx(async () => {
    for (const x of list) {
      const id = uid();
      map[x.id] = id;
      made.push(
        await insert('services', {
          id,
          tenant_id: toId,
          code: x.code,
          name: x.name,
          description: x.description,
          form_schema: x.form_schema,
          is_active: x.is_active,
          sort_order: x.sort_order,
          escalation_user_id: null,
          daily_cap: x.daily_cap,
          parent_id: x.parent_id ? map[x.parent_id] : null,
          escalate_after_hours: x.escalate_after_hours,
          work_start: x.work_start,
          work_end: x.work_end,
          work_days: x.work_days,
          escalate_holds: x.escalate_holds,
          dept_key: x.dept_key || x.id,
        }),
      );
      for (const p of await all('SELECT priority, target_hours FROM sla_policies WHERE service_id=?', x.id))
        await insert('sla_policies', { id: uid(), tenant_id: toId, service_id: id, priority: p.priority, target_hours: p.target_hours });
    }
  });
  await audit({ user: req.user, tenantId: toId }, 'service.reuse', 'service', null, { from: fromId, codes: list.map(x => x.code) });
  return made;
}
S.post(
  '/services/copy',
  wrap(async req => await copyDepts(req, req.body.from_tenant, req.tenantId, req.body.service_ids)),
);
// Delete a team for good: only when it never had a ticket and has no sub-teams (otherwise deactivate it, which keeps its history)
S.delete(
  '/services/:id',
  may('services'),
  wrap(async req => {
    const s = await one('SELECT * FROM services WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
    if (!s) throw notFound();
    const { n } = await one('SELECT count(*)::int n FROM tickets WHERE service_id=?', s.id);
    if (n)
      throw new HttpErr(
        409,
        'IN_USE',
        `${s.name} has ${n} ticket${n === 1 ? '' : 's'}, so it can't be deleted. Deactivate it instead: it leaves the portal and its tickets stay.`,
      );
    const subs = await all('SELECT name FROM services WHERE parent_id=?', s.id);
    if (subs.length) throw new HttpErr(409, 'IN_USE', `${s.name} has sub-teams (${subs.map(x => x.name).join(', ')}). Move or delete them first.`);
    // the team's notices (and their files) go with it: a notice belongs to its team
    const files = await all('SELECT f.storage_key FROM notice_files f JOIN notices x ON x.id=f.notice_id WHERE x.service_id=?', s.id);
    const notices = (await one('SELECT count(*)::int n FROM notices WHERE service_id=? AND deleted_at IS NULL', s.id)).n;
    await tx(async () => {
      await run('DELETE FROM notice_files WHERE notice_id IN (SELECT id FROM notices WHERE service_id=?)', s.id);
      await run('DELETE FROM notices WHERE service_id=?', s.id);
      for (const t of ['service_members', 'service_escalations', 'sla_policies']) await run(`DELETE FROM ${t} WHERE service_id=?`, s.id);
      await run('DELETE FROM services WHERE id=?', s.id);
      // ready-made reply sentences saved for this team
      const tn = await one('SELECT reply_phrases FROM tenants WHERE id=?', req.tenantId),
        p = phrasesOf(tn || {});
      if (p[s.id]) {
        delete p[s.id];
        await run('UPDATE tenants SET reply_phrases=? WHERE id=?', JSON.stringify(p), req.tenantId);
      }
    });
    for (const f of files) dropFile(f.storage_key);
    await audit(req, 'service.delete', 'service', s.id, { code: s.code, name: s.name, notices });
    return { ok: true, notices };
  }),
);
S.put(
  '/services/:id/members',
  may('services'),
  wrap(async req => {
    const s = await one('SELECT * FROM services WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
    if (!s) throw notFound();
    const ids = [...new Set(req.body.user_ids || [])];
    for (const id of ids)
      if (
        !(await one(
          `SELECT 1 FROM users WHERE id=? AND is_active=1 AND ((role='provider' AND ${SAME_ORG('tenant_id')}) OR (role='tenant_admin' AND tenant_id=?))`,
          id,
          req.tenantId,
          req.tenantId,
        ))
      )
        throw notFound();
    await tx(async () => {
      await run('DELETE FROM service_members WHERE service_id=?', s.id);
      for (const id of ids) await insert('service_members', { id: uid(), tenant_id: req.tenantId, service_id: s.id, user_id: id, created_at: now() });
    });
    await audit(req, 'service.members', 'service', s.id, { user_ids: ids });
    return await providersFor(req.tenantId, s.id);
  }),
);
// SLA settings: working window, target hours per priority (working hours), hold reasons with their own SLA
S.get(
  '/sla',
  wrap(async req => {
    const tn = await tenantRow(req.tenantId);
    return {
      work_start: tn.work_start,
      work_end: tn.work_end,
      work_days: String(tn.work_days).split(',').filter(Boolean).map(Number),
      targets: Object.fromEntries(
        (await all('SELECT priority,target_hours FROM sla_policies WHERE tenant_id=? AND service_id IS NULL', req.tenantId)).map(x => [
          x.priority,
          x.target_hours,
        ]),
      ),
      escalate_after_days: tn.escalate_after_days ?? 0,
      escalate_holds: !!tn.escalate_holds,
      hold_reasons: holdReasons(tn),
      daily_limits: dailyLimits(tn),
      point_rules: POINT_RULES.map(r => ({ ...r, upTo: r.upTo === Infinity ? null : r.upTo })),
      points: POINTS,
    };
  }),
);
// A department's own SLA settings: working hours and days, time to close by priority, escalation. Empty = the campus's.
S.get(
  '/sla/service/:id',
  may('sla'),
  wrap(async req => {
    const sv = await one('SELECT * FROM services WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
    if (!sv) throw notFound();
    const tn = await tenantRow(req.tenantId),
      r = await svcHoursRow(sv.id),
      eff = teamHours(tn, r);
    const pol = async sid =>
      Object.fromEntries(
        (await all('SELECT priority,target_hours FROM sla_policies WHERE tenant_id=? AND service_id IS NOT DISTINCT FROM ?', req.tenantId, sid)).map(x => [
          x.priority,
          x.target_hours,
        ]),
      );
    const parent = sv.parent_id ? await one('SELECT id, name, escalate_after_hours FROM services WHERE id=?', sv.parent_id) : null;
    return {
      id: sv.id,
      name: sv.name,
      parent: parent?.name || null,
      own_hours: !!sv.work_days,
      inherited_from: !sv.work_days && r.p_work_days ? parent?.name : null,
      work_start: eff.work_start,
      work_end: eff.work_end,
      work_days: String(eff.work_days).split(',').filter(Boolean).map(Number),
      targets: await pol(sv.id),
      base_targets: { ...(await pol(null)), ...(parent ? await pol(parent.id) : {}) },
      escalate_after_hours: sv.escalate_after_hours,
      base_escalate_after_hours: parent?.escalate_after_hours ?? null,
      campus_escalate_after_days: tn.escalate_after_days ?? 0,
      escalate_holds: sv.escalate_holds,
      base_escalate_holds: !!(r.p_escalate_holds ?? tn.escalate_holds),
    };
  }),
);
S.put(
  '/sla/service/:id',
  may('sla'),
  wrap(async req => {
    const sv = await one('SELECT * FROM services WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
    if (!sv) throw notFound();
    const b = req.body || {},
      hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
    let ws = null,
      we = null,
      wd = null;
    if (b.own_hours) {
      if (!hhmm.test(b.work_start) || !hhmm.test(b.work_end) || b.work_end <= b.work_start) throw bad('Working hours must be like 09:00 – 17:00');
      const days = [...new Set((b.work_days || []).map(Number))].filter(d => d >= 0 && d <= 6).sort();
      if (!days.length) throw bad('Pick at least one working day');
      [ws, we, wd] = [b.work_start, b.work_end, days.join(',')];
    }
    const tg = {};
    for (const p of PRIORITIES) {
      const v = b.targets?.[p];
      if (v === '' || v == null) continue;
      const n = Number(v);
      if (!(n > 0 && n <= 5000)) throw bad('Time to close: working hours above 0 (empty = campus setting)');
      tg[p] = n;
    }
    const eh = escHours(b.escalate_after_hours),
      holds = b.escalate_holds == null || b.escalate_holds === '' ? null : b.escalate_holds ? 1 : 0;
    await tx(async () => {
      await run('UPDATE services SET work_start=?, work_end=?, work_days=?, escalate_after_hours=?, escalate_holds=? WHERE id=?', ws, we, wd, eh, holds, sv.id);
      await run('DELETE FROM sla_policies WHERE tenant_id=? AND service_id=?', req.tenantId, sv.id);
      for (const [p, h] of Object.entries(tg))
        await insert('sla_policies', { id: uid(), tenant_id: req.tenantId, service_id: sv.id, priority: p, target_hours: h });
    });
    await audit(req, 'sla.service', 'service', sv.id, b);
    return { ok: true };
  }),
);
S.put(
  '/sla',
  may('sla'),
  wrap(async req => {
    const b = req.body,
      hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (!hhmm.test(b.work_start) || !hhmm.test(b.work_end) || b.work_end <= b.work_start) throw bad('Working hours must be like 09:00 – 17:00');
    const days = [...new Set((b.work_days || []).map(Number))].filter(d => d >= 0 && d <= 6);
    if (!days.length) throw bad('Pick at least one working day');
    // nothing is dropped silently: a hold reason without a name, or a target that is not above 0, is said so
    if (!Array.isArray(b.hold_reasons) || b.hold_reasons.some(r => !r || !String(r.label || '').trim()))
      throw bad('Each hold reason needs a name (remove the empty row, or give it one)');
    for (const p of PRIORITIES)
      if (
        b.targets &&
        b.targets[p] !== undefined &&
        b.targets[p] !== null &&
        b.targets[p] !== '' &&
        !(Number(b.targets[p]) > 0 && Number(b.targets[p]) <= 2000)
      )
        throw bad(`Target for ${p}: hours above 0`);
    const reasons = (b.hold_reasons || [])
      .filter(r => String(r.label || '').trim())
      .map((r, i) => ({
        key:
          String(r.key || r.label)
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '_')
            .slice(0, 30) || 'r' + i,
        label: String(r.label).trim().slice(0, 60),
        hours: Number(r.hours),
      }));
    if (!reasons.length || reasons.some(r => !(r.hours > 0))) throw bad('Each hold reason needs a name and hours above 0');
    if (new Set(reasons.map(r => r.key)).size !== reasons.length) throw bad('Hold reasons must have different names');
    await tx(async () => {
      await run(
        'UPDATE tenants SET work_start=?, work_end=?, work_days=?, hold_reasons=? WHERE id=?',
        b.work_start,
        b.work_end,
        days.join(','),
        JSON.stringify(reasons),
        req.tenantId,
      );
      if (b.daily_limits) {
        const lim = Object.fromEntries(REQUESTOR_TYPES.map(t => [t, Number(b.daily_limits[t] ?? DAILY_LIMITS[t])]));
        if (Object.values(lim).some(v => !(Number.isInteger(v) && v >= 1 && v <= 100))) throw bad('Daily limits must be whole numbers from 1 to 100');
        await run('UPDATE tenants SET daily_limits=? WHERE id=?', JSON.stringify(lim), req.tenantId);
      }
      if (b.escalate_after_days !== undefined) {
        const d = Number(b.escalate_after_days);
        if (!(d >= 0 && d <= 60)) throw bad('Escalate after must be between 0 and 60 working days');
        await run('UPDATE tenants SET escalate_after_days=?, escalate_holds=? WHERE id=?', d, b.escalate_holds ? 1 : 0, req.tenantId);
      }
      for (const p of PRIORITIES)
        if (Number(b.targets?.[p]) > 0) {
          await run('DELETE FROM sla_policies WHERE tenant_id=? AND service_id IS NULL AND priority=?', req.tenantId, p);
          await insert('sla_policies', { id: uid(), tenant_id: req.tenantId, service_id: null, priority: p, target_hours: Number(b.targets[p]) });
        }
    });
    await audit(req, 'sla.update', 'sla', null, b);
    return { ok: true };
  }),
);

// provider points: my total + history, and the campus leaderboard
// ONE Desk Bot for staff: the same data the desk shows them. Providers: their services and tickets escalated to them.
const STAFF_CHIPS = ['My open tickets', 'Overdue', 'Due today', 'On hold', 'Escalated', 'In the queue', 'My points', "Today's summary"];
const ADMIN_CHIPS = [...STAFF_CHIPS, 'Services with no provider', 'Most affected places', 'Provider workload'];
async function staffBot(req, q) {
  const u = req.user,
    admin = isAdmin(u),
    tid = req.tenantId,
    sids = await myServiceIds(u, tid),
    n = now(),
    tn = await tenantRow(tid);
  const scope = `t.tenant_id=? AND t.joined_into IS NULL AND (${sids.length ? `t.service_id IN (${sids.map(() => '?').join()}) OR ` : ''}t.escalated_to=? OR (t.escalated_at IS NOT NULL AND EXISTS
    (SELECT 1 FROM service_escalations e JOIN services sv ON sv.id=t.service_id WHERE e.user_id=? AND e.service_id IN (sv.id, sv.parent_id))))`,
    sa = [tid, ...sids, u.id, u.id]; // the same tickets Home lists
  const list = async (where, args, order = 't.due_at') =>
    all(
      `SELECT t.id, t.ticket_no, t.subject, t.status, t.priority, t.due_at, t.hold_due_at, t.location, t.affected_count, s.name service
    FROM tickets t JOIN services s ON s.id=t.service_id WHERE ${scope} AND t.queued=0 AND ${where} ORDER BY ${order} LIMIT 8`,
      ...sa,
      ...args,
    );
  const count = async (where, args = []) => (await one(`SELECT count(*)::int c FROM tickets t WHERE ${scope} AND t.queued=0 AND ${where}`, ...sa, ...args)).c;
  const items = rows =>
    rows.map(r => ({
      title: `#${r.ticket_no} · ${r.subject}`,
      sub: `${r.service}${r.location ? ' · ' + r.location : ''} · ${BOT_ST[r.status]}${r.affected_count > 1 ? ` · ${r.affected_count} students` : ''}${r.due_at && [...ACTIVE].includes(r.status) ? ` · due ${fmtIST(r.due_at)}` : ''}`,
      href: `#/c/t/${r.id}`,
    }));
  const act = ACTIVE.map(() => '?').join(),
    chips = admin ? ADMIN_CHIPS : STAFF_CHIPS;
  const no = botNo(q);
  if (no) {
    // a student's own number finds the ticket they are on (staff are told it is part of that one)
    const t = await one(
      `SELECT t.*, s.name service, r.name requestor FROM tickets t JOIN services s ON s.id=t.service_id JOIN requestors r ON r.id=t.requestor_id WHERE ${scope}
      AND (t.ticket_no=? OR EXISTS (SELECT 1 FROM ticket_requestors tr WHERE tr.ticket_id=t.id AND tr.detached_at IS NULL AND tr.ticket_no=?)) ORDER BY (t.ticket_no=?) DESC LIMIT 1`,
      ...sa,
      normNo(no),
      normNo(no),
      normNo(no),
    );
    if (!t) return { text: `Ticket ${normNo(no)} is not in your services (or does not exist).` };
    const up = await lastUpdate(t),
      late = ACTIVE.includes(t.status) && t.due_at < n,
      qi = t.status === 'open' ? await queueInfo(t) : null;
    const state = [
      qi ? `In the daily queue: number ${qi.queue_no} of ${qi.waiting}, reaches the team on ${qi.lands_on}` : '',
      t.status === 'hold'
        ? `On hold: ${holdReasons(tn).find(x => x.key === t.hold_reason)?.label || 'no reason given'}, resume by ${fmtIST(t.hold_due_at)}`
        : '',
      t.escalated_at && [...ACTIVE, 'hold'].includes(t.status) ? `Escalated on ${fmtIST(t.escalated_at)}` : '',
      t.status === 'closed' ? `Closed on ${fmtIST(t.closed_at)}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    return {
      text:
        `${t.ticket_no === normNo(no) ? '' : `Ticket ${normNo(no)} (part of #${t.ticket_no})\n`}#${t.ticket_no} · ${t.subject}\n${BOT_ST[t.status]} · ${t.priority} priority${late ? ' · OVERDUE' : ''}${state ? '\n' + state : ''}\n${t.service}${t.location ? ' · ' + t.location : ''}${t.problem_label ? ' · ' + t.problem_label : ''}` +
        `\nRaised by ${t.requestor}${t.affected_count > 1 ? ` and ${t.affected_count - 1} more` : ''} on ${fmtIST(t.created_at)}${[...ACTIVE, 'hold'].includes(t.status) && t.due_at ? `\nDue ${fmtIST(t.due_at)}` : ''}${up ? `\nLatest: ${up.body}` : ''}`,
      items: [{ title: `Open #${t.ticket_no}`, href: `#/c/t/${t.id}` }],
    };
  }
  if (said(q, /overdue|late|missed|breach/)) {
    const c = await count(`t.status IN (${act}) AND t.due_at<?`, [...ACTIVE, n]);
    return {
      text: c ? `${c} ticket${c === 1 ? ' is' : 's are'} overdue. Do these first:` : 'Nothing is overdue. Well done!',
      items: items(await list(`t.status IN (${act}) AND t.due_at<?`, [...ACTIVE, n])),
    };
  }
  if (said(q, /due today|today.*due|due soon/)) {
    const end = localDay(tn.timezone || 'Asia/Kolkata').next,
      c = await count(`t.status IN (${act}) AND t.due_at>=? AND t.due_at<?`, [...ACTIVE, n, end]);
    return {
      text: c ? `${c} ticket${c === 1 ? ' is' : 's are'} due before midnight:` : 'Nothing else is due today.',
      items: items(await list(`t.status IN (${act}) AND t.due_at>=? AND t.due_at<?`, [...ACTIVE, n, end])),
    };
  }
  if (said(q, /queue|queued|daily limit|tickets a day/)) {
    const rows = await all(
      `SELECT s.name, s.daily_cap, count(t.id)::int waiting, min(t.lands_at) next FROM services s LEFT JOIN tickets t ON t.service_id=s.id AND t.queued=1
      WHERE s.tenant_id=? AND s.is_active=1 ${sids.length ? `AND s.id IN (${sids.map(() => '?').join()})` : 'AND false'} AND s.daily_cap>0 GROUP BY s.name, s.daily_cap ORDER BY waiting DESC, s.name`,
      tid,
      ...sids,
    );
    const total = rows.reduce((a, r) => a + r.waiting, 0);
    return {
      text: !rows.length
        ? 'None of your teams has a daily ticket limit, so nothing waits in a queue.'
        : total
          ? `${total} ticket${total === 1 ? ' is' : 's are'} waiting in the daily queue:`
          : 'Nothing is waiting in the daily queue.',
      items: rows.map(r => ({
        title: r.name,
        sub: `Takes ${r.daily_cap} a day · ${r.waiting} waiting${r.next ? ` · next reach the team ${fmtIST(r.next)}` : ''}`,
        href: '#/c',
      })),
    };
  }
  if (said(q, /food|meal|rating|kitchen|mess|canteen|breakfast|lunch|snacks|dinner/)) {
    const fs = await foodService(tid);
    if (!fs || !sids.includes(fs.id)) return { text: 'Food scores are for the food team and admins.', chips };
    const day = dayIn(tn.timezone || 'Asia/Kolkata', n),
      rows_ = await feedbackIn(tid, day, day),
      sum = summarize(rows_, day, day, await mealsFor(tid, rows_));
    const good = new Set(goodChipsOf(tn)),
      issues_ = sum.chips.filter(c => !good.has(c.chip)); // praise ("Good food") is not an issue
    const open = (await one(`SELECT count(*)::int c FROM tickets WHERE service_id=? AND status IN ('open','in_progress','hold')`, fs.id)).c;
    return {
      text: sum.total
        ? `Food today: ${sum.avg ?? '—'} ★ from ${sum.rated} rating${sum.rated === 1 ? '' : 's'}.\n${sum.keys.map(m => `${sum.name[m]}: ${sum.per_meal[m].avg == null ? 'no ratings' : sum.per_meal[m].avg + ' ★ (' + sum.per_meal[m].count + ')'}`).join('\n')}` +
          `${
            issues_.length
              ? `\nTop issues: ${issues_
                  .slice(0, 3)
                  .map(c => `${c.chip} ${c.count}`)
                  .join(', ')}`
              : ''
          }\nOpen complaints: ${open}.`
        : `No meal ratings yet today. Open complaints: ${open}.`,
      items: [{ title: 'Open Food scores', href: '#/c/food' }],
    };
  }
  if (said(q, /hold|paused|waiting/)) {
    const rows = await list("t.status='hold'", [], 't.hold_due_at');
    return {
      text: rows.length ? `${await count("t.status='hold'")} on hold. Resume these when you can:` : 'Nothing is on hold.',
      items: items(rows).map((x, i) => ({ ...x, sub: `${x.sub}${rows[i].hold_due_at ? ` · resume by ${fmtIST(rows[i].hold_due_at)}` : ''}` })),
    };
  }
  if (said(q, /escalat/)) {
    const w = `t.escalated_at IS NOT NULL AND t.status IN (${act},'hold')`;
    return { text: (await count(w, ACTIVE)) ? 'Escalated tickets still open:' : 'No open escalated tickets.', items: items(await list(w, ACTIVE)) };
  }
  if (said(q, /point|score|rank|leader/)) {
    const f = await fairScores(tid),
      me = f.rows.find(x => x.id === u.id),
      top = f.rows.filter(x => x.eligible).slice(0, 3);
    return {
      text:
        `${me ? (me.eligible ? `Your Fair Score is ${me.score} (rank ${me.rank}): pace ${me.parts.pace}, on time ${me.parts.on_time}, done right ${me.parts.done_right}, load ${me.parts.load}.` : `You need ${f.cfg.min_tickets} closed tickets in ${f.cfg.window_days} days to be ranked; you have ${me.tickets}.`) : ''}` +
        `\nEveryone is compared with their own team, so busy and quiet teams are ranked fairly.${top.length ? `\nTop: ${top.map(x => `${x.name} ${x.score}`).join(', ')}` : ''}`,
      items: [{ title: 'Open my score', href: '#/c/me' }],
    };
  }
  if (said(q, /no provider|unassigned|without provider/)) {
    if (!admin) return { text: 'That one is for admins.', chips };
    const rows = await all(
      'SELECT s.name, s.code FROM services s WHERE s.tenant_id=? AND s.is_active=1 AND NOT EXISTS (SELECT 1 FROM service_members m JOIN users x ON x.id=m.user_id AND x.is_active=1 WHERE m.service_id=s.id) ORDER BY s.name',
      tid,
    );
    return {
      text: rows.length ? `${rows.length} service${rows.length === 1 ? ' has' : 's have'} nobody to work on their tickets:` : 'Every service has a provider.',
      items: rows.map(r => ({ title: r.name, sub: r.code, href: '#/c/services' })),
    };
  }
  if (said(q, /affected|place|location|busiest|hotspot/)) {
    if (!admin) return { text: 'That one is for admins.', chips };
    const rows = await all(
      `SELECT s.name service, t.location, count(*)::int tickets, sum(t.affected_count)::int affected FROM tickets t JOIN services s ON s.id=t.service_id
      WHERE ${scope} AND t.created_at>=? AND coalesce(t.location,'')<>'' GROUP BY s.name, t.location ORDER BY affected DESC LIMIT 8`,
      ...sa,
      addH(n, -24 * 7),
    );
    return {
      text: rows.length ? 'Most affected places in the last 7 days:' : 'No tickets with a place in the last 7 days.',
      items: rows.map(r => ({
        title: r.location,
        sub: `${r.service} · ${r.affected} students · ${r.tickets} ticket${r.tickets === 1 ? '' : 's'}`,
        href: '#/c/reports',
      })),
    };
  }
  if (said(q, /workload|load|provider|who has|busy/)) {
    if (!admin) return { text: 'That one is for admins.', chips };
    const rows = await all(
      `SELECT u.name, count(t.id)::int open, count(t.id) FILTER (WHERE t.due_at<?)::int late FROM users u JOIN service_members m ON m.user_id=u.id
      LEFT JOIN tickets t ON t.queued=0 AND t.status IN (${act}) AND (t.service_id=m.service_id OR t.service_id IN (SELECT id FROM services WHERE parent_id=m.service_id)) WHERE m.tenant_id=? AND u.is_active=1 GROUP BY u.name ORDER BY open DESC`,
      n,
      ...ACTIVE,
      tid,
    );
    return {
      text: rows.length ? "Open tickets in each provider's services:" : 'No providers yet.',
      items: rows.map(r => ({ title: r.name, sub: `${r.open} open${r.late ? ` · ${r.late} overdue` : ''}`, href: '#/c/users' })),
    };
  }
  if (said(q, /summary|today|report|stat|how are we/)) {
    const day = localDay(tn.timezone || 'Asia/Kolkata');
    const c = await one(
      `SELECT count(*) FILTER (WHERE t.created_at>=?)::int raised, count(*) FILTER (WHERE t.status='closed' AND t.closed_at>=?)::int closed,
      count(*) FILTER (WHERE t.status IN (${act}) AND t.queued=0)::int open, count(*) FILTER (WHERE t.status IN (${act}) AND t.due_at<?)::int overdue, count(*) FILTER (WHERE t.status='hold')::int hold, count(*) FILTER (WHERE t.queued=1)::int queued,
      coalesce(sum(t.affected_count) FILTER (WHERE t.created_at>=?),0)::int affected FROM tickets t WHERE ${scope}`,
      day.start,
      day.start,
      ...ACTIVE,
      ...ACTIVE,
      n,
      day.start,
      ...sa,
    );
    return {
      text: `Today${admin ? ` at ${tn.name}` : ' in your services'}: ${c.raised} raised (${c.affected} people affected), ${c.closed} closed.\nRight now: ${c.open} open, ${c.hold} on hold, ${c.overdue} overdue${c.queued ? `, ${c.queued} waiting in the daily queue` : ''}.`,
      items: [{ title: 'Open Reports', href: '#/c/reports' }],
    };
  }
  if (said(q, /open|pending|my|queue|ticket|work|new/)) {
    const c = await count(`t.status IN (${act})`, ACTIVE);
    return {
      text: c ? `${c} open ticket${c === 1 ? '' : 's'}${admin ? '' : ' in your services'}. Most urgent first:` : 'No open tickets. All clear!',
      items: items(await list(`t.status IN (${act})`, ACTIVE)),
    };
  }
  if (said(q, /\b(hi|hello|hey|help|menu|start|namaste|namaskaram)\b/))
    return {
      text: `Hi ${u.name.split(' ')[0]}! I'm the ONE Desk Bot. Ask me about ${admin ? 'your campus' : 'your tickets'}, or type a ticket number like 0042.`,
      chips,
    };
  return { text: "Sorry, I didn't get that. Type a ticket number (like 0042), or pick one of these:", chips };
}
S.post(
  '/bot',
  wrap(async req => {
    limit('sbot:' + req.user.id, 600);
    return await staffBot(req, String(req.body.q || '').slice(0, 300));
  }),
);
// ---------- Fair Score: rank providers fairly across busy and quiet teams (per campus) ----------
// Every measure is relative to the provider's OWN team, so a heavy, slow flow (Maintenance) and a light, quick one (Exams)
// compete on equal terms. For each provider, over the last `window_days` (default 30):
//   work time of a ticket  = working minutes from when it reached the team to closing, minus time on hold.
//                            "Reached the team": raised, landed from the queue, moved in from another team, or reopened;
//                            whichever came last (time with another team, and time it sat closed, is nobody's work time).
//                            Work done outside working hours counts the minutes it took, never as slower than the team's usual.
//   team usual time        = median work time of the team's tickets of that priority, closed in the last `baseline_days` (90)
//                            (falls back to the team's median, then the campus median, when there are fewer than 3 tickets)
//   pace of a ticket       = work time ÷ team usual time (1.0 = the team's normal; capped at 3)
//   Pace      P = (1.5 − average pace) × 100, kept to 0–100      (0.5 → 100, 1.0 → 50, 1.5 or slower → 0)
//   On time   O = share closed within the team's own SLA × 100
//   Done right D = (1 − (accepted reopens + holds past their limit) ÷ closed) × 100
//   Load      L = min(work hours ÷ team average work hours, 1.5) ÷ 1.5 × 100
//   Fair Score = (40 P + 30 O + 15 D + 15 L) ÷ 100                    (weights changeable per campus)
// Averages are smoothed: each provider is counted as if they also had k = 5 tickets at their team's level, so 1–2 lucky
// tickets can't top the board. Ranked only with at least `min_tickets` (5) closed in the window.
// A ticket someone raised and closed themselves is left out of Pace and of the team's usual time (a one-minute ticket of
// one's own must not make colleagues look slow); if it was an internal ticket it is not counted at all.
// Someone who works in several teams is compared, ticket by ticket, with the team that ticket belongs to.
const FAIR_DEFAULTS = { weights: { pace: 40, on_time: 30, done_right: 15, load: 15 }, min_tickets: 5, window_days: 30, baseline_days: 90, k: 5 };
const fairCfg = tn => {
  let c = {};
  try {
    c = JSON.parse(tn.fair_cfg || '{}') || {};
  } catch {
    /* defaults */
  }
  return { ...FAIR_DEFAULTS, ...c, weights: { ...FAIR_DEFAULTS.weights, ...(c.weights || {}) } };
};
const median = a => {
  if (!a.length) return null;
  const b = [...a].sort((x, y) => x - y),
    m = b.length >> 1;
  return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2;
};
const r1 = v => Math.round(v * 10) / 10,
  clamp = (v, a, b) => Math.max(a, Math.min(b, v));
async function fairScores(tid) {
  const kept = fairKept.get(tid);
  if (kept && Date.now() - kept.at < FAIR_KEEP_MS) return kept.v;
  const tn = await tenantRow(tid),
    cfg = fairCfg(tn),
    nowMs = Date.now(),
    k = cfg.k,
    cals = {};
  const calOfSvc = async sid => (cals[sid] ??= await calFor(tn, sid));
  const since = d => new Date(nowMs - d * 864e5).toISOString(),
    baseDays = Math.max(cfg.baseline_days, cfg.window_days); // the usual time never looks back less far than the ranking
  const rows = await all(
    `SELECT t.id, t.service_id, t.priority, t.created_at, t.lands_at, t.work_from, t.work_held, t.closed_at, t.due_at, t.held_minutes, t.closed_by, t.created_by_user_id, s.name service
    FROM tickets t JOIN services s ON s.id=t.service_id WHERE t.tenant_id=? AND t.status='closed' AND t.closed_by IS NOT NULL AND coalesce(t.kind,'issue')<>'suggestion' AND t.closed_at>=?
      AND (coalesce(t.is_internal,0)<>1 OR coalesce(t.created_by_user_id,'')<>t.closed_by)`,
    tid,
    since(baseDays),
  );
  for (const t of rows) {
    const cal = await calOfSvc(t.service_id),
      start = t.work_from || t.lands_at || t.created_at,
      held = t.work_from ? t.work_held || 0 : t.held_minutes || 0;
    let w = workingBetween(cal, start, t.closed_at) - held;
    // no working time on the clock (an evening or holiday job, a queued ticket taken before its day): the minutes it took
    if (w < 1) {
      const from = start <= t.closed_at ? start : t.created_at;
      t.off = true;
      w = Math.min((Date.parse(t.closed_at) - Date.parse(from)) / 6e4, cal.end - cal.start);
    }
    t.work = Math.max(1, Math.round(w));
    t.self = !!t.created_by_user_id && t.created_by_user_id === t.closed_by;
  }
  // the team's usual time, per priority
  const base = rows.filter(t => !t.self),
    campusMed = median(base.map(t => t.work)) || 60,
    usual = {};
  const usualOf = t => {
    const key = t.service_id + '|' + t.priority;
    if (usual[key] != null) return usual[key];
    const sp = base.filter(x => x.service_id === t.service_id && x.priority === t.priority),
      s_ = base.filter(x => x.service_id === t.service_id);
    return (usual[key] = sp.length >= 3 ? median(sp.map(x => x.work)) : s_.length >= 3 ? median(s_.map(x => x.work)) : campusMed);
  };
  for (const t of rows) if (t.off) t.work = Math.max(1, Math.min(t.work, Math.round(usualOf(t)))); // …never slower than the team's usual
  const win = rows.filter(t => t.closed_at >= since(cfg.window_days));
  for (const t of win) {
    t.pace = Math.min(3, t.work / usualOf(t));
    t.on = t.due_at ? t.closed_at <= t.due_at : null;
  }
  // each team in the window: its tickets, how many were on time, its misses, and the hours of everyone who closed its tickets
  const NONE = { onRate: 0.8, badRate: 0, avgH: 0 },
    teams = {},
    team = id => (teams[id] ??= { tickets: [], bad: 0, hours: new Map(), ...NONE });
  for (const t of win) {
    const tm = team(t.service_id);
    tm.tickets.push(t);
    tm.hours.set(t.closed_by, (tm.hours.get(t.closed_by) || 0) + t.work / 60);
  }
  // misses: accepted reopens and holds past their limit, in the window, counted for the person and for the ticket's team
  const bad = {};
  for (const m of await all(
    `SELECT p.user_id, t.service_id, count(*)::int n FROM provider_points p LEFT JOIN tickets t ON t.id=p.ticket_id WHERE p.tenant_id=? AND p.created_at>=?
    AND p.reason IN ('Requestor reopened the ticket','Hold ran past its hold SLA') GROUP BY p.user_id, t.service_id`,
    tid,
    since(cfg.window_days),
  )) {
    bad[m.user_id] = (bad[m.user_id] || 0) + m.n;
    if (m.service_id) team(m.service_id).bad += m.n;
  }
  for (const tm of Object.values(teams)) {
    const due = tm.tickets.filter(t => t.on !== null);
    tm.onRate = due.length ? due.filter(t => t.on).length / due.length : NONE.onRate;
    tm.badRate = tm.tickets.length ? tm.bad / tm.tickets.length : 0;
    tm.avgH = tm.hours.size ? [...tm.hours.values()].reduce((a, h) => a + h, 0) / tm.hours.size : 0;
  }
  const people = await all(
    `SELECT u.id, u.name FROM users u WHERE (u.tenant_id=? OR EXISTS (SELECT 1 FROM service_members m2 WHERE m2.user_id=u.id AND m2.tenant_id=?)) AND u.is_active=1 AND ((u.role='provider' AND NOT EXISTS (SELECT 1 FROM canteen_managers c JOIN tenants ct ON ct.id=c.tenant_id WHERE c.user_id=u.id AND c.tenant_id=u.tenant_id AND ct.canteen_on=1) AND NOT EXISTS (SELECT 1 FROM lead_callers lc JOIN tenants lt ON lt.id=lc.tenant_id WHERE lc.user_id=u.id AND lc.tenant_id=u.tenant_id AND lt.leads_on=1)) OR EXISTS (SELECT 1 FROM service_members m WHERE m.user_id=u.id)) ORDER BY u.name`,
    tid,
    tid,
  );
  const mine = Object.fromEntries(people.map(p => [p.id, []]));
  for (const t of win) mine[t.closed_by]?.push(t);
  // the team shown beside a name: where they closed most tickets (equal: by name), else the first team they are in
  const firstSvc = Object.fromEntries(
    (
      await all(
        `SELECT DISTINCT ON (m.user_id) m.user_id, s.id, s.name FROM service_members m JOIN services s ON s.id=m.service_id WHERE m.tenant_id=? ORDER BY m.user_id, s.name, s.id`,
        tid,
      )
    ).map(r => [r.user_id, r]),
  );
  const homeOf = p => {
    const c = {};
    for (const t of mine[p.id]) (c[t.service_id] ??= { id: t.service_id, name: t.service, n: 0 }).n++;
    const top = Object.values(c).sort((x, y) => y.n - x.n || x.name.localeCompare(y.name) || x.id.localeCompare(y.id))[0];
    return top ? { id: top.id, name: top.name } : firstSvc[p.id] ? { id: firstSvc[p.id].id, name: firstSvc[p.id].name } : { id: null, name: 'No team yet' };
  };
  const W = cfg.weights,
    wsum = Math.max(1, W.pace + W.on_time + W.done_right + W.load);
  const out = people.map(p => {
    const T = mine[p.id],
      n = T.length,
      home = homeOf(p),
      paced = T.filter(t => !t.self),
      due = T.filter(t => t.on !== null),
      onN = due.filter(t => t.on).length,
      miss = bad[p.id] || 0;
    // what this person's team does on average; for someone in several teams, in the mix of their own tickets
    const mix = f => (n ? T.reduce((a, t) => a + f(teams[t.service_id]), 0) / n : f(teams[home.id] || NONE));
    const teamOn = mix(tm => tm.onRate),
      teamBad = mix(tm => tm.badRate),
      teamAvgH = mix(tm => tm.avgH);
    const pace = (paced.reduce((a, t) => a + t.pace, 0) + k * 1) / (paced.length + k);
    const onRate = (onN + k * teamOn) / (due.length + k);
    const doneRate = 1 - Math.min(1, (miss + k * teamBad) / (n + k));
    const hours = T.reduce((a, t) => a + t.work, 0) / 60;
    const P = clamp((1.5 - pace) * 100, 0, 100),
      O = onRate * 100,
      D = doneRate * 100,
      L = teamAvgH ? (Math.min(hours / teamAvgH, 1.5) / 1.5) * 100 : 0;
    const usualH = paced.length ? median(paced.map(t => usualOf(t))) / 60 : null,
      ownH = paced.length ? median(paced.map(t => t.work)) / 60 : null;
    return {
      id: p.id,
      name: p.name,
      team: home.name,
      team_id: home.id,
      tickets: n,
      eligible: n >= cfg.min_tickets,
      pace: r1(pace * 100) / 100,
      on_time_pct: Math.round(onRate * 100),
      on_time_count: onN,
      on_time_of: due.length,
      reopens_holds: miss,
      hours: r1(hours),
      team_avg_hours: r1(teamAvgH),
      typical_hours: ownH == null ? null : r1(ownH),
      team_typical_hours: usualH == null ? null : r1(usualH),
      parts: { pace: Math.round(P), on_time: Math.round(O), done_right: Math.round(D), load: Math.round(L) },
      score: r1((W.pace * P + W.on_time * O + W.done_right * D + W.load * L) / wsum),
    };
  });
  const ranked = out.filter(x => x.eligible).sort((a, b) => b.score - a.score || b.tickets - a.tickets || a.name.localeCompare(b.name));
  ranked.forEach((x, i) => {
    x.rank = i && ranked[i - 1].score === x.score ? ranked[i - 1].rank : i + 1;
  }); // equal scores share a place: 1, 2, 3, 3, 5
  // Departments ranked against each other with the SAME math as people (same four parts, weights, smoothing and minimum
  // tickets). The one difference: a team can't be compared with "its own team", so its pace is measured against its own
  // SLA target for each ticket's priority (1.0 = used exactly the target time), which keeps long-job and quick teams fair.
  //   Pace      P = (1.5 − average of work time ÷ SLA target) × 100, kept to 0–100
  //   On time   O = share closed within the department's SLA × 100
  //   Done right D = (1 − (accepted reopens + holds past their limit) ÷ closed) × 100
  //   Load      L = min(work hours ÷ the average department's work hours, 1.5) ÷ 1.5 × 100
  //   Score = (W.pace P + W.on_time O + W.done_right D + W.load L) ÷ ΣW, smoothed with k tickets at the campus's level
  // Points = the lifetime points its providers earned on its tickets in the window. Members (admins only) = who is in the team.
  const tgt = {},
    targetOf = async t => (tgt[t.service_id + '|' + t.priority] ??= (await targetHours(tid, t.service_id, t.priority)) * 60);
  const svcs = await all(`SELECT s.id, s.name, s.parent_id FROM services s WHERE s.tenant_id=? AND s.is_active=1 ORDER BY s.sort_order, s.name`, tid);
  const openBy = Object.fromEntries(
    (
      await all(
        `SELECT service_id, count(*)::int n FROM tickets WHERE tenant_id=? AND status IN ('open','in_progress','hold') AND coalesce(kind,'issue')<>'suggestion' GROUP BY service_id`,
        tid,
      )
    ).map(r => [r.service_id, r.n]),
  );
  const ptsBy = {},
    badBy = {};
  for (const r of await all(
    `SELECT t.service_id, sum(pp.points)::int pts, count(*) FILTER (WHERE pp.reason IN ('Requestor reopened the ticket','Hold ran past its hold SLA'))::int bad
      FROM provider_points pp JOIN tickets t ON t.id=pp.ticket_id WHERE pp.tenant_id=? AND pp.created_at>=? GROUP BY t.service_id`,
    tid,
    since(cfg.window_days),
  )) {
    ptsBy[r.service_id] = r.pts;
    badBy[r.service_id] = r.bad;
  }
  const memberRows = await all(
    `SELECT m.service_id, u.id, u.name, u.role, u.last_login_at FROM service_members m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=? AND u.is_active=1 ORDER BY u.name`,
    tid,
  );
  const scoreOf = Object.fromEntries(out.map(x => [x.id, x]));
  for (const t of win) t.sla = Math.min(3, t.work / (await targetOf(t)));
  const winOn = win.filter(t => t.on !== null),
    campusOn = winOn.length ? winOn.filter(t => t.on).length / winOn.length : 0.8;
  const campusBad = win.length ? Object.values(badBy).reduce((a, b) => a + b, 0) / win.length : 0;
  const hoursBy = Object.fromEntries(svcs.map(sv => [sv.id, win.filter(t => t.service_id === sv.id).reduce((a, t) => a + t.work, 0) / 60]));
  const busy = Object.values(hoursBy).filter(h => h > 0),
    avgH = busy.length ? busy.reduce((a, b) => a + b, 0) / busy.length : 0;
  const depts = [];
  for (const sv of svcs) {
    const ts = win.filter(t => t.service_id === sv.id),
      n = ts.length,
      open = openBy[sv.id] || 0,
      mem = memberRows.filter(m => m.service_id === sv.id);
    if (!n && !open && !mem.length) continue;
    const onT = ts.filter(t => t.on !== null),
      bad_ = badBy[sv.id] || 0;
    const pace = (ts.reduce((a, t) => a + t.sla, 0) + k * 1) / (n + k);
    const onRate = (onT.filter(t => t.on).length + k * campusOn) / (onT.length + k);
    const doneRate = 1 - Math.min(1, (bad_ + k * campusBad) / (n + k));
    const P = clamp((1.5 - pace) * 100, 0, 100),
      O = onRate * 100,
      D = doneRate * 100,
      L = avgH ? (Math.min(hoursBy[sv.id] / avgH, 1.5) / 1.5) * 100 : 0;
    const members = mem
      .map(m => {
        const c = ts.filter(t => t.closed_by === m.id).length,
          sc = scoreOf[m.id];
        return {
          id: m.id,
          name: m.name,
          closed: c,
          active: c > 0,
          score: sc?.eligible ? sc.score : null,
          parts: sc?.parts || null,
          tickets: sc?.tickets || 0,
          last_login_at: m.last_login_at,
        };
      })
      // ranked inside the team by Fair Score (1, 2, 3 …); people without enough closed tickets follow, unranked
      .sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.closed - a.closed || a.name.localeCompare(b.name));
    members.forEach((m, i) => {
      m.rank = m.score != null ? i + 1 : null;
    });
    depts.push({
      id: sv.id,
      name: sv.name,
      sub: !!sv.parent_id,
      tickets: n,
      open,
      eligible: n >= cfg.min_tickets,
      hours: r1(hoursBy[sv.id]),
      points: ptsBy[sv.id] || 0,
      sla_used: r1(pace * 100) / 100,
      on_time_pct: Math.round(O),
      reopens_holds: bad_,
      size: mem.length,
      active_count: members.filter(m => m.active).length,
      members,
      parts: { pace: Math.round(P), on_time: Math.round(O), done_right: Math.round(D), load: Math.round(L) },
      score: r1((W.pace * P + W.on_time * O + W.done_right * D + W.load * L) / wsum),
    });
  }
  const dr = depts.filter(d => d.eligible).sort((a, b) => b.score - a.score || b.tickets - a.tickets);
  dr.forEach((d, i) => {
    d.rank = i + 1;
  });
  const v = {
    cfg,
    departments: [...dr, ...depts.filter(d => !d.eligible).sort((a, b) => b.tickets - a.tickets)],
    rows: [...ranked, ...out.filter(x => !x.eligible).sort((a, b) => b.tickets - a.tickets || a.name.localeCompare(b.name))],
  };
  fairKept.set(tid, { at: Date.now(), v });
  return v;
}
S.get(
  '/fair',
  wrap(async req => {
    const f = await fairScores(req.tenantId),
      admin = isAdmin(req.user);
    // everyone sees the department ranking; who is in each team (and who is active) only for admins
    const departments = f.departments.map(({ members, ...d }) => (admin ? { ...d, members } : d));
    return { ...f, departments, me: f.rows.find(x => x.id === req.user.id) || null };
  }),
);
S.put(
  '/fair',
  may('sla'),
  wrap(async req => {
    const b = req.body || {},
      cur = fairCfg(await tenantRow(req.tenantId)),
      w = { ...cur.weights };
    // only whole numbers, as numbers or digits: an emptied box is told so, never quietly saved as 0
    const whole = (v, lo, hi, label) => {
      const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d{1,4}$/.test(v.trim()) ? Number(v) : NaN;
      if (!(Number.isInteger(n) && n >= lo && n <= hi)) throw bad(`${label}: a whole number ${lo} to ${hi}`);
      return n;
    };
    const extra = Object.keys(b).filter(x => !['weights', 'min_tickets', 'window_days', 'baseline_days'].includes(x));
    if (extra.length) throw bad(`Not a Fair Score setting: ${extra.join(', ')}`);
    if (b.weights !== undefined) {
      if (!b.weights || typeof b.weights !== 'object' || Array.isArray(b.weights) || Object.keys(b.weights).some(x => !(x in w)))
        throw bad('Weights: pace, on_time, done_right and load, each a whole number 0 to 100');
      for (const kk of Object.keys(b.weights)) w[kk] = whole(b.weights[kk], 0, 100, 'Weights');
    }
    if (!Object.values(w).some(v => v > 0)) throw bad('At least one weight above 0');
    const num = (v, lo, hi, def, label) => (v === undefined ? def : whole(v, lo, hi, label));
    const c = {
      weights: w,
      min_tickets: num(b.min_tickets, 1, 100, cur.min_tickets, 'Minimum tickets'),
      window_days: num(b.window_days, 7, 365, cur.window_days, 'Ranking window (days)'),
      baseline_days: num(b.baseline_days, 14, 730, cur.baseline_days, 'Team usual time from (days)'),
      k: cur.k,
    };
    if (c.baseline_days < c.window_days)
      throw bad(`“Team usual time from” (${c.baseline_days} days) must look back at least as far as the ranking window (${c.window_days} days)`);
    await run('UPDATE tenants SET fair_cfg=? WHERE id=?', JSON.stringify(c), req.tenantId);
    fairStale(req.tenantId);
    await audit(req, 'fair.update', 'tenant', req.tenantId, c);
    return { ok: true, cfg: c };
  }),
);
S.get(
  '/points',
  wrap(async req => ({
    me: (await one('SELECT coalesce(sum(points),0) total FROM provider_points WHERE tenant_id=? AND user_id=?', req.tenantId, req.user.id)).total,
    history: await all(
      `SELECT p.points, p.reason, p.created_at, t.ticket_no, t.id ticket_id FROM provider_points p LEFT JOIN tickets t ON t.id=p.ticket_id
    WHERE p.tenant_id=? AND p.user_id=? ORDER BY p.created_at DESC LIMIT 15`,
      req.tenantId,
      req.user.id,
    ),
    leaderboard: await all(
      `SELECT u.id, u.name, coalesce((SELECT sum(points) FROM provider_points p WHERE p.user_id=u.id AND p.tenant_id=?),0) points,
      (SELECT count(*) FROM tickets t WHERE t.closed_by=u.id AND t.status='closed') closed,
      (SELECT round(100.0*count(*) FILTER (WHERE t.closed_at<=t.due_at)/greatest(1,count(*))) FROM tickets t WHERE t.closed_by=u.id AND t.status='closed' AND t.due_at IS NOT NULL) on_time
    FROM users u WHERE (u.tenant_id=? OR EXISTS (SELECT 1 FROM service_members m2 WHERE m2.user_id=u.id AND m2.tenant_id=?)) AND u.is_active=1 AND ((u.role='provider' AND NOT EXISTS (SELECT 1 FROM canteen_managers c JOIN tenants ct ON ct.id=c.tenant_id WHERE c.user_id=u.id AND c.tenant_id=u.tenant_id AND ct.canteen_on=1) AND NOT EXISTS (SELECT 1 FROM lead_callers lc JOIN tenants lt ON lt.id=lc.tenant_id WHERE lc.user_id=u.id AND lc.tenant_id=u.tenant_id AND lt.leads_on=1)) OR EXISTS (SELECT 1 FROM service_members m WHERE m.user_id=u.id))
    ORDER BY points DESC, closed DESC`,
      req.tenantId,
      req.tenantId,
      req.tenantId,
    ),
  })),
);

// tickets
// May this person open the ticket: it is in one of their teams (admins: any team of the campus), or it is escalated to them
const canOpen = async (u, t, ids) =>
  !!u &&
  (u.role === 'super_admin' || u.tenant_id === t.tenant_id || (u.role === 'provider' && (await sameOrg(u.tenant_id, t.tenant_id)))) &&
  ((ids || (await myServiceIds(u, t.tenant_id))).includes(t.service_id) ||
    t.escalated_to === u.id ||
    !!(
      t.escalated_at &&
      (await one(
        'SELECT 1 AS x FROM service_escalations e LEFT JOIN services s ON s.id=? WHERE e.user_id=? AND e.service_id IN (s.id, s.parent_id)',
        t.service_id,
        u.id,
      ))
    ));
async function loadTicket(req) {
  const t = await one('SELECT * FROM tickets WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
  if (!t || !(await canOpen(req.user, t))) throw notFound();
  return t;
}
// A ticket joined into another is that one now: it is worked there. Reopened or changed here it would count, escalate and score the problem twice.
async function loadWork(req) {
  const t = await loadTicket(req);
  if (t.joined_into)
    throw new HttpErr(409, 'JOINED', `Joined into #${(await one('SELECT ticket_no FROM tickets WHERE id=?', t.joined_into))?.ticket_no || '?'}; work it there`);
  return t;
}
const actorOf = req => ({ type: 'user', id: req.user.id, name: req.user.name });
// A note the requester will see: tidied on this server (spelling, short-forms, sentences) unless the provider already
// approved the exact text in the preview. Returns { body, meta } where meta keeps the provider's original wording for staff.
const NOTE_MAX = 5000;
// Tidying writes short forms out ("asap" → "as soon as possible"), so a text can grow. It must still fit where the typed
// text did: when it would not, the words are kept exactly as typed.
const tidyFit = (text, max, opts) => {
  const r = polish(text, opts);
  return r.text.length > max ? { text: String(text).trim(), changes: [], as_typed: true } : r;
};
const noteText = raw => {
  if (typeof raw !== 'string') throw bad('Write the note as text');
  if (raw.length > NOTE_MAX) throw bad(`That note is too long: at most ${NOTE_MAX.toLocaleString('en-IN')} characters`);
  return raw;
};
async function requesterNote(t, raw, approved, typed) {
  noteText(raw);
  if (typed != null && typeof typed !== 'string') throw bad('Write the note as text');
  const body = String(raw ?? '').trim(),
    orig = String(typed ?? '').trim();
  if (approved) return { body, meta: orig && orig !== body ? { original: orig.slice(0, 4000) } : {} };
  const r = tidyFit(body, NOTE_MAX, { keep: await keepWords(t) });
  return { body: r.text, meta: r.text !== body ? { original: body } : {} };
}
const keepWords = async t => {
  const r = await one('SELECT name FROM requestors WHERE id=?', t.requestor_id),
    s = await one('SELECT name FROM services WHERE id=?', t.service_id);
  return [t.location, r?.name, s?.name, (await tenantRow(t.tenant_id))?.name];
}; // names and places of this ticket (not its subject: that is free text, typing slips included)
// What a person's lists and reports cover: the campus of the request, or (?campus=all, a provider on teams in several campuses
// of the tenant) every campus they work on; their services there; and, with ?dept=, one department (a reused department's
// copies on every campus, with their sub-teams)
const DEPT_SQL = col =>
  `${col} IN (SELECT d.id FROM services d WHERE coalesce(d.dept_key, d.id)=? OR d.parent_id IN (SELECT p.id FROM services p WHERE coalesce(p.dept_key, p.id)=?))`;
// the report period: ?days= back from now (default 30), or ?from=&to= whole local days. Every report table uses this one.
function periodOf(req, tz, n = now()) {
  const ymd = /^\d{4}-\d{2}-\d{2}$/;
  if (req.query.from || req.query.to) {
    if (!ymd.test(req.query.from || '') || !ymd.test(req.query.to || '')) throw bad('Pick both a From and a To date');
    if (req.query.from > req.query.to) throw bad('From must be on or before To');
    return { from: dateStart(tz, req.query.from), to: localDay(tz, dateStart(tz, req.query.to)).next };
  }
  return { from: addH(n, -24 * (Number(req.query.days) || 30)), to: '9999' };
}
async function scopeOf(req) {
  const every = req.query.campus === 'all' && req.user.role === 'provider',
    camps = every ? await workOf(req.user) : [req.tenantId];
  const sids = every ? [...new Set((await Promise.all(camps.map(c => myServiceIds(req.user, c)))).flat())] : await myServiceIds(req.user, req.tenantId);
  const dept = typeof req.query.dept === 'string' && req.query.dept ? req.query.dept : null;
  return { camps, sids, dept, campsIn: col => `${col} IN (${camps.map(() => '?').join()})` };
}
// the departments in that scope, for the filters: one entry per department (a reused one once, whatever campus it is on)
S.get(
  '/depts',
  wrap(async req => {
    const { camps, sids } = await scopeOf(req);
    if (!sids.length) return [];
    const rows = await all(
      `SELECT coalesce(s.dept_key, s.id) k, s.name, s.tenant_id FROM services s WHERE s.id = ANY(?::text[]) AND s.parent_id IS NULL AND s.tenant_id = ANY(?::text[]) ORDER BY s.name`,
      sids,
      camps,
    );
    const by = new Map();
    for (const r of rows) if (!by.has(r.k)) by.set(r.k, { key: r.k, name: r.name });
    return [...by.values()];
  }),
);
const ticketQuery = async req => {
  // "All my campuses" (a provider on teams in several campuses of the tenant): their services on every one of them
  const { camps, sids, dept } = await scopeOf(req);
  // my services' tickets, plus any ticket escalated to me
  const esc = `t.escalated_to=? OR (t.escalated_at IS NOT NULL AND EXISTS (SELECT 1 FROM service_escalations e JOIN services sv ON sv.id=t.service_id WHERE e.user_id=? AND e.service_id IN (sv.id, sv.parent_id)))`;
  const w = [`t.tenant_id IN (${camps.map(() => '?').join()})`, sids.length ? `(t.service_id IN (${sids.map(() => '?').join()}) OR ${esc})` : `(${esc})`],
    a = [...camps, ...sids, req.user.id, req.user.id],
    q = req.query;
  // tickets waiting in a team's daily queue show only under "In queue" until the day they land
  w.push(q.status === 'queued' ? 't.queued=1' : 't.queued=0');
  w.push('t.joined_into IS NULL'); // a ticket joined into another is that one now: it is listed and counted nowhere
  if (q.status === 'reopen') w.push("t.status='closed' AND t.reopen_requested_at IS NOT NULL");
  else if (q.status === 'suggestions') w.push("t.kind='suggestion'");
  else if (q.status === 'overdue') {
    w.push("t.status IN ('open','in_progress') AND t.due_at<?");
    a.push(now());
  } else if (q.status === 'escalated') w.push("t.escalated_at IS NOT NULL AND t.status IN ('open','in_progress','hold')");
  else if (q.status && !['all', 'queued', 'reopen', 'suggestions'].includes(q.status)) {
    w.push('t.status=?');
    a.push(q.status);
  }
  if (q.service) {
    w.push('t.service_id=?');
    a.push(q.service);
  }
  if (dept) {
    w.push(DEPT_SQL('t.service_id'));
    a.push(dept, dept);
  }
  if (q.internal === '0') w.push('t.is_internal=0');
  if (q.q) {
    w.push(
      '(t.ticket_no ILIKE ? OR t.subject ILIKE ? OR r.name ILIKE ? OR EXISTS (SELECT 1 FROM ticket_requestors tr WHERE tr.ticket_id=t.id AND tr.detached_at IS NULL AND tr.ticket_no ILIKE ?))',
    );
    a.push(...Array(4).fill(`%${q.q}%`));
  } // a student's own number finds the ticket they are on
  return { sql: w.join(' AND '), args: a };
};
const LIST_SQL = `SELECT t.id,t.ticket_no,t.subject,t.status,t.priority,t.channel,t.is_internal,t.location,t.due_at,t.created_at,t.updated_at,t.closed_at,t.hold_due_at,t.hold_reason,
  t.escalated_at, t.affected_count, t.problem_label, t.queued, t.queue_day, t.lands_at, t.kind, t.reopen_requested_at, r.requestor_type, eu.name escalated_name, s.name service, s.code service_code, r.name requestor,
  t.tenant_id, (SELECT code FROM tenants ct WHERE ct.id=t.tenant_id) campus_code
  FROM tickets t JOIN services s ON s.id=t.service_id JOIN requestors r ON r.id=t.requestor_id LEFT JOIN users eu ON eu.id=t.escalated_to`;
S.get(
  '/tickets',
  wrap(async req => {
    const { sql, args } = await ticketQuery(req);
    if (req.query.status === 'queued') return await all(`${LIST_SQL} WHERE ${sql} ORDER BY t.queue_day, t.created_at, t.id LIMIT 500`, ...args);
    return (
      await all(
        `${LIST_SQL} WHERE ${sql} ORDER BY CASE t.status WHEN 'open' THEN 0 WHEN 'in_progress' THEN 0 WHEN 'hold' THEN 1 ELSE 2 END, t.due_at LIMIT 500`,
        ...args,
      )
    ).map(x => ({ ...x, overdue: ACTIVE.includes(x.status) && x.due_at < now() }));
  }),
);
// CSV of exactly the tickets the Home list shows (same status tab, service and search), with every detail: requester,
// form answers (one column per question), people affected, times in IST, SLA, hold, escalation, reopen and the latest note.
S.get('/tickets.csv', async (req, res, next) => {
  try {
    const { sql, args } = await ticketQuery(req),
      n = now();
    const rows = await all(
      `SELECT t.*, s.name service, s.code service_code, s.form_schema, p.name main_team, r.name requestor, r.email requestor_email, r.phone requestor_phone,
      r.requestor_type, r.identifier, r.department, cu.name closed_by_name, eu.name escalated_name,
      (SELECT count(*)::int FROM attachments a WHERE a.ticket_id=t.id) photos,
      (SELECT e.body FROM ticket_events e WHERE e.ticket_id=t.id AND e.is_internal=0 AND coalesce(e.body,'')<>'' AND e.event_type<>'created' ORDER BY e.id DESC LIMIT 1) last_note,
      (SELECT string_agg(tr.name, '; ' ORDER BY tr.raised_at) FROM ticket_requestors tr WHERE tr.ticket_id=t.id AND coalesce(tr.is_first,0)=0 AND tr.detached_at IS NULL) also_reported_by
    FROM tickets t JOIN services s ON s.id=t.service_id LEFT JOIN services p ON p.id=s.parent_id JOIN requestors r ON r.id=t.requestor_id
    LEFT JOIN users cu ON cu.id=t.closed_by LEFT JOIN users eu ON eu.id=t.escalated_to WHERE ${sql} ORDER BY t.created_at DESC`,
      ...args,
    );
    const tn = await tenantRow(req.tenantId),
      holdLabel = k => holdReasons(tn).find(x => x.key === k)?.label || k || '';
    const ist = v =>
      v
        ? new Date(v).toLocaleString('en-GB', {
            timeZone: 'Asia/Kolkata',
            day: '2-digit',
            month: 'short',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            hourCycle: 'h23',
          })
        : '';
    const cap = v => (v ? String(v)[0].toUpperCase() + String(v).slice(1).replace(/_/g, ' ') : '');
    // one column per form question, in the order first seen across the exported tickets' services
    const qs = new Map();
    for (const t of rows) for (const f of fieldsOf(JSON.parse(t.form_schema || '{}'))) if (!qs.has(f.key)) qs.set(f.key, f.label);
    const fixed = [
      ['Ticket', t => t.ticket_no],
      ['Type', t => (t.kind === 'suggestion' ? 'Suggestion' : 'Problem')],
      ['Service', t => t.service],
      ['Main team', t => t.main_team || ''],
      ['Subject', t => t.subject],
      ['Description', t => t.description],
      [
        'Status',
        t =>
          t.queued
            ? 'In queue'
            : { open: 'Open', in_progress: 'In progress', hold: 'On hold', closed: 'Closed', rejected: 'Rejected' }[t.status] || cap(t.status),
      ],
      ['Priority', t => cap(t.priority)],
      ['Overdue', t => (ACTIVE.includes(t.status) && t.due_at && t.due_at < n ? 'Yes' : 'No')],
      ['Requester', t => t.requestor],
      ['Requester type', t => cap(t.requestor_type)],
      ['Email', t => t.requestor_email],
      ['Phone', t => t.requestor_phone],
      ['ID / roll no', t => t.identifier],
      ['Department / branch', t => t.department],
      ['People affected', t => t.affected_count || 1],
      ['Also reported by', t => t.also_reported_by || ''],
      ['Location', t => t.location],
      ['Problem', t => t.problem_label],
    ];
    const tail = [
      ['Channel', t => cap(t.channel)],
      ['Internal', t => (t.is_internal ? 'Yes' : 'No')],
      ['Raised on', t => ist(t.created_at)],
      ['Reached the team', t => ist(t.lands_at || t.created_at)],
      ['Target', t => ist(t.due_at)],
      ['Closed on', t => ist(t.closed_at)],
      ['Closed by', t => t.closed_by_name || ''],
      ['Within SLA', t => (t.status === 'closed' && t.due_at ? (t.closed_at <= t.due_at ? 'Yes' : 'No') : '')],
      ['On hold for', t => (t.status === 'hold' ? holdLabel(t.hold_reason) : '')],
      ['Hold time (working min)', t => t.held_minutes || 0],
      ['Escalated to', t => t.escalated_name || ''],
      ['Escalated on', t => ist(t.escalated_at)],
      ['Reopened (times)', t => t.reopen_count || 0],
      ['Reopen requested', t => ist(t.reopen_requested_at)],
      ['Photos', t => t.photos],
      ['Latest update', t => t.last_note || ''],
      ['Last changed', t => ist(t.updated_at)],
    ];
    const ans = v => (Array.isArray(v) ? v.join(', ') : (v ?? ''));
    const cols = [...fixed, ...[...qs].map(([k, l]) => [l, t => ans(JSON.parse(t.form_data || '{}')[k])]), ...tail];
    const cell = v => {
      let x = String(v ?? '').replace(/\r?\n/g, ' ');
      if (/^[=+\-@\t]/.test(x)) x = "'" + x;
      return `"${x.replace(/"/g, '""')}"`;
    }; // no spreadsheet formulas from typed text
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const name = `tickets-${String(req.query.status || 'all').replace(/[^a-z_]/g, '')}${req.query.service ? '-' + (rows[0]?.service_code || 'team').toLowerCase() : ''}${req.query.q ? '-search' : ''}-${day}.csv`;
    res
      .type('text/csv; charset=utf-8')
      .attachment(name)
      .send('﻿' + [cols.map(c => cell(c[0])).join(','), ...rows.map(t => cols.map(c => cell(c[1](t))).join(','))].join('\r\n')); // BOM: Excel reads Telugu / ₹ correctly
  } catch (e) {
    next(e);
  }
});
S.get(
  '/tickets/:id',
  wrap(async req => {
    const t = await loadTicket(req);
    const tn = await tenantRow(t.tenant_id),
      cal = await calFor(tn, t.service_id),
      n = now();
    return {
      ...t,
      form_data: JSON.parse(t.form_data),
      overdue: ACTIVE.includes(t.status) && t.due_at < n,
      sla_left_min: ACTIVE.includes(t.status) && t.due_at ? (n <= t.due_at ? workingBetween(cal, n, t.due_at) : -workingBetween(cal, t.due_at, n)) : null,
      hold_label: t.hold_reason ? holdReasons(tn).find(r => r.key === t.hold_reason)?.label || t.hold_reason : null,
      hold_over: t.status === 'hold' && t.hold_due_at && t.hold_due_at < n,
      hold_reasons: holdReasons(tn),
      escalated_name: t.escalated_to ? (await one('SELECT name FROM users WHERE id=?', t.escalated_to))?.name || null : null,
      service: await one('SELECT id,name,code,form_schema FROM services WHERE id=?', t.service_id),
      providers: await handlersOf(req.tenantId, t.service_id),
      requestor: await one('SELECT * FROM requestors WHERE id=?', t.requestor_id),
      requestors: await all(
        `SELECT tr.id, tr.name, tr.contact, tr.raised_at, tr.is_first, tr.event_id, tr.photo_url, tr.ticket_no, tr.description, tr.detached_at, tr.detached_to, r.identifier, r.department
      FROM ticket_requestors tr LEFT JOIN requestors r ON r.id = tr.requestor_id WHERE tr.ticket_id=? ORDER BY tr.raised_at`,
        t.id,
      )
        // split out and joined back: their live row stands for them (the split-out copy's link would lead to a ticket joined away)
        .then(rs => rs.filter(q => !q.detached_at || !rs.some(x => !x.detached_at && x.ticket_no && x.ticket_no === q.ticket_no))),
      // the requester's other tickets: only those this person may open (a Wellness request is not a line on an Electrical provider's screen)
      requestor_history: await (async () => {
        const ids = await myServiceIds(req.user, req.tenantId),
          out = [];
        for (const x of await all(
          'SELECT * FROM tickets WHERE requestor_id=? AND id!=? AND tenant_id=? AND joined_into IS NULL ORDER BY created_at DESC LIMIT 50',
          t.requestor_id,
          t.id,
          req.tenantId,
        ))
          if (out.length < 5 && (await canOpen(req.user, x, ids)))
            out.push({ id: x.id, ticket_no: x.ticket_no, subject: x.subject, status: x.status, created_at: x.created_at });
        return out;
      })(),
      events: await all('SELECT * FROM ticket_events WHERE ticket_id=? ORDER BY id', t.id),
      attachments: await all('SELECT * FROM attachments WHERE ticket_id=?', t.id),
      reminders: await all(
        'SELECT id, remind_at, note, fired_at FROM ticket_reminders WHERE ticket_id=? AND user_id=? AND done_at IS NULL ORDER BY remind_at',
        t.id,
        req.user.id,
      ),
      tracking_url: await trackUrl(t),
      queue: t.status === 'open' ? await queueInfo(t) : null,
      joined_into_no: t.joined_into ? (await one('SELECT ticket_no FROM tickets WHERE id=?', t.joined_into))?.ticket_no || null : null,
      reopen_request:
        t.reopen_requested_at && t.status === 'closed'
          ? await (async () => {
              const d = await reopenDeciders(t);
              const ev = await one("SELECT meta FROM ticket_events WHERE ticket_id=? AND event_type='reopen_requested' ORDER BY id DESC LIMIT 1", t.id),
                row = JSON.parse(ev?.meta || '{}').requestor_row;
              return {
                at: t.reopen_requested_at,
                note: t.reopen_request_note,
                by: row ? (await one('SELECT name FROM ticket_requestors WHERE id=?', row))?.name || null : null, // the student who asked (none: the first)
                deciders: d.map(x => x.name),
                can_decide: isAdmin(req.user) || d.some(x => x.id === req.user.id),
              };
            })()
          : null,
    };
  }),
);
S.post(
  '/tickets',
  wrap(async req => {
    const b = req.body,
      channel = CHANNELS.includes(b.channel) && b.channel !== 'portal' ? b.channel : 'walk_in';
    const tn = await one('SELECT * FROM tenants WHERE id=?', req.tenantId);
    if (channel === 'internal') Object.assign(b, { name: req.user.name, email: req.user.email, phone: req.user.phone, requestor_type: 'staff' });
    return await createTicket(tn, b, { channel, actor: actorOf(req) });
  }),
);
// ---------- sharing a notice or policy in a reply ----------
// A provider picks live notices / policies of the ticket's team (its main team's, or the campus's) and they go with the reply:
// listed on the ticket and in the email as "Please see: …" with a link to the page. Only live ones, at most 5 per reply.
const shareScope = async t => {
  const sv = await one('SELECT id, parent_id FROM services WHERE id=?', t.service_id);
  return [sv.id, sv.parent_id || sv.id];
};
async function shareable(t) {
  const [a, b2] = await shareScope(t),
    n = now();
  return all(
    `SELECT x.id, coalesce(x.kind,'notice') kind, x.title, x.audience, x.important, coalesce(s.name, 'Whole campus') team, (SELECT count(*)::int FROM notice_files f WHERE f.notice_id=x.id) files
    FROM notices x LEFT JOIN services s ON s.id=x.service_id WHERE x.tenant_id=? AND (x.service_id IN (?, ?) OR x.service_id IS NULL) AND ${liveNotice('x')}
    ORDER BY (x.service_id IS NULL), coalesce(x.kind,'notice') DESC, x.important DESC, x.title LIMIT 50`,
    t.tenant_id,
    a,
    b2,
    n,
    n,
  ).then(async l => {
    const tn = await tenantRow(t.tenant_id);
    return l.filter(x => campusOn(tn, x.kind === 'policy' ? 'policies' : 'notices'));
  });
}
async function sharedItems(t, ids) {
  ids = [...new Set((Array.isArray(ids) ? ids : []).map(String))];
  if (!ids.length) return [];
  if (ids.length > 5) throw bad('Share at most 5 notices or policies in one reply');
  const ok = await shareable(t),
    tn = await tenantRow(t.tenant_id);
  return ids.map(id => {
    const x = ok.find(y => y.id === id);
    if (!x) throw bad('That notice or policy has ended or is not for this team. Pick it again.');
    return { id: x.id, kind: x.kind, title: x.title, team: x.team, url: `${base()}/#/d/${tn.slug}/notices/${x.id}` };
  });
}
// in the email: "Please see:" with each title as a link (the mailer builds it from `shared`; typed text can't add links)
const sharedVars = items => ({ shared: items.map(x => ({ title: x.title, url: x.url, label: `${x.kind === 'policy' ? 'Policy' : 'Notice'}, ${x.team}` })) });
const countShared = items => Promise.all(items.map(x => run('UPDATE notices SET shared=coalesce(shared,0)+1 WHERE id=?', x.id)));
S.get(
  '/tickets/:id/shareable',
  wrap(async req => shareable(await loadTicket(req))),
);
S.post(
  '/tickets/:id/status',
  wrap(async req => {
    const t = await loadWork(req),
      to = req.body.to;
    let note = noteText(req_(req.body.note, 'Please write a note')),
      meta = {};
    if (!req.body.is_internal) {
      const pub = await requesterNote(t, note, req.body.approved, req.body.typed);
      note = pub.body;
      meta = { ...pub.meta };
    }
    const shared = req.body.is_internal ? [] : await sharedItems(t, req.body.shared);
    if (shared.length) meta = { ...meta, shared };
    if (t.status === 'closed' && to === 'open') {
      // staff reopen a closed ticket: the requester is told (unless the note is internal), like every other step
      if (t.reopen_requested_at)
        throw new HttpErr(
          409,
          'REOPEN_REQUESTED',
          'The requester has asked to reopen this ticket. Answer them with “Accept and reopen” or “Decline” at the top of the ticket.',
        );
      await doReopen(t, actorOf(req), note, { internal: !!req.body.is_internal, meta, files: req.body.files });
      if (!req.body.is_internal) {
        await countShared(shared);
        await notifyRequestors(t, 'status_open', await ticketVars(t, { note, ...sharedVars(shared), actor_name: req.user.name }));
      }
      return { ok: true };
    }
    assertTransition(t.status, to);
    const ts = now();
    await tx(async () => {
      // only if the status is still what we read: two clicks at once must not both close (and award points)
      if (to === 'hold') {
        const hr = holdReasons(await tenantRow(t.tenant_id)).find(r => r.key === req.body.hold_reason);
        if (!hr) throw bad('Pick a hold reason');
        const hdue = await dueFrom(t.tenant_id, ts, hr.hours * 60, t.service_id);
        stillAs(
          await run(
            'UPDATE tickets SET status=?, hold_started_at=?, hold_reason=?, hold_due_at=?, hold_by=?, updated_at=? WHERE id=? AND status=?',
            to,
            ts,
            hr.key,
            hdue,
            req.user.id,
            ts,
            t.id,
            t.status,
          ),
        );
        meta = { ...meta, hold_reason: hr.label, hold_due_at: hdue };
      } else if (to === 'in_progress' || to === 'open') {
        // start work, or resume after a hold
        let held = 0,
          due = t.due_at;
        if (t.status === 'hold') ({ held, due } = await leaveHold(t, ts));
        stillAs(
          await run(
            'UPDATE tickets SET status=?, held_minutes=held_minutes+?, work_held=coalesce(work_held,0)+?, due_at=?, hold_started_at=NULL, hold_reason=NULL, hold_due_at=NULL, updated_at=? WHERE id=? AND status=?',
            to,
            held,
            held,
            due,
            ts,
            t.id,
            t.status,
          ),
        );
      } else {
        let held = 0,
          due = t.due_at;
        if (t.status === 'hold') ({ held, due } = await leaveHold(t, ts));
        stillAs(
          await run(
            'UPDATE tickets SET status=?, closed_at=?, closed_by=?, held_minutes=held_minutes+?, work_held=coalesce(work_held,0)+?, due_at=?, hold_started_at=NULL, hold_reason=NULL, hold_due_at=NULL, updated_at=? WHERE id=? AND status=?',
            to,
            ts,
            req.user.id,
            held,
            held,
            due,
            ts,
            t.id,
            t.status,
          ),
        );
        if (to === 'closed' && due) {
          // share of the SLA window used: before due → 1 - remaining/target, after due → 1 + late/target
          const cal = await calOf(t.tenant_id, t.service_id),
            target = (await targetHours(t.tenant_id, t.service_id, t.priority)) * 60;
          const ratio = ts <= due ? 1 - workingBetween(cal, ts, due) / target : 1 + workingBetween(cal, due, ts) / target;
          const rule = closePoints(ratio);
          await award(t, req.user.id, rule.points, rule.reason);
          meta = { ...meta, points: rule.points, sla_used_pct: Math.round(ratio * 100) };
        }
      }
      if (t.queued) await run('UPDATE tickets SET queued=0 WHERE id=?', t.id); // a provider took it early, before its day in the queue
      // "Internal": the note (and its photos) is for the team only. The step itself is never secret: the requester's page
      // shows that the ticket was put on hold, resumed or closed, without the words.
      const ev = await addEvent(t, actorOf(req), 'status_changed', { from: t.status, to, body: req.body.is_internal ? '' : note, meta });
      const at = req.body.is_internal ? await addEvent(t, actorOf(req), 'note', { body: note, internal: true }) : ev;
      await saveFiles(t, at, req.body.files, 'user');
    });
    if (!req.body.is_internal) {
      // after a hold, moving to "in progress" is a resume ("work resumed"); from open it is a fresh start ("work started")
      const key =
        to === 'closed' && t.kind === 'suggestion'
          ? 'suggestion_closed'
          : to !== 'in_progress'
            ? 'status_' + to
            : t.status === 'hold'
              ? 'status_open'
              : 'status_in_progress';
      await countShared(shared);
      await notifyRequestors(
        t,
        key,
        await ticketVars(t, {
          note,
          ...sharedVars(shared),
          actor_name: req.user.name,
          hold_reason: meta.hold_reason || '',
          resume_by: meta.hold_due_at ? fmtIST(meta.hold_due_at) : '',
        }),
      );
    }
    const closedEarlier =
      to === 'closed' && req.body.close_earlier && t.location_key && t.problem_key ? await closeEarlier(t, req, note, !!req.body.is_internal) : 0;
    return { ok: true, points: meta.points, closed_earlier: closedEarlier };
  }),
);
S.post(
  '/tickets/:id/notes',
  wrap(async req => {
    const t = await loadWork(req),
      raw = noteText(req_(req.body.body, 'Write a note'));
    const pub = req.body.is_internal ? { body: raw, meta: {} } : await requesterNote(t, raw, req.body.approved, req.body.typed),
      body = pub.body;
    const shared = req.body.is_internal ? [] : await sharedItems(t, req.body.shared);
    await tx(async () => {
      const ev = await addEvent(t, actorOf(req), 'note', { body, internal: req.body.is_internal, meta: shared.length ? { ...pub.meta, shared } : pub.meta });
      await saveFiles(t, ev, req.body.files, 'user');
      await run('UPDATE tickets SET updated_at=? WHERE id=?', now(), t.id);
    });
    if (!req.body.is_internal) {
      await countShared(shared);
      await notifyRequestors(t, 'note', await ticketVars(t, { note: body, ...sharedVars(shared), actor_name: req.user.name }));
    }
    return { ok: true };
  }),
);
S.post(
  '/tickets/:id/transfer',
  wrap(async req => {
    const t = await loadWork(req),
      pub = await requesterNote(t, req_(req.body.note, 'Please write a note'), req.body.approved, req.body.typed),
      note = pub.body;
    if (![...ACTIVE, 'hold'].includes(t.status))
      throw new HttpErr(409, 'BAD_TRANSITION', 'Only active or on-hold tickets can be transferred', { current: t.status });
    const ns = await one(`SELECT * FROM services s WHERE s.id=? AND s.tenant_id=? AND ${OPEN_TEAM('s')}`, req.body.service_id, req.tenantId);
    if (!ns || ns.id === t.service_id) throw notFound();
    const old = await one('SELECT name FROM services WHERE id=?', t.service_id),
      oldTeam = await teamEmails(t.tenant_id, t.service_id),
      ts = now();
    // the new team starts with its own full target from now: a ticket that arrives late is not escalated on them a minute later
    // (and the requester is not sent the "escalated" apology a second time). On hold, the held time is counted from the move.
    const due = t.kind === 'suggestion' ? null : await dueFrom(t.tenant_id, ts, (await targetHours(t.tenant_id, ns.id, t.priority)) * 60, ns.id);
    const heldSoFar = t.status === 'hold' && t.hold_started_at ? workingBetween(await calOf(t.tenant_id, t.service_id), t.hold_started_at, ts) : 0;
    // work_from: the time with the old team is not the new team's work time (Fair Score)
    await tx(async () => {
      stillAs(
        await run(
          'UPDATE tickets SET service_id=?, escalated_at=NULL, escalated_to=NULL, due_at=?, work_from=?, work_held=0, held_minutes=held_minutes+?, hold_started_at=CASE WHEN status=? THEN ? ELSE hold_started_at END, updated_at=? WHERE id=? AND service_id=? AND status=?',
          ns.id,
          due,
          ts,
          heldSoFar,
          'hold',
          ts,
          ts,
          t.id,
          t.service_id,
          t.status,
        ),
      );
      await addEvent(t, actorOf(req), 'transferred', { from: old.name, to: ns.name, body: note, meta: pub.meta });
    });
    const tv = await ticketVars(t, { note, actor_name: req.user.name, from_service: old.name, to_service: ns.name });
    await notify(t, [...oldTeam, ...(await teamEmails(t.tenant_id, ns.id))], 'transferred', tv);
    await notifyRequestors(t, 'transferred_requestor', tv);
    return { ok: true };
  }),
);
// A provider joins another ticket for the same problem and room into this one. Its students move here keeping their own numbers
// (someone already here keeps their one row); the joined ticket closes through no close path (no closer, no points, no closed email)
// and points here, so the problem counts once. Its history stays on it: this ticket gets one internal summary of its complaint and its photos.
S.post(
  '/tickets/:id/join',
  wrap(async req => {
    const t = await loadWork(req),
      raw = String(req.body.ticket_no ?? '')
        .trim()
        .replace(/^#/, '');
    if (!raw) throw bad('Pick the ticket number to join');
    const no = normNo(raw),
      row = await one('SELECT ticket_id FROM ticket_requestors WHERE tenant_id=? AND ticket_no=? AND detached_at IS NULL', t.tenant_id, no);
    const o =
      (await one('SELECT * FROM tickets WHERE tenant_id=? AND ticket_no=?', t.tenant_id, no)) ||
      (row && (await one('SELECT * FROM tickets WHERE id=?', row.ticket_id))); // a student's own number finds their ticket
    if (!o) throw bad(`No ticket #${no} on this campus`);
    if (o.id === t.id) throw bad('That is this ticket');
    if (o.joined_into)
      throw bad(`That ticket was already joined into #${(await one('SELECT ticket_no FROM tickets WHERE id=?', o.joined_into))?.ticket_no || '?'}`);
    if (o.service_id !== t.service_id) {
      const sv = async id => (await one('SELECT name FROM services WHERE id=?', id))?.name;
      throw bad(`Different service: ${await sv(t.service_id)} vs ${await sv(o.service_id)}`);
    }
    if (!t.location_key) throw bad('No place on this ticket');
    if (!o.location_key) throw bad('No place on that ticket');
    if (o.location_key !== t.location_key) throw bad(`Different room: ${t.location} vs ${o.location}`);
    if (!MERGEABLE.includes(o.status)) throw bad('That ticket is closed or rejected');
    if (!MERGEABLE.includes(t.status)) throw bad('This ticket is closed or rejected');
    const ts = now();
    let moved = [];
    await tx(async () => {
      // both tickets locked in one order, then checked again: two providers joining A into B and B into A at once cannot both win
      const live = await all(
        'SELECT id FROM tickets WHERE id IN (?, ?) AND joined_into IS NULL AND status IN (' + MERGEABLE.map(() => '?').join() + ') ORDER BY id FOR UPDATE',
        t.id,
        o.id,
        ...MERGEABLE,
      );
      if (live.length < 2) throw bad('One of these tickets changed just now. Open it again.');
      // the joined ticket leaves the team's daily queue too: it takes no slot
      await run(
        `UPDATE tickets SET status='closed', closed_at=?, closed_by=NULL, joined_into=?, queued=0, queue_day=NULL, lands_at=NULL, updated_at=? WHERE id=?`,
        ts,
        t.id,
        ts,
        o.id,
      );
      const rows = await all('SELECT * FROM ticket_requestors WHERE ticket_id=? AND detached_at IS NULL ORDER BY raised_at', o.id);
      const here = new Set((await all('SELECT contact FROM ticket_requestors WHERE ticket_id=? AND detached_at IS NULL', t.id)).map(r => r.contact));
      moved = rows.filter(r => !here.has(r.contact));
      const created = (await one("SELECT id FROM ticket_events WHERE ticket_id=? AND event_type='created' ORDER BY id LIMIT 1", o.id))?.id;
      const people = rows.length;
      const ev = await addEvent(t, actorOf(req), 'joined', {
        internal: true,
        body: `Joined #${o.ticket_no} (${people} student${people === 1 ? '' : 's'}): ${o.subject}${o.description ? ' — ' + o.description : ''}`,
        meta: { joined_ticket_id: o.id, joined_ticket_no: o.ticket_no, moved: moved.length },
      });
      for (const r of moved) {
        // a moved first report keeps its photos as its own (they sat on the joined ticket's created event)
        const own = r.event_id || (r.is_first ? created : null);
        // a report from before own numbers (db.js numbers them at start; this is the backstop): its own number and token now, never the survivor's
        const no = r.ticket_no || (await nextTicketNo({ id: t.tenant_id })),
          tok = r.ticket_no ? r.tracking_token : crypto.randomBytes(24).toString('base64url');
        await run('UPDATE ticket_requestors SET ticket_id=?, is_first=0, event_id=?, ticket_no=?, tracking_token=? WHERE id=?', t.id, own, no, tok, r.id);
        Object.assign(r, { ticket_id: t.id, is_first: 0, event_id: own, ticket_no: no, tracking_token: tok });
      }
      // the joined ticket's photos come here: the moved students' own stay theirs (their page and emails show them), the rest go under the summary
      const keep = moved.map(r => r.event_id).filter(Boolean);
      await run(
        `UPDATE attachments SET ticket_id=?, event_id=? WHERE ticket_id=?${keep.length ? ` AND (event_id IS NULL OR event_id NOT IN (${keep.map(() => '?').join()}))` : ''}`,
        t.id,
        ev,
        o.id,
        ...keep,
      );
      if (keep.length) await run('UPDATE attachments SET ticket_id=? WHERE ticket_id=?', t.id, o.id);
      await addEvent(o, actorOf(req), 'joined_into', { internal: true, to: t.ticket_no, meta: { survivor_id: t.id } });
      await recount(t, ts);
      await audit(req, 'ticket.join', 'ticket', t.id, { joined: o.ticket_no });
    });
    const vars = await ticketVars(t, { actor_name: req.user.name }); // a requestor's email carries their own number only: any other number opens another student's page
    for (const r of moved) if (String(r.contact || '').includes('@')) await notify(t, [r.contact], 'joined_into', await requestorVars(t, vars, r));
    return { ok: true, moved: moved.length, survivor_no: t.ticket_no };
  }),
);
// A provider splits one student's report out of a shared ticket: not the same problem after all. The student keeps their number and
// tracking token and gets a ticket of their own from their stored complaint, its clock starting now (its created event notes when they
// first reported, so it is never handed over already overdue); their photos go with them. This ticket counts one fewer, and its priority
// follows the count down as well as up unless a provider set it by hand. The student's email and page carry their own number only.
// A student who first reported on a ticket that was later joined here gets that ticket back (it still holds their number): a wrong join undone.
S.post(
  '/tickets/:id/requestors/:rid/split',
  wrap(async req => {
    const t0 = await loadWork(req),
      note = String(req.body.note ?? '')
        .trim()
        .slice(0, 2000);
    const row0 = await one('SELECT * FROM ticket_requestors WHERE id=? AND ticket_id=?', req.params.rid, t0.id);
    if (!row0) throw notFound();
    if (row0.is_first) throw bad('That is the first requester; split the others instead');
    if (row0.detached_at) throw bad('Already split out');
    if (!MERGEABLE.includes(t0.status) || t0.joined_into) throw bad('The ticket is closed');
    const own = row0.ticket_no && (await one('SELECT id, joined_into FROM tickets WHERE tenant_id=? AND ticket_no=?', t0.tenant_id, row0.ticket_no)); // their number is a ticket joined in
    if (own && !own.joined_into) throw bad(`#${row0.ticket_no} is already a ticket of its own`);
    // the note goes to the student: tidied like every requestor-facing note, and kept on the public event they see
    const said = note ? await requesterNote(t0, note, req.body.approved) : { body: '', meta: {} },
      told = said.body ? `\n${said.body}` : '';
    const ts = now(),
      tn = await tenantRow(t0.tenant_id),
      svc = await one('SELECT name FROM services WHERE id=?', t0.service_id);
    let nt, first;
    await tx(async () => {
      // the tickets and the row locked (in one order, as the join does), then checked again: two providers splitting the same student at once make one ticket
      const locked = await all(`SELECT * FROM tickets WHERE id IN (${own ? '?, ?' : '?'}) ORDER BY id FOR UPDATE`, t0.id, ...(own ? [own.id] : []));
      const t = locked.find(x => x.id === t0.id),
        o = own && locked.find(x => x.id === own.id);
      if (!t || t.joined_into || !MERGEABLE.includes(t.status)) throw bad('The ticket is closed');
      const row = await one('SELECT * FROM ticket_requestors WHERE id=? FOR UPDATE', row0.id);
      if (!row || row.ticket_id !== t.id) throw bad('This ticket changed just now. Open it again.'); // a join moved them meanwhile
      if (row.detached_at) throw bad('Already split out');
      if (!row.ticket_no) {
        // a report from before own numbers (the backstop to db.js): it gets its own number and token now, never the shared one
        Object.assign(row, { ticket_no: await nextTicketNo({ id: t.tenant_id }), tracking_token: crypto.randomBytes(24).toString('base64url') });
        await run('UPDATE ticket_requestors SET ticket_no=?, tracking_token=? WHERE id=?', row.ticket_no, row.tracking_token, row.id);
      }
      if (own) {
        if (!o?.joined_into) throw bad('That ticket changed just now. Open it again.');
        // their own ticket opens again with a fresh target from now (it reaches the team now: later recounts start from here too)
        await run(
          `UPDATE tickets SET joined_into=NULL, status='open', closed_at=NULL, closed_by=NULL, due_at=?, held_minutes=0, work_from=NULL, work_held=0, hold_started_at=NULL, hold_reason=NULL, hold_due_at=NULL,
        reopen_requested_at=NULL, reopen_request_note=NULL, queued=0, queue_day=?, lands_at=?, updated_at=? WHERE id=?`,
          await dueFrom(o.tenant_id, ts, (await targetHours(o.tenant_id, o.service_id, o.priority)) * 60, o.service_id),
          dayIn(tn.timezone || 'Asia/Kolkata', ts),
          ts,
          ts,
          o.id,
        );
        // the join moved their first row here with their photos under that ticket's created event: both go back
        await run('UPDATE ticket_requestors SET ticket_id=?, is_first=1, event_id=NULL WHERE id=?', o.id, row.id);
        if (row.event_id) await run('UPDATE attachments SET ticket_id=? WHERE ticket_id=? AND event_id=?', o.id, t.id, row.event_id);
        await recount(await one('SELECT * FROM tickets WHERE id=?', o.id), ts, { allowDown: true }); // its count, and the priority that count calls for (one rule)
        await addEvent(o, actorOf(req), 'separated', {
          body: `Split out of a shared ticket; handled separately again${told}`,
          meta: { split_from: t.ticket_no, ...said.meta },
        });
        await addEvent(t, actorOf(req), 'split_back', {
          internal: true,
          body: `${row.name} (${row.ticket_no}) split back to their own ticket`,
          meta: { to_ticket: o.id, note: said.body },
        });
        nt = await one('SELECT * FROM tickets WHERE id=?', o.id);
        first = await one('SELECT * FROM ticket_requestors WHERE id=?', row.id);
      } else {
        nt = await insert('tickets', {
          id: uid(),
          tenant_id: t.tenant_id,
          ticket_no: row.ticket_no,
          service_id: t.service_id,
          requestor_id: row.requestor_id,
          subject: row.subject || svc.name,
          description: row.description,
          location: t.location,
          form_data: row.form_data || '{}', // never the first student's
          priority: 'medium',
          status: 'open',
          channel: t.channel,
          is_internal: 0,
          created_by_user_id: null,
          due_at: await dueFrom(t.tenant_id, ts, (await targetHours(t.tenant_id, t.service_id, 'medium')) * 60, t.service_id),
          kind: 'issue',
          tracking_token: row.tracking_token,
          idempotency_key: null,
          created_at: ts,
          updated_at: ts,
          held_minutes: 0,
          reopen_count: 0,
          location_key: t.location_key,
          problem_key: null,
          problem_label: t.problem_label,
          created_date: dayIn(tn.timezone || 'Asia/Kolkata', ts),
          affected_count: 1,
          priority_by_staff: 0,
          not_merged: 0, // a different problem: no report joins it, no close closes it with the shared one
          queued: 0,
          queue_day: dayIn(tn.timezone || 'Asia/Kolkata', ts),
          lands_at: null,
        });
        await run('UPDATE ticket_requestors SET detached_at=?, detached_to=? WHERE id=?', ts, nt.id, row.id); // keeps its copy of the number: detached rows are out of the index and lookups
        first = await insert('ticket_requestors', {
          id: uid(),
          tenant_id: t.tenant_id,
          ticket_id: nt.id,
          ticket_no: row.ticket_no,
          tracking_token: row.tracking_token,
          requestor_id: row.requestor_id,
          name: row.name,
          contact: row.contact,
          photo_url: row.photo_url,
          raised_at: row.raised_at,
          is_first: 1,
          subject: nt.subject,
          description: row.description,
          form_data: nt.form_data,
        });
        // the created event is public (the student's page and later emails show it): the shared ticket's number stays in its staff-only meta
        const ev = await addEvent(nt, actorOf(req), 'created', {
          to: svc.name,
          body: `Split out of a shared ticket; first reported ${fmtIST(row.raised_at)}${told}`,
          meta: { split_from: t.ticket_no, reported_at: row.raised_at, ...said.meta },
        });
        if (row.event_id) await run('UPDATE attachments SET ticket_id=?, event_id=? WHERE ticket_id=? AND event_id=?', nt.id, ev, t.id, row.event_id);
        await addEvent(t, actorOf(req), 'split_out', {
          internal: true,
          body: `${row.name} (${row.ticket_no}) split out as its own ticket`,
          meta: { to_ticket: nt.id, note: said.body },
        });
      }
      await recount(t, ts, { allowDown: true });
      await audit(req, 'ticket.split', 'ticket', t.id, { to: nt.ticket_no, ...(own ? { revived: true } : {}) });
    });
    // the student only (the providers already have them on this ticket): their own number, link and complaint
    if (String(first.contact || '').includes('@'))
      await notify(nt, [first.contact], 'split_out', await requestorVars(nt, await ticketVars(nt, { note: said.body, actor_name: req.user.name }), first));
    return { ok: true, ticket_id: nt.id, ticket_no: nt.ticket_no, ...(own ? { revived: true } : {}) };
  }),
);
// A requestor asked to reopen: the provider who closed it (or an admin) accepts (it reopens, with a fresh target) or declines (it stays closed)
S.post(
  '/tickets/:id/reopen-request',
  wrap(async req => {
    const t = await loadWork(req),
      decision = req.body.decision,
      pub = await requesterNote(t, req_(req.body.note, 'Please write a note for the requester'), req.body.approved, req.body.typed),
      note = pub.body;
    if (!t.reopen_requested_at || t.status !== 'closed') throw new HttpErr(409, 'BAD_TRANSITION', 'There is no reopen request on this ticket');
    const deciders = await reopenDeciders(t);
    if (!isAdmin(req.user) && !deciders.some(x => x.id === req.user.id))
      throw new HttpErr(403, 'FORBIDDEN', `Only ${deciders.map(x => x.name).join(' or ') || 'the provider who closed it'} or an admin can decide`);
    if (decision === 'accept') {
      await doReopen(t, actorOf(req), note, { penalty: true, meta: pub.meta });
      await notifyRequestors(t, 'reopen_accepted', await ticketVars(t, { note, actor_name: req.user.name }));
      return { ok: true, status: 'open' };
    }
    if (decision !== 'decline') throw bad('Pick accept or decline');
    await tx(async () => {
      stillAs(
        await run(
          'UPDATE tickets SET reopen_requested_at=NULL, reopen_request_note=NULL, updated_at=? WHERE id=? AND status=? AND reopen_requested_at IS NOT NULL',
          now(),
          t.id,
          'closed',
        ),
      );
      await addEvent(t, actorOf(req), 'reopen_declined', { body: note, meta: pub.meta });
    });
    await notifyRequestors(t, 'reopen_declined', await ticketVars(t, { note, actor_name: req.user.name }));
    return { ok: true, status: 'closed' };
  }),
);
// ---------- reminders: a provider asks to be reminded about a ticket later; the ticket itself does not change ----------
const REMIND_IN = { day: 1, '3days': 3, week: 7, month: 30 };
S.post(
  '/tickets/:id/reminders',
  wrap(async req => {
    const t = await loadWork(req),
      b = req.body,
      note = typeof b.note === 'string' ? b.note.trim().slice(0, 500) : '';
    if (!note) throw bad('Write what to remind you about');
    // "2026-11-25T10:00" (as typed in the box) is campus time, whatever the device or the server is set to
    const typed = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::\d{2})?$/.exec(typeof b.at === 'string' ? b.at : '');
    const at = REMIND_IN[b.in]
      ? new Date(Date.now() + REMIND_IN[b.in] * 864e5)
      : typed
        ? new Date(
            Date.parse(dateStart((await tenantRow(t.tenant_id)).timezone || 'Asia/Kolkata', typed[1])) + (Number(typed[2]) * 60 + Number(typed[3])) * 6e4,
          )
        : new Date(typeof b.at === 'string' ? b.at : '');
    if (isNaN(at)) throw bad('Pick when to remind you');
    if (at.getTime() < Date.now() + 60e3) throw bad('Pick a time in the future');
    if (at.getTime() > Date.now() + 366 * 864e5) throw bad('Pick a time within a year');
    if ((await one('SELECT count(*)::int n FROM ticket_reminders WHERE user_id=? AND done_at IS NULL', req.user.id)).n >= 200)
      throw bad('You have too many reminders. Clear some first.');
    const id = uid();
    await insert('ticket_reminders', {
      id,
      tenant_id: t.tenant_id,
      ticket_id: t.id,
      user_id: req.user.id,
      remind_at: at.toISOString(),
      note,
      created_at: now(),
    });
    return { ok: true, id, remind_at: at.toISOString() };
  }),
);
const REM_SQL = `SELECT m.id, m.ticket_id, m.remind_at, m.note, m.fired_at, t.ticket_no, t.subject, t.status, t.tenant_id, t.service_id, t.escalated_to, t.escalated_at FROM ticket_reminders m JOIN tickets t ON t.id=m.ticket_id`;
S.get(
  '/reminders',
  wrap(async req => {
    // only for tickets this person can still open (a ticket moved to another team drops off the list)
    const rows = [],
      ids = await myServiceIds(req.user, req.tenantId);
    for (const r of await all(`${REM_SQL} WHERE m.user_id=? AND m.tenant_id=? AND m.done_at IS NULL ORDER BY m.remind_at LIMIT 200`, req.user.id, req.tenantId))
      if (await canOpen(req.user, r, ids)) {
        const { tenant_id, service_id, escalated_to, escalated_at, ...x } = r;
        rows.push(x);
      }
    const n = now();
    return { due: rows.filter(r => r.remind_at <= n), upcoming: rows.filter(r => r.remind_at > n) };
  }),
);
S.post(
  '/reminders/:id/done',
  wrap(async req => {
    if (!(await run('UPDATE ticket_reminders SET done_at=? WHERE id=? AND user_id=? AND done_at IS NULL', now(), req.params.id, req.user.id)).changes)
      throw notFound();
    return { ok: true };
  }),
);
// The reply preview: the note tidied (spelling, short-forms, sentences) and the exact email the requester will get.
// to = the new status, or 'note' for an update without a status change. Nothing is saved or sent.
S.post(
  '/tickets/:id/preview',
  wrap(async req => {
    const t = await loadTicket(req),
      b = req.body || {},
      raw = noteText(req_(b.note, 'Write a note first')),
      tn = await tenantRow(t.tenant_id);
    const fixed = b.text_as_is ? { text: String(raw).trim(), changes: [] } : tidyFit(raw, NOTE_MAX, { keep: await keepWords(t) });
    // what is being previewed: a status step, a plain update ('note'), a transfer, or the answer to a reopen request
    const other = ['transfer', 'reopen_accept', 'reopen_decline'].includes(b.to) ? b.to : null;
    const to = other || (b.to === t.status || !b.to ? 'note' : b.to);
    if (!other && to !== 'note' && !Object.hasOwn(STATUS_WORDS, to)) throw bad('Pick a status');
    // the ticket and its newest update as they will be once this is saved, so the progress tracker and "Latest updates" match the real email
    const ts = now(),
      after = { status: other || to === 'note' ? t.status : to },
      meta = {},
      reopening = (t.status === 'closed' && to === 'open') || other === 'reopen_accept';
    const fresh = async sid => (t.kind === 'suggestion' ? null : dueFrom(t.tenant_id, ts, (await targetHours(t.tenant_id, sid, t.priority)) * 60, sid));
    let extra = {},
      key,
      etype = to === 'note' ? 'note' : reopening ? 'reopened' : 'status_changed',
      from = t.status,
      toV = to === 'note' ? null : to;
    if (other === 'transfer') {
      if (![...ACTIVE, 'hold'].includes(t.status))
        throw new HttpErr(409, 'BAD_TRANSITION', 'Only active or on-hold tickets can be transferred', { current: t.status });
      const ns = UUID.test(String(b.service_id || ''))
          ? await one(`SELECT s.id, s.name FROM services s WHERE s.id=? AND s.tenant_id=? AND ${OPEN_TEAM('s')}`, b.service_id, req.tenantId)
          : null,
        old = await one('SELECT name FROM services WHERE id=?', t.service_id);
      if (!ns || ns.id === t.service_id) throw bad('Pick the team to move this ticket to');
      key = 'transferred_requestor';
      etype = 'transferred';
      from = old.name;
      toV = ns.name;
      extra = { from_service: old.name, to_service: ns.name };
      Object.assign(after, {
        service_id: ns.id,
        escalated_at: null,
        escalated_to: null,
        due_at: await fresh(ns.id),
        ...(t.status === 'hold' ? { hold_started_at: ts } : {}),
      });
    } else if (other) {
      if (!t.reopen_requested_at || t.status !== 'closed') throw new HttpErr(409, 'BAD_TRANSITION', 'There is no reopen request on this ticket');
      const accept = other === 'reopen_accept';
      key = accept ? 'reopen_accepted' : 'reopen_declined';
      etype = accept ? 'reopened' : 'reopen_declined';
      from = accept ? 'closed' : null;
      toV = accept ? 'open' : null;
      if (accept) Object.assign(after, { status: 'open', closed_at: null, escalated_at: null, escalated_to: null, due_at: await fresh(t.service_id) });
    } else {
      key =
        to === 'note'
          ? 'note'
          : to === 'closed' && t.kind === 'suggestion'
            ? 'suggestion_closed'
            : to !== 'in_progress'
              ? 'status_' + to
              : t.status === 'hold'
                ? 'status_open'
                : 'status_in_progress';
      if (to === 'hold') {
        const hr = holdReasons(tn).find(r => r.key === b.hold_reason) || holdReasons(tn)[0],
          hdue = hr ? await dueFrom(t.tenant_id, ts, hr.hours * 60, t.service_id) : null;
        extra = { hold_reason: hr?.label || '', resume_by: hdue ? fmtIST(hdue) : '' };
        Object.assign(after, { hold_reason: hr?.key || null, hold_due_at: hdue, hold_started_at: ts });
        if (hr) meta.hold_reason = hr.label;
      } else if (to !== 'note') {
        if (t.status === 'hold') {
          const cal = await calOf(t.tenant_id, t.service_id),
            held = workingBetween(cal, t.hold_started_at, ts);
          Object.assign(after, {
            due_at: t.due_at ? (held > 0 ? addWorking(cal, t.due_at, held) : t.due_at) : null,
            hold_reason: null,
            hold_due_at: null,
            hold_started_at: null,
          });
        }
        if (to === 'closed' || to === 'rejected') after.closed_at = ts;
        if (reopening) Object.assign(after, { closed_at: null, escalated_to: null, due_at: await fresh(t.service_id) });
      }
    }
    const event = {
      event_type: etype,
      from_value: from,
      to_value: toV,
      actor_type: 'user',
      actor_id: req.user.id,
      actor_name: req.user.name,
      body: fixed.text,
      meta: JSON.stringify(meta),
      created_at: ts,
    };
    const firstRow = (await one('SELECT * FROM ticket_requestors WHERE ticket_id=? AND is_first=1', t.id)) || { is_first: 1 }; // the preview is the first student's email
    const shareV = other ? {} : sharedVars(await sharedItems(t, b.shared)); // notices are shared only with a reply or a status step
    const cfg = mailConfig(BASE),
      v = forRequestor({
        login_link: `${base()}/#/login`,
        ...(await requestorVars(
          t,
          await ticketVars(t, { note: fixed.text, ...shareV, actor_name: req.user.name, ...extra }, { ticket: after, event }),
          firstRow,
        )),
      });
    const rq = await one('SELECT name, email FROM requestors WHERE id=?', t.requestor_id);
    v.requestor_name = rq?.name || v.requestor_name;
    const { subject, body } = renderTemplate(cfg, key, v),
      blocks = Object.fromEntries(BLOCKS.filter(x => v[x]).map(x => [x, v[x]]));
    // everyone who reported this ticket gets the note, each greeted by name under their own number: the preview says how many
    const people = await all(
      "SELECT name, contact FROM ticket_requestors WHERE ticket_id=? AND detached_at IS NULL AND contact LIKE '%@%' ORDER BY raised_at",
      t.id,
    );
    // "Also close earlier open tickets": the same note goes to the people on those tickets too, so the preview names them
    let earlier = null;
    if (to === 'closed' && b.close_earlier) {
      const olds = await earlierOpen(t);
      if (olds.length)
        earlier = {
          tickets: olds.map(o => o.ticket_no),
          people: (
            await one(
              "SELECT count(*)::int n FROM ticket_requestors WHERE ticket_id = ANY(?::text[]) AND detached_at IS NULL AND contact LIKE '%@%'",
              olds.map(o => o.id),
            )
          ).n,
        };
    }
    return {
      original: String(raw).trim(),
      text: fixed.text,
      changes: fixed.changes,
      as_typed: !!fixed.as_typed,
      to: rq?.email || people[0]?.contact || '',
      recipients: people.map(p => ({ name: p.name, email: p.contact })),
      subject,
      earlier,
      html: renderEmail({ subject, body, campus: tn.name, blocks, requester: true }),
      sends: (!!rq?.email || people.length > 0) && eventOn(cfg, key),
    };
  }),
);
// ---------- ready-made reply sentences (good English with one tap), per campus and optionally per team ----------
const REPLY_STEPS = { in_progress: 'Work started', hold: 'On hold', open: 'Work resumed', closed: 'Closed', rejected: 'Rejected', note: 'Reply / update' };
const REPLY_DEFAULTS = {
  in_progress: [
    'We have checked the issue and work has started.',
    'Our technician is on the way to the location.',
    'We are looking into this and will update you shortly.',
    'The work will be completed today.',
  ],
  hold: [
    'We are waiting for a spare part. We will fix it as soon as it arrives.',
    'We are waiting for approval to go ahead.',
    'We need a vendor for this work and have contacted them.',
    'We could not reach you. Please reply with a convenient time.',
  ],
  open: ['The part has arrived and work has resumed.', 'Approval is received and work has resumed.', 'We are back on this and will update you soon.'],
  closed: [
    'The issue is fixed. Please check and let us know if anything is still wrong.',
    'The faulty part has been replaced and everything is working now.',
    'The work is completed and the area is cleaned up.',
    'Your request has been processed.',
  ],
  rejected: [
    'This is not handled by our team. Please raise it with the right department.',
    'This is already reported in another ticket, so we are closing this one.',
    'We need more details. Please raise a new ticket with a photo and the exact location.',
  ],
  note: [
    'Thank you for your patience.',
    'Could you please share a photo of the problem?',
    'Please let us know a convenient time to visit.',
    'We will update you as soon as there is progress.',
  ],
};
const phrasesOf = tn => {
  try {
    return JSON.parse(tn.reply_phrases || '{}') || {};
  } catch {
    return {};
  }
};
const phrasesFor = (tn, serviceId, parentId) => {
  const p = phrasesOf(tn);
  return Object.fromEntries(Object.keys(REPLY_STEPS).map(k => [k, p[serviceId]?.[k] || (parentId && p[parentId]?.[k]) || p['*']?.[k] || REPLY_DEFAULTS[k]]));
};
S.get(
  '/reply-phrases',
  wrap(async req => {
    const tn = await tenantRow(req.tenantId),
      sv = req.query.service ? await one('SELECT id, parent_id FROM services WHERE id=? AND tenant_id=?', req.query.service, req.tenantId) : null;
    return {
      steps: REPLY_STEPS,
      phrases: phrasesFor(tn, sv?.id, sv?.parent_id),
      defaults: REPLY_DEFAULTS,
      saved: isAdmin(req.user) ? phrasesOf(tn) : undefined,
    };
  }),
);
S.put(
  '/reply-phrases',
  may('services'),
  wrap(async req => {
    const tn = await tenantRow(req.tenantId),
      b = req.body || {},
      scope = b.scope || '*',
      p = phrasesOf(tn);
    if (scope !== '*' && !(await one('SELECT 1 AS x FROM services WHERE id=? AND tenant_id=?', scope, req.tenantId))) throw notFound();
    const mine = b.reset ? {} : { ...(p[scope] || {}) };
    for (const k of Object.keys(REPLY_STEPS)) {
      if (b.reset || !Array.isArray(b.phrases?.[k])) continue;
      const typed = b.phrases[k]
        .map(x =>
          String(x ?? '')
            .trim()
            .replace(/\s+/g, ' '),
        )
        .filter(Boolean);
      if (typed.some(x => x.length > 200)) throw bad('Each sentence: at most 200 characters');
      // tidied first, then doubles dropped ("done" and "Done." are one sentence)
      const list = [...new Map(typed.map(x => tidyFit(x, 200).text).map(x => [x.toLowerCase(), x])).values()];
      if (list.length > 12) throw bad(`${REPLY_STEPS[k]}: at most 12 sentences`);
      if (list.length) mine[k] = list;
      else delete mine[k];
    } // an emptied step follows the main team, the campus or the standard text again
    if (Object.keys(mine).length) p[scope] = mine;
    else delete p[scope];
    await run('UPDATE tenants SET reply_phrases=? WHERE id=?', JSON.stringify(p), req.tenantId);
    await audit(req, 'reply_phrases.update', 'tenant', req.tenantId, { scope, steps: Object.keys(b.phrases || {}), reset: !!b.reset });
    return { ok: true, saved: p[scope] || null };
  }),
);
// ---------- notice board (staff side) ----------
// Admins: notices for any team or the whole campus. A team's providers: notices for their own team(s) (a main team's
// providers also for its sub-teams). Create, edit, publish, end, delete; files one at a time (images, PDF, Word, Excel).
const noticeTeams = async req =>
  !isAdmin(req.user)
    ? await myServiceIds(req.user, req.tenantId)
    : canUse(req.user, 'notices')
      ? (await all('SELECT id FROM services WHERE tenant_id=?', req.tenantId)).map(r => r.id)
      : []; // a campus admin without Notices: none
const canNotice = async (req, serviceId) => (serviceId ? (await noticeTeams(req)).includes(serviceId) : isAdmin(req.user) && canUse(req.user, 'notices'));
const loadNotice = async req => {
  const x = UUID.test(req.params.id) ? await one('SELECT * FROM notices WHERE id=? AND tenant_id=? AND deleted_at IS NULL', req.params.id, req.tenantId) : null;
  if (!x || !(await canNotice(req, x.service_id))) throw notFound();
  return x;
};
const NOTICE_MAX = { title: 120, body: 3000 };
// the name of a sub-team's main team when it is that main team which is deactivated (the sub-team itself is on)
const MAIN_OFF = '(SELECT mo.name FROM services mo WHERE mo.id=s.parent_id AND mo.is_active<>1 AND s.is_active=1)';
// A date and time as the editor sends it: full ISO with a zone, a real calendar day, a sensible year
const noticeTime = (v, label) => {
  if (v === '' || v == null) return null;
  const m = typeof v === 'string' && /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.exec(v),
    d = m ? new Date(v) : null;
  if (!d || isNaN(d) || +m[1] < 2020 || +m[1] > 2100 || new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDate() !== +m[3])
    throw bad(`${label}: pick a date and time`);
  return d.toISOString();
};
// A notice's text is tidied like a reply (typing slips, short forms, capitals) unless the poster wants it exactly as typed
const tidyNotice = (typed, isTitle) => {
  const t = polish(typed).text;
  return isTitle && !/[.!?]$/.test(typed) ? t.replace(/\.$/, '') : t;
};
const noticeTyped = b => ({
  title: String(b.title ?? '')
    .trim()
    .replace(/\s+/g, ' '),
  body: String(b.body ?? '').trim(),
});
const noticeBody = async (req, b, cur = null) => {
  const has = k => b[k] !== undefined && b[k] !== null,
    ts = now(),
    typed = noticeTyped(b);
  // Text is checked and tidied only when it is new or was changed: ending, publishing or re-saving a notice never trips
  // over text that was saved earlier, and never rewrites it a second time.
  const text = (k, label, need) => {
    if (cur && (!has(k) || typed[k] === (cur[k] || ''))) return cur[k] || '';
    if (need && !typed[k]) throw bad(need);
    if (typed[k].length > NOTICE_MAX[k]) throw bad(`${label}: at most ${NOTICE_MAX[k]} characters`);
    return b.as_typed || !typed[k] ? typed[k] : tidyNotice(typed[k], k === 'title');
  };
  const title = text('title', 'Title', 'Write a title'),
    body = text('body', 'Message');
  const service_id = b.service_id === undefined ? (cur?.service_id ?? null) : b.service_id ? String(b.service_id) : null;
  if (!cur || service_id !== cur.service_id) {
    // a new notice, or one being moved: the team must be this campus's, on the portal, and one this person posts for
    const sv =
      service_id && UUID.test(service_id)
        ? await one(
            `SELECT s.is_active, (${OPEN_TEAM('s')})::int open, ${MAIN_OFF} main_off FROM services s WHERE s.id=? AND s.tenant_id=?`,
            service_id,
            req.tenantId,
          )
        : null;
    if (service_id && !sv) throw notFound();
    if (!(await canNotice(req, service_id)))
      throw new HttpErr(403, 'FORBIDDEN', service_id ? 'You can post only for your own team' : 'Only admins post for the whole campus');
    if (sv && !sv.open)
      throw bad(
        sv.is_active
          ? `That team's main team (${sv.main_off}) is deactivated, so students would not see it. Activate ${sv.main_off} first, or pick another team.`
          : 'That team is deactivated, so students would not see it. Activate the team first, or pick another.',
      );
  }
  const status = ['draft', 'published'].includes(b.status) ? b.status : cur?.status || 'draft',
    kind = (b.kind ?? cur?.kind) === 'policy' ? 'policy' : 'notice';
  if (has('audience') && !NOTICE_AUD.includes(b.audience)) throw bad(`Pick who the ${kind} is for`);
  const audience = has('audience') ? b.audience : cur?.audience || 'all';
  if (!campusOn(await tenantRow(req.tenantId), kind === 'policy' ? 'policies' : 'notices'))
    throw new HttpErr(403, 'FORBIDDEN', `${kind === 'policy' ? 'Policies are' : 'The notice board is'} switched off for this campus`);
  // when it went up: the board lists and dates a notice by this, so a draft published today is today's notice
  const wasUp = cur && cur.status === 'published' && !(cur.ends_at && cur.ends_at <= ts);
  const published_at = status === 'published' ? (wasUp ? cur.published_at || cur.created_at : ts) : (cur?.published_at ?? null);
  if (kind === 'policy')
    return { kind, title, body, service_id, audience, important: 0, starts_at: null, ends_at: b.end_now ? ts : null, status, published_at }; // a policy stands until removed
  const starts_at = b.starts_at === undefined ? (cur?.starts_at ?? null) : noticeTime(b.starts_at, 'Show from');
  const ends_at = b.end_now ? ts : b.ends_at === undefined ? (cur?.ends_at ?? null) : noticeTime(b.ends_at, 'Until');
  if (!b.end_now && starts_at && ends_at && ends_at <= starts_at) throw bad('Until must be after Show from');
  // an Until that is already over would publish a notice nobody sees: refused when the notice goes up now or its Until
  // is changed. A notice that has already ended keeps its Until, so its text and files can still be corrected.
  const sameUntil = cur && (ends_at || '').slice(0, 16) === (cur.ends_at || '').slice(0, 16),
    goesUp = !cur || cur.status !== 'published';
  if (status === 'published' && !b.end_now && ends_at && ends_at <= ts && (goesUp || !sameUntil))
    throw bad('Until is already past. Pick a later time, or leave it empty.');
  return { kind, title, body, service_id, audience, important: (b.important ?? cur?.important) ? 1 : 0, starts_at, ends_at, status, published_at };
};
// what the poster gets back: the saved text, and whether tidying changed what they typed (the editor then offers "use my text")
const noticeSaved = (v, b, cur) => {
  const t = noticeTyped(b),
    ch = k => b[k] != null && (!cur || t[k] !== (cur[k] || '')) && v[k] !== t[k];
  return { title: v.title, body: v.body, tidied: ch('title') || ch('body') };
};
const noticeState = (x, n) =>
  x.status === 'draft'
    ? 'draft'
    : x.ends_at && x.ends_at <= n
      ? 'ended'
      : x.starts_at && x.starts_at > n
        ? 'scheduled'
        : x.service_id && !x.team_active
          ? 'off'
          : 'live';
S.get(
  '/notices',
  wrap(async req => {
    adminMay(req, 'notices');
    const teams = await noticeTeams(req),
      n = now(),
      admin = isAdmin(req.user);
    // every notice that is live, scheduled or a draft (so each can always be ended or edited here), then the 200 that ended last
    const sel = `SELECT x.*, s.name team, (${OPEN_TEAM('s')})::int team_active, ${MAIN_OFF} main_off, (SELECT count(*)::int FROM notice_files f WHERE f.notice_id=x.id) files FROM notices x LEFT JOIN services s ON s.id=x.service_id
    WHERE x.tenant_id=? AND x.deleted_at IS NULL AND (${admin ? 'TRUE' : 'FALSE'} OR x.service_id = ANY(?::text[]))`,
      over = "x.status='published' AND x.ends_at IS NOT NULL AND x.ends_at<=?";
    const rows = [
      ...(await all(`${sel} AND NOT (${over}) ORDER BY coalesce(x.updated_at, x.created_at) DESC LIMIT 2000`, req.tenantId, teams, n)),
      ...(await all(`${sel} AND ${over} ORDER BY x.ends_at DESC LIMIT 200`, req.tenantId, teams, n)),
    ];
    const svcs = await all(
      `SELECT s.id, s.name, s.parent_id FROM services s WHERE s.tenant_id=? AND ${OPEN_TEAM('s')} ${admin ? '' : 'AND s.id = ANY(?::text[])'} ORDER BY s.sort_order, s.name`,
      req.tenantId,
      ...(admin ? [] : [teams]),
    );
    const tnr = await tenantRow(req.tenantId),
      kinds = [campusOn(tnr, 'notices') && 'notice', campusOn(tnr, 'policies') && 'policy'].filter(Boolean);
    return {
      kinds,
      can_campus: admin,
      teams: svcs,
      notices: rows
        .filter(x => kinds.includes(x.kind || 'notice'))
        .map(x => ({
          ...x,
          team: x.team || 'Whole campus',
          team_active: !x.service_id || !!x.team_active,
          important: !!x.important,
          state: noticeState(x, n),
        })),
    };
  }),
);
S.get(
  '/notices/:id',
  wrap(async req => {
    const x = await loadNotice(req),
      sv = x.service_id ? await one(`SELECT s.name, (${OPEN_TEAM('s')})::int open, ${MAIN_OFF} main_off FROM services s WHERE s.id=?`, x.service_id) : null;
    return {
      ...(await noticesOut([{ ...x, team: sv?.name }], true))[0],
      status: x.status,
      views: x.views,
      answered: x.answered,
      raised: x.raised,
      team_active: !sv || !!sv.open,
      main_off: sv?.main_off || null,
      state: noticeState({ ...x, team_active: sv?.open }, now()),
    };
  }),
);
S.post(
  '/notices',
  wrap(async req => {
    const b = req.body || {},
      v = await noticeBody(req, b),
      ts = now();
    const x = await insert('notices', {
      id: uid(),
      tenant_id: req.tenantId,
      ...v,
      created_by: req.user.id,
      created_by_name: req.user.name,
      updated_by_name: req.user.name,
      created_at: ts,
      updated_at: ts,
    });
    await audit(req, 'notice.create', 'notice', x.id, { title: v.title, service_id: v.service_id, status: v.status });
    return { id: x.id, ...noticeSaved(v, b, null) };
  }),
);
S.patch(
  '/notices/:id',
  wrap(async req => {
    const cur = await loadNotice(req),
      b = { ...req.body },
      v = await noticeBody(req, b, cur);
    await run(
      'UPDATE notices SET kind=?, title=?, body=?, service_id=?, audience=?, important=?, starts_at=?, ends_at=?, status=?, published_at=?, updated_by_name=?, updated_at=? WHERE id=?',
      v.kind,
      v.title,
      v.body,
      v.service_id,
      v.audience,
      v.important,
      v.starts_at,
      v.ends_at,
      v.status,
      v.published_at,
      req.user.name,
      now(),
      cur.id,
    );
    // what changed, for the audit page (old → new; the message itself is not copied there)
    const changed = Object.fromEntries(
      ['kind', 'title', 'service_id', 'audience', 'important', 'starts_at', 'ends_at', 'status']
        .filter(k => (cur[k] ?? null) !== (v[k] ?? null))
        .map(k => [k, [cur[k] ?? null, v[k] ?? null]]),
    );
    if ((cur.body || '') !== v.body) changed.message = true;
    await audit(req, 'notice.update', 'notice', cur.id, { title: v.title, status: v.status, changed });
    return { ok: true, ...noticeSaved(v, b, cur) };
  }),
);
// Deleting is for good: the notice leaves every list (its row is kept for the audit trail) and its files are removed
S.delete(
  '/notices/:id',
  wrap(async req => {
    const x = await loadNotice(req),
      files = await all('SELECT storage_key FROM notice_files WHERE notice_id=?', x.id);
    await tx(async () => {
      await run('DELETE FROM notice_files WHERE notice_id=?', x.id);
      await run('UPDATE notices SET deleted_at=?, updated_by_name=? WHERE id=?', now(), req.user.name, x.id);
    });
    for (const f of files) dropFile(f.storage_key);
    await audit(req, 'notice.delete', 'notice', x.id, { title: x.title, files: files.length });
    return { ok: true };
  }),
);
// One file per request (up to 10 MB): photos (HEIC becomes JPEG), PDF, Word, Excel; at most 3 per notice, 5 per policy.
// What a file is comes from its bytes; the name it is stored under ends in that type.
S.post(
  '/notices/:id/files',
  wrap(async req => {
    const x = await loadNotice(req),
      f = req.body || {},
      maxF = x.kind === 'policy' ? 5 : 3;
    let buf = Buffer.from(
        String(f.data || '')
          .split(',')
          .pop(),
        'base64',
      ),
      kind = docKindOf(buf);
    if (!buf.length) throw bad('That file is empty. Pick it again.');
    if (['tiff', 'bmp', 'avif'].includes(kind)) throw bad('This kind of picture is not supported. Save it as JPEG or PNG and add it again.');
    if (kind === 'macro') throw bad('Word and Excel files with macros are not accepted. Save the file as PDF and add that.');
    if (!kind) throw bad('Only photos, PDF, Word or Excel files. This file is none of these, or it is damaged: save it as PDF and add that.');
    if (buf.length > 10 * 1024 * 1024) throw new HttpErr(413, 'TOO_LARGE', `${safeName(f.name, kind)} is too large: each file must be under 10 MB`);
    if (kind === 'heic')
      try {
        buf = await heicToJpeg(buf);
        kind = 'jpeg';
      } catch {
        throw bad('This photo could not be read. Try a JPEG or PNG.');
      }
    else if (kind === 'jpeg') buf = jpegClean(buf); // a notice is public: its photos go up without the place they were taken or the phone's details
    const name = safeName(f.name, kind),
      key = crypto.randomBytes(18).toString('hex') + '.' + (kind === 'jpeg' ? 'jpg' : kind);
    fs.writeFileSync(path.join(UPLOAD_DIR, key), buf);
    try {
      await tx(async () => {
        // one upload at a time per notice, so the limit holds when several arrive together
        await one('SELECT id FROM notices WHERE id=? FOR UPDATE', x.id);
        if ((await one('SELECT count(*)::int n FROM notice_files WHERE notice_id=?', x.id)).n >= maxF)
          throw bad(`At most ${maxF} files per ${x.kind === 'policy' ? 'policy' : 'notice'}`);
        await insert('notice_files', {
          id: uid(),
          tenant_id: req.tenantId,
          notice_id: x.id,
          file_name: name,
          mime_type: MIME[kind] || DOC_MIME[kind],
          size_bytes: buf.length,
          storage_key: key,
          created_at: now(),
        });
        await run('UPDATE notices SET updated_at=?, updated_by_name=? WHERE id=?', now(), req.user.name, x.id);
      });
    } catch (e) {
      dropFile(key);
      throw e;
    }
    await audit(req, 'notice.file_add', 'notice', x.id, { title: x.title, file: name });
    return { ok: true, name, key };
  }),
);
// the team opens a notice's files here, also while it is a draft, scheduled or ended (students get them only while it is live)
S.get(
  '/notices/:id/files/:key',
  mw(async (req, res) => {
    const x = await loadNotice(req);
    const f = FILE_KEY.test(req.params.key) ? await one('SELECT * FROM notice_files WHERE notice_id=? AND storage_key=?', x.id, req.params.key) : null;
    if (!f) throw notFound();
    sendStored(res, f, 'private, no-store');
  }),
);
S.delete(
  '/notices/:id/files/:key',
  wrap(async req => {
    const x = await loadNotice(req);
    const f = FILE_KEY.test(req.params.key)
      ? await one('DELETE FROM notice_files WHERE notice_id=? AND storage_key=? RETURNING file_name, storage_key', x.id, req.params.key)
      : null;
    if (!f) throw notFound();
    dropFile(f.storage_key);
    await run('UPDATE notices SET updated_at=?, updated_by_name=? WHERE id=?', now(), req.user.name, x.id);
    await audit(req, 'notice.file_remove', 'notice', x.id, { title: x.title, file: f.file_name });
    return { ok: true };
  }),
);

// Send this campus's morning brief now (both kinds, even on a quiet day), e.g. to check how it looks
// written: emails put in the log · sent: how many of them are on their way (0 when the brief emails are switched off on the Email page)
// live: a flow is connected and sending is on, so the queued ones really leave
S.post(
  '/digest/send',
  may('email'),
  wrap(async req => {
    const cfg = mailConfig(BASE);
    return { ok: true, live: !!cfg.url && cfg.sending, ...(await sendBriefs(await tenantRow(req.tenantId), { force: true })) };
  }),
);
S.post(
  '/tickets/:id/priority',
  wrap(async req => {
    const t = await loadWork(req),
      p = req.body.priority;
    if (!PRIORITIES.includes(p) || p === t.priority) throw bad('Pick a different priority');
    if (![...ACTIVE, 'hold'].includes(t.status)) throw new HttpErr(409, 'BAD_TRANSITION', 'Ticket is not active');
    let due =
      t.kind === 'suggestion'
        ? null
        : await dueFrom(
            t.tenant_id,
            t.work_from || t.lands_at || t.created_at,
            (await targetHours(t.tenant_id, t.service_id, p)) * 60 + (t.work_from ? t.work_held || 0 : t.held_minutes),
            t.service_id,
          );
    // a target that has already been missed is not moved later by lowering the priority (an admin can extend the due time, with a reason)
    if (due && t.due_at && ACTIVE.includes(t.status) && t.due_at < now() && due > t.due_at) due = t.due_at;
    await tx(async () => {
      await run('UPDATE tickets SET priority=?, priority_by_staff=1, due_at=?, updated_at=? WHERE id=?', p, due, now(), t.id); // reports joining later never change it
      await addEvent(t, actorOf(req), 'priority_changed', { from: t.priority, to: p, internal: true });
    });
    return { ok: true };
  }),
);
S.post(
  '/tickets/:id/extend',
  role('super_admin', 'tenant_admin'),
  wrap(async req => {
    const t = await loadWork(req),
      h = Number(req.body.hours),
      reason = req_(req.body.reason, 'Give a reason');
    if (!(h > 0)) throw bad('Hours must be positive');
    if (!t.due_at) throw bad('A suggestion has no due time to extend');
    const due = await dueFrom(t.tenant_id, t.due_at, h * 60, t.service_id);
    await tx(async () => {
      await run('UPDATE tickets SET due_at=?, updated_at=? WHERE id=?', due, now(), t.id);
      await addEvent(t, actorOf(req), 'due_extended', { from: t.due_at, to: due, body: reason, internal: true });
    });
    return { ok: true };
  }),
);

// attention, reports, audit, notifications
S.get(
  '/attention',
  may('attention'),
  wrap(async req => ({
    no_provider: await all(
      `SELECT s.id,s.name,s.code,(SELECT count(*) FROM tickets t WHERE t.service_id=s.id AND t.status IN ('open','in_progress','hold')) open_count FROM services s
    WHERE s.tenant_id=? AND s.is_active=1 AND NOT EXISTS (SELECT 1 FROM service_members m JOIN users u ON u.id=m.user_id WHERE m.service_id=s.id AND u.is_active=1)`,
      req.tenantId,
    ),
    overdue: await all(`${LIST_SQL} WHERE t.tenant_id=? AND t.status IN ('open','in_progress') AND t.due_at<? ORDER BY t.due_at`, req.tenantId, now()),
    escalated: await all(
      `${LIST_SQL} WHERE t.tenant_id=? AND t.escalated_at IS NOT NULL AND t.status IN ('open','in_progress','hold') ORDER BY t.escalated_at`,
      req.tenantId,
    ),
    stuck_hold: await all(`${LIST_SQL} WHERE t.tenant_id=? AND t.status='hold' AND t.hold_due_at<? ORDER BY t.hold_due_at`, req.tenantId, now()),
    reopen_requests: await all(
      `${LIST_SQL} WHERE t.tenant_id=? AND t.status='closed' AND t.reopen_requested_at IS NOT NULL ORDER BY t.reopen_requested_at`,
      req.tenantId,
    ),
    // only what the list shows: never the email's text (an invite or a reset carries a password)
    failed_mail: await all(
      "SELECT id, recipient, subject, template_key, last_error, attempts, created_at, ticket_id FROM notifications WHERE tenant_id=? AND status='failed' ORDER BY created_at DESC LIMIT 50",
      req.tenantId,
    ),
  })),
);
S.post(
  '/notifications/:id/resend',
  may('email'),
  wrap(async req => {
    // only an email that did not go out, and only once however often the button is tapped
    const r = await run(
      "UPDATE notifications SET status='queued', attempts=0, last_error=NULL WHERE id=? AND tenant_id=? AND status IN ('failed','logged','skipped')",
      req.params.id,
      req.tenantId,
    );
    if (r.changes) {
      queue.push(req.params.id);
      await resent(req.params.id);
    }
    return { ok: true, queued: r.changes ? 1 : 0 };
  }),
);
// A sign-in email that goes out again: the 14 days of its temporary password start again from now
const resent = id =>
  run(
    `UPDATE users SET pw_issued_at=? WHERE must_change_pw=1 AND pw_issued_at IS NOT NULL
  AND lower(email)=(SELECT lower(recipient) FROM notifications WHERE id=? AND template_key IN ('invite','password_reset') AND secret IS NOT NULL)`,
    now(),
    id,
  );
S.get(
  '/reports',
  wrap(async req => {
    if (req.query.for !== 'home') adminMay(req, 'reports'); // Home's own counts stay
    // my services' tickets plus any escalated to me
    const { camps, sids, dept, campsIn } = await scopeOf(req); // one campus, or a provider's every campus (?campus=all); ?dept= one department
    // …and, like the ticket list, tickets escalated to a team this person is an escalation officer of (so Home's numbers and the bell match the list)
    const off = (
      await all(
        'SELECT s.id FROM services s JOIN service_escalations e ON e.service_id IN (s.id, s.parent_id) WHERE e.user_id=? AND s.tenant_id = ANY(?::text[])',
        req.user.id,
        camps,
      )
    ).map(x => x.id);
    const mine = [
      sids.length ? `service_id IN (${sids.map(() => '?').join()})` : '',
      'escalated_to=?',
      off.length ? `(escalated_at IS NOT NULL AND service_id IN (${off.map(() => '?').join()}))` : '',
    ].filter(Boolean);
    const inS = `((${mine.join(' OR ')}) AND joined_into IS NULL${dept ? ` AND ${DEPT_SQL('service_id')}` : ''})`,
      base = [...camps, ...sids, req.user.id, ...off, ...(dept ? [dept, dept] : [])];
    const n = now(),
      tz = (await tenantRow(req.tenantId))?.timezone || 'Asia/Kolkata';
    const { from, to } = periodOf(req, tz, n);
    const counts = await one(
      `SELECT count(*) FILTER (WHERE status='open' AND queued=0) open, count(*) FILTER (WHERE status='open' AND queued=1) queued, count(*) FILTER (WHERE status='in_progress') in_progress, count(*) FILTER (WHERE status='hold') hold, count(*) FILTER (WHERE status IN ('open','in_progress') AND due_at<?) overdue,
      count(*) FILTER (WHERE status='closed' AND closed_at>=? AND closed_at<?) closed_period, count(*) FILTER (WHERE created_at>=? AND created_at<?) created_period,
      round(avg(CASE WHEN status='closed' AND due_at IS NOT NULL AND closed_at>=? AND closed_at<? THEN extract(epoch FROM closed_at::timestamptz - created_at::timestamptz)/3600 - held_minutes/60.0 END),1) avg_hours,
      round(100.0*count(*) FILTER (WHERE status='closed' AND closed_at>=? AND closed_at<? AND closed_at<=due_at)/greatest(1,count(*) FILTER (WHERE status='closed' AND due_at IS NOT NULL AND closed_at>=? AND closed_at<?)),0) on_time_pct,
      count(*) FILTER (WHERE status='closed' AND reopen_requested_at IS NOT NULL)::int reopen_requests, count(*) FILTER (WHERE kind='suggestion' AND status IN ('open','in_progress','hold'))::int suggestions
      FROM tickets WHERE ${campsIn('tenant_id')} AND ${inS}`,
      n,
      from,
      to,
      from,
      to,
      from,
      to,
      from,
      to,
      from,
      to,
      ...base,
    );
    // Home asks for its own counts only (?for=home, open to an admin whose Reports is switched off): that is all it gets,
    // and none of the report's other ten queries run for a screen that polls
    if (req.query.for === 'home') return { counts };
    // where every ticket raised in the period is now (Raised = these added up); duplicates joined into another ticket are counted apart
    const raisedNow = Object.fromEntries(
      (
        await all(
          `SELECT CASE WHEN status='open' AND queued=1 THEN 'queued' ELSE status END k, count(*)::int n FROM tickets WHERE ${campsIn('tenant_id')} AND ${inS} AND created_at>=? AND created_at<? GROUP BY 1`,
          ...base,
          from,
          to,
        )
      ).map(r => [r.k, r.n]),
    );
    raisedNow.joined = (
      await one(
        `SELECT count(*)::int n FROM tickets WHERE ${campsIn('tenant_id')} AND ${inS.replace('AND joined_into IS NULL', 'AND joined_into IS NOT NULL')} AND created_at>=? AND created_at<?`,
        ...base,
        from,
        to,
      )
    ).n;
    return {
      range: { from, to: to === '9999' ? n : to },
      raised_now: raisedNow,
      counts,
      by_service: await all(
        `SELECT s.name, count(*)::int raised, count(*) FILTER (WHERE t.status='open') open, count(*) FILTER (WHERE t.status='in_progress') in_progress, count(*) FILTER (WHERE t.status='hold') hold, count(*) FILTER (WHERE t.status='closed') closed, count(*) FILTER (WHERE t.status='rejected') rejected,
      count(*) FILTER (WHERE t.status IN ('open','in_progress') AND t.due_at<?) overdue,
      CASE WHEN count(*) FILTER (WHERE t.status='closed' AND t.due_at IS NOT NULL)>0 THEN round(100.0*count(*) FILTER (WHERE t.status='closed' AND t.closed_at<=t.due_at)/count(*) FILTER (WHERE t.status='closed' AND t.due_at IS NOT NULL),0) END on_time_pct,
      count(*) FILTER (WHERE t.kind='suggestion')::int suggestions,
      round(avg(CASE WHEN t.status='closed' AND t.due_at IS NOT NULL THEN extract(epoch FROM t.closed_at::timestamptz - t.created_at::timestamptz)/3600 - t.held_minutes/60.0 END),1) avg_hours
      FROM tickets t JOIN services s ON s.id=t.service_id WHERE ${campsIn('t.tenant_id')} AND ${inS} AND t.created_at>=? AND t.created_at<? GROUP BY s.name ORDER BY raised DESC, s.name`,
        n,
        ...base,
        from,
        to,
      ),
      // per campus-local day (not UTC): tickets raised, and tickets closed, on that day
      daily: await all(
        `SELECT to_char((created_at::timestamptz AT TIME ZONE ?)::date, 'YYYY-MM-DD') d, count(*)::int c FROM tickets WHERE ${campsIn('tenant_id')} AND ${inS} AND created_at>=? AND created_at<? GROUP BY 1 ORDER BY 1`,
        tz,
        ...base,
        from,
        to,
      ),
      daily_closed: await all(
        `SELECT to_char((closed_at::timestamptz AT TIME ZONE ?)::date, 'YYYY-MM-DD') d, count(*)::int c FROM tickets WHERE ${campsIn('tenant_id')} AND ${inS} AND status='closed' AND closed_at>=? AND closed_at<? GROUP BY 1 ORDER BY 1`,
        tz,
        ...base,
        from,
        to,
      ),
      days: { from: dayIn(tz, from), to: dayIn(tz, new Date(Math.min(Date.now(), new Date(to === '9999' ? n : to).getTime() - 1)).toISOString()) },
      extra: await one(
        `SELECT count(*) FILTER (WHERE reopen_count>0)::int reopened, count(*) FILTER (WHERE escalated_at IS NOT NULL OR EXISTS (SELECT 1 FROM ticket_events e WHERE e.ticket_id=tickets.id AND e.event_type='escalated'))::int escalated,
      count(*) FILTER (WHERE status='rejected')::int rejected FROM tickets WHERE ${campsIn('tenant_id')} AND ${inS} AND created_at>=? AND created_at<?`,
        ...base,
        from,
        to,
      ),
      // people affected: every requestor of every ticket raised in the range, per service and place
      affected: (
        await one(
          `SELECT coalesce(sum(affected_count),0)::int n FROM tickets WHERE ${campsIn('tenant_id')} AND ${inS} AND created_at>=? AND created_at<?`,
          ...base,
          from,
          to,
        )
      ).n,
      by_location: await all(
        `SELECT s.name service, t.location, count(*)::int tickets, sum(t.affected_count)::int affected FROM tickets t JOIN services s ON s.id=t.service_id
      WHERE ${campsIn('t.tenant_id')} AND ${inS} AND t.created_at>=? AND t.created_at<? AND coalesce(t.location,'')<>'' GROUP BY s.name, t.location ORDER BY affected DESC, tickets DESC LIMIT 25`,
        ...base,
        from,
        to,
      ),
      by_priority: await all(
        `SELECT priority k, count(*) c FROM tickets WHERE ${campsIn('tenant_id')} AND ${inS} AND created_at>=? AND created_at<? GROUP BY priority`,
        ...base,
        from,
        to,
      ),
      aging: await all(
        `SELECT CASE WHEN extract(epoch FROM ?::timestamptz - created_at::timestamptz)/86400<1 THEN '<1d' WHEN extract(epoch FROM ?::timestamptz - created_at::timestamptz)/86400<3 THEN '1-3d'
      WHEN extract(epoch FROM ?::timestamptz - created_at::timestamptz)/86400<7 THEN '3-7d' ELSE '7d+' END k, count(*) c FROM tickets WHERE ${campsIn('tenant_id')} AND ${inS} AND status IN ('open','in_progress','hold') GROUP BY k`,
        n,
        n,
        n,
        ...base,
      ),
    };
  }),
);
// duplicate merge mode: silent (join automatically) or confirm (ask "Same issue?" first); only the super admin changes it
S.get(
  '/merge-mode',
  wrap(async () => ({ mode: mergeMode(), modes: MERGE_MODES })),
);
S.put(
  '/merge-mode',
  role('super_admin'),
  wrap(async req => {
    if (!MERGE_MODES.includes(req.body.mode)) throw bad('Pick silent or confirm');
    await setSetting('merge_mode', req.body.mode);
    await auditAll(req, 'merge.mode', 'setting', 'merge_mode', { mode: req.body.mode });
    return { mode: req.body.mode };
  }),
);
S.get(
  '/audit',
  may('audit'),
  wrap(async req => {
    const rows = await all(
      `SELECT a.*, u.name actor FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_id WHERE a.tenant_id=?${req.user.role === 'super_admin' ? ' OR a.tenant_id IS NULL' : ''} ORDER BY a.created_at DESC LIMIT 200`,
      req.tenantId,
    );
    // the people, teams and campuses an entry points to, by name (the screen shows names, not ids)
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      ids = new Set();
    const walk = v =>
      Array.isArray(v) ? v.forEach(walk) : v && typeof v === 'object' ? Object.values(v).forEach(walk) : typeof v === 'string' && UUID.test(v) && ids.add(v);
    for (const r of rows) {
      if (r.entity_id && UUID.test(r.entity_id)) ids.add(r.entity_id);
      try {
        walk(JSON.parse(r.meta || 'null'));
      } catch {
        /* plain text */
      }
    }
    const list = [...ids].slice(0, 2000),
      names = {};
    if (list.length)
      for (const n of await all(
        `SELECT id, name FROM users WHERE id = ANY(?::text[]) UNION ALL SELECT id, name FROM services WHERE id = ANY(?::text[]) UNION ALL SELECT id, name FROM tenants WHERE id = ANY(?::text[])`,
        list,
        list,
        list,
      ))
        names[n.id] = n.name;
    return rows.map(r => ({ ...r, names: Object.fromEntries(Object.entries(names).filter(([k]) => r.entity_id === k || (r.meta || '').includes(k))) }));
  }),
);
// group-wide report (super admin; mounted before tenant scope via separate path)
// ---------- Email page: connection, events, test, delivery log ----------
const M = express.Router();
M.use(auth, may('email'));
const superOnly = role('super_admin');
const SAMPLE_CAMPUS = "St. Mary's Rehabilitation University";
const maskKey = k => (k ? '•'.repeat(Math.max(0, Math.min(12, k.length - 4))) + k.slice(-4) : '');
M.get(
  '/config',
  superOnly,
  wrap(async () => {
    const c = mailConfig(BASE);
    const stats = Object.fromEntries(
      (await all('SELECT status, count(*) n FROM notifications WHERE created_at >= ? GROUP BY status', addH(now(), -24 * 7))).map(r => [r.status, r.n]),
    );
    return {
      brand: brandOf(),
      brand_defaults: BRAND_DEFAULTS,
      url: c.url,
      key_masked: maskKey(c.key),
      has_key: !!c.key,
      base: c.base,
      sending: c.sending,
      last_ok_at: c.last_ok_at,
      stats,
      vars: VARS,
      events: MAIL_EVENTS.map(e => ({
        key: e.key,
        label: e.label,
        who: e.who,
        when: e.when,
        on: eventOn(c, e.key),
        vars: e.vars,
        ...templateFor(c, e.key),
        default_subject: e.subject,
        default_body: e.body,
        custom: !!c.templates[e.key],
      })),
    };
  }),
);
M.get(
  '/key',
  superOnly,
  wrap(async () => ({ key: mailConfig(BASE).key })),
); // so the admin can paste it into the flow's Condition
M.put(
  '/config',
  superOnly,
  wrap(async req => {
    const b = req.body,
      c = mailConfig(BASE);
    if (b.url !== undefined) {
      const u = String(b.url).trim();
      if (u && !/^https:\/\/\S+$/.test(u) && !(allowPrivateUrls() && /^http:\/\/\S+$/.test(u))) throw bad('The flow URL must start with https://');
      if (u && !urlAllowed(u)) throw bad('The flow URL must be on the internet, not this server or a private network');
      await setSetting('pa_url', u);
    }
    if (b.key) {
      if (String(b.key).length < 16) throw bad('Use a secret key of at least 16 characters');
      await setSetting('pa_key', String(b.key).trim());
    }
    if (b.base !== undefined) {
      const u = /^https?:\/\//i.test(String(b.base).trim()) ? cleanBase(b.base) : '';
      if (!u) throw bad('The public address must be a plain web address that starts with http:// or https://, like https://desk.example.edu');
      await setSetting('public_base_url', u);
    }
    if (b.sending !== undefined) await setSetting('mail_enabled', b.sending ? '1' : '0');
    if (b.brand)
      for (const k of Object.keys(BRAND_DEFAULTS))
        if (b.brand[k] !== undefined) {
          const v = String(b.brand[k]).replace(/\s+/g, ' ').trim();
          if (v.length > 400) throw bad('Each brand line: at most 400 characters');
          await setSetting(k, v);
        }
    if (b.events) await setSetting('mail_events', JSON.stringify({ ...c.events, ...Object.fromEntries(Object.entries(b.events).map(([k, v]) => [k, !!v])) }));
    // the flow's address and its key open the university's mailbox: the log says that they changed, never what they are
    await auditAll(req, 'mail.config', 'settings', null, { ...b, key: b.key ? '(changed)' : undefined, url: b.url !== undefined ? '(changed)' : undefined });
    return { ok: true };
  }),
);
M.post(
  '/test',
  superOnly,
  wrap(async req => {
    const to = String(req.body.to || '').trim();
    if (!isEmail(to)) throw bad('Enter the email address to send the test to (one address)');
    const c = mailConfig(BASE),
      cfg = { ...c, url: req.body.url?.trim() || c.url, key: req.body.key?.trim() || c.key };
    // the same kind of buttons real emails carry, so they can be tried in Gmail, Outlook and Yahoo
    const subject = '[ONE Desk] Test email',
      body =
        `This is a test from ONE Desk.\nIf you can read this, the Power Automate connection works.\n**Now tap both buttons.** Each should open ONE Desk in your browser.\n` +
        `[[Sign in to ONE Desk|${c.base}/#/login]]\n[[Open the requestor guide|${c.base}/guide/requestor.html]]\nEvery button in ONE Desk emails opens ${c.base}`;
    const html = renderEmail({ subject, body, campus: 'Email setup' }),
      r = await postToFlow(cfg, { to, subject, html, text: toText(body) });
    await insert('notifications', {
      id: uid(),
      tenant_id: null,
      ticket_id: null,
      recipient: to,
      template_key: 'test',
      subject,
      body,
      html,
      status: r.ok ? 'sent' : 'failed',
      attempts: 1,
      last_error: r.ok ? null : `${r.status || 'network'}: ${r.hint}`,
      sent_at: r.ok ? now() : null,
      created_at: now(),
    });
    if (r.ok) await setSetting('mail_last_ok_at', now());
    return r;
  }),
);
// Save (or reset, when both are empty) one step's template.
M.put(
  '/template/:key',
  superOnly,
  wrap(async req => {
    const e = eventByKey(req.params.key);
    if (!e) throw notFound();
    const subject = String(req.body.subject ?? '').trim(),
      body = String(req.body.body ?? '')
        .replace(/\r/g, '')
        .trim();
    const c = mailConfig(BASE),
      all = { ...c.templates };
    if (!subject && !body) delete all[e.key];
    else {
      if (!subject || !body) throw bad('Both the subject and the message are needed');
      if (subject.length > 250 || body.length > 5000) throw bad('That template is too long');
      const bad1 = unknownVars(subject + '\n' + body, e.vars);
      if (bad1.length) throw bad(`Not available in this email: ${bad1.map(n => `{{${n}}}`).join(', ')}`);
      all[e.key] = { subject, body };
    }
    await setSetting('mail_templates', JSON.stringify(all));
    await auditAll(req, 'mail.template', 'template', e.key, { reset: !all[e.key] });
    return { ok: true };
  }),
);
// Preview a template (saved, or the unsaved text from the editor) with sample values.
M.post('/preview', superOnly, (req, res) => {
  const e = eventByKey(req.body.key);
  if (!e) return res.status(404).end();
  const t = {
    ...templateFor(mailConfig(BASE), e.key),
    ...(req.body.subject != null ? { subject: req.body.subject } : {}),
    ...(req.body.body != null ? { body: req.body.body } : {}),
  };
  const sv = sampleVars(base(), e.key),
    r = renderTemplate({ templates: { [e.key]: t } }, e.key, sv);
  res.json({
    data: {
      subject: r.subject,
      html: renderEmail({ subject: r.subject, body: r.body, campus: SAMPLE_CAMPUS, blocks: sv, requester: e.who === 'Requestor' }),
      unknown: unknownVars(t.subject + '\n' + t.body, e.vars),
    },
  });
});
M.get(
  '/log',
  wrap(async req => {
    const w = [],
      a = [];
    if (req.user.role !== 'super_admin') {
      w.push('n.tenant_id=?');
      a.push(req.user.tenant_id);
    }
    if (req.query.status && req.query.status !== 'all') {
      w.push('n.status=?');
      a.push(req.query.status);
    }
    if (req.query.q) {
      w.push('(n.recipient ILIKE ? OR n.subject ILIKE ?)');
      a.push(`%${req.query.q}%`, `%${req.query.q}%`);
    }
    return await all(
      `SELECT n.id, n.recipient, n.subject, n.template_key, n.status, n.attempts, n.last_error, n.created_at, n.sent_at, n.ticket_id, tn.code campus
    FROM notifications n LEFT JOIN tenants tn ON tn.id=n.tenant_id ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY n.created_at DESC LIMIT 200`,
      ...a,
    );
  }),
);
M.post(
  '/resend',
  wrap(async req => {
    const ids = (req.body.ids || []).slice(0, 500),
      scope = req.user.role === 'super_admin' ? '' : ' AND tenant_id=?';
    let n = 0;
    for (const id of ids) {
      const r = await run(
        `UPDATE notifications SET status='queued', attempts=0, last_error=NULL WHERE id=? AND status IN ('failed','logged','skipped')${scope}`,
        id,
        ...(scope ? [req.user.tenant_id] : []),
      );
      if (r.changes) {
        queue.push(id);
        n++;
        await resent(id);
      }
    }
    return { queued: n };
  }),
);
app.use('/api/mail', M);

// the same counts as the Reports cards, so a campus's row equals its cards and the rows add up to the total:
// Raised and Closed in the period; Open (not queued), In progress, On hold, In queue and Overdue as of now; duplicates joined into another ticket left out
const GROUP_COUNTS = `count(t.id) FILTER (WHERE t.created_at>=? AND t.created_at<?)::int raised, count(t.id) FILTER (WHERE t.status='closed' AND t.closed_at>=? AND t.closed_at<?)::int closed,
  count(t.id) FILTER (WHERE t.status='open' AND t.queued=0)::int open, count(t.id) FILTER (WHERE t.status='in_progress')::int in_progress, count(t.id) FILTER (WHERE t.status='hold')::int hold,
  count(t.id) FILTER (WHERE t.status='open' AND t.queued=1)::int queued, count(t.id) FILTER (WHERE t.status IN ('open','in_progress') AND t.due_at<?)::int overdue`;
const GROUP_KEYS = ['raised', 'closed', 'open', 'in_progress', 'hold', 'queued', 'overdue'];
// the period and (optional) department of a group report, as SQL params for GROUP_COUNTS and the ticket join
async function groupScope(req) {
  const n = now(),
    tz = (await tenantRow(req.tenantId))?.timezone || 'Asia/Kolkata',
    { from, to } = periodOf(req, tz, n),
    dept = String(req.query.dept || '');
  return {
    counts: [from, to, from, to, n],
    join: `t.joined_into IS NULL${dept ? ` AND ${DEPT_SQL('t.service_id')}` : ''}`,
    jp: dept ? [dept, dept] : [],
  };
}
// every campus (or one tenant's: ?org=), for the period (?days= or ?from=&to=) and department (?dept=) the Reports page shows
app.get(
  '/api/group/report',
  auth,
  role('super_admin'),
  wrap(async req => {
    const g = await groupScope(req);
    return await all(
      `SELECT tn.id, tn.name, tn.code, tn.org_id, ${GROUP_COUNTS} FROM tenants tn LEFT JOIN tickets t ON t.tenant_id=tn.id AND ${g.join}${req.query.org ? ' WHERE tn.org_id=?' : ''} GROUP BY tn.id ORDER BY tn.name`,
      ...g.counts,
      ...g.jp,
      ...(req.query.org ? [req.query.org] : []),
    );
  }),
);
// one tenant by department: a reused department and its copies (same dept_key) add up across the tenant's campuses
app.get(
  '/api/group/report/departments',
  auth,
  role('super_admin'),
  wrap(async req => {
    if (!req.query.org) throw bad('Pick a tenant');
    const g = await groupScope(req);
    const rows = await all(
      `SELECT coalesce(s.dept_key, s.id) k, s.code, s.name, tn.code campus, ${GROUP_COUNTS}
    FROM services s JOIN tenants tn ON tn.id=s.tenant_id LEFT JOIN tickets t ON ${g.join} AND t.service_id IN (SELECT c.id FROM services c WHERE c.id=s.id OR c.parent_id=s.id)
    WHERE tn.org_id=? AND s.parent_id IS NULL${req.query.dept ? ' AND coalesce(s.dept_key, s.id)=?' : ''} GROUP BY s.id, tn.code ORDER BY s.name, tn.code`,
      ...g.counts,
      ...g.jp,
      req.query.org,
      ...(req.query.dept ? [req.query.dept] : []),
    );
    const by = new Map();
    for (const r of rows) {
      const d = by.get(r.k) || { key: r.k, code: r.code, name: r.name, ...Object.fromEntries(GROUP_KEYS.map(k => [k, 0])), campuses: [] };
      by.set(r.k, d);
      for (const k of GROUP_KEYS) d[k] += r[k];
      d.campuses.push({ campus: r.campus, ...Object.fromEntries(GROUP_KEYS.map(k => [k, r[k]])) });
    }
    return [...by.values()].sort((x, y) => y.raised - x.raised || y.open - x.open || x.name.localeCompare(y.name));
  }),
);

// Food & catering: rate a meal (feedback) or report a problem (ticket); kitchen dashboard; scheduled reports (food.js)
food({
  adminMay,
  app,
  P,
  S,
  wrap,
  bad,
  notFound,
  HttpErr,
  limit,
  tenantBySlug,
  createTicket,
  tenantRow,
  base,
  SECRET,
  getSettings,
  setSetting,
  providersFor,
  queueInfo,
  audit,
  sendMail: async (tenant_id, to, key, subject, html, text) => {
    for (const r of [...new Set(to)]) {
      const id = uid();
      await insert('notifications', {
        id,
        tenant_id,
        recipient: r,
        template_key: key,
        subject,
        body: text,
        html,
        text_body: text,
        status: 'queued',
        created_at: now(),
      });
      queue.push(id);
    }
  },
});
// Canteen: students order from the campus link and collect with a token; canteen managers run the counter (canteen.js)
canteen({
  app,
  P,
  S,
  wrap,
  bad,
  notFound,
  HttpErr,
  limit,
  tenantBySlug,
  tenantRow,
  base,
  SECRET,
  sendMail: async (tenant_id, to, key, subject, html, text) => {
    for (const r of [...new Set(to)]) {
      const id = uid();
      await insert('notifications', {
        id,
        tenant_id,
        recipient: r,
        template_key: key,
        subject,
        body: text,
        html,
        text_body: text,
        status: 'queued',
        created_at: now(),
      });
      queue.push(id);
    }
  },
});
// Mail desk: the shared mailboxes (reach@, hr@ …) beside the ticket desk (mail.js). Loaded by default; each campus has it off until a
// super admin turns it on (Tenants → Features → Mail desk). MAIL_ENABLED=false (or 0/no/off) is the emergency off: the file is never loaded.
// Fenced off: if the mail desk cannot start (a database or file problem), it says why and the desk starts without it.
if (/^(0|false|no|off)$/i.test(String(process.env.MAIL_ENABLED || '').trim())) console.log('Mail desk off (MAIL_ENABLED=false)');
else
  try {
    await (
      await import('./modules/mail/mail.js')
    ).mail({
      app,
      S,
      wrap,
      bad,
      notFound,
      HttpErr,
      limit,
      tenantRow,
      base,
      SECRET,
      createTicket,
      workOf,
      sendMail: async (tenant_id, to, key, subject, html, text) => {
        for (const r of [...new Set(to)]) {
          const id = uid();
          await insert('notifications', {
            id,
            tenant_id,
            recipient: r,
            template_key: key,
            subject,
            body: text,
            html,
            text_body: text,
            status: 'queued',
            created_at: now(),
          });
          queue.push(id);
        }
      },
    });
  } catch (e) {
    console.error('Mail desk NOT started (the desk runs without it):', e.message);
  }
// Leads: enquiries from the campus WhatsApp bot (and old ones imported) for tele-callers to call back (leads.js)
leads({ app, S, wrap, bad, notFound, HttpErr, limit, tenantRow, base });
app.use('/api', S);

app.use('/api', (_q, _r, next) => next(notFound()));
app.use((e, _req, res, _next) => {
  if (e.code === '23505')
    e = new HttpErr(409, 'CONFLICT', 'That already exists'); // a unique index caught a race the checks above missed
  else if (e.code === '22021' || e.code === '22P05')
    e = bad('That has a character that cannot be saved. Please type it again.'); // e.g. %00 in a link
  else if (!(e instanceof HttpErr) && e.status && e.status !== 500)
    // raised by Express itself (a body that is not JSON or is too large, a stored file that is gone): its own text can name server folders
    e = new HttpErr(
      e.status,
      e.status === 413 ? 'TOO_LARGE' : e.status === 404 ? 'NOT_FOUND' : 'BAD_REQUEST',
      e.status === 413 ? 'That is too large to send. Use smaller photos or files.' : e.status === 404 ? 'Not found' : 'That request could not be read',
    );
  const status = e.status || 500;
  if (status === 500) console.error(e);
  res
    .status(status)
    .json({ error: { code: (status !== 500 && e.code) || 'INTERNAL', message: status === 500 ? 'Something went wrong' : e.message, details: e.details } });
});

app.use('/desk', express.static(path.join(ROOT, 'public')));
app.use('/', express.static(path.join(ROOT, 'public'))); // also served at the root, e.g. https://stmarys-desk.supercxo.ai
// Super admins on every start (deploy):
//   OWNER (built in, sriram@smru.edu.in; OWNER_EMAIL in .env overrides it, empty turns it off) and SUPER_ADMIN_EMAIL from .env.
//   An existing account is simply made an active super admin (password unchanged). A missing one is created with a temporary password that is
//   emailed to it AND written to this server's log (pm2 logs), so it can sign in even when email is not working yet; the first
//   sign-in must choose a new password. An account that already is an active super admin is left alone.
//   SUPER_ADMIN_PASSWORD (optional) is used as SUPER_ADMIN_EMAIL's temporary password instead, applied once per email + password.
async function ensureSuperAdmin(email, envPw = '') {
  if (!isEmail(email)) return console.log(`"${email}" is not an email address; no super admin set up for it.`);
  if (envPw && envPw.length < 10)
    return console.log(`SUPER_ADMIN_PASSWORD is shorter than 10 characters; leave it out to have a temporary password generated for ${email}.`);
  const u = await one('SELECT * FROM users WHERE lower(email)=lower(?)', email),
    isSa = u?.role === 'super_admin' && u.is_active;
  const mark = crypto.createHmac('sha256', SECRET).update(`${email.toLowerCase()}\n${envPw}`).digest('hex');
  if (envPw ? getSettings().super_admin_env === mark : isSa)
    return console.log(`Super admin ${email}: already set up. To get a new temporary password (shown here and emailed): npm run add-super-admin -- ${email}`);
  // the owner's account already exists (e.g. as a campus admin) with a password they chose themselves: it becomes a super
  // admin and keeps that password. A password someone else issued (a new or reset account that never signed in and chose
  // its own) is not trusted with every campus: a fresh temporary one is emailed to the address instead.
  if (u && !envPw && !u.must_change_pw && u.is_active) {
    await run("UPDATE users SET role='super_admin', tenant_id=NULL, is_active=1, token_v=coalesce(token_v,0)+1 WHERE id=?", u.id);
    await leaveTeams(u.id);
    return console.log(`Super admin ${email}: made super admin (was ${u.role}); password unchanged. Sign in as before; you now see every campus.`);
  }
  const pw = envPw || tempPw(),
    issued = envPw ? null : now(); // a made-up temporary password (it is also in the server log) works for 14 days, like an invite's; a restart makes a new one
  if (!u)
    await insert('users', {
      id: uid(),
      tenant_id: null,
      name: process.env.SUPER_ADMIN_NAME || 'Super admin',
      email,
      role: 'super_admin',
      password_hash: hashPw(pw),
      is_active: 1,
      must_change_pw: 1,
      pw_issued_at: issued,
    });
  else {
    await run(
      "UPDATE users SET role='super_admin', tenant_id=NULL, password_hash=?, is_active=1, must_change_pw=1, temp_pw_hash=NULL, temp_pw_expires=NULL, pw_issued_at=?, token_v=coalesce(token_v,0)+1 WHERE id=?",
      hashPw(pw),
      issued,
      u.id,
    );
    await leaveTeams(u.id);
  }
  if (envPw) await setSetting('super_admin_env', mark);
  const acct = await one('SELECT * FROM users WHERE lower(email)=lower(?)', email);
  await notify({ tenant_id: null }, [acct.email], u ? 'password_reset' : 'invite', await staffVars(acct, pw)).catch(e =>
    console.error('super admin email', e.message),
  );
  console.log(
    `Super admin ${email}: ${u ? 'temporary password set' : 'created'}; the sign-in details were emailed (see Email → Delivery log).${envPw ? '' : ` Temporary password: ${pw}`} They choose their own password at first sign-in.`,
  );
}
const OWNER = String(process.env.OWNER_EMAIL ?? 'sriram@smru.edu.in')
  .trim()
  .toLowerCase();
{
  const envEmail = String(process.env.SUPER_ADMIN_EMAIL || '').trim(),
    envPw = String(process.env.SUPER_ADMIN_PASSWORD || '');
  if (OWNER && OWNER !== envEmail.toLowerCase()) await ensureSuperAdmin(OWNER);
  if (envEmail) await ensureSuperAdmin(envEmail, envPw);
  if (!OWNER && !envEmail && !(await one('SELECT 1 FROM users LIMIT 1')))
    console.log('No users yet. Set SUPER_ADMIN_EMAIL in .env and restart: the super admin is created and their temporary password emailed.');
}
// the tenant that campuses with none go in (every campus from before tenants existed, and ones from provision/ files): St. Mary's, made once
const defaultOrg = async () =>
  (
    (await one("SELECT id FROM orgs WHERE code='SMRU'")) ||
    (await insert('orgs', { id: uid(), code: 'SMRU', name: UNIVERSITY, is_active: 1, created_at: now() }))
  ).id;
// ---------- start-up provisioning ----------
// provision/*.json (committed: campuses and services) and provision/*.private.json (git-ignored: staff and who serves what)
// are applied on every start. Each item is added once and remembered, so anything an admin later edits or removes in the
// app is left alone. Staff invites are held (Email → Delivery log → Resend) rather than sent automatically.
async function provision() {
  const dir = process.env.PROVISION_DIR || path.join(ROOT, 'provision');
  if (!fs.existsSync(dir)) return;
  const files = fs
    .readdirSync(dir)
    .filter(f => f.endsWith('.json'))
    .sort((a, b) => a.includes('.private.') - b.includes('.private.') || a.localeCompare(b));
  const row = await one("SELECT value FROM app_settings WHERE key='provision_applied'");
  const applied = new Set(row ? JSON.parse(row.value) : []),
    before = applied.size;
  for (const f of files) {
    let spec;
    try {
      spec = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    } catch (e) {
      console.error(`provision ${f}: unreadable (${e.message})`);
      continue;
    }
    const added = [],
      invites = [],
      step = async (key, label, fn) => {
        if (applied.has(key)) return;
        try {
          if ((await fn()) !== false) added.push(label);
          applied.add(key);
        } catch (e) {
          console.error(`provision ${f}: ${label}: ${e.message}`);
        }
      };
    // email connection (private files only): used only if this server has none yet, so the Email page stays in charge
    const m = spec.mail;
    if (m?.url && m?.key)
      await step('mail:connection', 'email connection', async () => {
        if (mailConfig(BASE).url) return false;
        if (!/^https:\/\/\S+$/.test(m.url) || String(m.key).length < 16) throw new Error('mail.url must be https and mail.key 16+ characters');
        await setSetting('pa_url', m.url);
        await setSetting('pa_key', String(m.key));
        await setSetting('mail_enabled', m.sending === false ? '0' : '1');
      });
    if (m?.base)
      await step('mail:base', 'public address for email links', async () => {
        if (getSettings().public_base_url) return false;
        if (!/^https?:\/\//i.test(m.base) || !cleanBase(m.base)) throw new Error('mail.base must be a plain web address that starts with http(s)://');
        await setSetting('public_base_url', cleanBase(m.base));
      });
    const code = String(spec.campus?.code || '').toUpperCase();
    if (!code) continue;
    let tn = await one('SELECT * FROM tenants WHERE code=?', code);
    if (!tn) {
      const c = spec.campus;
      if (!c.name || !/^[a-z0-9-]{2,30}$/.test(c.slug || '') || (await one('SELECT 1 FROM tenants WHERE slug=?', c.slug))) {
        console.error(`provision ${f}: campus ${code} is missing and its name/slug are unusable`);
        continue;
      }
      tn = await insert('tenants', {
        id: uid(),
        org_id: await defaultOrg(),
        code,
        name: c.name,
        slug: c.slug,
        timezone: 'Asia/Kolkata',
        show_provider_contact: 1,
        reopen_window_days: 7,
        is_active: 1,
      });
      for (const [p, h] of Object.entries(DEFAULT_HOURS))
        await insert('sla_policies', { id: uid(), tenant_id: tn.id, service_id: null, priority: p, target_hours: h });
      added.push(`campus ${code}`);
    }
    for (const s of spec.services || [])
      await step(`${code}:service:${s.code}`, `service ${s.code}`, async () => {
        if (!/^[A-Z0-9-]{2,12}$/.test(String(s.code)) || !s.name)
          throw new Error('code must be 2–12 capital letters or digits, and the name must be filled in');
        if (await one('SELECT 1 FROM services WHERE tenant_id=? AND code=?', tn.id, s.code)) return false;
        await insert('services', {
          id: uid(),
          tenant_id: tn.id,
          code: s.code,
          name: s.name,
          description: s.description || null,
          form_schema: JSON.stringify(cleanSchema(s.form_schema || {})),
          is_active: 1,
          sort_order: Number(s.sort_order) || 0,
          escalation_user_id: null,
        });
      });
    for (const p of spec.people || [])
      await step(`person:${String(p.email).toLowerCase()}`, `staff ${p.email}`, async () => {
        const email = String(p.email).trim();
        if (!/^\S+@\S+\.\S+$/.test(email) || !p.name || (await one('SELECT 1 FROM users WHERE lower(email)=lower(?)', email))) return false;
        const pw = tempPw(),
          u = await insert('users', {
            id: uid(),
            tenant_id: tn.id,
            name: String(p.name).trim(),
            email,
            phone: p.phone || null,
            role: 'provider',
            password_hash: hashPw(pw),
            is_active: 1,
            must_change_pw: 1,
          });
        invites.push([u, pw]);
      });
    const userId = async e =>
      e &&
      (
        await one(
          `SELECT id FROM users WHERE lower(email)=lower(?) AND is_active=1 AND ((role='provider' AND ${SAME_ORG('tenant_id')}) OR (role='tenant_admin' AND tenant_id=?))`,
          e,
          tn.id,
          tn.id,
        )
      )?.id;
    for (const [sc, a] of Object.entries(spec.assign || {})) {
      const svc = await one('SELECT * FROM services WHERE tenant_id=? AND code=?', tn.id, sc);
      if (!svc) continue;
      await step(`${code}:providers:${sc}`, `providers for ${sc}`, async () => {
        if (await one('SELECT 1 FROM service_members WHERE service_id=?', svc.id)) return false;
        const ids = [...new Set((await Promise.all((a.providers || []).slice(0, 2).map(userId))).filter(Boolean))];
        for (const id of ids) await insert('service_members', { id: uid(), tenant_id: tn.id, service_id: svc.id, user_id: id, created_at: now() });
        return ids.length > 0;
      });
      if (a.escalation)
        await step(`${code}:escalation:${sc}`, `escalation for ${sc}`, async () => {
          const id = await userId(a.escalation);
          if (svc.escalation_user_id || !id) return false;
          await run('UPDATE services SET escalation_user_id=? WHERE id=?', id, svc.id);
          await run('INSERT INTO service_escalations (service_id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING', svc.id, id);
        });
    }
    for (const [u, pw] of invites) await notify({ tenant_id: tn.id }, [u.email], 'invite', await staffVars(u, pw), { hold: true });
    if (added.length) {
      console.log(`provision ${f}: added ${added.join(', ')}`);
      await insert('audit_logs', {
        id: uid(),
        tenant_id: tn.id,
        actor_id: null,
        action: 'provision',
        entity: 'file',
        entity_id: f,
        meta: JSON.stringify({ added }),
        created_at: now(),
      });
    }
  }
  if (applied.size !== before)
    await run(
      "INSERT INTO app_settings (key, value) VALUES ('provision_applied', ?) ON CONFLICT (key) DO UPDATE SET value=excluded.value",
      JSON.stringify([...applied]),
    );
}
// Campuses with no tenant yet (every campus before tenants existed) go in one tenant, St. Mary's, made once; before the
// provision/ files run, so the people they assign are found on their campus. A campus made in the app always names its tenant.
if (await one('SELECT 1 FROM tenants WHERE org_id IS NULL LIMIT 1')) await run('UPDATE tenants SET org_id=? WHERE org_id IS NULL', await defaultOrg());
await provision();
// One time: the campus's FOOD service (set up as a Location form) becomes a Food service, so tapping it offers
// Share feedback / Report a problem. Only where the campus has no Food service yet; remembered, so an admin's later change stays.
// One time: the super admin account shown as "Digital Services" in emails becomes "ONE DESK"
if (getSettings().migr_onedesk_name_v1 !== '1') {
  await run("UPDATE users SET name='ONE DESK' WHERE role='super_admin' AND name='Digital Services'");
  await setSetting('migr_onedesk_name_v1', '1');
}
// One time: email templates an admin saved before the joined timeline existed get the "Latest updates" block where the standard text now has it
if (getSettings().migr_timeline_v1 !== '1') {
  let saved = {};
  try {
    saved = JSON.parse(getSettings().mail_templates || '{}') || {};
  } catch {
    saved = {};
  }
  let n = 0;
  for (const k of ['status_in_progress', 'status_rejected', 'queue_landed', 'transferred_requestor', 'escalated_requestor']) {
    const t = saved[k];
    if (typeof t?.body !== 'string' || t.body.includes('{{timeline}}')) continue;
    t.body = t.body.includes('\n{{ticket_details}}') ? t.body.replace('\n{{ticket_details}}', '\n{{timeline}}\n{{ticket_details}}') : `${t.body}\n{{timeline}}`;
    n++;
  }
  if (n) {
    await setSetting('mail_templates', JSON.stringify(saved));
    console.log(`"Latest updates" added to ${n} saved email template${n === 1 ? '' : 's'}.`);
  }
  await setSetting('migr_timeline_v1', '1');
}
// A campus whose time zone the server does not know (saved before zones were checked) runs on India time, and says so once
for (const tn of await all('SELECT id, code, timezone FROM tenants'))
  if (tn.timezone && !tzOk(tn.timezone)) {
    console.log(`Campus ${tn.code}: unknown time zone "${tn.timezone}", using Asia/Kolkata.`);
    await run("UPDATE tenants SET timezone='Asia/Kolkata' WHERE id=?", tn.id);
  }
// One time: wording fixes for email templates an admin saved earlier (the standard texts already have them)
if (getSettings().migr_mailtext_v2 !== '1') {
  let saved = {};
  try {
    saved = JSON.parse(getSettings().mail_templates || '{}') || {};
  } catch {
    saved = {};
  }
  let n = 0;
  const fix = (k, fn) => {
    const t = saved[k];
    if (typeof t?.body !== 'string') return;
    const b = fn(t.body);
    if (b !== t.body) {
      t.body = b;
      n++;
    }
  };
  // the provider's note in its highlighted box, like the other emails to requesters
  for (const k of ['transferred_requestor', 'reopen_accepted', 'reopen_declined'])
    fix(k, b =>
      b
        .split('\n')
        .map(l => (l.trim() === '{{note}}' ? '> {{note}}' : l))
        .join('\n'),
    );
  // the reopen offer once: the progress section already says it
  fix('status_closed', b => (b.includes('{{progress}}') ? b.replace('\nStill not fixed? You can ask to reopen it within {{reopen_days}} days.', '') : b));
  // "How it works" by role, and how long a temporary password works
  fix('invite', b => b.replace(HOW_IT_WORKS.provider, '{{how_it_works}}'));
  fix('invite', b =>
    b.includes('14 days')
      ? b
      : b.replace(
          'You will be asked to choose your own password the first time you sign in.',
          'You will be asked to choose your own password the first time you sign in. The temporary password works for 14 days.',
        ),
  );
  fix('password_reset', b =>
    b.includes('14 days')
      ? b
      : b.replace(
          'You will be asked to choose a new password when you sign in.',
          'It works for 14 days. You will be asked to choose a new password when you sign in.',
        ),
  );
  if (n) {
    await setSetting('mail_templates', JSON.stringify(saved));
    console.log(`Wording brought up to date in ${n} saved email template${n === 1 ? '' : 's'}.`);
  }
  await setSetting('migr_mailtext_v2', '1');
}
// One time: changes to the mail connection and to email wording were logged under whichever campus was selected. They belong
// to no campus, and the log never holds the flow's address.
if (getSettings().migr_audit_all_v1 !== '1') {
  for (const a of await all("SELECT id, meta FROM audit_logs WHERE action='mail.config' AND meta LIKE '%\"url\"%'")) {
    try {
      const m = JSON.parse(a.meta || '{}');
      if (m.url !== undefined) {
        m.url = '(changed)';
        await run('UPDATE audit_logs SET meta=? WHERE id=?', JSON.stringify(m), a.id);
      }
    } catch {
      /* not JSON: leave it */
    }
  }
  await run("UPDATE audit_logs SET tenant_id=NULL WHERE action IN ('mail.config','mail.template','merge.mode')");
  await setSetting('migr_audit_all_v1', '1');
}
// One time: the old rule also matched a requester by phone number, so two people who typed the same number became one record
// (the second one's name and email on the first one's tickets). Each such ticket goes back to a record of the person who raised it.
if (getSettings().migr_requestors_v1 !== '1') {
  let n = 0;
  try {
    for (const x of await all(`SELECT t.id, t.tenant_id, tr.id tr_id, tr.name, tr.contact, r.requestor_type FROM tickets t JOIN ticket_requestors tr ON tr.ticket_id=t.id AND tr.is_first=1 AND tr.detached_at IS NULL
      JOIN requestors r ON r.id=t.requestor_id WHERE tr.contact LIKE '%@%' AND lower(tr.contact)<>lower(coalesce(r.email,''))`)) {
      const email = String(x.contact).trim().toLowerCase();
      const own =
        (await one('SELECT id FROM requestors WHERE tenant_id=? AND lower(email)=?', x.tenant_id, email)) ||
        (await insert('requestors', { id: uid(), tenant_id: x.tenant_id, name: x.name, email, phone: null, requestor_type: x.requestor_type }));
      await run('UPDATE tickets SET requestor_id=? WHERE id=?', own.id, x.id);
      await run('UPDATE ticket_requestors SET requestor_id=? WHERE id=?', own.id, x.tr_id);
      n++;
    }
    if (n)
      console.log(
        `${n} ticket${n === 1 ? ' was' : 's were'} given back to the record of the person who raised ${n === 1 ? 'it' : 'them'} (two people had shared one record through the same phone number).`,
      );
  } catch (e) {
    console.error('Requester records check skipped:', e.message);
  }
  await setSetting('migr_requestors_v1', '1');
}
// One time: emails sent before passwords were masked. A copy that was handed over, or whose password no longer works, loses it.
if (getSettings().migr_mask_pw_v1 !== '1') {
  const dots = '••••••',
    line = /^(.*password:[ \t]*)(\S.*)$/gim,
    cell = /(password:<\/span>\s*<b[^>]*>)([^<]*)(<\/b>)/gi;
  const old =
    await all(`SELECT n.id, n.body, n.html, n.text_body FROM notifications n WHERE n.template_key IN ('invite','password_reset','password_forgot','password_changed') AND n.secret IS NULL
    AND (n.status='sent' OR n.template_key IN ('password_forgot','password_changed')
      OR NOT EXISTS (SELECT 1 FROM users u WHERE lower(u.email)=lower(n.recipient) AND u.is_active=1 AND u.must_change_pw=1))`);
  let n = 0;
  for (const m of old) {
    const body = String(m.body || '').replace(line, `$1${dots}`),
      html = m.html && m.html.replace(cell, `$1${dots}$3`),
      text_body = m.text_body && m.text_body.replace(line, `$1${dots}`);
    if (body !== m.body || html !== m.html || text_body !== m.text_body) {
      await run('UPDATE notifications SET body=?, html=?, text_body=? WHERE id=?', body, html, text_body, m.id);
      n++;
    }
  }
  if (n) console.log(`Passwords masked in ${n} stored email${n === 1 ? '' : 's'} that had already gone out.`);
  await setSetting('migr_mask_pw_v1', '1');
}
// One time (again): a team coded FOOD whose form had no type at all was missed the first time; a form that is not readable is skipped, never fatal
if (getSettings().migr_food_type_v2 !== '1') {
  try {
    const typeOf = x => {
        try {
          return JSON.parse(x.form_schema || '{}')?.form_type || '';
        } catch {
          return null;
        }
      },
      ranBefore = getSettings().migr_food_type_v1 === '1';
    const svcs = await all('SELECT id, tenant_id, code, form_schema FROM services');
    for (const x of svcs.filter(v => String(v.code || '').toUpperCase() === 'FOOD')) {
      const ft = typeOf(x);
      if (ft === null || ft === 'food' || (ranBefore && ft !== '') || svcs.some(o => o.tenant_id === x.tenant_id && typeOf(o) === 'food')) continue; // ranBefore: only what the first run missed
      await run(
        'UPDATE services SET form_schema=? WHERE id=?',
        JSON.stringify({ ...JSON.parse(x.form_schema || '{}'), form_type: 'food', icon: 'utensils' }),
        x.id,
      );
      console.log('Food service switched to the Food form (Share feedback / Report a problem).');
    }
    await setSetting('migr_food_type_v1', '1');
  } catch (e) {
    console.error('Food form check skipped:', e.message);
  }
  await setSetting('migr_food_type_v2', '1');
}
// a reminder: the private note stays out of the subject (subjects show in the Email log), and the "what happens next" words written for requesters are left out
if (getSettings().migr_reminder_v1 !== '1') {
  let saved = {};
  try {
    saved = JSON.parse(getSettings().mail_templates || '{}') || {};
  } catch {
    saved = {};
  }
  const t = saved.reminder;
  let n = 0;
  if (t?.subject === '[{{ticket_no}}] Reminder: {{note}}') {
    t.subject = '[{{ticket_no}}] Reminder: {{subject}}';
    n++;
  }
  if (typeof t?.body === 'string') {
    const b = t.body
      .split('\n')
      .map(l => (l.trim() === '{{progress}}' ? 'Status: {{status}}' : l.trim() === '{{note}}' ? '> {{note}}' : l))
      .join('\n');
    if (b !== t.body) {
      t.body = b;
      n++;
    }
  }
  if (n) {
    await setSetting('mail_templates', JSON.stringify(saved));
    console.log('Wording brought up to date in the saved reminder email.');
  }
  await setSetting('migr_reminder_v1', '1');
}

const server = app.listen(PORT, process.env.HOST, () => console.log(`ONE Desk on http://${process.env.HOST || 'localhost'}:${PORT}`));
// HEIC photos stored before uploads were converted: turn them into JPEG once, in the background
(async () => {
  for (const a of await all(
    "SELECT * FROM attachments WHERE mime_type IN ('image/heic','image/heif') OR lower(file_name) LIKE '%.heic' OR lower(file_name) LIKE '%.heif'",
  )) {
    try {
      const file = path.join(UPLOAD_DIR, a.storage_key);
      if (!fs.existsSync(file)) continue;
      const buf = fs.readFileSync(file),
        kind = kindOf(buf),
        base = a.file_name.replace(/\.[a-z0-9]{2,5}$/i, '');
      if (kind !== 'heic') {
        // named .heic but really another picture: just put the record right
        if (MIME[kind]) await run('UPDATE attachments SET mime_type=?, file_name=? WHERE id=?', MIME[kind], `${base}.${kind === 'jpeg' ? 'jpg' : kind}`, a.id);
        continue;
      }
      const jpg = await heicToJpeg(buf),
        key = crypto.randomBytes(18).toString('hex') + '.jpg';
      fs.writeFileSync(path.join(UPLOAD_DIR, key), jpg);
      await run('UPDATE attachments SET storage_key=?, mime_type=?, file_name=?, size_bytes=? WHERE id=?', key, 'image/jpeg', `${base}.jpg`, jpg.length, a.id);
      fs.rmSync(file);
      console.log(`photo ${a.file_name}: turned from HEIC into JPEG`);
    } catch (e) {
      console.error(`photo ${a.file_name}: ${e.message}`);
    }
  }
})().catch(e => console.error('photo conversion', e.message));
// pm2 stop / restart send SIGTERM: finish in-flight requests, then close the Postgres pool
for (const sig of ['SIGTERM', 'SIGINT'])
  process.on(sig, () => {
    if (closing) return;
    closing = true;
    console.log(`${sig}: shutting down`);
    const idle = async () => {
      for (let i = 0; i < 60 && jobsRunning > 0; i++) await new Promise(r => setTimeout(r, 100));
    }; // let the running minute job finish (up to 6 s)
    server.close(() =>
      idle()
        .then(() => pool.end())
        .finally(() => process.exit(0)),
    );
    setTimeout(() => process.exit(1), 8000).unref();
  });
// A promise nobody waited for that fails must not take the whole desk down: it is logged, and the server carries on
process.on('unhandledRejection', e => console.error('unhandled rejection:', e?.stack || e));
