import { all, insert, now, one, run, tx, uid } from '../../db.ts';
import * as L from './mail-logic.ts';
import { MAIL_ON } from './core.ts';
import { tenantRow } from './ctx.ts';
import { env, getSet, json } from './setup.ts';
import { calFor, setStatus, slaEvent } from './sla.ts';
import { ACTIVE } from './ai-call.ts';
import { emit } from './apps.ts';
import { graph, mbox } from './graph.ts';

// one auto-reply per sender a day holds even when two of their mails are read at the same moment
export const draftAck = (ch, t, inb, reading) =>
  tx(async () => {
    await one('SELECT pg_advisory_xact_lock(hashtext(?)) x', `ack|${ch.tenant_id}|${String(t.requester_email).toLowerCase()}`);
    return draftAckNow(ch, t, inb, reading);
  });
async function draftAckNow(ch, t, inb, reading) {
  const tn = await tenantRow(ch.tenant_id),
    headers = json(inb.headers, {});
  const acks = await one(
    `SELECT count(*)::int n FROM mail.outbound_emails o JOIN mail.threads x ON x.id=o.thread_id WHERE o.origin='auto_ack' AND o.state<>'cancelled'
      AND lower(x.requester_email)=? AND o.created_at>?`,
    t.requester_email,
    new Date(Date.now() - 864e5).toISOString(),
  );
  const why = L.blockReason({
    from_email: t.requester_email,
    headers,
    lane: t.lane,
    mode: ch.mode,
    killSwitch: (await getSet('auto_reply_paused')) === '1',
    ackedThisThread: !!(await one("SELECT 1 x FROM mail.outbound_emails WHERE thread_id=? AND origin='auto_ack'", t.id)),
    acksToSenderLast24h: acks.n,
  });
  if (why) return null;
  const tpl = L.pickTemplate(
    await all(
      "SELECT * FROM mail.reply_templates WHERE kind='auto_ack' AND active=1 AND (tenant_id=? OR tenant_id IS NULL) AND (channel_id=? OR channel_id IS NULL)",
      tn.id,
      ch.id,
    ),
    { kind: 'auto_ack', tenantId: tn.id, channelId: ch.id, category: t.category },
  );
  if (!tpl) return null;
  const p = t.sla_policy_id && (await one('SELECT first_response_mins m FROM mail.sla_policies WHERE id=?', t.sla_policy_id));
  const name = t.requester_name || reading?.name || '',
    vars = {
      first_name: name.split(/\s+/)[0] || 'Sir/Madam',
      name: name || 'Sir/Madam',
      ref: t.ref,
      campus: tn.name,
      team: ch.display_name || ch.address,
      mailbox_name: ch.display_name || ch.address,
      eta: L.eta(now(), await calFor(ch), p?.m || 450),
      post: reading?.post || '',
      subject: t.subject || '',
      status: 'received',
    };
  const body = L.render(tpl.body, vars);
  return insert('mail.outbound_emails', {
    id: uid(),
    channel_id: ch.id,
    thread_id: t.id,
    reply_to_email_id: inb.id,
    origin: 'auto_ack',
    template_id: tpl.id,
    to_list: JSON.stringify([t.requester_email]),
    subject: tpl.subject ? L.render(tpl.subject, vars) : null,
    body_text: body,
    body_html: L.textToHtml(body),
    ...L.initialOutbound(ch.ack_mode, now()),
    created_at: now(),
  });
}

