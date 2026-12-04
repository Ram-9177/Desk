import crypto from 'node:crypto';
import { all, now, one } from '../../db.js';
import { LEAD_STATUS, OPEN, SOURCES, json, lateOf, leadRef, phoneText } from './core.js';
import { dateStart, localDay } from '../../lib/sla.js';
import { HttpErr, bad, base, notFound, tenantRow } from './ctx.js';

export const forbid = (m = 'Only the tele-callers and campus admins can do this') => new HttpErr(403, 'FORBIDDEN', m);
export const linkOf = tn => `${base()}/api/leads/in/${tn.slug}`;
export const newKey = () => crypto.randomBytes(24).toString('base64url');

// ---------- who may do what ----------
export async function access(req) {
  const u = req.user,
    tid = req.tenantId;
  if (!tid) return { tenant: null };
  const tn = await tenantRow(tid),
    admin = u.role !== 'provider';
  const caller = u.role === 'provider' && !!(await one('SELECT 1 FROM lead_callers WHERE tenant_id=? AND user_id=?', tid, u.id));
  return { tenant: tn, admin, caller, on: !!tn?.leads_on, use: !!tn?.leads_on && (admin || caller) };
}
export const need = async req => {
  const a = await access(req);
  if (!a.tenant) throw bad('Pick a campus first');
  if (!a.use) throw forbid(a.admin ? 'Switch Leads on first (Leads → Set up)' : undefined);
  return a;
};
export const needAdmin = async req => {
  const a = await access(req);
  if (!a.tenant) throw bad('Pick a campus first');
  if (!a.admin) throw forbid('Only campus admins can do this');
  return a;
};
export const namesOf = async ids => {
  ids = [...new Set(ids.filter(Boolean))];
  return ids.length ? Object.fromEntries((await all('SELECT id, name FROM users WHERE id = ANY(?::text[])', ids)).map(u => [u.id, u.name])) : {};
};
export const pub = (l, names = {}, t = now()) => ({
  id: l.id,
  no: l.lead_no,
  ref: leadRef(l.lead_no),
  name: l.name || '',
  phone: l.phone,
  phone_text: phoneText(l.phone),
  email: l.email || '',
  course: l.course || '',
  city: l.city || '',
  message: l.message || '',
  source: l.source,
  source_text: SOURCES[l.source] || l.source,
  extra: json(l.extra),
  status: l.status,
  status_text: LEAD_STATUS[l.status],
  open: OPEN.includes(l.status),
  assigned_to: l.assigned_to,
  caller: names[l.assigned_to] || null,
  due_at: l.due_at,
  next_call_at: l.next_call_at,
  attempts: l.attempts || 0,
  first_call_at: l.first_call_at,
  last_call_at: l.last_call_at,
  last_message_at: l.last_message_at,
  unread: !!l.unread,
  created_at: l.created_at,
  closed_at: l.closed_at,
  close_reason: l.close_reason,
  late: lateOf(l, t),
});
// a lead this person may see: admins every lead on the campus; a tele-caller their own and the ones nobody has yet
export const leadFor = async (req, a) => {
  const l = await one('SELECT * FROM leads WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
  if (!l) throw notFound();
  if (!a.admin && l.assigned_to && l.assigned_to !== req.user.id) throw forbid('This lead is with another tele-caller');
  return l;
};
export const isoIn = (v, what) => {
  const t = Date.parse(v);
  if (!Number.isFinite(t)) throw bad(`Pick ${what}`);
  if (t < Date.now() - 5 * 6e4) throw bad('The next call must be in the future');
  if (t > Date.now() + 366 * 864e5) throw bad('Pick a time within a year');
  return new Date(t).toISOString();
};
export const dayStr = (tz, d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'Asia/Kolkata' }).format(d);
export const range = (tn, q, days = 30) => {
  const tz = tn.timezone || 'Asia/Kolkata',
    today = dayStr(tz),
    ok = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
  const to = ok(q.to) ? q.to : today,
    from = ok(q.from) ? q.from : dayStr(tz, new Date(Date.parse(dateStart(tz, to)) - (days - 1) * 864e5 + 12 * 3600e3));
  if (from > to) throw bad('The start date is after the end date');
  return { from, to, start: dateStart(tz, from), end: localDay(tz, dateStart(tz, to)).next, tz };
};
