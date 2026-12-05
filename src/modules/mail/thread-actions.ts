import { insert, now, one, run, uid } from '../../db.ts';
import * as L from './mail-logic.ts';
import { HttpErr, S, bad, createTicket, notFound, tenantRow, wrap } from './ctx.ts';
import { audit, str } from './setup.ts';
import { threadFor } from './access.ts';
import { setStatus, slaEvent, slaFor } from './sla.ts';
import { ACTIVE } from './ai-call.ts';
import { filesForDesk } from './attachments.ts';
import { emit } from './apps.ts';

// Runs once at start, in order with the other mail desk files (see mail.js).
export async function register() {
  S.post(
    '/maildesk/outbound/:id/cancel',
    wrap(async req => {
      const o = await one('SELECT * FROM mail.outbound_emails WHERE id=?', req.params.id);
      if (!o) throw notFound();
      const t = await one('SELECT ref FROM mail.threads WHERE id=?', o.thread_id);
      await threadFor(req, t.ref, { work: true });
      const r = await run(
        "UPDATE mail.outbound_emails SET state='cancelled' WHERE id=? AND (state='pending_approval' OR (state='queued' AND send_after>?))",
        o.id,
        now(),
      );
      if (!r.changes) throw new HttpErr(409, 'ALREADY_SENT', 'Too late: this mail has already gone');
      audit(req, 'cancel', 'outbound', o.id);
      return { ok: true };
    }),
  );
  S.post(
    '/maildesk/threads/:ref/status',
    wrap(async req => {
      const { t } = await threadFor(req, req.params.ref, { work: true }),
        s = req.body.status;
      if (!['open', 'in_progress', 'hold', 'closed', 'rejected'].includes(s)) throw bad('Pick a status');
      if (t.status === 'forwarded') throw bad('This mail is a desk ticket now; change it there');
      await setStatus(t, s, now());
      const note = str(req.body.note, 2000);
      if (note)
        await insert('mail.thread_notes', {
          id: uid(),
          thread_id: t.id,
          author_user_id: req.user.id,
          body: `${{ open: 'Opened', in_progress: 'In progress', hold: 'On hold', closed: 'Closed', rejected: 'Rejected' }[s]}: ${note}`,
          created_at: now(),
        });
      audit(req, 'status', 'thread', t.id, { from: t.status, to: s });
      return { ok: true };
    }),
  );
  S.post(
    '/maildesk/threads/:ref/lane',
    wrap(async req => {
      const { t, ch } = await threadFor(req, req.params.ref, { work: true }),
        lane = req.body.lane;
      if (!L.LANES.includes(lane) || lane === 'review') throw bad('Pick a lane');
      const sla: Obj = t.first_responded_at ? {} : await slaFor(ch, lane, t.sla_started_at || t.created_at); // the clock still runs from when the mail arrived
      await run(
        `UPDATE mail.threads SET lane=?, updated_at=?${t.first_responded_at ? '' : ', sla_policy_id=?, first_response_due_at=?, sla_state=?'} WHERE id=?`,
        lane,
        now(),
        ...(t.first_responded_at
          ? []
          : [sla.sla_policy_id, sla.first_response_due_at, sla.sla_state && t.sla_state && t.sla_state !== 'on_track' ? t.sla_state : sla.sla_state]),
        t.id,
      );
      audit(req, 'lane', 'thread', t.id, { from: t.lane, to: lane });
      return { ok: true };
    }),
  );
  S.post(
    '/maildesk/threads/:ref/notes',
    wrap(async req => {
      const { t } = await threadFor(req, req.params.ref, { work: true }),
        body = str(req.body.body, 4000);
      if (!body) throw bad('Write the note first');
      await insert('mail.thread_notes', { id: uid(), thread_id: t.id, author_user_id: req.user.id, body, created_at: now() });
      await run('UPDATE mail.threads SET updated_at=? WHERE id=?', now(), t.id);
      return { ok: true };
    }),
  );
  // Forward to service: a normal desk ticket, made by the desk's own createTicket (the only link to desk code)
  S.post(
    '/maildesk/threads/:ref/forward',
    wrap(async req => {
      const { t, ch } = await threadFor(req, req.params.ref, { work: true });
      if (t.status === 'forwarded' && t.desk_ticket_id) {
        const ex = await one('SELECT id, ticket_no FROM tickets WHERE id=?', t.desk_ticket_id);
        if (ex) return { ticket_id: ex.id, ticket_no: ex.ticket_no, again: true };
      }
      if (!ACTIVE.includes(t.status)) throw bad('Only an open mail can be forwarded');
      const b = req.body || {},
        tn = await tenantRow(ch.tenant_id),
        first = await one('SELECT body_text FROM mail.inbound_emails WHERE thread_id=? ORDER BY received_at LIMIT 1', t.id);
      const desc = `${str(b.description, 8000) || first?.body_text || ''}\n\n— Forwarded from ${ch.address}, ${t.ref}`;
      const fd = b.form_data && typeof b.form_data === 'object' && !Array.isArray(b.form_data) ? b.form_data : {};
      const withFiles = b.attach_files === true ? await filesForDesk(t.id) : { files: [], skipped: [] };
      const tk = await createTicket(
        tn,
        {
          service_id: str(b.service_id, 64),
          location: str(b.location, 200) || undefined,
          form_data: fd,
          requestor_type: str(b.requestor_type, 20) || undefined /* the desk checks it */,
          name: str(b.name, 120) || t.requester_name || t.requester_email,
          email: t.requester_email,
          subject: str(b.subject, 200) || t.subject || '(no subject)',
          description: desc,
          idempotency_key: `mail:${t.id}`,
          merge: 'no',
          files: withFiles.files,
        },
        { channel: 'mail', actor: { type: 'user', id: req.user.id, name: req.user.name } },
      );
      const ts = now();
      const r = await run(
        `UPDATE mail.threads SET status='forwarded', desk_ticket_id=?, forwarded_service_id=?, forwarded_at=?, forwarded_by_user_id=?, updated_at=? WHERE id=? AND desk_ticket_id IS NULL`,
        tk.id,
        tk.service_id,
        ts,
        req.user.id,
        ts,
        t.id,
      );
      if (r.changes) {
        emit('mail.forwarded', t.id, { ticket_no: tk.ticket_no });
        await slaEvent(t.id, 'forwarded', [], { ticket_no: tk.ticket_no });
        await insert('mail.thread_notes', {
          id: uid(),
          thread_id: t.id,
          author_user_id: req.user.id,
          body: `Forwarded to the desk as ticket #${tk.ticket_no}.`,
          created_at: ts,
        });
      }
      audit(req, 'forward', 'thread', t.id, { ticket_id: tk.id, ticket_no: tk.ticket_no, files: withFiles.files.length });
      return { ticket_id: tk.id, ticket_no: tk.ticket_no, files: withFiles.files.length, files_skipped: withFiles.skipped };
    }),
  );
}
