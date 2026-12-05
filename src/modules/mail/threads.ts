import { campusOn } from '../../../public/shared.js';
import { all, insert, now, one, run, uid } from '../../db.ts';
import * as L from './mail-logic.ts';
import { polish } from '../../lib/polish.ts';
import { HttpErr, S, bad, limit, notFound, tenantRow, workOf, wrap } from './ctx.ts';
import { access, canWork, officersOf, threadFor } from './access.ts';
import { audit, json, str } from './setup.ts';
import { ACTIVE } from './ai-call.ts';
import { aiReady, aiRun } from './ai-spend.ts';
import { slaEvent } from './sla.ts';

/* ================= Mail desk on or off for the campus (Tenants → Features) ================= */
// Off: every /maildesk route of that campus is 404 and /maildesk/me has no role (so no Mail tab). Read on each request,
// so turning it on or off takes effect at once. The super admin's pages for all campuses (Microsoft 365 and OneDrive,
// AI providers and budget, apps, backups, the pause switch) keep working whichever campus is picked.
const ALL_CAMPUSES = /^\/(connections|integrations|ai-budget|apps|backup|switches)(\/|$)/;
const LIST = `SELECT t.*, c.address, c.display_name, c.mode, c.tenant_id campus_id, (SELECT code FROM public.tenants ct WHERE ct.id=c.tenant_id) campus_code,
      (SELECT o.role FROM mail.mailbox_officers o WHERE o.channel_id=t.channel_id AND (o.user_id=? OR o.backup_user_id=?) ORDER BY o.role DESC LIMIT 1) my_role,
      (SELECT body_text FROM mail.inbound_emails i WHERE i.thread_id=t.id ORDER BY received_at DESC LIMIT 1) last_text,
      (SELECT count(*)::int FROM mail.inbound_emails i WHERE i.thread_id=t.id) n_in
    FROM mail.threads t JOIN mail.channels c ON c.id=t.channel_id`;
// ---- before sending: a draft from the AI, a check by the AI, and the exact preview (with the free spelling check) ----
const keepWords = (t, ch, tn) =>
  [t.requester_name, ch.display_name, tn?.name, tn?.code]
    .filter(Boolean)
    .join(' ')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(w => w.length > 1);

