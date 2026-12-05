import { all, now, one, run } from '../../db.ts';
import * as L from './mail-logic.ts';
import { HttpErr, S, bad, notFound, wrap } from './ctx.ts';
import { audit, json, str } from './setup.ts';
import { access, canWork, threadFor } from './access.ts';

async function confirmOne(req, id, body?) {
  const o = await one('SELECT * FROM mail.outbound_emails WHERE id=?', id);
  if (!o) throw notFound();
  const t = await one('SELECT ref FROM mail.threads WHERE id=?', o.thread_id),
    { ch } = await threadFor(req, t.ref, { work: true });
  if (ch.mode !== 'live') throw bad('This mailbox is not live');
  const text = body != null ? str(body, 20000) : null;
  if (body != null && !text) throw bad('The reply is empty');
  const r = await run(
    `UPDATE mail.outbound_emails SET state='queued', approved_by_user_id=?, approved_at=?, send_after=?${text ? ', body_text=?, body_html=?' : ''} WHERE id=? AND state='pending_approval'`,
    req.user.id,
    now(),
    new Date(Date.now() + L.UNDO_SECONDS * 1000).toISOString(),
    ...(text ? [text, L.textToHtml(text)] : []),
    o.id,
  );
  if (r.changes) audit(req, 'confirm', 'outbound', o.id, { edited: !!text });
  return !!r.changes;
}

// Runs once at start, in order with the other mail desk files (see mail.js).
export async function register() {
  /* ================= API: Confirm queue (auto-replies waiting for a click) ================= */
  S.get(
    '/maildesk/confirm',
    wrap(async req => {
      const a = await access(req),
        ids = a.chans.filter(c => canWork(a, c)).map(c => c.id);
      if (!ids.length) return [];
      return all(
        `SELECT o.id, o.body_text, o.created_at, o.to_list, t.ref, t.subject, t.requester_name, t.requester_email, t.lane, c.address,
        (SELECT body_text FROM mail.inbound_emails i WHERE i.id=o.reply_to_email_id) their_text
      FROM mail.outbound_emails o JOIN mail.threads t ON t.id=o.thread_id JOIN mail.channels c ON c.id=o.channel_id
      WHERE o.channel_id = ANY(?::text[]) AND o.state='pending_approval' ORDER BY o.created_at LIMIT 200`,
        ids,
      ).then(r => r.map(x => ({ ...x, to_list: json(x.to_list, []), stale: Date.parse(x.created_at) < Date.now() - 864e5 })));
    }),
  );
  S.post(
    '/maildesk/outbound/:id/confirm',
    wrap(async req => {
      if (!(await confirmOne(req, req.params.id, req.body.body))) throw new HttpErr(409, 'GONE', 'Already confirmed or cancelled');
      return { ok: true };
    }),
  );
  S.post(
    '/maildesk/confirm-bulk',
    wrap(async req => {
      const ids = (Array.isArray(req.body.ids) ? req.body.ids : []).slice(0, 200).map(String);
      let n = 0;
      const skipped: any[] = [];
      for (const id of ids) {
        try {
          if (await confirmOne(req, id)) n++;
          else skipped.push({ id, why: 'Already confirmed or cancelled' });
        } catch (e) {
          skipped.push({ id, why: e.status === 404 ? 'Not found' : e.message });
        }
      }
      return { confirmed: n, skipped }; // one that cannot go does not stop the others
    }),
  );
}
