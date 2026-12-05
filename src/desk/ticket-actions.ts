import { one, now, all, run, tx, uid, insert } from '../db.ts';
import { campusOn, assertTransition, ACTIVE } from '../../public/shared.js';
import { workingBetween, closePoints } from '../lib/sla.ts';
import crypto from 'node:crypto';
import { MERGEABLE, dayIn } from '../lib/merge.ts';
import {
  OPEN_TEAM,
  addEvent,
  award,
  calOf,
  dueFrom,
  fmtIST,
  holdReasons,
  leaveHold,
  nextTicketNo,
  normNo,
  saveFiles,
  targetHours,
  teamEmails,
  tenantRow,
} from './domain.ts';
import { liveNotice } from './notices-public.ts';
import { base } from '../core/app.ts';
import { HttpErr, audit, bad, notFound, req_, wrap } from '../core/http.ts';
import { S } from '../core/sign-in.ts';
import { loadTicket, loadWork, requesterNote } from './tickets.ts';
import { notify, ticketVars } from '../core/notify.ts';
import { actorOf, noteText, notifyRequestors, recount, requestorVars } from './ticket-kit.ts';
import { closeEarlier } from './duplicates.ts';
import { doReopen, reopenDeciders, stillAs } from './public.ts';
import { isAdmin } from '../core/auth.ts';