// Runs once at start, in order with the other mail desk files (see mail.js).
export async function register() {
  S.use('/maildesk', (req, res, next) => {
    (async () => {
      if (req.tenantId && campusOn(await tenantRow(req.tenantId), 'mail')) return next();
      if (req.user?.role === 'super_admin' && ALL_CAMPUSES.test(req.path)) return next();
      if (req.method === 'GET' && req.path === '/me')
        return res.json({ data: { role: null, off: true, can_turn_on: req.user?.role === 'super_admin' && !!req.tenantId } });
      next(notFound());
    })().catch(next);
  });

  /* ================= API: what I see ================= */
  S.get(
    '/maildesk/me',
    wrap(async req => {
      const a = await access(req);
      if (!a.role) return { role: null };
      const ids = a.ids,
        mine = ids.length
          ? await one(
              `SELECT count(*)::int n FROM mail.threads WHERE channel_id = ANY(?::text[]) AND status IN ('open','in_progress','hold') AND lane<>'noise'`,
              ids,
            )
          : { n: 0 };
      const confirm = ids.length
        ? await one("SELECT count(*)::int n FROM mail.outbound_emails WHERE channel_id = ANY(?::text[]) AND state='pending_approval'", ids)
        : { n: 0 };
      const hr = a.chans.some(c => c.is_hr && (a.manager || c.my_roles || c.member));
      return {
        role: a.role,
        setup: a.setup,
        admin: a.admin,
        open: mine.n,
        confirm: confirm.n,
        hr,
        channels: a.chans.map(c => ({
          id: c.id,
          address: c.address,
          display_name: c.display_name,
          mode: c.mode,
          my_roles: c.my_roles ? c.my_roles.split(',') : [],
          member: c.member || null,
        })),
      };
    }),
  );
  // one dashboard: the mail work of a nodal or escalation officer, in the desk's row shape (the desk dashboard merges it)
  S.get(
    '/maildesk/my-work',
    wrap(async req => {
      // "All my campuses" (a provider working on several campuses of the tenant): the mailboxes of every one of them
      const camps = req.query.campus === 'all' && req.user.role === 'provider' ? await workOf(req.user) : [req.tenantId],
        mine: any[] = [];
      for (const tid of camps) {
        const a = await access({ user: req.user, tenantId: tid });
        // on my Home: mailboxes where I am an available officer, or where I am covering for one on leave (a backup who is not covering only reads)
        for (const c of a.chans.filter(c => c.my_roles && c.mode === 'live')) {
          const o = await officersOf(c);
          if ([...L.queueFor(o), ...L.escalationFor(o)].includes(req.user.id)) mine.push(c.id);
        }
      }
      if (!mine.length) return [];
      const rows = await all(
        `${LIST} WHERE t.channel_id = ANY(?::text[]) AND t.status IN ('open','in_progress','hold') AND t.lane NOT IN ('noise','auto') ORDER BY t.updated_at DESC LIMIT 300`,
        req.user.id,
        req.user.id,
        mine,
      );
      return rows.map(L.toWorkItem).filter(Boolean);
    }),
  );
  S.get(
    '/maildesk/threads',
    wrap(async req => {
      const a = await access(req),
        q = req.query,
        where = ['t.channel_id = ANY(?::text[])'],
        args = [req.user.id, req.user.id];
      let ids = a.ids;
      if (q.channel) ids = ids.filter(x => x === q.channel);
      if (!ids.length) return { threads: [], counts: {} };
      args.push(ids);
      const status = String(q.status || 'active');
      if (status === 'active') where.push("t.status IN ('open','in_progress','hold')");
      else if (L.THREAD_STATUSES.includes(status)) {
        where.push('t.status=?');
        args.push(status);
      }
      if (L.LANES.includes(q.lane)) {
        where.push('t.lane=?');
        args.push(q.lane);
      }
      if (q.mine === '1') {
        where.push('t.owner_user_id=?');
        args.push(req.user.id);
      }
      if (q.q) {
        const s = `%${String(q.q).toLowerCase().slice(0, 100)}%`;
        where.push(
          "(lower(coalesce(t.subject,'')) LIKE ? OR lower(t.requester_email) LIKE ? OR lower(coalesce(t.requester_name,'')) LIKE ? OR lower(t.ref) LIKE ?)",
        );
        args.push(s, s, s, s);
      }
      const rows = await all(
        `${LIST} WHERE ${where.join(' AND ')} ORDER BY CASE t.sla_state WHEN 'escalated_2' THEN 0 WHEN 'escalated' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END,
      coalesce(t.first_response_due_at, '9'), t.updated_at DESC LIMIT 200`,
        ...args,
      );
      const counts = Object.fromEntries(
        (
          await all(
            "SELECT lane, count(*)::int n FROM mail.threads WHERE channel_id = ANY(?::text[]) AND status IN ('open','in_progress','hold') GROUP BY lane",
            ids,
          )
        ).map(r => [r.lane, r.n]),
      );
      return { threads: rows.map(({ last_text, ...t }) => ({ ...t, preview: String(last_text || '').slice(0, 160) })), counts };
    }),
  );
  S.get(
    '/maildesk/threads/:ref',
    wrap(async req => {
      const { a, t, ch } = await threadFor(req, req.params.ref);
      const inbound = await all(
        'SELECT id, from_email, from_name, to_list, cc_list, subject, body_text, has_attachments, received_at, ai_json, ai_provider FROM mail.inbound_emails WHERE thread_id=? ORDER BY received_at',
        t.id,
      );
      const kept = await all(
        'SELECT mf.inbound_id, f.id, f.file_name, f.mime, f.size_bytes FROM mail.message_files mf JOIN mail.inbound_emails i ON i.id=mf.inbound_id JOIN mail.stored_files f ON f.id=mf.file_id WHERE i.thread_id=? ORDER BY f.file_name',
        t.id,
      );
      for (const m of inbound) m.files = kept.filter(f => f.inbound_id === m.id).map(({ inbound_id, ...f }) => f);
      const outbound = await all(
        `SELECT o.id, o.origin, o.state, o.to_list, o.cc_list, o.subject, o.body_text, o.send_after, o.sent_at, o.created_at, o.error, u.name sent_by
      FROM mail.outbound_emails o LEFT JOIN users u ON u.id=coalesce(o.sent_by_user_id, o.approved_by_user_id) WHERE o.thread_id=? ORDER BY o.created_at`,
        t.id,
      );
      const notes = await all(
        'SELECT n.id, n.body, n.created_at, coalesce(u.name, n.author_name) author FROM mail.thread_notes n LEFT JOIN users u ON u.id=n.author_user_id WHERE n.thread_id=? ORDER BY n.created_at',
        t.id,
      );
      const events = await all('SELECT kind, at, detail FROM mail.sla_events WHERE thread_id=? ORDER BY at', t.id);
      const owner = t.owner_user_id && (await one('SELECT name FROM users WHERE id=?', t.owner_user_id));
      const desk = t.desk_ticket_id
        ? await one(
            `SELECT t.id, t.ticket_no, t.status, t.updated_at, s.name service FROM tickets t JOIN services s ON s.id=t.service_id WHERE t.id=?`,
            t.desk_ticket_id,
          )
        : null;
      const route =
        t.category &&
        (await one(
          'SELECT r.service_id, s.name FROM mail.routes r JOIN services s ON s.id=r.service_id WHERE r.tenant_id=? AND lower(r.category)=lower(?)',
          ch.tenant_id,
          t.category,
        ));
      const templates = await all(
        "SELECT id, name, body FROM mail.reply_templates WHERE kind='manual' AND active=1 AND (tenant_id=? OR tenant_id IS NULL) AND (channel_id=? OR channel_id IS NULL) ORDER BY name",
        ch.tenant_id,
        ch.id,
      );
      const others = await all(
        `SELECT ref, subject, status, created_at FROM mail.threads WHERE lower(requester_email)=lower(?) AND id<>? AND channel_id = ANY(?::text[]) ORDER BY created_at DESC LIMIT 5`,
        t.requester_email,
        t.id,
        a.ids,
      );
      audit(req, 'view', 'thread', t.id);
      return {
        thread: { ...t, owner: owner?.name || null },
        channel: {
          id: ch.id,
          address: ch.address,
          display_name: ch.display_name,
          mode: ch.mode,
          signature: ch.signature,
          default_service_id: ch.default_service_id,
        },
        messages: [
          ...inbound.map(m => ({
            dir: 'in',
            ...m,
            to_list: json(m.to_list, []),
            cc_list: json(m.cc_list, []),
            ai: json(m.ai_json || 'null', null),
            ai_json: undefined,
            at: m.received_at,
          })),
          ...outbound.map(m => ({
            dir: 'out',
            ...m,
            to_list: json(m.to_list, []),
            cc_list: json(m.cc_list, []),
            at: m.sent_at || m.send_after || m.created_at,
          })),
        ].sort((x, y) => String(x.at).localeCompare(String(y.at))),
        notes,
        events,
        desk,
        suggested_service: route ? { id: route.service_id, name: route.name } : null,
        templates,
        others,
        can: {
          work: canWork(a, ch),
          forward: canWork(a, ch) && ACTIVE.includes(t.status),
          reply: canWork(a, ch) && ch.mode === 'live' && t.status !== 'forwarded',
        },
        ai: await aiReady(ch.id),
      };
    }),
  );

  /* ================= API: working a thread ================= */
  S.post(
    '/maildesk/threads/:ref/claim',
    wrap(async req => {
      const { t } = await threadFor(req, req.params.ref, { work: true });
      if (!ACTIVE.includes(t.status)) throw bad('This mail is no longer open');
      if (t.owner_user_id && t.owner_user_id !== req.user.id && req.body.take !== true) {
        const o = await one('SELECT name FROM users WHERE id=?', t.owner_user_id);
        throw new HttpErr(409, 'CLAIMED', `${o?.name || 'Someone'} is already on this mail`);
      }
      // only if nobody took it meanwhile (or it is taken over knowingly): two officers pressing Take it at once get one owner
      const r = await run(
        `UPDATE mail.threads SET owner_user_id=?, status=CASE WHEN status='open' THEN 'in_progress' ELSE status END, updated_at=?
      WHERE id=? AND status IN ('open','in_progress','hold') AND (owner_user_id IS NULL OR owner_user_id=? OR owner_user_id=?)`,
        req.user.id,
        now(),
        t.id,
        req.user.id,
        req.body.take === true ? t.owner_user_id : req.user.id,
      );
      if (!r.changes) throw new HttpErr(409, 'CLAIMED', 'Someone else took this mail just now; open it again');
      if (t.owner_user_id && t.owner_user_id !== req.user.id) await slaEvent(t.id, 'reassigned', [req.user.id]);
      audit(req, 'claim', 'thread', t.id);
      return { ok: true };
    }),
  );
  S.post(
    '/maildesk/threads/:ref/reply',
    wrap(async req => {
      const { t, ch } = await threadFor(req, req.params.ref, { work: true });
      if (ch.mode !== 'live') throw bad('This mailbox is in shadow mode: nothing is sent from it yet');
      if (t.status === 'forwarded') throw bad('This mail was forwarded to a service; reply from the desk ticket');
      const text = str(req.body.body, 20000);
      if (!text) throw bad('Write the reply first');
      const cc = (Array.isArray(req.body.cc) ? req.body.cc : []).map(x => String(x).trim().toLowerCase()).filter(Boolean);
      if (cc.length > 10 || cc.some(x => !L.isEmail(x))) throw bad('Copy (cc): up to 10 valid email addresses');
      // To: the person who wrote in this thread (the sender, or someone else who wrote in it); never a typed-in address
      const to = req.body.to ? String(req.body.to).trim().toLowerCase() : t.requester_email.toLowerCase();
      const from = await one('SELECT id FROM mail.inbound_emails WHERE thread_id=? AND lower(from_email)=? ORDER BY received_at DESC LIMIT 1', t.id, to);
      if (!from && to !== t.requester_email.toLowerCase()) throw bad('A reply goes only to someone who wrote in this thread');
      limit('mail-reply:' + req.user.id, 120, 3600e3);
      const last = from || (await one('SELECT id FROM mail.inbound_emails WHERE thread_id=? ORDER BY received_at DESC LIMIT 1', t.id)),
        ts = now();
      // the thread changes only once the reply has gone (Undo leaves it as it was): the clock stops then, and "Send and close" closes it then
      const o = await insert('mail.outbound_emails', {
        id: uid(),
        channel_id: ch.id,
        thread_id: t.id,
        reply_to_email_id: last?.id || null,
        origin: 'ui',
        sent_by_user_id: req.user.id,
        to_list: JSON.stringify([to]),
        cc_list: JSON.stringify(cc),
        body_text: text,
        body_html: L.textToHtml(text, ch.signature),
        close_after: req.body.close === true ? 1 : 0,
        state: 'queued',
        send_after: new Date(Date.now() + L.UNDO_SECONDS * 1000).toISOString(),
        created_at: ts,
      });
      await run(
        `UPDATE mail.threads SET owner_user_id=coalesce(owner_user_id, ?), status=CASE WHEN status='open' THEN 'in_progress' ELSE status END, updated_at=? WHERE id=?`,
        req.user.id,
        ts,
        t.id,
      );
      audit(req, 'reply', 'thread', t.id, { outbound_id: o.id });
      return { id: o.id, send_after: o.send_after, undo_seconds: L.UNDO_SECONDS };
    }),
  );
  S.post(
    '/maildesk/threads/:ref/draft',
    wrap(async req => {
      const { t, ch } = await threadFor(req, req.params.ref, { work: true });
      limit('mail-ai:' + req.user.id, 60, 3600e3);
      const tn = await tenantRow(ch.tenant_id),
        first = (t.requester_name || '').trim().split(/\s+/)[0] || 'Sir/Madam';
      const msgs = [
        ...(await all('SELECT from_name, body_text, received_at at FROM mail.inbound_emails WHERE thread_id=? ORDER BY received_at DESC LIMIT 3', t.id)).map(
          m => ({ ...m, who: 'Sender' }),
        ),
        ...(await all("SELECT body_text, sent_at at FROM mail.outbound_emails WHERE thread_id=? AND state='sent' ORDER BY sent_at DESC LIMIT 2", t.id)).map(
          m => ({ ...m, who: 'Us' }),
        ),
      ].sort((a, b) => String(a.at).localeCompare(String(b.at)));
      const known = (
        await all(
          "SELECT name, body FROM mail.reply_templates WHERE kind='manual' AND active=1 AND (tenant_id=? OR tenant_id IS NULL) AND (channel_id=? OR channel_id IS NULL) ORDER BY name LIMIT 15",
          ch.tenant_id,
          ch.id,
        )
      )
        .map(x => `- ${x.name}: ${x.body.replace(/\{\{\s*\w+\s*\}\}/g, '').slice(0, 600)}`)
        .join('\n');
      const user = `<mail>\nSubject: ${L.maskPII(t.subject || '')}\nSender's first name: ${first}\n${msgs.map(m => `--- ${m.who}:\n${L.maskPII(m.body_text || '').slice(0, 1500)}`).join('\n')}\n</mail>\n<known>\n${known || '(nothing)'}\n</known>`;
      const r = await aiRun(ch.id, 'draft', L.DRAFT_SYSTEM(ch.display_name || ch.address, tn.name), user, 700, L.parseDraft);
      if (!r.value) throw new HttpErr(409, 'AI_OFF', `No AI draft: ${r.off}. Write the reply yourself.`);
      audit(req, 'ai_draft', 'thread', t.id, { provider: r.provider, cost: r.cost });
      return { text: r.value.reply, missing: r.value.missing, provider: r.provider };
    }),
  );
  S.post(
    '/maildesk/threads/:ref/check',
    wrap(async req => {
      const { ch } = await threadFor(req, req.params.ref, { work: true });
      limit('mail-ai:' + req.user.id, 60, 3600e3);
      const text = str(req.body.body, 20000);
      if (!text) throw bad('Write the reply first');
      const sh = L.shield(text),
        r = await aiRun(ch.id, 'check', L.CHECK_SYSTEM, `<reply>\n${sh.masked}\n</reply>`, 1200, L.parseCheck);
      if (!r.value) throw new HttpErr(409, 'AI_OFF', `No AI check: ${r.off}.`);
      const back = L.unshield(r.value.text, sh.map);
      if (back === null) return { text, notes: ['The AI changed a phone number, email or link, so your text is kept as it was.'], kept: true };
      return { text: back, notes: r.value.notes, changed: back !== text };
    }),
  );
  // exactly what will go out: from, to, cc, subject with the mail number, the text (spelling-checked on this server) and the signature
  S.post(
    '/maildesk/threads/:ref/preview',
    wrap(async req => {
      const { t, ch } = await threadFor(req, req.params.ref, { work: true }),
        text = str(req.body.body, 20000);
      if (!text) throw bad('Write the reply first');
      const to = req.body.to ? String(req.body.to).trim().toLowerCase() : t.requester_email.toLowerCase();
      if (to !== t.requester_email.toLowerCase() && !(await one('SELECT 1 x FROM mail.inbound_emails WHERE thread_id=? AND lower(from_email)=?', t.id, to)))
        throw bad('A reply goes only to someone who wrote in this thread');
      const cc = (Array.isArray(req.body.cc) ? req.body.cc : []).map(x => String(x).trim().toLowerCase()).filter(Boolean);
      if (cc.length > 10 || cc.some(x => !L.isEmail(x))) throw bad('Copy (cc): up to 10 valid email addresses');
      const tn = await tenantRow(ch.tenant_id),
        fixed = polish(text, { keep: keepWords(t, ch, tn) });
      return {
        from: ch.display_name ? `${ch.display_name} <${ch.address}>` : ch.address,
        to,
        cc,
        subject: L.subjectWith(t.ref, t.subject, true),
        text,
        corrected: fixed.text,
        changes: fixed.changes || [],
        html: L.textToHtml(fixed.text, ch.signature),
        html_as_written: L.textToHtml(text, ch.signature),
        signature: ch.signature || '',
        ai: await aiReady(ch.id),
      };
    }),
  );
}
