import { all, insert, now, one, run, tx, uid } from '../../db.js';
import * as L from './mail-logic.js';
import { tenantRow } from './ctx.js';
import { str } from './setup.js';
import { graph, mbox } from './graph.js';
import { alert, officersOf, threadLink } from './access.js';
import { setStatus, slaEvent, slaFor } from './sla.js';
import { readMail } from './ai-spend.js';
import { draftAck } from './send.js';
import { enqueue } from './jobs.js';
import { emit } from './apps.js';

/* ================= reading new mail ================= */
const SELECT =
  '$select=id,internetMessageId,conversationId,from,sender,toRecipients,ccRecipients,subject,body,receivedDateTime,hasAttachments,internetMessageHeaders';
export async function ingest(ch, messageId) {
  if (await one('SELECT 1 x FROM mail.inbound_emails WHERE provider_message_id=?', messageId)) return 'duplicate';
  const m = await graph('GET', `${mbox(ch.address)}/messages/${encodeURIComponent(messageId)}?${SELECT}`, null, {
    Prefer: 'outlook.body-content-type="text"',
  });
  const from = m.from?.emailAddress || m.sender?.emailAddress || {},
    fromEmail = String(from.address || '').toLowerCase();
  if (!L.isEmail(fromEmail) || fromEmail === ch.address.toLowerCase()) return 'skipped'; // our own copy, or no sender
  const headers = Object.fromEntries((m.internetMessageHeaders || []).map(h => [h.name, h.value]));
  const text = L.cleanText(m.body?.content),
    subject = str(m.subject, 998),
    ts = now();
  const rules = L.applyRules(await all('SELECT * FROM mail.rules WHERE tenant_id=? AND (channel_id=? OR channel_id IS NULL)', ch.tenant_id, ch.id), {
    from_email: fromEmail,
    subject,
    headers,
  });
  const ai = rules.skipAi ? null : await readMail(ch, subject, text);
  const lane = rules.lane || L.laneFrom(ai?.reading);
  const refs = L.refsIn(subject, (await tenantRow(ch.tenant_id))?.code); // mail numbers of this campus quoted by the sender
  const res = await tx(async () => {
    await one('SELECT pg_advisory_xact_lock(hashtext(?)) x', `mail|${ch.id}|${m.conversationId || messageId}`); // two mails of one conversation at once still make one thread
    if (await one('SELECT 1 x FROM mail.inbound_emails WHERE provider_message_id=?', messageId)) return { dup: true };
    let t =
      (m.conversationId &&
        (await one('SELECT * FROM mail.threads WHERE channel_id=? AND conversation_id=? ORDER BY created_at DESC LIMIT 1', ch.id, m.conversationId))) ||
      // a quoted number joins that mail only for someone already in it (anyone else quoting it starts their own)
      (refs.length
        ? await one(
            `SELECT t.* FROM mail.threads t WHERE t.channel_id=? AND upper(t.ref) = ANY(?::text[]) AND (lower(t.requester_email)=?
             OR EXISTS (SELECT 1 FROM mail.inbound_emails i WHERE i.thread_id=t.id AND lower(i.from_email)=?)) ORDER BY t.created_at DESC LIMIT 1`,
            ch.id,
            refs,
            fromEmail,
            fromEmail,
          )
        : null);
    let fresh = false;
    if (!t) {
      fresh = true;
      // the next number of the campus; one already taken (two campus codes that read the same, e.g. "SM-RU" and "SMRU") is skipped
      const tn = await tenantRow(ch.tenant_id);
      let ref = null;
      for (let i = 0; i < 50 && !ref; i++) {
        const n = await one(
          `INSERT INTO mail.ref_counters (tenant_id, last) VALUES (?, 1)
            ON CONFLICT (tenant_id) DO UPDATE SET last=mail.ref_counters.last+1 RETURNING last`,
          ch.tenant_id,
        );
        const cand = L.refOf(tn.code, n.last);
        if (!(await one('SELECT 1 x FROM mail.threads WHERE upper(ref)=?', cand))) ref = cand;
      }
      if (!ref) throw new Error('No free mail number');
      t = await insert('mail.threads', {
        id: uid(),
        ref,
        channel_id: ch.id,
        conversation_id: m.conversationId || null,
        subject,
        requester_email: fromEmail,
        requester_name: str(from.name, 255) || null,
        lane,
        category: ai?.reading.category || null,
        summary: ai?.reading.summary || null,
        status: 'open',
        ...(await slaFor(ch, lane, ts)),
        created_at: ts,
        updated_at: ts,
      });
      if (t.sla_policy_id) await slaEvent(t.id, 'started');
    } else if (['closed', 'rejected'].includes(t.status)) {
      // the sender wrote back: the thread opens again
      await setStatus(t, 'open', ts);
    } else await run('UPDATE mail.threads SET updated_at=? WHERE id=?', ts, t.id);
    const inb = await insert('mail.inbound_emails', {
      id: uid(),
      channel_id: ch.id,
      thread_id: t.id,
      provider_message_id: messageId,
      internet_message_id: m.internetMessageId || null,
      conversation_id: m.conversationId || null,
      from_email: fromEmail,
      from_name: str(from.name, 255) || null,
      to_list: JSON.stringify((m.toRecipients || []).map(r => r.emailAddress?.address).filter(Boolean)),
      cc_list: JSON.stringify((m.ccRecipients || []).map(r => r.emailAddress?.address).filter(Boolean)),
      subject,
      body_text: text,
      has_attachments: m.hasAttachments ? 1 : 0,
      headers: JSON.stringify(headers),
      received_at: m.receivedDateTime || ts,
      ai_json: ai ? JSON.stringify(ai.reading) : null,
      ai_provider: ai?.provider || null,
      rule_ids: JSON.stringify(rules.matched),
      state: 'threaded',
      created_at: ts,
    });
    if (t.status === 'forwarded')
      await insert('mail.thread_notes', {
        id: uid(),
        thread_id: t.id,
        author_name: 'ONE Desk',
        body: 'The sender wrote again after this mail was forwarded. Their new message is below; the desk ticket is not changed.',
        created_at: ts,
      });
    return { t: await one('SELECT * FROM mail.threads WHERE id=?', t.id), inb, fresh };
  });
  if (res.dup) return 'duplicate';
  if (ch.mode === 'live') {
    if (res.fresh) await draftAck(ch, res.t, res.inb, ai?.reading).catch(e => console.error('mail ack', e.message));
    if (res.fresh) emit('mail.received', res.t.id);
    if (ch.is_files && res.inb.has_attachments) await enqueue('files', { channel_id: ch.id, inbound_id: res.inb.id }, `files:${res.inb.id}`); // attachments to OneDrive, own job
    if (ch.is_hr)
      await enqueue('hr', { channel_id: ch.id, inbound_id: res.inb.id, post: ai?.reading?.post || null, name: ai?.reading?.name || null }, `hr:${res.inb.id}`); // candidate + resume, in its own job
    graph('PATCH', `${mbox(ch.address)}/messages/${encodeURIComponent(messageId)}`, { categories: ['ONE ✓'] }).catch(e => console.warn('mail tag', e.message)); // seen in Outlook as handled by ONE Desk
    if (res.fresh && lane === 'important')
      await alert(
        ch.tenant_id,
        L.queueFor(await officersOf(ch)),
        'mail_important',
        `[${res.t.ref}] Important mail: ${subject || '(no subject)'}`,
        [`An important mail reached ${ch.address} from ${res.t.requester_name || fromEmail}.`, ai?.reading.summary || subject].filter(Boolean),
        threadLink(res.t),
      );
  }
  return res.fresh ? 'new' : 'appended';
}
