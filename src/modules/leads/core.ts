// Leads: enquiries that come in on the campus WhatsApp bot, for tele-callers to call back.
// The WhatsApp bot (WATI, Interakt, AiSensy, Gupshup, Twilio, Meta's own WhatsApp Cloud API or any other) sends each lead
// to the campus's leads link with the campus's leads key. The lead lands on a tele-caller's "To call" list; the tele-caller
// calls, logs what happened and sets the next call. Old leads come in once from a spreadsheet (CSV) exported from the bot.
// A campus admin (or the super admin) switches Leads on, picks the tele-callers (desk providers), imports old leads and
// sees the reports. Tele-callers in no ticket team open straight on Leads and are not ranked in the desk's points.
// This file: the tables, the rules and the intake engine. Reading what bots send is in reading.ts.
import crypto from 'node:crypto';
import { knex, now, sameOrg, uid, type Db } from '../../lib/knex.ts';
import { addWorking, calendar } from '../../lib/sla.ts';
import { MAX_EXTRA, normPhone, str } from './reading.ts';
import type { Cfg, Item, Lead, Person, Source, Status, Tenant } from './types.ts';

export * from './reading.ts';

await knex.raw(`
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

export const LEAD_STATUS: Record<Status, string> = {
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
} as const;
export const LOST_REASONS = ['Fees too high', 'Joined somewhere else', 'Course not offered', 'Only asking for information', 'Too far / location', 'Other'];
export const OPEN: Status[] = ['new', 'trying', 'callback', 'interested'],
  CLOSED: Status[] = ['won', 'lost', 'invalid'];
export const SOURCES: Record<Source, string> = { whatsapp: 'WhatsApp', import: 'Imported', manual: 'Added by hand' };
const CFG: Cfg = { first_call_min: 60, retry_min: 120, country_code: '91', app_secret: '' }; // first call within 60 working minutes; no answer: try again 2 working hours later
export const MAX_BATCH = 500,
  MAX_IMPORT = 5000,
  MAX_CALLERS = 50;
export const cfgOf = (tn: Pick<Tenant, 'leads_cfg'>): Cfg => {
  try {
    return { ...CFG, ...JSON.parse(tn.leads_cfg || '{}') };
  } catch {
    return { ...CFG };
  }
};
export const json = (v: string | null | undefined): Record<string, string> => {
  try {
    return JSON.parse(v || '{}') || {};
  } catch {
    return {};
  }
};
const sha = (v: string) => crypto.createHash('sha256').update(String(v)).digest();
export const sameKey = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && crypto.timingSafeEqual(sha(a), sha(b)); // equal-length digests: no length leak
export const leadRef = (n: number) => 'L' + String(n).padStart(4, '0');

// ---------- the leads engine ----------
export const dueFrom = (tn: Tenant, iso: string, minutes: number): string => {
  try {
    return addWorking(calendar(tn), iso, minutes);
  } catch {
    return new Date(Date.parse(iso) + minutes * 6e4).toISOString();
  }
};
// late: a new lead past its first-call time, or an open one more than an hour past its next call
export const lateOf = (l: Pick<Lead, 'status' | 'due_at' | 'next_call_at'>, t = now()) =>
  l.status === 'new'
    ? !!l.due_at && l.due_at < t
    : OPEN.includes(l.status) && !!l.next_call_at && l.next_call_at < new Date(Date.parse(t) - 3600e3).toISOString();
// open leads only (the status column)
export const isOpen = (col = 'status') => [`?? IN ('new','trying','callback','interested')`, [col]] as [string, string[]];

// the tele-callers of a campus who can take leads (active service providers)
export const callersOf = (db: Db, tid: string) =>
  db('lead_callers as c')
    .join('users as u', j => j.on('u.id', 'c.user_id').andOn('u.is_active', db.raw('1')))
    .where('c.tenant_id', tid);
// the tele-caller with the fewest open leads (then the one who got a lead longest ago)
export async function pickCaller(db: Db, tid: string, except: string[] = []): Promise<Person | undefined> {
  return db('lead_callers as c')
    .join('users as u', j => j.on('u.id', 'c.user_id').andOn('u.is_active', db.raw('1')).andOn('u.role', db.raw("'provider'")))
    .whereRaw(...sameOrg('u.tenant_id', tid))
    .where('c.tenant_id', tid)
    .whereNotIn('u.id', except)
    .select('u.id', 'u.name')
    .orderByRaw(
      `(SELECT count(*) FROM leads l WHERE l.tenant_id=c.tenant_id AND l.assigned_to=u.id AND l.status IN ('new','trying','callback','interested')),
       (SELECT max(assigned_at) FROM leads l WHERE l.tenant_id=c.tenant_id AND l.assigned_to=u.id) NULLS FIRST, u.name`,
    )
    .first();
}
export interface EventIn {
  outcome?: string | null;
  body?: string | null;
  actor?: Partial<Person> | null;
  ext?: string | null;
  next?: string | null;
  at?: string;
}
export const event = (db: Db, l: Pick<Lead, 'id' | 'tenant_id'>, kind: string, f: EventIn = {}) =>
  db('lead_events').insert({
    id: uid(),
    tenant_id: l.tenant_id,
    lead_id: l.id,
    kind,
    outcome: f.outcome || null,
    body: f.body || null,
    actor_id: f.actor?.id || null,
    actor_name: f.actor?.name || null,
    ext_id: f.ext || null,
    next_call_at: f.next || null,
    created_at: f.at || now(),
  });

export type IntakeResult =
  | { result: 'skipped'; why: string; lead?: undefined }
  | { result: 'duplicate'; lead?: undefined; why?: undefined }
  | { result: 'created' | 'added' | 'merged' | 'reopened'; lead: Lead; why?: undefined };
// one lead from the bot, an import or a tele-caller: the same phone number is the same person (their open lead gets the message).
// `caller`: who gets a new lead (undefined: the tele-caller with the fewest open leads; null: nobody, the pool).
export async function intake(
  db: Db,
  tn: Tenant,
  it: Item,
  { source = 'whatsapp', caller, actor }: { source?: Source; caller?: Person | null; actor?: Person } = {},
): Promise<IntakeResult> {
  const cfg = cfgOf(tn),
    phone = normPhone(it.phone, cfg.country_code);
  if (!phone) return { result: 'skipped', why: it.phone ? `"${str(it.phone, 30)}" is not a phone number` : 'no phone number' };
  return db.transaction(async trx => {
    await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', ['leads:' + tn.id]); // one intake at a time per campus: no twin leads, no twin numbers
    const ext = it.id ? `${source}:${it.id}` : null,
      t = now(),
      when = source === 'import' && it.at ? it.at : t;
    if (ext && (await trx('lead_events').where({ tenant_id: tn.id, ext_id: ext }).first('id'))) return { result: 'duplicate' }; // the bot sent the same message twice
    const ex: Lead | undefined = await trx('leads')
      .where({ tenant_id: tn.id, phone })
      .orderByRaw(`(status IN ('new','trying','callback','interested')) DESC, created_at DESC`)
      .first();
    if (ex) {
      const fill: Partial<Record<'name' | 'email' | 'course' | 'city', string>> = {};
      for (const k of ['name', 'email', 'course', 'city'] as const) if (!ex[k] && it[k]) fill[k] = it[k];
      const extra = { ...json(ex.extra) };
      for (const [k, v] of Object.entries(it.extra || {})) if (Object.keys(extra).length < MAX_EXTRA || k in extra) extra[k] = v;
      const reopen = (ex.status === 'lost' || ex.status === 'invalid') && source !== 'import'; // they wrote again: worth another call
      let to = ex.assigned_to;
      if (reopen && to && !(await callersOf(trx, tn.id).where('c.user_id', to).first('u.id')))
        to = (caller !== undefined ? caller : await pickCaller(trx, tn.id))?.id || null;
      await trx('leads')
        .where({ id: ex.id })
        .update({
          name: fill.name ?? ex.name,
          email: fill.email ?? ex.email,
          course: fill.course ?? ex.course,
          city: fill.city ?? ex.city,
          extra: JSON.stringify(extra),
          message: trx.raw(`coalesce(nullif(message,''), ?)`, [it.message || null]),
          last_message_at: trx.raw(`greatest(coalesce(last_message_at,''), ?)`, [when]),
          unread: source === 'whatsapp' ? 1 : ex.unread,
          updated_at: t,
          ...(reopen
            ? {
                status: 'new',
                due_at: dueFrom(tn, t, cfg.first_call_min),
                next_call_at: null,
                closed_at: null,
                closed_by: null,
                close_reason: null,
                assigned_to: to,
                assigned_at: trx.raw('coalesce(?, assigned_at)', [to && to !== ex.assigned_to ? t : null]),
              }
            : {}),
        });
      await event(trx, ex, 'message', {
        body: it.message || { import: 'Imported again', manual: 'Added again by hand', whatsapp: '' }[source] || 'Wrote again on WhatsApp',
        ext,
        at: when,
        actor,
        outcome: source,
      });
      if (reopen) await event(trx, ex, 'reopened', { body: `Wrote again after being closed as "${LEAD_STATUS[ex.status]}"` });
      return { result: reopen ? 'reopened' : source === 'import' ? 'merged' : 'added', lead: (await trx('leads').where({ id: ex.id }).first()) as Lead };
    }
    const no = ((await trx('leads').where({ tenant_id: tn.id }).first(trx.raw('coalesce(max(lead_no),0)+1 AS n'))) as { n: number }).n,
      c = caller !== undefined ? caller : await pickCaller(trx, tn.id);
    const l: Lead = {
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
      next_call_at: null,
      attempts: 0,
      first_call_at: null,
      last_call_at: null,
      last_message_at: source === 'manual' ? null : when,
      unread: 0,
      closed_at: null,
      closed_by: null,
      close_reason: null,
      created_at: when,
      updated_at: t,
    };
    await trx('leads').insert(l);
    await event(trx, l, 'created', { body: it.message || null, ext, at: when, actor, outcome: source });
    if (c) await event(trx, l, 'assigned', { body: `Given to ${c.name}` });
    return { result: 'created', lead: l };
  });
}
// a tele-caller left (removed from Leads, deactivated, no longer a provider): their open leads go to the others
export async function moveLeadsOf(db: Db, tid: string, userId: string, why: string) {
  const rows: Lead[] = await db('leads')
    .where({ tenant_id: tid, assigned_to: userId })
    .whereRaw(...isOpen());
  const left = (await db('users').where({ id: userId }).first('name'))?.name || 'a tele-caller';
  for (const l of rows) {
    const c = await pickCaller(db, tid, [userId]);
    await db('leads')
      .where({ id: l.id })
      .update({ assigned_to: c?.id || null, assigned_at: c ? now() : null, updated_at: now() });
    await event(db, l, 'assigned', {
      body: c ? `Moved from ${left} to ${c.name} (${why})` : `${left} is no longer a tele-caller (${why}); waiting for someone to take it`,
    });
  }
  return rows.length;
}
// called by People (src/admin/users.js) when an account is switched off or stops being a service provider
export async function dropCaller(userId: string, why = 'no longer a tele-caller') {
  await knex('lead_callers').where({ user_id: userId }).delete();
  const campuses: { tenant_id: string }[] = await knex('leads')
    .distinct('tenant_id')
    .where({ assigned_to: userId })
    .whereRaw(...isOpen());
  for (const r of campuses) await moveLeadsOf(knex, r.tenant_id, userId, why);
}