/* ================= sending replies (after the undo window) ================= */
// what a reply does to its thread once it has really gone: the first reply stops the clock; "Send and close" closes it
async function afterSent(o) {
  const t = await one('SELECT * FROM mail.threads WHERE id=?', o.thread_id);
  if (!t) return;
  const ts = now();
  if (o.origin === 'ui' && !t.first_responded_at) {
    const f = L.onFirstResponse(t, ts);
    const r = await run(
      'UPDATE mail.threads SET first_responded_at=?, sla_state=CASE WHEN sla_state IS NULL THEN NULL ELSE ? END, updated_at=? WHERE id=? AND first_responded_at IS NULL',
      ts,
      f.sla_state,
      ts,
      t.id,
    );
    if (r.changes && t.sla_policy_id) await slaEvent(t.id, 'met', [], { late: f.sla_state === 'breached_met' });
  }
  // a person has answered: a "we got your mail" auto-reply still waiting to be confirmed would now arrive after the answer, so it is dropped
  if (o.origin === 'ui')
    await run(
      "UPDATE mail.outbound_emails SET state='cancelled', error='Not needed: an officer replied first' WHERE thread_id=? AND origin='auto_ack' AND state='pending_approval'",
      t.id,
    );
  if (o.origin === 'ui') emit('mail.replied', t.id, { to: json(o.to_list, [])[0] || '' });
  if (o.close_after && ACTIVE.includes(t.status)) await setStatus(t, 'closed', ts);
}
export const note = (thread_id, body) => insert('mail.thread_notes', { id: uid(), thread_id, author_name: 'ONE Desk', body, created_at: now() });
let sending = false;
// replies go out several at a time (each is its own Graph draft and send), and the loop keeps going while more are due
let SENDERS; // set in register() below, in the original order

