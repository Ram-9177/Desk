import { SAME_ORG, all, now } from '../../db.js';
import { dateStart } from '../../lib/sla.js';
import { OPEN, OPEN_SQL, cfgOf, json, lateOf, leadRef, phoneText } from './core.js';
import { S, wrap } from './ctx.js';
import { dayStr, need, range } from './access.js';

// Runs once at start, in order with the other leads files (see leads.js).
export function register() {
  // ---------- reports ----------
  S.get(
    '/leads-report',
    wrap(async req => {
      const a = await need(req),
        tn = a.tenant,
        r = range(tn, req.query),
        t = now();
      const mine = a.admin ? '' : ' AND assigned_to=?',
        mineArg = a.admin ? [] : [req.user.id];
      const L = await all(
        `SELECT id, status, source, course, assigned_to, created_at, first_call_at, due_at, closed_at, close_reason FROM leads WHERE tenant_id=? AND created_at>=? AND created_at<?${mine}`,
        tn.id,
        r.start,
        r.end,
        ...mineArg,
      );
      const C = await all(
        `SELECT actor_id, outcome, created_at FROM lead_events WHERE tenant_id=? AND kind='call' AND created_at>=? AND created_at<?${a.admin ? '' : ' AND actor_id=?'}`,
        tn.id,
        r.start,
        r.end,
        ...mineArg,
      );
      const O = await all(`SELECT * FROM leads WHERE tenant_id=? AND status IN ${OPEN_SQL}${mine}`, tn.id, ...mineArg);
      const by = (arr, f) =>
        arr.reduce((m, x) => {
          const k = f(x);
          m[k] = (m[k] || 0) + 1;
          return m;
        }, {});
      const pct = (n, d) => (d ? Math.round((n / d) * 100) : null);
      const fresh = L.filter(l => l.source !== 'import'),
        called = fresh.filter(l => l.first_call_at),
        mins = called.map(l => (Date.parse(l.first_call_at) - Date.parse(l.created_at)) / 6e4).sort((x, y) => x - y);
      const won = L.filter(l => l.status === 'won').length;
      const dayOf = iso => dayStr(r.tz, new Date(iso)),
        days = [];
      for (let d = r.from, i = 0; d <= r.to && i < 400; i++) {
        days.push(d);
        d = dayStr(r.tz, new Date(Date.parse(dateStart(r.tz, d)) + 36 * 3600e3));
      }
      const rec = by(L, l => dayOf(l.created_at)),
        wonD = by(
          L.filter(l => l.status === 'won' && l.closed_at),
          l => dayOf(l.closed_at),
        );
      const people = a.admin
        ? await all(
            `SELECT u.id, u.name, (c.user_id IS NOT NULL) caller FROM users u LEFT JOIN lead_callers c ON c.user_id=u.id AND c.tenant_id=? WHERE ${SAME_ORG('u.tenant_id')} AND (c.user_id IS NOT NULL OR u.id = ANY(?::text[]))`,
            tn.id,
            tn.id,
            [...new Set([...L.map(l => l.assigned_to), ...C.map(c => c.actor_id), ...O.map(o => o.assigned_to)].filter(Boolean))],
          )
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
      const courses = Object.entries(by(L, l => l.course || 'Not given'))
        .map(([course, n]) => ({ course, leads: n, won: L.filter(l => (l.course || 'Not given') === course && l.status === 'won').length }))
        .sort((x, y) => y.leads - x.leads)
        .slice(0, 15);
      return {
        from: r.from,
        to: r.to,
        scope: a.admin ? 'campus' : 'mine',
        received: L.length,
        by_source: by(L, l => l.source),
        status: by(L, l => l.status),
        won,
        conv_pct: pct(won, L.length),
        first_call: {
          called: called.length,
          of: fresh.length,
          median_min: mins.length ? Math.round(mins[Math.floor((mins.length - 1) / 2)]) : null,
          on_time_pct: pct(called.filter(l => l.first_call_at <= l.due_at).length, called.length),
          target_min: cfgOf(tn).first_call_min,
          waiting: fresh.filter(l => !l.first_call_at && OPEN.includes(l.status)).length,
        },
        calls: C.length,
        outcomes: by(C, c => c.outcome),
        open_now: O.length,
        late_now: O.filter(o => lateOf(o, t)).length,
        unassigned: a.admin ? O.filter(o => !o.assigned_to).length : 0,
        days: days.map(d => ({ day: d, received: rec[d] || 0, won: wonD[d] || 0 })),
        callers,
        courses,
        lost_reasons: Object.entries(
          by(
            L.filter(l => l.status === 'lost'),
            l => l.close_reason || 'No reason given',
          ),
        )
          .map(([reason, n]) => ({ reason, n }))
          .sort((x, y) => y.n - x.n),
      };
    }),
  );
  // every lead in the period as a spreadsheet
  S.get('/leads.csv', async (req, res, next) => {
    try {
      const a = await need(req),
        tn = a.tenant,
        r = range(tn, req.query, 90);
      const rows = await all(
        `SELECT * FROM leads WHERE tenant_id=? AND created_at>=? AND created_at<?${a.admin ? '' : ' AND assigned_to=?'} ORDER BY lead_no`,
        tn.id,
        r.start,
        r.end,
        ...(a.admin ? [] : [req.user.id]),
      );
      const tz = tn.timezone || 'Asia/Kolkata';
      const q = v => {
        const s = String(v ?? '');
        return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"` : s;
      };
      const ist = iso => (iso ? new Date(iso).toLocaleString('en-IN', { timeZone: tz }) : '');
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
          phoneText(l.phone).replace(/^\+/, ''), // "91 98765 43210": stays text in Excel, no formula guard needed l.course, l.city, l.email, SOURCES[l.source] || l.source, LEAD_STATUS[l.status], names[l.assigned_to] || '', l.attempts,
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
          .map(q)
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
