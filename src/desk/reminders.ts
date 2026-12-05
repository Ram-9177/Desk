import { uid, now, one, insert, all, run } from '../db.ts';
import { dateStart, addWorking, workingBetween } from '../lib/sla.ts';
import { mailConfig, eventOn, renderEmail, renderTemplate, BLOCKS, forRequestor } from '../lib/mailer.ts';
import { STATUS_WORDS, ACTIVE } from '../../public/shared.js';
import { HttpErr, UUID, bad, notFound, req_, wrap } from '../core/http.ts';
import { OPEN_TEAM, calOf, dueFrom, fmtIST, holdReasons, targetHours, tenantRow } from './domain.ts';
import { S } from '../core/sign-in.ts';
import { keepWords, loadTicket, loadWork, tidyFit } from './tickets.ts';
import { myServiceIds } from '../core/auth.ts';
import { NOTE_MAX, canOpen, noteText, requestorVars } from './ticket-kit.ts';
import { BASE, base } from '../core/app.ts';
import { ticketVars } from '../core/notify.ts';
import { earlierOpen } from './duplicates.ts';
import { sharedItems, sharedVars } from './ticket-actions.ts';

// ---------- reminders: a provider asks to be reminded about a ticket later; the ticket itself does not change ----------
const REMIND_IN = { day: 1, '3days': 3, week: 7, month: 30 };
S.post(
  '/tickets/:id/reminders',
  wrap(async req => {
    const t = await loadWork(req),
      b = req.body,
      note = typeof b.note === 'string' ? b.note.trim().slice(0, 500) : '';
    if (!note) throw bad('Write what to remind you about');
    // "2026-11-25T10:00" (as typed in the box) is campus time, whatever the device or the server is set to
    const typed = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::\d{2})?$/.exec(typeof b.at === 'string' ? b.at : '');
    const at = REMIND_IN[b.in]
      ? new Date(Date.now() + REMIND_IN[b.in] * 864e5)
      : typed
        ? new Date(
            Date.parse(dateStart((await tenantRow(t.tenant_id)).timezone || 'Asia/Kolkata', typed[1])) + (Number(typed[2]) * 60 + Number(typed[3])) * 6e4,
          )
        : new Date(typeof b.at === 'string' ? b.at : '');
    if (isNaN(+at)) throw bad('Pick when to remind you');
    if (at.getTime() < Date.now() + 60e3) throw bad('Pick a time in the future');
    if (at.getTime() > Date.now() + 366 * 864e5) throw bad('Pick a time within a year');
    if ((await one('SELECT count(*)::int n FROM ticket_reminders WHERE user_id=? AND done_at IS NULL', req.user.id)).n >= 200)
      throw bad('You have too many reminders. Clear some first.');
    const id = uid();
    await insert('ticket_reminders', {
      id,
      tenant_id: t.tenant_id,
      ticket_id: t.id,
      user_id: req.user.id,
      remind_at: at.toISOString(),
      note,
      created_at: now(),
    });
    return { ok: true, id, remind_at: at.toISOString() };
  }),
);
const REM_SQL = `SELECT m.id, m.ticket_id, m.remind_at, m.note, m.fired_at, t.ticket_no, t.subject, t.status, t.tenant_id, t.service_id, t.escalated_to, t.escalated_at FROM ticket_reminders m JOIN tickets t ON t.id=m.ticket_id`;
S.get(
  '/reminders',
  wrap(async req => {
    // only for tickets this person can still open (a ticket moved to another team drops off the list)
    const rows: any[] = [],
      ids = await myServiceIds(req.user, req.tenantId);
    for (const r of await all(`${REM_SQL} WHERE m.user_id=? AND m.tenant_id=? AND m.done_at IS NULL ORDER BY m.remind_at LIMIT 200`, req.user.id, req.tenantId))
      if (await canOpen(req.user, r, ids)) {
        const { tenant_id, service_id, escalated_to, escalated_at, ...x } = r;
        rows.push(x);
      }
    const n = now();
    return { due: rows.filter(r => r.remind_at <= n), upcoming: rows.filter(r => r.remind_at > n) };
  }),
);
S.post(
  '/reminders/:id/done',
  wrap(async req => {
    if (!(await run('UPDATE ticket_reminders SET done_at=? WHERE id=? AND user_id=? AND done_at IS NULL', now(), req.params.id, req.user.id)).changes)
      throw notFound();
    return { ok: true };
  }),
);
// The reply preview: the note tidied (spelling, short-forms, sentences) and the exact email the requester will get.
// to = the new status, or 'note' for an update without a status change. Nothing is saved or sent.
S.post(
  '/tickets/:id/preview',
  wrap(async req => {
    const t = await loadTicket(req),
      b = req.body || {},
      raw = noteText(req_(b.note, 'Write a note first')),
      tn = await tenantRow(t.tenant_id);
    const fixed = b.text_as_is ? { text: String(raw).trim(), changes: [] } : tidyFit(raw, NOTE_MAX, { keep: await keepWords(t) });
    // what is being previewed: a status step, a plain update ('note'), a transfer, or the answer to a reopen request
    const other = ['transfer', 'reopen_accept', 'reopen_decline'].includes(b.to) ? b.to : null;
    const to = other || (b.to === t.status || !b.to ? 'note' : b.to);
    if (!other && to !== 'note' && !Object.hasOwn(STATUS_WORDS, to)) throw bad('Pick a status');
    // the ticket and its newest update as they will be once this is saved, so the progress tracker and "Latest updates" match the real email
    const ts = now(),
      after: Obj = { status: other || to === 'note' ? t.status : to },
      meta: Obj = {},
      reopening = (t.status === 'closed' && to === 'open') || other === 'reopen_accept';
    const fresh = async sid => (t.kind === 'suggestion' ? null : dueFrom(t.tenant_id, ts, (await targetHours(t.tenant_id, sid, t.priority)) * 60, sid));
    let extra: Obj = {},
      key,
      etype = to === 'note' ? 'note' : reopening ? 'reopened' : 'status_changed',
      from = t.status,
      toV = to === 'note' ? null : to;
    if (other === 'transfer') {
      if (![...ACTIVE, 'hold'].includes(t.status))
        throw new HttpErr(409, 'BAD_TRANSITION', 'Only active or on-hold tickets can be transferred', { current: t.status });
      const ns = UUID.test(String(b.service_id || ''))
          ? await one(`SELECT s.id, s.name FROM services s WHERE s.id=? AND s.tenant_id=? AND ${OPEN_TEAM('s')}`, b.service_id, req.tenantId)
          : null,
        old = await one('SELECT name FROM services WHERE id=?', t.service_id);
      if (!ns || ns.id === t.service_id) throw bad('Pick the team to move this ticket to');
      key = 'transferred_requestor';
      etype = 'transferred';
      from = old.name;
      toV = ns.name;
      extra = { from_service: old.name, to_service: ns.name };
      Object.assign(after, {
        service_id: ns.id,
        escalated_at: null,
        escalated_to: null,
        due_at: await fresh(ns.id),
        ...(t.status === 'hold' ? { hold_started_at: ts } : {}),
      });
    } else if (other) {
      if (!t.reopen_requested_at || t.status !== 'closed') throw new HttpErr(409, 'BAD_TRANSITION', 'There is no reopen request on this ticket');
      const accept = other === 'reopen_accept';
      key = accept ? 'reopen_accepted' : 'reopen_declined';
      etype = accept ? 'reopened' : 'reopen_declined';
      from = accept ? 'closed' : null;
      toV = accept ? 'open' : null;
      if (accept) Object.assign(after, { status: 'open', closed_at: null, escalated_at: null, escalated_to: null, due_at: await fresh(t.service_id) });
    } else {
      key =
        to === 'note'
          ? 'note'
          : to === 'closed' && t.kind === 'suggestion'
            ? 'suggestion_closed'
            : to !== 'in_progress'
              ? 'status_' + to
              : t.status === 'hold'
                ? 'status_open'
                : 'status_in_progress';
      if (to === 'hold') {
        const hr = holdReasons(tn).find(r => r.key === b.hold_reason) || holdReasons(tn)[0],
          hdue = hr ? await dueFrom(t.tenant_id, ts, hr.hours * 60, t.service_id) : null;
        extra = { hold_reason: hr?.label || '', resume_by: hdue ? fmtIST(hdue) : '' };
        Object.assign(after, { hold_reason: hr?.key || null, hold_due_at: hdue, hold_started_at: ts });
        if (hr) meta.hold_reason = hr.label;
      } else if (to !== 'note') {
        if (t.status === 'hold') {
          const cal = await calOf(t.tenant_id, t.service_id),
            held = workingBetween(cal, t.hold_started_at, ts);
          Object.assign(after, {
            due_at: t.due_at ? (held > 0 ? addWorking(cal, t.due_at, held) : t.due_at) : null,
            hold_reason: null,
            hold_due_at: null,
            hold_started_at: null,
          });
        }
        if (to === 'closed' || to === 'rejected') after.closed_at = ts;
        if (reopening) Object.assign(after, { closed_at: null, escalated_to: null, due_at: await fresh(t.service_id) });
      }
    }
    const event = {
      event_type: etype,
      from_value: from,
      to_value: toV,
      actor_type: 'user',
      actor_id: req.user.id,
      actor_name: req.user.name,
      body: fixed.text,
      meta: JSON.stringify(meta),
      created_at: ts,
    };
    const firstRow = (await one('SELECT * FROM ticket_requestors WHERE ticket_id=? AND is_first=1', t.id)) || { is_first: 1 }; // the preview is the first student's email
    const shareV = other ? {} : sharedVars(await sharedItems(t, b.shared)); // notices are shared only with a reply or a status step
    const cfg = mailConfig(BASE),
      v = forRequestor({
        login_link: `${base()}/#/login`,
        ...(await requestorVars(
          t,
          await ticketVars(t, { note: fixed.text, ...shareV, actor_name: req.user.name, ...extra }, { ticket: after, event }),
          firstRow,
        )),
      });
    const rq = await one('SELECT name, email FROM requestors WHERE id=?', t.requestor_id);
    v.requestor_name = rq?.name || v.requestor_name;
    const { subject, body } = renderTemplate(cfg, key, v),
      blocks = Object.fromEntries(BLOCKS.filter(x => v[x]).map(x => [x, v[x]]));
    // everyone who reported this ticket gets the note, each greeted by name under their own number: the preview says how many
    const people = await all(
      "SELECT name, contact FROM ticket_requestors WHERE ticket_id=? AND detached_at IS NULL AND contact LIKE '%@%' ORDER BY raised_at",
      t.id,
    );
    // "Also close earlier open tickets": the same note goes to the people on those tickets too, so the preview names them
    let earlier = null;
    if (to === 'closed' && b.close_earlier) {
      const olds = await earlierOpen(t);
      if (olds.length)
        earlier = {
          tickets: olds.map(o => o.ticket_no),
          people: (
            await one(
              "SELECT count(*)::int n FROM ticket_requestors WHERE ticket_id = ANY(?::text[]) AND detached_at IS NULL AND contact LIKE '%@%'",
              olds.map(o => o.id),
            )
          ).n,
        };
    }
    return {
      original: String(raw).trim(),
      text: fixed.text,
      changes: fixed.changes,
      as_typed: !!fixed.as_typed,
      to: rq?.email || people[0]?.contact || '',
      recipients: people.map(p => ({ name: p.name, email: p.contact })),
      subject,
      earlier,
      html: renderEmail({ subject, body, campus: tn.name, blocks, requester: true }),
      sends: (!!rq?.email || people.length > 0) && eventOn(cfg, key),
    };
  }),
);
