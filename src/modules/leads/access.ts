// Who may do what in Leads, and how a lead looks to the screens.
import crypto from 'node:crypto';
import type { Request } from 'express';
import { knex, now } from '../../lib/knex.ts';
import { dateStart, localDay } from '../../lib/sla.ts';
import { LEAD_STATUS, OPEN, SOURCES, json, lateOf, leadRef, phoneText } from './core.ts';
import { ctx } from './ctx.ts';
import type { Lead, Tenant } from './types.ts';

export const forbid = (m = 'Only the tele-callers and campus admins can do this') => new ctx.HttpErr(403, 'FORBIDDEN', m);
export const linkOf = (tn: Tenant) => `${ctx.base()}/api/leads/in/${tn.slug}`;
export const newKey = () => crypto.randomBytes(24).toString('base64url');

// ---------- who may do what ----------
// admin: a campus admin or the super admin (every lead of the campus); caller: a service provider picked as a tele-caller
export interface Access {
  tenant: Tenant | null;
  admin?: boolean;
  caller?: boolean;
  on?: boolean;
  use?: boolean;
}
export type Ready = Required<Access> & { tenant: Tenant };
export async function access(req: Request): Promise<Access> {
  const u = req.user,
    tid = req.tenantId;
  if (!tid) return { tenant: null };
  const tn = (await ctx.tenantRow(tid)) || null,
    admin = u.role !== 'provider';
  const caller = u.role === 'provider' && !!(await knex('lead_callers').where({ tenant_id: tid, user_id: u.id }).first('user_id'));
  return { tenant: tn, admin, caller, on: !!tn?.leads_on, use: !!tn?.leads_on && (admin || caller) };
}
export const need = async (req: Request): Promise<Ready> => {
  const a = await access(req);
  if (!a.tenant) throw ctx.bad('Pick a campus first');
  if (!a.use) throw forbid(a.admin ? 'Switch Leads on first (Leads → Set up)' : undefined);
  return a as Ready;
};
export const needAdmin = async (req: Request): Promise<Ready> => {
  const a = await access(req);
  if (!a.tenant) throw ctx.bad('Pick a campus first');
  if (!a.admin) throw forbid('Only campus admins can do this');
  return a as Ready;
};
export const namesOf = async (ids: (string | null)[]): Promise<Record<string, string>> => {
  const list = [...new Set(ids.filter((x): x is string => !!x))];
  return list.length ? Object.fromEntries((await knex('users').whereIn('id', list).select('id', 'name')).map(u => [u.id, u.name])) : {};
};
export const pub = (l: Lead, names: Record<string, string> = {}, t = now()) => ({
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
  caller: (l.assigned_to && names[l.assigned_to]) || null,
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
export type PubLead = ReturnType<typeof pub>;
// a lead this person may see: admins every lead on the campus; a tele-caller their own and the ones nobody has yet
export const leadFor = async (req: Request, a: Ready): Promise<Lead> => {
  const l: Lead | undefined = await knex('leads').where({ id: req.params.id, tenant_id: req.tenantId }).first();
  if (!l) throw ctx.notFound();
  if (!a.admin && l.assigned_to && l.assigned_to !== req.user.id) throw forbid('This lead is with another tele-caller');
  return l;
};
// a time for the next call: in the future, within a year
export const isoIn = (v: string, what: string) => {
  const t = Date.parse(v);
  if (!Number.isFinite(t)) throw ctx.bad(`Pick ${what}`);
  if (t < Date.now() - 5 * 6e4) throw ctx.bad('The next call must be in the future');
  if (t > Date.now() + 366 * 864e5) throw ctx.bad('Pick a time within a year');
  return new Date(t).toISOString();
};
export const dayStr = (tz: string | null | undefined, d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'Asia/Kolkata' }).format(d);
// a period of whole local days (from, to as YYYY-MM-DD); the last `days` days when not given
export const range = (tn: Tenant, q: Record<string, unknown>, days = 30) => {
  const tz = tn.timezone || 'Asia/Kolkata',
    today = dayStr(tz),
    ok = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
  const to = ok(q.to) ? q.to : today,
    from = ok(q.from) ? q.from : dayStr(tz, new Date(Date.parse(dateStart(tz, to)) - (days - 1) * 864e5 + 12 * 3600e3));
  if (from > to) throw ctx.bad('The start date is after the end date');
  return { from, to, start: dateStart(tz, from) as string, end: localDay(tz, dateStart(tz, to)).next as string, tz };
};
