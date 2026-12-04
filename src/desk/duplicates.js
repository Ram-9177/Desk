import { all, now, run, tx } from '../db.js';
import { MERGEABLE } from '../lib/merge.js';
import { addEvent } from './domain.js';
import { ticketVars } from '../core/notify.js';
import { actorOf, notifyRequestors } from './ticket-kit.js';

// "Also close earlier open tickets for the same problem and location": older days' tickets close with the same note.
// An internal note stays internal there too: those reporters see that their ticket was closed, never the words, and get no email.
export const earlierOpen = t =>
  t.location_key && t.problem_key
    ? all(
        `SELECT * FROM tickets WHERE tenant_id=? AND service_id=? AND location_key=? AND problem_key=? AND id<>? AND created_date<? AND status IN (${MERGEABLE.map(() => '?').join()}) ORDER BY created_at`,
        t.tenant_id,
        t.service_id,
        t.location_key,
        t.problem_key,
        t.id,
        t.created_date,
        ...MERGEABLE,
      )
    : [];
export async function closeEarlier(t, req, note, internal = false) {
  const olds = await earlierOpen(t);
  let n = 0;
  for (const o of olds) {
    const ts = now();
    let done = false;
    await tx(async () => {
      if (
        !(
          await run(
            'UPDATE tickets SET status=?, closed_at=?, closed_by=?, hold_started_at=NULL, hold_reason=NULL, hold_due_at=NULL, updated_at=? WHERE id=? AND status=?',
            'closed',
            ts,
            req.user.id,
            ts,
            o.id,
            o.status,
          )
        ).changes
      )
        return;
      await addEvent(o, actorOf(req), 'status_changed', { from: o.status, to: 'closed', body: internal ? '' : note, meta: { closed_with: t.ticket_no } });
      if (internal) await addEvent(o, actorOf(req), 'note', { body: note, internal: true });
      done = true;
    });
    if (done) {
      n++;
      if (!internal) await notifyRequestors(o, 'status_closed', await ticketVars(o, { note, actor_name: req.user.name }));
    }
  }
  return n;
}