// ---------- sharing a notice or policy in a reply ----------
// A provider picks live notices / policies of the ticket's team (its main team's, or the campus's) and they go with the reply:
// listed on the ticket and in the email as "Please see: …" with a link to the page. Only live ones, at most 5 per reply.
const shareScope = async t => {
  const sv = await one('SELECT id, parent_id FROM services WHERE id=?', t.service_id);
  return [sv.id, sv.parent_id || sv.id];
};
async function shareable(t) {
  const [a, b2] = await shareScope(t),
    n = now();
  return all(
    `SELECT x.id, coalesce(x.kind,'notice') kind, x.title, x.audience, x.important, coalesce(s.name, 'Whole campus') team, (SELECT count(*)::int FROM notice_files f WHERE f.notice_id=x.id) files
    FROM notices x LEFT JOIN services s ON s.id=x.service_id WHERE x.tenant_id=? AND (x.service_id IN (?, ?) OR x.service_id IS NULL) AND ${liveNotice('x')}
    ORDER BY (x.service_id IS NULL), coalesce(x.kind,'notice') DESC, x.important DESC, x.title LIMIT 50`,
    t.tenant_id,
    a,
    b2,
    n,
    n,
  ).then(async l => {
    const tn = await tenantRow(t.tenant_id);
    return l.filter(x => campusOn(tn, x.kind === 'policy' ? 'policies' : 'notices'));
  });
}
export async function sharedItems(t, ids) {
  ids = [...new Set((Array.isArray(ids) ? ids : []).map(String))];
  if (!ids.length) return [];
  if (ids.length > 5) throw bad('Share at most 5 notices or policies in one reply');
  const ok = await shareable(t),
    tn = await tenantRow(t.tenant_id);
  return ids.map(id => {
    const x = ok.find(y => y.id === id);
    if (!x) throw bad('That notice or policy has ended or is not for this team. Pick it again.');
    return { id: x.id, kind: x.kind, title: x.title, team: x.team, url: `${base()}/#/d/${tn.slug}/notices/${x.id}` };
  });
}
// in the email: "Please see:" with each title as a link (the mailer builds it from `shared`; typed text can't add links)
export const sharedVars = items => ({
  shared: items.map(x => ({ title: x.title, url: x.url, label: `${x.kind === 'policy' ? 'Policy' : 'Notice'}, ${x.team}` })),
});
const countShared = items => Promise.all(items.map(x => run('UPDATE notices SET shared=coalesce(shared,0)+1 WHERE id=?', x.id)));
S.get(
  '/tickets/:id/shareable',
  wrap(async req => shareable(await loadTicket(req))),
);
S.post(
  '/tickets/:id/status',
  wrap(async req => {
    const t = await loadWork(req),
      to = req.body.to;
    let note = noteText(req_(req.body.note, 'Please write a note')),
      meta: Obj = {};
    if (!req.body.is_internal) {
      const pub = await requesterNote(t, note, req.body.approved, req.body.typed);
      note = pub.body;
      meta = { ...pub.meta };
    }
    const shared = req.body.is_internal ? [] : await sharedItems(t, req.body.shared);
    if (shared.length) meta = { ...meta, shared };
    if (t.status === 'closed' && to === 'open') {
      // staff reopen a closed ticket: the requester is told (unless the note is internal), like every other step
      if (t.reopen_requested_at)
        throw new HttpErr(
          409,
          'REOPEN_REQUESTED',
          'The requester has asked to reopen this ticket. Answer them with “Accept and reopen” or “Decline” at the top of the ticket.',
        );
      await doReopen(t, actorOf(req), note, { internal: !!req.body.is_internal, meta, files: req.body.files });
      if (!req.body.is_internal) {
        await countShared(shared);
        await notifyRequestors(t, 'status_open', await ticketVars(t, { note, ...sharedVars(shared), actor_name: req.user.name }));
      }
      return { ok: true };
    }
    assertTransition(t.status, to);
    const ts = now();
    await tx(async () => {
      // only if the status is still what we read: two clicks at once must not both close (and award points)
      if (to === 'hold') {
        const hr = holdReasons(await tenantRow(t.tenant_id)).find(r => r.key === req.body.hold_reason);
        if (!hr) throw bad('Pick a hold reason');
        const hdue = await dueFrom(t.tenant_id, ts, hr.hours * 60, t.service_id);
        stillAs(
          await run(
            'UPDATE tickets SET status=?, hold_started_at=?, hold_reason=?, hold_due_at=?, hold_by=?, updated_at=? WHERE id=? AND status=?',
            to,
            ts,
            hr.key,
            hdue,
            req.user.id,
            ts,
            t.id,
            t.status,
          ),
        );
        meta = { ...meta, hold_reason: hr.label, hold_due_at: hdue };
      } else if (to === 'in_progress' || to === 'open') {
        // start work, or resume after a hold
        let held = 0,
          due = t.due_at;
        if (t.status === 'hold') ({ held, due } = await leaveHold(t, ts));
        stillAs(
          await run(
            'UPDATE tickets SET status=?, held_minutes=held_minutes+?, work_held=coalesce(work_held,0)+?, due_at=?, hold_started_at=NULL, hold_reason=NULL, hold_due_at=NULL, updated_at=? WHERE id=? AND status=?',
            to,
            held,
            held,
            due,
            ts,
            t.id,
            t.status,
          ),
        );
      } else {
        let held = 0,
          due = t.due_at;
        if (t.status === 'hold') ({ held, due } = await leaveHold(t, ts));
        stillAs(
          await run(
            'UPDATE tickets SET status=?, closed_at=?, closed_by=?, held_minutes=held_minutes+?, work_held=coalesce(work_held,0)+?, due_at=?, hold_started_at=NULL, hold_reason=NULL, hold_due_at=NULL, updated_at=? WHERE id=? AND status=?',
            to,
            ts,
            req.user.id,
            held,
            held,
            due,
            ts,
            t.id,
            t.status,
          ),
        );
        if (to === 'closed' && due) {
          // share of the SLA window used: before due → 1 - remaining/target, after due → 1 + late/target
          const cal = await calOf(t.tenant_id, t.service_id),
            target = (await targetHours(t.tenant_id, t.service_id, t.priority)) * 60;
          const ratio = ts <= due ? 1 - workingBetween(cal, ts, due) / target : 1 + workingBetween(cal, due, ts) / target;
          const rule = closePoints(ratio);
          await award(t, req.user.id, rule.points, rule.reason);
          meta = { ...meta, points: rule.points, sla_used_pct: Math.round(ratio * 100) };
        }
      }
      if (t.queued) await run('UPDATE tickets SET queued=0 WHERE id=?', t.id); // a provider took it early, before its day in the queue
      // "Internal": the note (and its photos) is for the team only. The step itself is never secret: the requester's page
      // shows that the ticket was put on hold, resumed or closed, without the words.
      const ev = await addEvent(t, actorOf(req), 'status_changed', { from: t.status, to, body: req.body.is_internal ? '' : note, meta });
      const at = req.body.is_internal ? await addEvent(t, actorOf(req), 'note', { body: note, internal: true }) : ev;
      await saveFiles(t, at, req.body.files, 'user');
    });
    if (!req.body.is_internal) {
      // after a hold, moving to "in progress" is a resume ("work resumed"); from open it is a fresh start ("work started")
      const key =
        to === 'closed' && t.kind === 'suggestion'
          ? 'suggestion_closed'
          : to !== 'in_progress'
            ? 'status_' + to
            : t.status === 'hold'
              ? 'status_open'
              : 'status_in_progress';
      await countShared(shared);
      await notifyRequestors(
        t,
        key,
        await ticketVars(t, {
          note,
          ...sharedVars(shared),
          actor_name: req.user.name,
          hold_reason: meta.hold_reason || '',
          resume_by: meta.hold_due_at ? fmtIST(meta.hold_due_at) : '',
        }),
      );
    }
    const closedEarlier =
      to === 'closed' && req.body.close_earlier && t.location_key && t.problem_key ? await closeEarlier(t, req, note, !!req.body.is_internal) : 0;
    return { ok: true, points: meta.points, closed_earlier: closedEarlier };
  }),
);
S.post(
  '/tickets/:id/notes',
  wrap(async req => {
    const t = await loadWork(req),
      raw = noteText(req_(req.body.body, 'Write a note'));
    const pub = req.body.is_internal ? { body: raw, meta: {} } : await requesterNote(t, raw, req.body.approved, req.body.typed),
      body = pub.body;
    const shared = req.body.is_internal ? [] : await sharedItems(t, req.body.shared);
    await tx(async () => {
      const ev = await addEvent(t, actorOf(req), 'note', { body, internal: req.body.is_internal, meta: shared.length ? { ...pub.meta, shared } : pub.meta });
      await saveFiles(t, ev, req.body.files, 'user');
      await run('UPDATE tickets SET updated_at=? WHERE id=?', now(), t.id);
    });
    if (!req.body.is_internal) {
      await countShared(shared);
      await notifyRequestors(t, 'note', await ticketVars(t, { note: body, ...sharedVars(shared), actor_name: req.user.name }));
    }
    return { ok: true };
  }),
);
S.post(
  '/tickets/:id/transfer',
  wrap(async req => {
    const t = await loadWork(req),
      pub = await requesterNote(t, req_(req.body.note, 'Please write a note'), req.body.approved, req.body.typed),
      note = pub.body;
    if (![...ACTIVE, 'hold'].includes(t.status))
      throw new HttpErr(409, 'BAD_TRANSITION', 'Only active or on-hold tickets can be transferred', { current: t.status });
    const ns = await one(`SELECT * FROM services s WHERE s.id=? AND s.tenant_id=? AND ${OPEN_TEAM('s')}`, req.body.service_id, req.tenantId);
    if (!ns || ns.id === t.service_id) throw notFound();
    const old = await one('SELECT name FROM services WHERE id=?', t.service_id),
      oldTeam = await teamEmails(t.tenant_id, t.service_id),
      ts = now();
    // the new team starts with its own full target from now: a ticket that arrives late is not escalated on them a minute later
    // (and the requester is not sent the "escalated" apology a second time). On hold, the held time is counted from the move.
    const due = t.kind === 'suggestion' ? null : await dueFrom(t.tenant_id, ts, (await targetHours(t.tenant_id, ns.id, t.priority)) * 60, ns.id);
    const heldSoFar = t.status === 'hold' && t.hold_started_at ? workingBetween(await calOf(t.tenant_id, t.service_id), t.hold_started_at, ts) : 0;
    // work_from: the time with the old team is not the new team's work time (Fair Score)
    await tx(async () => {
      stillAs(
        await run(
          'UPDATE tickets SET service_id=?, escalated_at=NULL, escalated_to=NULL, due_at=?, work_from=?, work_held=0, held_minutes=held_minutes+?, hold_started_at=CASE WHEN status=? THEN ? ELSE hold_started_at END, updated_at=? WHERE id=? AND service_id=? AND status=?',
          ns.id,
          due,
          ts,
          heldSoFar,
          'hold',
          ts,
          ts,
          t.id,
          t.service_id,
          t.status,
        ),
      );
      await addEvent(t, actorOf(req), 'transferred', { from: old.name, to: ns.name, body: note, meta: pub.meta });
    });
    const tv = await ticketVars(t, { note, actor_name: req.user.name, from_service: old.name, to_service: ns.name });
    await notify(t, [...oldTeam, ...(await teamEmails(t.tenant_id, ns.id))], 'transferred', tv);
    await notifyRequestors(t, 'transferred_requestor', tv);
    return { ok: true };
  }),
);
// A provider joins another ticket for the same problem and room into this one. Its students move here keeping their own numbers
// (someone already here keeps their one row); the joined ticket closes through no close path (no closer, no points, no closed email)
// and points here, so the problem counts once. Its history stays on it: this ticket gets one internal summary of its complaint and its photos.
S.post(
  '/tickets/:id/join',
  wrap(async req => {
    const t = await loadWork(req),
      raw = String(req.body.ticket_no ?? '')
        .trim()
        .replace(/^#/, '');
    if (!raw) throw bad('Pick the ticket number to join');
    const no = normNo(raw),
      row = await one('SELECT ticket_id FROM ticket_requestors WHERE tenant_id=? AND ticket_no=? AND detached_at IS NULL', t.tenant_id, no);
    const o =
      (await one('SELECT * FROM tickets WHERE tenant_id=? AND ticket_no=?', t.tenant_id, no)) ||
      (row && (await one('SELECT * FROM tickets WHERE id=?', row.ticket_id))); // a student's own number finds their ticket
    if (!o) throw bad(`No ticket #${no} on this campus`);
    if (o.id === t.id) throw bad('That is this ticket');
    if (o.joined_into)
      throw bad(`That ticket was already joined into #${(await one('SELECT ticket_no FROM tickets WHERE id=?', o.joined_into))?.ticket_no || '?'}`);
    if (o.service_id !== t.service_id) {
      const sv = async id => (await one('SELECT name FROM services WHERE id=?', id))?.name;
      throw bad(`Different service: ${await sv(t.service_id)} vs ${await sv(o.service_id)}`);
    }
    if (!t.location_key) throw bad('No place on this ticket');
    if (!o.location_key) throw bad('No place on that ticket');
    if (o.location_key !== t.location_key) throw bad(`Different room: ${t.location} vs ${o.location}`);
    if (!MERGEABLE.includes(o.status)) throw bad('That ticket is closed or rejected');
    if (!MERGEABLE.includes(t.status)) throw bad('This ticket is closed or rejected');
    const ts = now();
    let moved: any[] = [];
    await tx(async () => {
      // both tickets locked in one order, then checked again: two providers joining A into B and B into A at once cannot both win
      const live = await all(
        'SELECT id FROM tickets WHERE id IN (?, ?) AND joined_into IS NULL AND status IN (' + MERGEABLE.map(() => '?').join() + ') ORDER BY id FOR UPDATE',
        t.id,
        o.id,
        ...MERGEABLE,
      );
      if (live.length < 2) throw bad('One of these tickets changed just now. Open it again.');
      // the joined ticket leaves the team's daily queue too: it takes no slot
      await run(
        `UPDATE tickets SET status='closed', closed_at=?, closed_by=NULL, joined_into=?, queued=0, queue_day=NULL, lands_at=NULL, updated_at=? WHERE id=?`,
        ts,
        t.id,
        ts,
        o.id,
      );
      const rows = await all('SELECT * FROM ticket_requestors WHERE ticket_id=? AND detached_at IS NULL ORDER BY raised_at', o.id);
      const here = new Set((await all('SELECT contact FROM ticket_requestors WHERE ticket_id=? AND detached_at IS NULL', t.id)).map(r => r.contact));
      moved = rows.filter(r => !here.has(r.contact));
      const created = (await one("SELECT id FROM ticket_events WHERE ticket_id=? AND event_type='created' ORDER BY id LIMIT 1", o.id))?.id;
      const people = rows.length;
      const ev = await addEvent(t, actorOf(req), 'joined', {
        internal: true,
        body: `Joined #${o.ticket_no} (${people} student${people === 1 ? '' : 's'}): ${o.subject}${o.description ? ' — ' + o.description : ''}`,
        meta: { joined_ticket_id: o.id, joined_ticket_no: o.ticket_no, moved: moved.length },
      });
      for (const r of moved) {
        // a moved first report keeps its photos as its own (they sat on the joined ticket's created event)
        const own = r.event_id || (r.is_first ? created : null);
        // a report from before own numbers (db.js numbers them at start; this is the backstop): its own number and token now, never the survivor's
        const no = r.ticket_no || (await nextTicketNo({ id: t.tenant_id })),
          tok = r.ticket_no ? r.tracking_token : crypto.randomBytes(24).toString('base64url');
        await run('UPDATE ticket_requestors SET ticket_id=?, is_first=0, event_id=?, ticket_no=?, tracking_token=? WHERE id=?', t.id, own, no, tok, r.id);
        Object.assign(r, { ticket_id: t.id, is_first: 0, event_id: own, ticket_no: no, tracking_token: tok });
      }
      // the joined ticket's photos come here: the moved students' own stay theirs (their page and emails show them), the rest go under the summary
      const keep = moved.map(r => r.event_id).filter(Boolean);
      await run(
        `UPDATE attachments SET ticket_id=?, event_id=? WHERE ticket_id=?${keep.length ? ` AND (event_id IS NULL OR event_id NOT IN (${keep.map(() => '?').join()}))` : ''}`,
        t.id,
        ev,
        o.id,
        ...keep,
      );
      if (keep.length) await run('UPDATE attachments SET ticket_id=? WHERE ticket_id=?', t.id, o.id);
      await addEvent(o, actorOf(req), 'joined_into', { internal: true, to: t.ticket_no, meta: { survivor_id: t.id } });
      await recount(t, ts);
      await audit(req, 'ticket.join', 'ticket', t.id, { joined: o.ticket_no });
    });
    const vars = await ticketVars(t, { actor_name: req.user.name }); // a requestor's email carries their own number only: any other number opens another student's page
    for (const r of moved) if (String(r.contact || '').includes('@')) await notify(t, [r.contact], 'joined_into', await requestorVars(t, vars, r));
    return { ok: true, moved: moved.length, survivor_no: t.ticket_no };
  }),
);
// A provider splits one student's report out of a shared ticket: not the same problem after all. The student keeps their number and
// tracking token and gets a ticket of their own from their stored complaint, its clock starting now (its created event notes when they
// first reported, so it is never handed over already overdue); their photos go with them. This ticket counts one fewer, and its priority
// follows the count down as well as up unless a provider set it by hand. The student's email and page carry their own number only.
// A student who first reported on a ticket that was later joined here gets that ticket back (it still holds their number): a wrong join undone.
S.post(
  '/tickets/:id/requestors/:rid/split',
  wrap(async req => {
    const t0 = await loadWork(req),
      note = String(req.body.note ?? '')
        .trim()
        .slice(0, 2000);
    const row0 = await one('SELECT * FROM ticket_requestors WHERE id=? AND ticket_id=?', req.params.rid, t0.id);
    if (!row0) throw notFound();
    if (row0.is_first) throw bad('That is the first requester; split the others instead');
    if (row0.detached_at) throw bad('Already split out');
    if (!MERGEABLE.includes(t0.status) || t0.joined_into) throw bad('The ticket is closed');
    const own = row0.ticket_no && (await one('SELECT id, joined_into FROM tickets WHERE tenant_id=? AND ticket_no=?', t0.tenant_id, row0.ticket_no)); // their number is a ticket joined in
    if (own && !own.joined_into) throw bad(`#${row0.ticket_no} is already a ticket of its own`);
    // the note goes to the student: tidied like every requestor-facing note, and kept on the public event they see
    const said = note ? await requesterNote(t0, note, req.body.approved) : { body: '', meta: {} },
      told = said.body ? `\n${said.body}` : '';
    const ts = now(),
      tn = await tenantRow(t0.tenant_id),
      svc = await one('SELECT name FROM services WHERE id=?', t0.service_id);
    let nt, first;
    await tx(async () => {
      // the tickets and the row locked (in one order, as the join does), then checked again: two providers splitting the same student at once make one ticket
      const locked = await all(`SELECT * FROM tickets WHERE id IN (${own ? '?, ?' : '?'}) ORDER BY id FOR UPDATE`, t0.id, ...(own ? [own.id] : []));
      const t = locked.find(x => x.id === t0.id),
        o = own && locked.find(x => x.id === own.id);
      if (!t || t.joined_into || !MERGEABLE.includes(t.status)) throw bad('The ticket is closed');
      const row = await one('SELECT * FROM ticket_requestors WHERE id=? FOR UPDATE', row0.id);
      if (!row || row.ticket_id !== t.id) throw bad('This ticket changed just now. Open it again.'); // a join moved them meanwhile
      if (row.detached_at) throw bad('Already split out');
      if (!row.ticket_no) {
        // a report from before own numbers (the backstop to db.js): it gets its own number and token now, never the shared one
        Object.assign(row, { ticket_no: await nextTicketNo({ id: t.tenant_id }), tracking_token: crypto.randomBytes(24).toString('base64url') });
        await run('UPDATE ticket_requestors SET ticket_no=?, tracking_token=? WHERE id=?', row.ticket_no, row.tracking_token, row.id);
      }
      if (own) {
        if (!o?.joined_into) throw bad('That ticket changed just now. Open it again.');
        // their own ticket opens again with a fresh target from now (it reaches the team now: later recounts start from here too)
        await run(
          `UPDATE tickets SET joined_into=NULL, status='open', closed_at=NULL, closed_by=NULL, due_at=?, held_minutes=0, work_from=NULL, work_held=0, hold_started_at=NULL, hold_reason=NULL, hold_due_at=NULL,
        reopen_requested_at=NULL, reopen_request_note=NULL, queued=0, queue_day=?, lands_at=?, updated_at=? WHERE id=?`,
          await dueFrom(o.tenant_id, ts, (await targetHours(o.tenant_id, o.service_id, o.priority)) * 60, o.service_id),
          dayIn(tn.timezone || 'Asia/Kolkata', ts),
          ts,
          ts,
          o.id,
        );
        // the join moved their first row here with their photos under that ticket's created event: both go back
        await run('UPDATE ticket_requestors SET ticket_id=?, is_first=1, event_id=NULL WHERE id=?', o.id, row.id);
        if (row.event_id) await run('UPDATE attachments SET ticket_id=? WHERE ticket_id=? AND event_id=?', o.id, t.id, row.event_id);
        await recount(await one('SELECT * FROM tickets WHERE id=?', o.id), ts, { allowDown: true }); // its count, and the priority that count calls for (one rule)
        await addEvent(o, actorOf(req), 'separated', {
          body: `Split out of a shared ticket; handled separately again${told}`,
          meta: { split_from: t.ticket_no, ...said.meta },
        });
        await addEvent(t, actorOf(req), 'split_back', {
          internal: true,
          body: `${row.name} (${row.ticket_no}) split back to their own ticket`,
          meta: { to_ticket: o.id, note: said.body },
        });
        nt = await one('SELECT * FROM tickets WHERE id=?', o.id);
        first = await one('SELECT * FROM ticket_requestors WHERE id=?', row.id);
      } else {
        nt = await insert('tickets', {
          id: uid(),
          tenant_id: t.tenant_id,
          ticket_no: row.ticket_no,
          service_id: t.service_id,
          requestor_id: row.requestor_id,
          subject: row.subject || svc.name,
          description: row.description,
          location: t.location,
          form_data: row.form_data || '{}', // never the first student's
          priority: 'medium',
          status: 'open',
          channel: t.channel,
          is_internal: 0,
          created_by_user_id: null,
          due_at: await dueFrom(t.tenant_id, ts, (await targetHours(t.tenant_id, t.service_id, 'medium')) * 60, t.service_id),
          kind: 'issue',
          tracking_token: row.tracking_token,
          idempotency_key: null,
          created_at: ts,
          updated_at: ts,
          held_minutes: 0,
          reopen_count: 0,
          location_key: t.location_key,
          problem_key: null,
          problem_label: t.problem_label,
          created_date: dayIn(tn.timezone || 'Asia/Kolkata', ts),
          affected_count: 1,
          priority_by_staff: 0,
          not_merged: 0, // a different problem: no report joins it, no close closes it with the shared one
          queued: 0,
          queue_day: dayIn(tn.timezone || 'Asia/Kolkata', ts),
          lands_at: null,
        });
        await run('UPDATE ticket_requestors SET detached_at=?, detached_to=? WHERE id=?', ts, nt.id, row.id); // keeps its copy of the number: detached rows are out of the index and lookups
        first = await insert('ticket_requestors', {
          id: uid(),
          tenant_id: t.tenant_id,
          ticket_id: nt.id,
          ticket_no: row.ticket_no,
          tracking_token: row.tracking_token,
          requestor_id: row.requestor_id,
          name: row.name,
          contact: row.contact,
          photo_url: row.photo_url,
          raised_at: row.raised_at,
          is_first: 1,
          subject: nt.subject,
          description: row.description,
          form_data: nt.form_data,
        });
        // the created event is public (the student's page and later emails show it): the shared ticket's number stays in its staff-only meta
        const ev = await addEvent(nt, actorOf(req), 'created', {
          to: svc.name,
          body: `Split out of a shared ticket; first reported ${fmtIST(row.raised_at)}${told}`,
          meta: { split_from: t.ticket_no, reported_at: row.raised_at, ...said.meta },
        });
        if (row.event_id) await run('UPDATE attachments SET ticket_id=?, event_id=? WHERE ticket_id=? AND event_id=?', nt.id, ev, t.id, row.event_id);
        await addEvent(t, actorOf(req), 'split_out', {
          internal: true,
          body: `${row.name} (${row.ticket_no}) split out as its own ticket`,
          meta: { to_ticket: nt.id, note: said.body },
        });
      }
      await recount(t, ts, { allowDown: true });
      await audit(req, 'ticket.split', 'ticket', t.id, { to: nt.ticket_no, ...(own ? { revived: true } : {}) });
    });
    // the student only (the providers already have them on this ticket): their own number, link and complaint
    if (String(first.contact || '').includes('@'))
      await notify(nt, [first.contact], 'split_out', await requestorVars(nt, await ticketVars(nt, { note: said.body, actor_name: req.user.name }), first));
    return { ok: true, ticket_id: nt.id, ticket_no: nt.ticket_no, ...(own ? { revived: true } : {}) };
  }),
);
// A requestor asked to reopen: the provider who closed it (or an admin) accepts (it reopens, with a fresh target) or declines (it stays closed)
S.post(
  '/tickets/:id/reopen-request',
  wrap(async req => {
    const t = await loadWork(req),
      decision = req.body.decision,
      pub = await requesterNote(t, req_(req.body.note, 'Please write a note for the requester'), req.body.approved, req.body.typed),
      note = pub.body;
    if (!t.reopen_requested_at || t.status !== 'closed') throw new HttpErr(409, 'BAD_TRANSITION', 'There is no reopen request on this ticket');
    const deciders = await reopenDeciders(t);
    if (!isAdmin(req.user) && !deciders.some(x => x.id === req.user.id))
      throw new HttpErr(403, 'FORBIDDEN', `Only ${deciders.map(x => x.name).join(' or ') || 'the provider who closed it'} or an admin can decide`);
    if (decision === 'accept') {
      await doReopen(t, actorOf(req), note, { penalty: true, meta: pub.meta });
      await notifyRequestors(t, 'reopen_accepted', await ticketVars(t, { note, actor_name: req.user.name }));
      return { ok: true, status: 'open' };
    }
    if (decision !== 'decline') throw bad('Pick accept or decline');
    await tx(async () => {
      stillAs(
        await run(
          'UPDATE tickets SET reopen_requested_at=NULL, reopen_request_note=NULL, updated_at=? WHERE id=? AND status=? AND reopen_requested_at IS NOT NULL',
          now(),
          t.id,
          'closed',
        ),
      );
      await addEvent(t, actorOf(req), 'reopen_declined', { body: note, meta: pub.meta });
    });
    await notifyRequestors(t, 'reopen_declined', await ticketVars(t, { note, actor_name: req.user.name }));
    return { ok: true, status: 'closed' };
  }),
);
