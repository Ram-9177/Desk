// Reports: admins see the campus, a tele-caller their own numbers. And every lead of a period as a spreadsheet (CSV).
import { knex, now, sameOrg } from '../../lib/knex.ts';
import { dateStart } from '../../lib/sla.js';
import { LEAD_STATUS, OPEN, SOURCES, cfgOf, isOpen, json, lateOf, leadRef, phoneText } from './core.ts';
import { ctx } from './ctx.ts';
import { dayStr, namesOf, need, range } from './access.ts';
import type { Lead } from './types.ts';

const countBy = <T>(arr: T[], f: (x: T) => string) =>
  arr.reduce<Record<string, number>>((m, x) => {
    const k = f(x);
    m[k] = (m[k] || 0) + 1;
    return m;
  }, {});
const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : null);
// a CSV cell: quoted when it has to be, and never read by Excel as a formula
const cell = (v: unknown) => {
  const s = String(v ?? '');
  return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"` : s;
};

// Runs once at start, in order with the other leads files (see leads.ts).
export function register() {
  const { S, wrap } = ctx;
  S.get(
    '/leads-report',
    wrap(async req => {
      const a = await need(req),
        tn = a.tenant,
        r = range(tn, req.query as Record<string, unknown>),
        t = now();
      const L: Lead[] = await knex('leads')
        .where({ tenant_id: tn.id })
        .where('created_at', '>=', r.start)
        .where('created_at', '<', r.end)
        .modify(q => (a.admin ? q : q.where('assigned_to', req.user.id)))
        .select('id', 'status', 'source', 'course', 'assigned_to', 'created_at', 'first_call_at', 'due_at', 'closed_at', 'close_reason');
      const C: { actor_id: string | null; outcome: string; created_at: string }[] = await knex('lead_events')
        .where({ tenant_id: tn.id, kind: 'call' })
        .where('created_at', '>=', r.start)
        .where('created_at', '<', r.end)
        .modify(q => (a.admin ? q : q.where('actor_id', req.user.id)))
        .select('actor_id', 'outcome', 'created_at');
      const O: Lead[] = await knex('leads')
        .where({ tenant_id: tn.id })
        .whereRaw(...isOpen())
        .modify(q => (a.admin ? q : q.where('assigned_to', req.user.id)));
      const fresh = L.filter(l => l.source !== 'import'),
        called = fresh.filter(l => l.first_call_at),
        mins = called.map(l => (Date.parse(l.first_call_at!) - Date.parse(l.created_at)) / 6e4).sort((x, y) => x - y);
      const won = L.filter(l => l.status === 'won').length;
      const dayOf = (iso: string) => dayStr(r.tz, new Date(iso)),
        days: string[] = [];
      for (let d = r.from, i = 0; d <= r.to && i < 400; i++) {
        days.push(d);
        d = dayStr(r.tz, new Date(Date.parse(dateStart(r.tz, d)) + 36 * 3600e3));
      }
      const rec = countBy(L, l => dayOf(l.created_at)),
        wonD = countBy(
          L.filter(l => l.status === 'won' && l.closed_at),
          l => dayOf(l.closed_at!),
        );
      const involved = [...new Set([...L.map(l => l.assigned_to), ...C.map(c => c.actor_id), ...O.map(o => o.assigned_to)].filter((x): x is string => !!x))];
      const people: { id: string; name: string; caller: boolean }[] = a.admin
        ? await knex('users as u')
            .leftJoin('lead_callers as c', j => j.on('c.user_id', 'u.id').andOn('c.tenant_id', knex.raw('?', [tn.id])))
            .whereRaw(...sameOrg('u.tenant_id', tn.id))
            .where(w => w.whereNotNull('c.user_id').orWhereIn('u.id', involved))
            .select('u.id', 'u.name', knex.raw('(c.user_id IS NOT NULL) AS caller'))
        : [{ id: req.user.id, name: req.user.name, caller: true }];
      const callers = people
        .map(p => {
          const mineL = L.filter(l => l.assigned_to === p.id),
            calls = C.filter(c => c.actor_id === p.id),
            w = mineL.filter(l => l.status === 'won').length;
          return {
            id: p.id,
            name: p.name,
            caller: !!p.caller,
            leads: mineL.length,
            calls: calls.length,
            reached: calls.filter(c => c.outcome !== 'no_answer').length,
            won: w,
            conv_pct: pct(w, mineL.length),
            open: O.filter(o => o.assigned_to === p.id).length,
            late: O.filter(o => o.assigned_to === p.id && lateOf(o, t)).length,
          };
        })
        .sort((x, y) => y.won - x.won || y.calls - x.calls || x.name.localeCompare(y.name));
      const courses = Object.entries(countBy(L, l => l.course || 'Not given'))
        .map(([course, n]) => ({ course, leads: n, won: L.filter(l => (l.course || 'Not given') === course && l.status === 'won').length }))
        .sort((x, y) => y.leads - x.leads)
        .slice(0, 15);
      return {
        from: r.from,
        to: r.to,
        scope: a.admin ? 'campus' : 'mine',
        received: L.length,
        by_source: countBy(L, l => l.source),
        status: countBy(L, l => l.status),
        won,
        conv_pct: pct(won, L.length),
        first_call: {
          called: called.length,
          of: fresh.length,
          median_min: mins.length ? Math.round(mins[Math.floor((mins.length - 1) / 2)]) : null,
          on_time_pct: pct(called.filter(l => l.first_call_at! <= (l.due_at || '')).length, called.length),
          target_min: cfgOf(tn).first_call_min,
          waiting: fresh.filter(l => !l.first_call_at && OPEN.includes(l.status)).length,
        },
        calls: C.length,
        outcomes: countBy(C, c => c.outcome),
        open_now: O.length,
        late_now: O.filter(o => lateOf(o, t)).length,
        unassigned: a.admin ? O.filter(o => !o.assigned_to).length : 0,
        days: days.map(d => ({ day: d, received: rec[d] || 0, won: wonD[d] || 0 })),
        callers,
        courses,
        lost_reasons: Object.entries(
          countBy(
            L.filter(l => l.status === 'lost'),
            l => l.close_reason || 'No reason given',
          ),
        )
          .map(([reason, n]) => ({ reason, n }))
          .sort((x, y) => y.n - x.n),
      };
    }),
  );
  // every lead in the period as a spreadsheet (one row per lead, every column filled)
  S.get('/leads.csv', async (req, res, next) => {
    try {
      const a = await need(req),
        tn = a.tenant,
        r = range(tn, req.query as Record<string, unknown>, 90);
      const rows: Lead[] = await knex('leads')
        .where({ tenant_id: tn.id })
        .where('created_at', '>=', r.start)
        .where('created_at', '<', r.end)
        .modify(q => (a.admin ? q : q.where('assigned_to', req.user.id)))
        .orderBy('lead_no');
      const names = await namesOf(rows.map(l => l.assigned_to));
      const tz = tn.timezone || 'Asia/Kolkata';
      const ist = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-IN', { timeZone: tz }) : '');
      const head = [
        'Lead',
        'Received',
        'Name',
        'Phone',
        'Course',
        'City',
        'Email',
        'Source',
        'Status',
        'Tele-caller',
        'Calls',
        'First call',
        'Last call',
        'Next call',
        'Closed',
        'Reason',
        'First message',
        'Other answers',
      ];
      const lines = rows.map(l =>
        [
          leadRef(l.lead_no),
          ist(l.created_at),
          l.name,
          phoneText(l.phone).replace(/^\+/, ''), // "91 98765 43210": stays text in Excel, no formula guard needed
          l.course,
          l.city,
          l.email,
          SOURCES[l.source] || l.source,
          LEAD_STATUS[l.status],
          (l.assigned_to && names[l.assigned_to]) || '',
          l.attempts || 0,
          ist(l.first_call_at),
          ist(l.last_call_at),
          ist(l.next_call_at),
          ist(l.closed_at),
          l.close_reason,
          l.message,
          Object.entries(json(l.extra))
            .map(([k, v]) => `${k}: ${v}`)
            .join('; '),
        ]
          .map(cell)
          .join(','),
      );
      res
        .set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="leads-${r.from}-to-${r.to}.csv"` })
        .send('﻿' + [head.join(','), ...lines].join('\r\n'));
    } catch (e) {
      next(e);
    }
  });
}
