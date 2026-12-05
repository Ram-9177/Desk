import crypto from 'node:crypto';
import { one, SAME_ORG, all } from '../db.js';
import { ADMIN_FEATURES, canUse } from '../../public/shared.js';
import { SECRET, verify } from './app.js';
import { HttpErr, bad, forbid, mw } from './http.js';

// JWT HS256 (minimal)
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const sign = p => {
  const h = b64({ alg: 'HS256', typ: 'JWT' }),
    b = b64({ ...p, exp: Date.now() / 1000 + 12 * 3600 });
  return `${h}.${b}.${crypto.createHmac('sha256', SECRET).update(`${h}.${b}`).digest('base64url')}`;
};

// in-memory rate limiter
const hits = new Map();
export function limit(key, max, ms = 3600e3) {
  key = String(key).slice(0, 200); // never keep more than a line per key, whatever was typed
  const t = Date.now(),
    arr = (hits.get(key) || []).filter(x => t - x < ms);
  if (arr.length >= max) throw new HttpErr(429, 'RATE_LIMIT', 'Too many requests, try again later');
  arr.push(t);
  hits.set(key, arr);
}
// wrong tries (a password): looked at before the check, counted only when the try was wrong
export const tooMany = (key, max, ms = 900e3) => (hits.get(String(key).slice(0, 200)) || []).filter(x => Date.now() - x < ms).length >= max;
export const strike = key => {
  key = String(key).slice(0, 200);
  const arr = hits.get(key) || [];
  arr.push(Date.now());
  hits.set(key, arr.slice(-50));
};
// for counters: past the limit the hit is simply not counted (the page must not break)
export const allow = (key, max, ms) => {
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
export const tokenFor = u => sign({ sub: u.id, role: u.role, tid: u.tenant_id, v: u.token_v || 0 });
export const auth = mw(async (req, _res, next) => {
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
export const needTenant = mw(async (req, _r, next) =>
  next(req.tenantId && (await one('SELECT 1 FROM tenants WHERE id=?', req.tenantId)) ? undefined : bad('Pick a campus first')),
);
export const role =
  (...r) =>
  (req, _r, next) =>
    next(r.includes(req.user.role) ? undefined : forbid());
export const isAdmin = u => u.role !== 'provider';
// a campus-admin feature (People → Edit → Features): the super admin always may; a campus admin unless it was turned off for them
const featureName = k => ADMIN_FEATURES.find(f => f[0] === k)?.[1] || k;
const noFeature = k => new HttpErr(403, 'FORBIDDEN', `${featureName(k)} is turned off for your account. Ask the super admin if you need it.`);
export const may = k => (req, _r, next) => next(canUse(req.user, k) ? undefined : req.user.role === 'provider' ? forbid() : noFeature(k));
// for routes that providers also use: a campus admin without the feature is stopped, providers carry on
export const adminMay = (req, k) => {
  if (req.user.role === 'tenant_admin' && !canUse(req.user, k)) throw noFeature(k);
};
// the campuses a person works on: their home campus first, then every campus where they are on a team, an escalation
// person, a lead caller, canteen staff, a mailbox officer or have an Accounts role (a provider may be put on any campus of their tenant)
export const workOf = async u => {
  if (!u.tenant_id) return [];
  const rows = await all(
    `SELECT tenant_id id FROM service_members WHERE user_id=? UNION SELECT s.tenant_id FROM service_escalations e JOIN services s ON s.id=e.service_id WHERE e.user_id=?
    UNION SELECT tenant_id FROM lead_callers WHERE user_id=? UNION SELECT tenant_id FROM canteen_managers WHERE user_id=?
    UNION SELECT tenant_id FROM accounts_members WHERE user_id=?
    UNION SELECT c.tenant_id FROM mail.mailbox_officers o JOIN mail.channels c ON c.id=o.channel_id WHERE o.user_id=? OR o.backup_user_id=?`,
    u.id,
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
export const myServiceIds = async (u, tenantId) =>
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
      ).map(r => r.id);
export const tempPw = () => crypto.randomBytes(6).toString('base64url').replace(/[-_]/g, 'x') + Math.floor(10 + Math.random() * 90);
export const OWNER = String(process.env.OWNER_EMAIL ?? 'sriram@smru.edu.in')
  .trim()
  .toLowerCase();
