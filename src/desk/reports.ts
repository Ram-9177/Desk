import { mailConfig, setSetting } from '../lib/mailer.ts';
import { now, run, tx, all, one } from '../db.ts';
import { PRIORITIES, ACTIVE } from '../../public/shared.js';
import { dayIn, MERGE_MODES } from '../lib/merge.ts';
import { BASE } from '../core/app.ts';
import { HttpErr, auditAll, bad, req_, wrap } from '../core/http.ts';
import { adminMay, may, role } from '../core/auth.ts';
import { addEvent, dueFrom, targetHours, tenantRow } from './domain.ts';
import { sendBriefs } from './brief.ts';
import { S } from '../core/sign-in.ts';
import { DEPT_SQL, LIST_SQL, loadWork, periodOf, scopeOf } from './tickets.ts';
import { actorOf, mergeMode } from './ticket-kit.ts';
import { queue } from '../core/notify.ts';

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
export const resent = id =>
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
      ids = new Set<any>();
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
      names: Obj = {};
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
