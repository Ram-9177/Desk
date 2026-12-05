// The lists (To call, All leads), one lead, and what a tele-caller does with it: log a call, a note, change details,
// move or take it, add one by hand.
import type { Knex } from 'knex';
import { knex, now } from '../../lib/knex.ts';
import { localDay } from '../../lib/sla.ts';
import { CLOSED, LEAD_STATUS, LOST_REASONS, OUTCOMES, SOURCES, callersOf, cfgOf, dueFrom, event, intake, isOpen, normPhone, str } from './core.ts';
import { ctx } from './ctx.ts';
import { forbid, isoIn, leadFor, namesOf, need, pub, range, type Ready } from './access.ts';
import { assignIn, callIn, detailsIn, newLeadIn, noteIn, read } from './schemas.ts';
import type { Item, Lead, Status } from './types.ts';
import type { Request } from 'express';

const LATE_SQL = `((status='new' AND due_at < ?) OR (status<>'new' AND next_call_at < ?))`; // the same rule as lateOf
const hourAgo = () => new Date(Date.now() - 3600e3).toISOString();
// whose leads a list shows: an admin every tele-caller's (or one, or nobody's: the pool); a tele-caller their own and the pool
const mineOf = (a: Ready, req: Request, callerF: string) => (q: Knex.QueryBuilder) => {
  if (!a.admin) return q.where(w => w.where('assigned_to', req.user.id).orWhereNull('assigned_to'));
  if (callerF === 'none') return q.whereNull('assigned_to');
  if (callerF) return q.where('assigned_to', callerF);
  return q;
};
const again = async (id: string) => {
  const nl: Lead = await knex('leads').where({ id }).first();
  return pub(nl, await namesOf([nl.assigned_to]));
};