const eachAtOnce = async (list, n, fn) => {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, list.length) }, async () => {
      while (i < list.length) await fn(list[i++]);
    }),
  );
};
export async function sendDue() {
  if (sending) return;
  sending = true;
  try {
    for (let round = 0; round < 20; round++) {
      const due = await tx(async () => {
        const rows = await all(
          `SELECT o.* FROM mail.outbound_emails o JOIN mail.channels c ON c.id=o.channel_id JOIN tenants n ON n.id=c.tenant_id AND ${MAIL_ON}
          WHERE o.state='queued' AND o.send_after<=? AND c.mode='live' ORDER BY o.send_after LIMIT 30 FOR UPDATE OF o SKIP LOCKED`,
          now(),
        );
        if (rows.length)
          await run(
            "UPDATE mail.outbound_emails SET state='sending', started_at=? WHERE id = ANY(?::text[])",
            now(),
            rows.map(r => r.id),
          );
        return rows;
      });
      if (!due.length) break;
      await eachAtOnce(due, SENDERS, async o => {
        const ch = await one('SELECT * FROM mail.channels WHERE id=?', o.channel_id);
        try {
          const to = json(o.to_list, []).map(a => ({ emailAddress: { address: a } })),
            cc = json(o.cc_list, []).map(a => ({ emailAddress: { address: a } }));
          // an auto-reply says so, so other auto-responders do not answer it (Graph allows only X- headers)
          const auto = o.origin === 'auto_ack' ? { internetMessageHeaders: [{ name: 'X-Auto-Response-Suppress', value: 'All' }] } : {};
          const inb = o.reply_to_email_id && (await one('SELECT provider_message_id FROM mail.inbound_emails WHERE id=?', o.reply_to_email_id));
          const t = await one('SELECT ref, subject FROM mail.threads WHERE id=?', o.thread_id);
          // the mail number in front of the subject, so the sender and the officers quote the same number: "RE: [SMRU-0001] Fees"
          const subject = o.subject ? L.subjectWith(t.ref, o.subject) : L.subjectWith(t.ref, t.subject, true);
          // the last step (send, or sendMail) is the one that delivers: if it fails without a clear "refused", the mail may have gone.
          // Earlier steps (making and filling the draft) never send anything, so they are simply tried again.
          const finalStep = fn =>
            fn().catch(e => {
              if (!e.notSent && !(e.status >= 400 && e.status < 500)) e.unsure = true;
              throw e;
            });
          const fresh = () =>
            finalStep(() =>
              graph('POST', `${mbox(ch.address)}/sendMail`, {
                message: { subject, toRecipients: to, ccRecipients: cc, body: { contentType: 'HTML', content: o.body_html }, ...auto },
                saveToSentItems: true,
              }),
            );
          if (inb) {
            // a reply in the same conversation (Outlook keeps it threaded), with our subject: draft → our text above the quoted mail → send
            let draft = null;
            const mk = msg => graph('POST', `${mbox(ch.address)}/messages/${encodeURIComponent(inb.provider_message_id)}/createReply`, { message: msg });
            try {
              try {
                draft = await mk({ toRecipients: to, ccRecipients: cc, ...auto });
              } catch (e) {
                if (e.status !== 400 || !auto.internetMessageHeaders) throw e;
                draft = await mk({ toRecipients: to, ccRecipients: cc });
              } // headers refused here: send without them
              const quoted = String(draft.body?.content || ''),
                content = /<body[^>]*>/i.test(quoted)
                  ? quoted.replace(/<body[^>]*>/i, m => m + o.body_html + '<br>')
                  : o.body_html + (quoted ? '<br>' + quoted : '');
              await graph('PATCH', `${mbox(ch.address)}/messages/${encodeURIComponent(draft.id)}`, {
                subject,
                toRecipients: to,
                ccRecipients: cc,
                body: { contentType: 'HTML', content },
              });
              await finalStep(() => graph('POST', `${mbox(ch.address)}/messages/${encodeURIComponent(draft.id)}/send`));
            } catch (e) {
              // never leave a draft quoting their mail in Outlook (if it was sent after all, it is in Sent Items and this finds nothing)
              if (draft?.id) await graph('DELETE', `${mbox(ch.address)}/messages/${encodeURIComponent(draft.id)}`).catch(() => {});
              if (e.status !== 404 || draft) throw e;
              await fresh(); // the mail was moved or deleted in Outlook: send it as a new mail instead
            }
          } else await fresh();
          await run("UPDATE mail.outbound_emails SET state='sent', sent_at=?, attempts=attempts+1, error=NULL WHERE id=?", now(), o.id);
          await afterSent(o);
        } catch (e) {
          // a timeout may have been delivered all the same: never retried (no duplicate mail); the officer checks Outlook's Sent Items
          const unsure = !!e.unsure; // only the delivering step, failing without a clear refusal (timeout, cut connection, 5xx)
          const final = unsure || o.attempts + 1 >= 4 || (e.status >= 400 && e.status < 500 && ![401, 408, 429].includes(e.status));
          const msg = unsure
            ? 'Microsoft 365 did not confirm it: it may or may not have gone. Check Sent Items in Outlook before sending again.'
            : String(e.message);
          await run(
            `UPDATE mail.outbound_emails SET state=?, attempts=attempts+1, error=?, send_after=? WHERE id=?`,
            final ? 'failed' : 'queued',
            msg.slice(0, 500),
            new Date(Date.now() + 60e3 * 2 ** o.attempts).toISOString(),
            o.id,
          );
          if (final) await note(o.thread_id, `A ${o.origin === 'auto_ack' ? 'received-reply' : 'reply'} was not sent: ${msg.slice(0, 300)}`);
          console.error('mail send', o.id, e.message);
        }
      });
    }
  } catch (e) {
    console.error('mail send loop', e.message);
  } finally {
    sending = false;
  }
}
// after a restart: a job left "running" runs again; a reply left "sending" may have gone, so it is reported, never sent twice
export async function recover(olderThanMs) {
  const cut = new Date(Date.now() - olderThanMs).toISOString();
  await run("UPDATE mail.jobs SET state='queued', run_after=? WHERE state='running' AND coalesce(run_after, created_at)<=?", now(), cut);
  for (const o of await all("SELECT id, thread_id FROM mail.outbound_emails WHERE state='sending' AND coalesce(started_at, created_at)<=?", cut)) {
    const r = await run(
      "UPDATE mail.outbound_emails SET state='failed', error=? WHERE id=? AND state='sending'",
      'The server restarted while this was being sent: it may or may not have gone. Check Sent Items in Outlook before sending again.',
      o.id,
    );
    if (r.changes) await note(o.thread_id, 'A reply may not have been sent (the server restarted while sending). Check Sent Items in Outlook.');
  }
}

// Runs once at start, in order with the other mail desk files (see mail.js).
export async function register() {
  // replies go out several at a time (each is its own Graph draft and send), and the loop keeps going while more are due
  SENDERS = Math.max(1, Math.min(16, Math.floor(Number(env.MAIL_SENDERS) || 6)));
}
