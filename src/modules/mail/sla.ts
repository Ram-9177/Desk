import * as L from './mail-logic.ts';
import { all, insert, now, one, run, uid } from '../../db.ts';
import { MAIL_ON, NO_SLA_LANES } from './core.ts';
import { tenantRow } from './ctx.ts';
import { json } from './setup.ts';
import { alert, managersOf, officersOf, threadLink } from './access.ts';
import { emit } from './apps.ts';
import { ACTIVE } from './ai-call.ts';

/* ================= SLA ================= */
export const hoursOf = ch => json(ch.office_hours || 'null', null);
export const calFor = async ch => L.calOf(await tenantRow(ch.tenant_id), hoursOf(ch));
const policiesOf = chId => all('SELECT * FROM mail.sla_policies WHERE active=1 AND (channel_id=? OR channel_id IS NULL)', chId);
export async function slaFor(ch, lane, createdIso) {
  if (NO_SLA_LANES.includes(lane)) return { sla_policy_id: null, first_response_due_at: null, sla_state: null };
  const p = L.pickPolicy(await policiesOf(ch.id), ch.id, lane);
  if (!p) return { sla_policy_id: null, first_response_due_at: null, sla_state: null };
  return { sla_policy_id: p.id, first_response_due_at: L.dueAt(createdIso, p, await calFor(ch)), sla_state: 'on_track' };
}
export const slaEvent = (thread_id, kind, notified = [], detail: Obj = {}) =>
  insert('mail.sla_events', { id: uid(), thread_id, kind, notified_user_ids: JSON.stringify(notified), detail: JSON.stringify(detail), at: now() });
export async function slaTick() {
  const rows = await all(`SELECT t.*, c.tenant_id, c.address, c.office_hours, c.display_name FROM mail.threads t JOIN mail.channels c ON c.id=t.channel_id
      JOIN tenants n ON n.id=c.tenant_id AND n.is_active=1 AND ${MAIL_ON}
      WHERE c.mode='live' AND t.status IN ('open','in_progress','hold') AND t.first_responded_at IS NULL AND t.sla_policy_id IS NOT NULL
        AND coalesce(t.sla_state,'on_track') IN ('on_track','warning','escalated') ORDER BY t.first_response_due_at LIMIT 2000`);
  const pol = new Map<any, any>(),
    ts = now();
  for (const t of rows) {
    try {
      if (!pol.has(t.sla_policy_id)) pol.set(t.sla_policy_id, await one('SELECT * FROM mail.sla_policies WHERE id=?', t.sla_policy_id));
      const ch = { id: t.channel_id, tenant_id: t.tenant_id, office_hours: t.office_hours },
        p = pol.get(t.sla_policy_id);
      const act = L.tick(t, p, await calFor(ch), await officersOf(ch), ts, await managersOf(t.tenant_id));
      if (act.kind === 'none') continue;
      const col = { warn: 'warned_at', escalate: 'escalated_at', escalate_2: 'escalated_2_at' }[act.kind];
      const r = await run(
        `UPDATE mail.threads SET sla_state=?, ${col}=?, updated_at=? WHERE id=? AND coalesce(sla_state,'on_track')=? AND first_responded_at IS NULL`,
        act.state,
        ts,
        ts,
        t.id,
        t.sla_state || 'on_track',
      );
      if (!r.changes) continue; // someone replied meanwhile
      await slaEvent(t.id, { warn: 'warned', escalate: 'escalated', escalate_2: 'escalated_2' }[act.kind], act.notify, { pct: Math.round(act.pct) });
      if (act.kind !== 'warn') emit('mail.escalated', t.id, { level: act.kind === 'escalate_2' ? 2 : 1 });
      const word = { warn: 'Reply soon', escalate: 'Escalated: no reply yet', escalate_2: 'Escalated again: still no reply' }[act.kind];
      await alert(
        t.tenant_id,
        act.notify,
        `mail_sla_${act.kind}`,
        `[${t.ref}] ${word}: ${t.subject || '(no subject)'}`,
        [
          `${word}. ${t.ref} in ${t.address}, from ${t.requester_name || t.requester_email}, has had no reply.`,
          `It was due by ${new Date(t.first_response_due_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })}.`,
          `Subject: ${t.subject || '(no subject)'}`,
        ],
        threadLink(t),
      );
    } catch (e) {
      console.error('mail sla', t.id, e.message);
    }
  }
}
// hold pauses the clock: the minutes on hold are added up when the thread leaves hold
export async function setStatus(t, status, ts) {
  const ch = await one('SELECT * FROM mail.channels WHERE id=?', t.channel_id),
    p = t.sla_policy_id && (await one('SELECT * FROM mail.sla_policies WHERE id=?', t.sla_policy_id));
  const extra: Obj = {};
  if (status === 'hold' && t.status !== 'hold' && p?.pause_on_hold) {
    extra.paused_since = ts;
    await slaEvent(t.id, 'paused');
  } // with pause on hold off, the clock keeps running
  if (status !== 'hold' && t.status === 'hold' && t.paused_since) {
    extra.paused_mins = (t.paused_mins || 0) + (p ? L.elapsedMins(t.paused_since, ts, p, await calFor(ch)) : 0);
    extra.paused_since = null;
    if (p) await slaEvent(t.id, 'resumed');
  }
  if (['closed', 'rejected'].includes(status)) extra.closed_at = ts;
  if (ACTIVE.includes(status)) extra.closed_at = null;
  // opened again after Close/Reject: a fresh reply target from now (the closed days are not counted, nothing escalates at once)
  if (ACTIVE.includes(status) && ['closed', 'rejected'].includes(t.status)) {
    const pol = !NO_SLA_LANES.includes(t.lane) && L.pickPolicy(await policiesOf(ch.id), ch.id, t.lane);
    Object.assign(extra, {
      sla_started_at: ts,
      first_responded_at: null,
      paused_mins: 0,
      paused_since: null,
      warned_at: null,
      escalated_at: null,
      escalated_2_at: null,
      sla_policy_id: pol ? pol.id : null,
      first_response_due_at: pol ? L.dueAt(ts, pol, await calFor(ch)) : null,
      sla_state: pol ? 'on_track' : null,
    });
    if (pol) await slaEvent(t.id, 'started', [], { reopened: true });
  }
  const sets = Object.keys(extra)
    .map(k => `${k}=?`)
    .join(', ');
  await run(`UPDATE mail.threads SET status=?, updated_at=?${sets ? ', ' + sets : ''} WHERE id=?`, status, ts, ...Object.values(extra), t.id);
  if (status === 'closed' && t.status !== 'closed') emit('mail.closed', t.id);
}