// Runs once at start, in order with the other leads files (see leads.ts).
export function register() {
  const { S, wrap, bad, HttpErr } = ctx;
  S.get(
    '/leads',
    wrap(async req => {
      const a = await need(req),
        tn = a.tenant,
        q = req.query as Record<string, string | undefined>,
        t = now(),
        view = q.view === 'all' ? 'all' : 'tocall';
      const callerF = a.admin ? String(q.caller || '') : '',
        mine = mineOf(a, req, callerF);
      const base = () =>
        knex('leads')
          .where({ tenant_id: tn.id })
          .whereRaw(...isOpen())
          .modify(mine);
      if (view === 'tocall') {
        // today's list: new leads, and the ones whose next call is before tonight's midnight
        const end = localDay(tn.timezone || 'Asia/Kolkata').next as string;
        const today = (qb: Knex.QueryBuilder) =>
          qb.whereNotNull('assigned_to').where(w => w.where('status', 'new').orWhereNull('next_call_at').orWhere('next_call_at', '<', end));
        const rows: Lead[] = await base().modify(today).orderBy('created_at').limit(500);
        const pool: Lead[] = await knex('leads')
          .where({ tenant_id: tn.id })
          .whereRaw(...isOpen())
          .whereNull('assigned_to')
          .orderBy('created_at')
          .limit(100);
        const later = await base()
          .whereNotNull('assigned_to')
          .whereNot('status', 'new')
          .where('next_call_at', '>=', end)
          .first(knex.raw('count(*)::int AS n'), knex.raw('min(next_call_at) AS next'));
        const names = await namesOf(rows.map(r => r.assigned_to)),
          list = rows.map(r => pub(r, names, t));
        const rank = (l: ReturnType<typeof pub>) => (l.late ? 0 : l.status === 'new' ? 1 : (l.next_call_at || '') <= t ? 2 : 3),
          when = (l: ReturnType<typeof pub>) => (l.status === 'new' ? l.due_at : l.next_call_at);
        list.sort((x, y) => rank(x) - rank(y) || String(when(x)).localeCompare(String(when(y))));
        const cut = hourAgo(); // the counts cover every lead for today, not only the first 500 shown (the same rules as lateOf)
        const counts = await base()
          .modify(today)
          .first(
            knex.raw(`count(*) FILTER (WHERE ${LATE_SQL})::int AS late`, [t, cut]),
            knex.raw(`count(*) FILTER (WHERE status='new')::int AS new`),
            knex.raw(`count(*) FILTER (WHERE status<>'new' AND next_call_at >= ? AND next_call_at <= ?)::int AS due`, [cut, t]),
            knex.raw(`count(*) FILTER (WHERE status<>'new' AND next_call_at > ?)::int AS today`, [t]),
            knex.raw('count(*)::int AS total'),
          );
        return {
          view,
          rows: list,
          pool: callerF && callerF !== 'none' ? [] : pool.map(r => pub(r, {}, t)),
          later: later.n,
          later_next: later.next,
          counts,
        };
      }
      const all = knex('leads').where({ tenant_id: tn.id }).modify(mine);
      const st = String(q.status || '');
      if (st === 'open') all.whereRaw(...isOpen());
      else if (st === 'closed') all.whereNotIn('status', ['new', 'trying', 'callback', 'interested']);
      else if (st === 'late') all.whereRaw(...isOpen()).whereRaw(LATE_SQL, [t, hourAgo()]);
      else if (st in LEAD_STATUS) all.where('status', st as Status);
      if (q.source && q.source in SOURCES) all.where('source', q.source);
      const s = str(q.q, 80);
      if (/^l\s*\d{1,6}$/i.test(s))
        all.where('lead_no', Number(s.replace(/\D/g, ''))); // "L0042": that lead only
      else if (s) {
        const digits = s.replace(/\D/g, ''),
          no = /^\d{1,6}$/.test(s) ? Number(s) : null,
          like = `%${s.replace(/[%_\\]/g, m => '\\' + m)}%`;
        all.where(w => {
          for (const c of ['name', 'course', 'city', 'email']) w.orWhere(c, 'ilike', like);
          if (digits.length >= 4) w.orWhere('phone', 'like', `%${digits}%`);
          if (no) w.orWhere('lead_no', no);
        });
      }
      if (q.from || q.to) {
        const r = range(tn, q);
        all.where('created_at', '>=', r.start).where('created_at', '<', r.end);
      }
      const total = (await all.clone().first(knex.raw('count(*)::int AS n'))).n as number,
        off = Math.max(0, Math.floor(Number(q.offset) || 0));
      const rows: Lead[] = await all
        .orderBy([
          { column: 'created_at', order: 'desc' },
          { column: 'lead_no', order: 'desc' },
        ])
        .limit(50)
        .offset(off);
      const names = await namesOf(rows.map(r => r.assigned_to));
      return { view, total, offset: off, rows: rows.map(r => pub(r, names, t)) };
    }),
  );
  S.get(
    '/leads/:id',
    wrap(async req => {
      const a = await need(req),
        l = await leadFor(req, a);
      if (l.unread && l.assigned_to === req.user.id) {
        await knex('leads').where({ id: l.id }).update({ unread: 0 });
        l.unread = 0;
      }
      const events = await knex('lead_events')
        .where({ lead_id: l.id })
        .orderBy(['created_at', 'id'])
        .select('kind', 'outcome', 'body', 'actor_name', 'next_call_at', 'created_at');
      const callers = a.admin ? await callersOf(knex, req.tenantId!).orderBy('u.name').select('u.id', 'u.name') : [];
      return {
        lead: pub(l, await namesOf([l.assigned_to])),
        events,
        callers,
        outcomes: OUTCOMES,
        lost_reasons: LOST_REASONS,
        retry_min: cfgOf(a.tenant).retry_min,
        can: { assign: a.admin, take: !l.assigned_to && a.caller, log: a.admin || l.assigned_to === req.user.id || !l.assigned_to },
      };
    }),
  );
  // what happened on a call; the status and the next call follow from it
  S.post(
    '/leads/:id/call',
    wrap(async req => {
      const a = await need(req),
        l = await leadFor(req, a),
        b = read(callIn, req.body, bad),
        oc = b.outcome,
        t = now();
      const reason = oc === 'lost' ? b.reason : '';
      let next: string | null = null;
      if (oc === 'no_answer') next = b.next_call_at ? isoIn(b.next_call_at, 'when to try again') : dueFrom(a.tenant, t, cfgOf(a.tenant).retry_min);
      if (oc === 'callback' || oc === 'interested') next = isoIn(b.next_call_at!, 'the next call');
      const status: Status = oc === 'no_answer' ? (l.status === 'callback' || l.status === 'interested' ? l.status : 'trying') : oc,
        closing = CLOSED.includes(status);
      const take = !l.assigned_to && !a.admin; // a tele-caller who calls a lead from the pool takes it
      await knex('leads')
        .where({ id: l.id })
        .update({
          status,
          next_call_at: closing ? null : next,
          attempts: knex.raw('attempts+1'),
          first_call_at: knex.raw('coalesce(first_call_at, ?)', [t]),
          last_call_at: t,
          unread: 0,
          updated_at: t,
          closed_at: closing ? t : null,
          closed_by: closing ? req.user.id : null,
          close_reason: closing ? reason || (oc === 'invalid' ? b.note : '') || null : null,
          assigned_to: knex.raw('coalesce(assigned_to, ?)', [take ? req.user.id : null]),
          assigned_at: knex.raw('coalesce(assigned_at, ?)', [take ? t : null]),
        });
      await event(knex, l, 'call', { outcome: oc, body: [reason, b.note].filter(Boolean).join(' · ') || null, actor: req.user, next: closing ? null : next });
      return again(l.id);
    }),
  );
  S.post(
    '/leads/:id/note',
    wrap(async req => {
      const a = await need(req),
        l = await leadFor(req, a),
        { note } = read(noteIn, req.body, bad);
      await event(knex, l, 'note', { body: note, actor: req.user });
      await knex('leads').where({ id: l.id }).update({ updated_at: now() });
      return { ok: true };
    }),
  );
  // details learnt on the call (name, course, email, city)
  S.patch(
    '/leads/:id',
    wrap(async req => {
      const a = await need(req),
        l = await leadFor(req, a),
        b = read(detailsIn, req.body, bad);
      const f = Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined)) as Record<string, string | null>;
      await knex('leads')
        .where({ id: l.id })
        .update({ ...f, updated_at: now() });
      await event(knex, l, 'edited', {
        body: Object.entries(f)
          .map(([k, v]) => `${k[0].toUpperCase() + k.slice(1)}: ${v || '—'}`)
          .join(' · '),
        actor: req.user,
      });
      return again(l.id);
    }),
  );
  // admins give a lead to a tele-caller (or back to the pool); a tele-caller takes one from the pool
  S.post(
    '/leads/:id/assign',
    wrap(async req => {
      const a = await need(req),
        l = await leadFor(req, a),
        b = read(assignIn, req.body, bad),
        to = b.user_id === 'me' ? req.user.id : b.user_id;
      if (!a.admin && (to !== req.user.id || l.assigned_to)) throw forbid('Only campus admins can move leads between tele-callers');
      const u = to ? await callersOf(knex, req.tenantId!).where('c.user_id', to).first('u.id', 'u.name') : null;
      if (to && !u) throw bad('Pick one of the tele-callers');
      if (to === l.assigned_to) return { ok: true };
      const changed = await knex('leads')
        .where({ id: l.id })
        .modify(q => (a.admin ? q : q.whereNull('assigned_to')))
        .update({ assigned_to: to, assigned_at: to ? now() : null, updated_at: now() });
      if (!changed) throw new HttpErr(409, 'CONFLICT', 'Someone else took this lead just now');
      await event(knex, l, 'assigned', {
        body: u ? (u.id === req.user.id && !a.admin ? `${u.name} took it` : `Given to ${u.name}`) : 'Back to the pool (nobody has it)',
        actor: req.user,
      });
      return { ok: true };
    }),
  );
  // a lead from a phone call or a walk-in, typed in by a tele-caller or an admin
  S.post(
    '/leads',
    wrap(async req => {
      const a = await need(req);
      const ph = typeof req.body?.phone === 'string' || typeof req.body?.phone === 'number' ? req.body.phone : '';
      if (!normPhone(str(ph, 30), cfgOf(a.tenant).country_code)) throw bad('Enter the phone number (10 digits, or with the country code)');
      const b = read(newLeadIn, req.body, bad);
      const me = a.caller ? { id: req.user.id, name: req.user.name } : undefined;
      const r = await intake(knex, a.tenant, { ...b, extra: {} } as Item, { source: 'manual', caller: me, actor: req.user });
      if (!r.lead) throw bad('Enter the phone number (10 digits, or with the country code)');
      return { result: r.result, lead: pub(r.lead, await namesOf([r.lead.assigned_to])) };
    }),
  );
}
