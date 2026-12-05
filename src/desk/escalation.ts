import { calendar, addWorking } from '../lib/sla.ts';
import { ACTIVE } from '../../public/shared.js';
import { all, now, one, run, tx } from '../db.ts';
import { addEvent, fmtIST, teamHours } from './domain.ts';
import { notify, ticketVars } from '../core/notify.ts';
import { notifyRequestors } from './ticket-kit.ts';
import { job } from '../core/http.ts';

// (the tests look every second)

// ---------- escalation ----------
// A ticket goes to its service's providers first. When it misses its target (or a hold passes its limit) by the
// campus's "escalate after" working days, it escalates to the service's escalation person (else a campus admin, else the super admin).
// The team's own time (hours, Services → Escalate after) wins over the campus's (days, SLA & points); a sub-team without one uses its main team's.
function escalationDue(t, tn, team: Obj = {}) {
  const cal = calendar(teamHours(tn, team.row)),
    hours = team.hours ?? null,
    holds = team.holds ?? tn.escalate_holds;
  const mins = hours != null ? Math.round(hours * 60) : Math.round((tn.escalate_after_days || 0) * (cal.end - cal.start));
  const from = ACTIVE.includes(t.status) ? t.due_at : holds ? t.hold_due_at : null;
  if (!from) return null;
  return mins > 0 ? addWorking(cal, from, mins) : from; // 0 days = the moment the target is missed
}
export const escalationOfficers = sid =>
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
