import { one, now, all, run, tx } from '../db.ts';
import { addWorking, dateStart } from '../lib/sla.ts';
import { HttpErr, job } from '../core/http.ts';
import { addEvent, calFor, teamEmails } from './domain.ts';
import { notify, ticketVars } from '../core/notify.ts';
import { canOpen, notifyRequestors } from './ticket-kit.ts';

// ---------- team daily intake (Services → Tickets a day) ----------
// A service may take N tickets a day. Past that, a portal ticket gets a place in the service's queue and lands on the next
// working day that still has room, at the start of working hours: only then do the providers see it and get the email.
const nextDay = ymd => {
  const d = new Date(ymd + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};
export async function queueSlot(tn, svc, today) {
  await one('SELECT pg_advisory_xact_lock(hashtext(?)) AS x', 'cap|' + svc.id); // tickets for one team take their places one at a time
  const cal = await calFor(tn, svc.id),
    cap = svc.daily_cap;
  let d = today;
  for (let i = 0; i < 1000; i++) {
    if (d === today || cal.days.has(new Date(d + 'T00:00:00Z').getUTCDay())) {
      const { n } = await one(
        'SELECT count(*)::int n FROM tickets WHERE service_id=? AND joined_into IS NULL AND (queue_day=? OR (queue_day IS NULL AND created_date=?))',
        svc.id,
        d,
        d,
      );
      if (n < cap) return d === today ? { day: d } : { day: d, queued: true, lands_at: addWorking(cal, dateStart(cal.tz, d), 0) };
    }
    d = nextDay(d);
  }
  throw new HttpErr(429, 'QUEUE_FULL', "This team's queue is full for the coming months. Please contact the help desk.");
}
async function releaseQueued() {
  for (const t of await all('SELECT * FROM tickets WHERE queued=1 AND joined_into IS NULL AND lands_at<=? ORDER BY queue_day, created_at LIMIT 1000', now())) {
    const svc = await one('SELECT name FROM services WHERE id=?', t.service_id);
    const done = await tx(async () => {
      if (!(await run('UPDATE tickets SET queued=0, updated_at=? WHERE id=? AND queued=1', now(), t.id)).changes) return false;
      await addEvent(t, { type: 'system', name: 'ONE Desk' }, 'landed', { to: svc?.name, body: 'Your ticket has reached the team from the queue.' });
      return true;
    });
    if (!done) continue;
    const v = await ticketVars(t);
    await notify(t, await teamEmails(t.tenant_id, t.service_id), 'new_ticket', v);
    await notifyRequestors(t, 'queue_landed', v);
  }
}
// due reminders: email the provider once; they stay on Home until marked done
async function fireReminders() {
  for (const m of await all(
    'SELECT m.*, u.email, u.name, u.is_active FROM ticket_reminders m JOIN users u ON u.id=m.user_id WHERE m.fired_at IS NULL AND m.done_at IS NULL AND m.remind_at<=? ORDER BY m.remind_at LIMIT 500',
    now(),
  )) {
    await tx(async () => {
      // the mark and the email are saved together: a restart in between can neither lose the reminder nor send it twice
      if (!(await run('UPDATE ticket_reminders SET fired_at=? WHERE id=? AND fired_at IS NULL', now(), m.id)).changes) return;
      const t = await one('SELECT * FROM tickets WHERE id=?', m.ticket_id);
      if (!t || !m.is_active) return;
      // the ticket moved to a team this person is not in (or they left the team): they can no longer open it, so its details are not mailed to them
      if (!(await canOpen(await one('SELECT * FROM users WHERE id=?', m.user_id), t))) {
        await run('UPDATE ticket_reminders SET done_at=? WHERE id=?', now(), m.id);
        return;
      }
      await notify(t, [m.email], 'reminder', await ticketVars(t, { note: m.note, actor_name: m.name }));
    });
  }
}
const reminders = job('reminders', fireReminders);
setInterval(reminders, 60e3);
setTimeout(reminders, 5000);
const releases = job('queue', releaseQueued);
setInterval(releases, 60e3);
setTimeout(releases, 4000);
