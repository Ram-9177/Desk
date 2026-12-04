import { uid, now, insert } from '../db.js';
import { isEmail } from '../../public/shared.js';

// ---------- helpers ----------
export class HttpErr extends Error {
  constructor(status, code, message, details) {
    super(message);
    Object.assign(this, { status, code, details });
  }
}
export const bad = (m, d) => new HttpErr(400, 'VALIDATION', m, d);
export const notFound = () => new HttpErr(404, 'NOT_FOUND', 'Not found');
export const forbid = () => new HttpErr(403, 'FORBIDDEN', 'Forbidden');
export const wrap = fn => (req, res, next) => {
  try {
    const r = fn(req, res);
    if (r instanceof Promise) r.then(v => v !== undefined && res.json({ data: v }), next);
    else if (r !== undefined) res.json({ data: r });
  } catch (e) {
    next(e);
  }
};
// async middleware / raw handlers: send rejections to the error handler (Express 4 does not)
export const mw = fn => (req, res, next) => fn(req, res, next).catch(next);
export const audit = async (req, action, entity, entity_id, meta = {}) =>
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
export let closing = false,
  jobsRunning = 0;
// shutdown (in server.js) sets this; an imported binding can't be assigned from another file
export const startClosing = () => {
  closing = true;
};
export const job = (name, fn) => async () => {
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
export const req_ = (v, m) => {
  if (v === undefined || v === null || String(v).trim() === '') throw bad(m);
  return v;
};
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// A change to a setting of the whole installation (the mail connection, email wording, how duplicates merge): it belongs to no
// campus, so it is kept apart from every campus's own log (only super admins see it).
export const auditAll = (req, ...a) => audit({ user: req.user }, ...a);
export const tzOk = tz => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: String(tz) });
    return typeof tz === 'string' && tz.trim() !== '';
  } catch {
    return false;
  }
};
// The one address an email goes to: trimmed and lower-cased once; '' when it is not exactly one address.
export const oneEmail = raw => {
  const e = String(raw ?? '')
    .trim()
    .toLowerCase();
  return isEmail(e) ? e : '';
};
// Text that must stay on one line (a name, a subject): control characters and line breaks become a space.
export const oneLine = (raw, max) =>
  String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
