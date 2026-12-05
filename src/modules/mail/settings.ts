import { SAME_ORG, all, insert, now, one, run, tx, uid } from '../../db.ts';
import * as L from './mail-logic.ts';
import { DEFAULT_SLA } from './core.ts';
import { HttpErr, S, bad, notFound, tenantRow, wrap } from './ctx.ts';
import { hoursOf } from './sla.ts';
import { audit, forbid, getSet, json, notifyUrl, putSet, str, today } from './setup.ts';
import { graph, graphReady, mbox } from './graph.ts';
import { OWN_PERSON, access, channelIn, needAdmin, needSetup } from './access.ts';
import { note } from './send.ts';
import { enqueue, subscribe, unsubscribe, work } from './jobs.ts';

/* ================= API: settings ================= */
const pubChannel = async c => ({
  ...c,
  office_hours: hoursOf(c),
  graph_sub_id: undefined,
  officers: await all(
    'SELECT o.role, o.user_id, u.name, u.is_active, o.backup_user_id, b.name backup_name FROM mail.mailbox_officers o JOIN users u ON u.id=o.user_id LEFT JOIN users b ON b.id=o.backup_user_id WHERE o.channel_id=?',
    c.id,
  ),
  members: await all('SELECT m.user_id, m.role, u.name FROM mail.channel_members m JOIN users u ON u.id=m.user_id WHERE m.channel_id=?', c.id),
  sla: await all(
    'SELECT id, name, lane, first_response_mins, warn_at_pct, escalate_at_pct, second_escalate_at_pct, business_hours_only, pause_on_hold FROM mail.sla_policies WHERE channel_id=? ORDER BY lane NULLS FIRST',
    c.id,
  ),
  subscribed: !!c.graph_sub_id,
});
const chFields = (b, partial) => {
  const f: Obj = {};
  if (!partial || 'address' in b) {
    const a = str(b.address, 320).toLowerCase();
    if (!L.isEmail(a)) throw bad('Mailbox address: a valid email, e.g. reach@smru.edu.in');
    f.address = a;
  }
  if ('display_name' in b) f.display_name = str(b.display_name, 120) || null;
  if ('signature' in b) f.signature = str(b.signature, 1000) || null;
  if ('office_hours' in b) {
    const h = b.office_hours;
    if (h && !L.validHours(h)) throw bad('Office hours: pick the days, and a start before the end');
    f.office_hours = h ? JSON.stringify({ days: h.days, from: h.from, to: h.to }) : null;
  }
  if ('mode' in b) {
    if (!L.MODES.includes(b.mode)) throw bad('Mode: off, shadow or live');
    f.mode = b.mode;
  }
  if ('ack_mode' in b) {
    if (!['approve', 'auto'].includes(b.ack_mode)) throw bad('Auto-reply: approve or auto');
    f.ack_mode = b.ack_mode;
  }
  if ('default_service_id' in b) f.default_service_id = b.default_service_id || null;
  if ('is_hr' in b) f.is_hr = b.is_hr ? 1 : 0;
  if ('is_files' in b) f.is_files = b.is_files ? 1 : 0;
  return f;
};
// templates: auto_ack (the "we received it" reply), status, manual (quick answers in the reply box)
const tplFields = async (req, b, partial) => {
  const f: Obj = {};
  if (!partial || 'kind' in b) {
    if (!['auto_ack', 'status', 'manual'].includes(b.kind)) throw bad('Kind: auto_ack, status or manual');
    f.kind = b.kind;
  }
  if (!partial || 'name' in b) {
    f.name = str(b.name, 120);
    if (!f.name) throw bad('Template name required');
  }
  if (!partial || 'body' in b) {
    f.body = str(b.body, 8000);
    if (!f.body) throw bad('Template text required');
    const unknown = [...f.body.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map(m => m[1]).filter(k => !L.TEMPLATE_VARS.includes(k));
    if (unknown.length) throw bad(`Unknown fill-in: {{${unknown[0]}}}. Use: ${L.TEMPLATE_VARS.map(v => `{{${v}}}`).join(', ')}`);
  }
  if ('subject' in b) f.subject = str(b.subject, 255) || null;
  if ('category' in b) f.category = str(b.category, 80) || null;
  if ('thread_status' in b) f.thread_status = b.thread_status || null;
  if ('channel_id' in b) {
    f.channel_id = b.channel_id || null;
    if (f.channel_id) await channelIn(req, f.channel_id);
  }
  if ('active' in b) f.active = b.active ? 1 : 0;
  return f;
};
const tplIn = async (req, id, a) => {
  const t = await one('SELECT * FROM mail.reply_templates WHERE id=?', id);
  if (!t || (t.tenant_id && t.tenant_id !== req.tenantId) || (!t.tenant_id && !a.admin)) throw notFound();
  return t;
};

// Runs once at start, in order with the other mail desk files (see mail.js).
export async function register() {
  S.get(
    '/maildesk/settings',
    wrap(async req => {
      const a = await needSetup(req),
        tid = req.tenantId;
      const chans = await all('SELECT * FROM mail.channels WHERE tenant_id=? ORDER BY address', tid);
      return {
        admin: a.admin,
        graph: { ready: graphReady(), notify_url: notifyUrl() },
        auto_reply_paused: (await getSet('auto_reply_paused')) === '1',
        channels: await Promise.all(chans.map(pubChannel)),
        people: await all(
          `SELECT id, name, email, role FROM users u WHERE u.is_active=1 AND ((u.role='provider' AND ${SAME_ORG('u.tenant_id')}) OR u.tenant_id=?) ORDER BY name`,
          tid,
          tid,
        ),
        services: await all('SELECT id, name FROM services WHERE tenant_id=? AND is_active=1 ORDER BY sort_order, name', tid),
        leave: await all(
          `SELECT l.id, l.user_id, u.name, l.from_day, l.to_day FROM mail.officer_leave l JOIN users u ON u.id=l.user_id WHERE ${OWN_PERSON} AND l.to_day>=? ORDER BY l.from_day`,
          tid,
          tid,
          today((await tenantRow(tid))?.timezone),
        ),
        templates: await all(
          'SELECT id, kind, channel_id, category, thread_status, name, subject, body, active, tenant_id FROM mail.reply_templates WHERE tenant_id=? OR tenant_id IS NULL ORDER BY kind, name',
          tid,
        ),
        rules: await all('SELECT id, channel_id, match, value, action, active FROM mail.rules WHERE tenant_id=? ORDER BY created_at', tid),
        routes: await all(
          'SELECT r.id, r.category, r.service_id, s.name service, r.auto_forward FROM mail.routes r JOIN services s ON s.id=r.service_id WHERE r.tenant_id=? ORDER BY r.category',
          tid,
        ),
        roles: await all('SELECT r.user_id, r.role, u.name FROM mail.user_roles r JOIN users u ON u.id=r.user_id WHERE u.tenant_id=?', tid),
        integrations: a.admin
          ? (
              await all(
                "SELECT id, kind, provider, name, config, priority, active, last_test_at, last_test_result, secret_enc IS NOT NULL has_key FROM mail.integrations WHERE kind='ai' ORDER BY priority",
              )
            ).map(i => ({ ...i, config: json(i.config, {}) }))
          : [],
        jobs: await one("SELECT count(*) FILTER (WHERE state='queued')::int queued, count(*) FILTER (WHERE state='failed')::int failed FROM mail.jobs"),
        ai_today: await all('SELECT provider, calls, failures, tokens_in, tokens_out FROM mail.ai_usage WHERE day=?', now().slice(0, 10)),
      };
    }),
  );
  S.post(
    '/maildesk/channels',
    wrap(async req => {
      await needSetup(req);
      const f = chFields(req.body, false),
        ts = now();
      // the Microsoft app can read every mailbox of the organisation: only a super admin decides which ones ONE Desk opens
      if (!(await access(req)).admin) throw forbid('Only a super admin can add a mailbox');
      if (f.default_service_id && !(await one('SELECT 1 x FROM services WHERE id=? AND tenant_id=?', f.default_service_id, req.tenantId)))
        throw bad('Pick a service of this campus');
      if (await one('SELECT 1 x FROM mail.channels WHERE lower(address)=?', f.address)) throw new HttpErr(409, 'EXISTS', 'This mailbox is already set up');
      f.mode = 'off'; // a new mailbox starts off; switch to shadow for a week, then live
      const c = await tx(async () => {
        const c = await insert('mail.channels', { id: uid(), tenant_id: req.tenantId, ...f, created_at: ts, updated_at: ts });
        for (const p of DEFAULT_SLA)
          await insert('mail.sla_policies', {
            id: uid(),
            channel_id: c.id,
            name: p.name,
            lane: p.lane,
            first_response_mins: p.first_response_mins,
            warn_at_pct: 75,
            escalate_at_pct: 100,
            second_escalate_at_pct: 200,
            business_hours_only: 1,
            pause_on_hold: 1,
            active: 1,
            created_at: ts,
          });
        return c;
      });
      audit(req, 'setting_change', 'channel', c.id, { created: f.address });
      return pubChannel(c);
    }),
  );
  S.patch(
    '/maildesk/channels/:id',
    wrap(async req => {
      await needSetup(req);
      const c = await channelIn(req, req.params.id),
        f = chFields(req.body, true);
      if (!Object.keys(f).length) throw bad('Nothing to change');
      if (f.address === c.address) delete f.address;
      if (f.address && !(await access(req)).admin) throw forbid('Only a super admin can change a mailbox address');
      if (f.address && (f.mode || c.mode) !== 'off') throw bad('Switch the mailbox off before changing its address');
      if (f.address && (await one('SELECT 1 x FROM mail.channels WHERE lower(address)=? AND id<>?', f.address, c.id)))
        throw new HttpErr(409, 'EXISTS', 'This mailbox is already set up');
      if (f.default_service_id && !(await one('SELECT 1 x FROM services WHERE id=? AND tenant_id=?', f.default_service_id, req.tenantId)))
        throw bad('Pick a service of this campus');
      if (f.mode === 'live' && !(await one("SELECT 1 x FROM mail.mailbox_officers WHERE channel_id=? AND role='nodal'", c.id)))
        throw bad('Add at least one nodal officer before going live');
      await run(
        `UPDATE mail.channels SET ${Object.keys(f)
          .map(k => `${k}=?`)
          .join(', ')}, updated_at=? WHERE id=?`,
        ...Object.values(f),
        now(),
        c.id,
      );
      const n = await one('SELECT * FROM mail.channels WHERE id=?', c.id);
      if (f.mode && f.mode !== c.mode) {
        if (f.mode === 'off') await unsubscribe(n);
        else if (c.mode === 'off') {
          await run('UPDATE mail.channels SET last_synced_at=? WHERE id=?', now(), n.id);
          await subscribe({ ...n, graph_sub_id: null });
        } // from now on: mail that came while it was off stays in Outlook
        if (c.mode === 'live') {
          // leaving live: replies still in their undo window or waiting are not sent, and each thread says so
          for (const o of await all("SELECT id, thread_id FROM mail.outbound_emails WHERE channel_id=? AND state IN ('queued','pending_approval')", c.id)) {
            await run(
              "UPDATE mail.outbound_emails SET state='cancelled', error=? WHERE id=?",
              'The mailbox was switched out of live mode before this was sent',
              o.id,
            );
            await note(o.thread_id, 'A reply was not sent: the mailbox was switched out of live mode before it went.');
          }
        }
      }
      // going live: mail read during the shadow week was answered in Outlook, so it is kept but closed, not dropped on the officers' Home
      // (a later message in such a conversation opens its thread again)
      if (f.mode === 'live' && c.mode !== 'live')
        await run(
          `UPDATE mail.threads SET status='closed', closed_at=?, updated_at=?, sla_state=CASE WHEN sla_state IS NULL THEN NULL ELSE 'met' END
      WHERE channel_id=? AND status IN ('open','in_progress','hold')`,
          now(),
          now(),
          c.id,
        );
      audit(req, 'setting_change', 'channel', c.id, f);
      return pubChannel(await one('SELECT * FROM mail.channels WHERE id=?', c.id));
    }),
  );
  S.put(
    '/maildesk/channels/:id/officers',
    wrap(async req => {
      await needSetup(req);
      const c = await channelIn(req, req.params.id),
        b = req.body || {};
      // active staff of the campus, plus anyone already on this mailbox (a deactivated officer stays until removed: their backup covers)
      const people = new Set([
        ...(
          await all(
            `SELECT id FROM users u WHERE u.is_active=1 AND ((u.role='provider' AND ${SAME_ORG('u.tenant_id')}) OR u.tenant_id=?)`,
            req.tenantId,
            req.tenantId,
          )
        ).map(r => r.id),
        ...(
          await all(
            `SELECT o.user_id id FROM mail.mailbox_officers o JOIN users u ON u.id=o.user_id WHERE o.channel_id=? AND ${SAME_ORG('u.tenant_id')} UNION SELECT o.backup_user_id FROM mail.mailbox_officers o JOIN users u ON u.id=o.backup_user_id WHERE o.channel_id=? AND ${SAME_ORG('u.tenant_id')}`,
            c.id,
            req.tenantId,
            c.id,
            req.tenantId,
          )
        ).map(r => r.id),
      ]);
      // { officers: [{ user_id, role: 'nodal' | 'escalation', backup_user_id }] }: any number of each; at least one nodal officer
      const list = (Array.isArray(b.officers) ? b.officers : [])
        .filter(o => o && o.user_id)
        .map(o => ({ user_id: String(o.user_id), role: o.role, backup_user_id: o.backup_user_id ? String(o.backup_user_id) : null }));
      if (list.length > 50) throw bad('At most 50 officers on one mailbox');
      if (list.some(o => !L.OFFICER_ROLES.includes(o.role))) throw bad('Each officer is a nodal officer or an escalation officer');
      if (list.some(o => !people.has(o.user_id) || (o.backup_user_id && !people.has(o.backup_user_id))))
        throw bad('Officers and backups must be active staff of this campus');
      if (list.some(o => o.backup_user_id === o.user_id)) throw bad('A person cannot be their own backup');
      if (new Set(list.map(o => `${o.role}|${o.user_id}`)).size !== list.length) throw bad('The same person is listed twice in one role');
      if (!list.some(o => o.role === 'nodal')) throw bad('Add at least one nodal officer');
      await tx(async () => {
        await run('DELETE FROM mail.mailbox_officers WHERE channel_id=?', c.id);
        for (const o of list) await insert('mail.mailbox_officers', { channel_id: c.id, ...o, created_at: now() });
        // mail taken by someone no longer on this mailbox goes back to the officers (they could not open it any more)
        await run(
          `UPDATE mail.threads t SET owner_user_id=NULL, updated_at=? WHERE t.channel_id=? AND t.owner_user_id IS NOT NULL AND t.status IN ('open','in_progress','hold')
        AND NOT EXISTS (SELECT 1 FROM mail.mailbox_officers o WHERE o.channel_id=t.channel_id AND (o.user_id=t.owner_user_id OR o.backup_user_id=t.owner_user_id))
        AND NOT EXISTS (SELECT 1 FROM mail.channel_members m WHERE m.channel_id=t.channel_id AND m.user_id=t.owner_user_id)
        AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id=t.owner_user_id AND u.role IN ('super_admin','tenant_admin'))`,
          now(),
          c.id,
        );
      });
      audit(req, 'setting_change', 'channel_officers', c.id, b);
      return pubChannel(c);
    }),
  );
  S.put(
    '/maildesk/channels/:id/members',
    wrap(async req => {
      await needSetup(req);
      const c = await channelIn(req, req.params.id),
        list = Array.isArray(req.body.members) ? req.body.members.slice(0, 50) : [];
      const people = new Set(
        (
          await all(
            `SELECT id FROM users u WHERE u.is_active=1 AND ((u.role='provider' AND ${SAME_ORG('u.tenant_id')}) OR u.tenant_id=?)`,
            req.tenantId,
            req.tenantId,
          )
        ).map(r => r.id),
      );
      if (list.some(m => !people.has(m.user_id) || !['viewer', 'replier', 'hr'].includes(m.role)))
        throw bad('Members must be staff of this campus, as viewer, replier or hr');
      await tx(async () => {
        await run('DELETE FROM mail.channel_members WHERE channel_id=?', c.id);
        for (const m of list) await insert('mail.channel_members', { channel_id: c.id, user_id: m.user_id, role: m.role });
      });
      audit(req, 'setting_change', 'channel_members', c.id, { n: list.length });
      return pubChannel(c);
    }),
  );
  S.put(
    '/maildesk/channels/:id/sla',
    wrap(async req => {
      await needSetup(req);
      const c = await channelIn(req, req.params.id),
        list = Array.isArray(req.body.policies) ? req.body.policies : [];
      const n = (v, lo, hi, m) => {
        const x = Number(v);
        if (!Number.isInteger(x) || x < lo || x > hi) throw bad(m);
        return x;
      };
      const rows = list.map(p => ({
        lane: p.lane || null,
        name: str(p.name, 120) || (p.lane ? L.LANE_NAMES[p.lane] : 'Default'),
        first_response_mins: n(p.first_response_mins, 5, 20000, 'Reply within: 5 minutes to 20000'),
        warn_at_pct: n(p.warn_at_pct ?? 75, 10, 99, 'Reminder at: 10 to 99 %'),
        escalate_at_pct: n(p.escalate_at_pct ?? 100, 50, 500, 'Escalate at: 50 to 500 %'),
        second_escalate_at_pct: p.second_escalate_at_pct ? n(p.second_escalate_at_pct, 101, 1000, 'Second escalation: 101 to 1000 %') : null,
        business_hours_only: p.business_hours_only === false ? 0 : 1,
        pause_on_hold: p.pause_on_hold === false ? 0 : 1,
      }));
      if (rows.some(p => p.lane && !L.LANES.includes(p.lane))) throw bad('Unknown lane');
      if (new Set(rows.map(p => p.lane)).size !== rows.length) throw bad('One target per lane');
      await tx(async () => {
        await run('UPDATE mail.sla_policies SET active=0 WHERE channel_id=?', c.id);
        for (const p of rows) await insert('mail.sla_policies', { id: uid(), channel_id: c.id, ...p, active: 1, created_at: now() });
      }); // old ones stay for the threads that use them
      audit(req, 'setting_change', 'sla', c.id, { n: rows.length });
      return pubChannel(c);
    }),
  );
  S.post(
    '/maildesk/channels/:id/test',
    wrap(async req => {
      await needSetup(req);
      const c = await channelIn(req, req.params.id);
      try {
        const r = await graph('GET', `${mbox(c.address)}/mailFolders/inbox?$select=displayName,totalItemCount,unreadItemCount`);
        return { ok: true, message: `Connected: Inbox has ${r.totalItemCount ?? '?'} mails (${r.unreadItemCount ?? '?'} unread)` };
      } catch (e) {
        return { ok: false, message: e.message };
      }
    }),
  );
  S.post(
    '/maildesk/channels/:id/sync',
    wrap(async req => {
      await needSetup(req);
      const c = await channelIn(req, req.params.id);
      if (c.mode === 'off') throw bad('Switch the mailbox to shadow or live first');
      await enqueue('catchup', { channel_id: c.id }, `catchup:${c.id}`);
      setImmediate(work);
      return { ok: true };
    }),
  );
  S.delete(
    '/maildesk/channels/:id',
    wrap(async req => {
      await needSetup(req);
      if (!(await access(req)).admin) throw forbid('Only a super admin can delete a mailbox');
      const c = await channelIn(req, req.params.id);
      if (c.mode !== 'off') throw bad('Switch the mailbox off before deleting it');
      // only while it has no mail at all, checked in the same statement (mail arriving meanwhile is never deleted with it)
      const r = await run(
        'DELETE FROM mail.channels c WHERE c.id=? AND NOT EXISTS (SELECT 1 FROM mail.threads t WHERE t.channel_id=c.id) AND NOT EXISTS (SELECT 1 FROM mail.inbound_emails i WHERE i.channel_id=c.id)',
        c.id,
      );
      if (!r.changes) throw new HttpErr(409, 'IN_USE', 'This mailbox has mail, so it stays (switched off) to keep that history');
      await unsubscribe(c).catch(() => {});
      audit(req, 'setting_change', 'channel', c.id, { deleted: c.address });
      return { ok: true };
    }),
  );
  S.post(
    '/maildesk/leave',
    wrap(async req => {
      await needSetup(req);
      const b = req.body,
        d = /^\d{4}-\d{2}-\d{2}$/;
      if (!(await one(`SELECT 1 x FROM users u WHERE u.id=? AND ${OWN_PERSON}`, b.user_id, req.tenantId, req.tenantId)))
        throw bad('Pick a person of this campus');
      if (!d.test(b.from_day || '') || !d.test(b.to_day || '') || b.from_day > b.to_day) throw bad('Leave: a start date on or before the end date');
      return insert('mail.officer_leave', { id: uid(), user_id: b.user_id, from_day: b.from_day, to_day: b.to_day, created_at: now() });
    }),
  );
  S.delete(
    '/maildesk/leave/:id',
    wrap(async req => {
      await needSetup(req);
      await run(`DELETE FROM mail.officer_leave l USING users u WHERE l.id=? AND u.id=l.user_id AND ${OWN_PERSON}`, req.params.id, req.tenantId, req.tenantId);
      return { ok: true };
    }),
  );
  S.post(
    '/maildesk/templates',
    wrap(async req => {
      await needSetup(req);
      const f = await tplFields(req, req.body, false);
      const t = await insert('mail.reply_templates', { id: uid(), tenant_id: req.tenantId, active: 1, ...f, created_at: now(), updated_at: now() });
      audit(req, 'setting_change', 'template', t.id);
      return t;
    }),
  ); // the default template: super admin only
  S.patch(
    '/maildesk/templates/:id',
    wrap(async req => {
      const a = await needSetup(req),
        t = await tplIn(req, req.params.id, a),
        f = await tplFields(req, req.body, true);
      if (!Object.keys(f).length) throw bad('Nothing to change');
      await run(
        `UPDATE mail.reply_templates SET ${Object.keys(f)
          .map(k => `${k}=?`)
          .join(', ')}, updated_at=? WHERE id=?`,
        ...Object.values(f),
        now(),
        t.id,
      );
      audit(req, 'setting_change', 'template', t.id);
      return { ok: true };
    }),
  );
  S.delete(
    '/maildesk/templates/:id',
    wrap(async req => {
      const a = await needSetup(req),
        t = await tplIn(req, req.params.id, a);
      await run('UPDATE mail.outbound_emails SET template_id=NULL WHERE template_id=?', t.id);
      await run('DELETE FROM mail.reply_templates WHERE id=?', t.id);
      audit(req, 'setting_change', 'template', t.id, { deleted: true });
      return { ok: true };
    }),
  );
  S.post(
    '/maildesk/rules',
    wrap(async req => {
      await needSetup(req);
      const b = req.body;
      if (!['sender', 'domain', 'subject_contains', 'header'].includes(b.match) || !['noise', 'important', 'auto', 'skip_ai'].includes(b.action))
        throw bad('Pick what to match and what to do');
      const value = str(b.value, 255);
      if (!value) throw bad('What to match is required');
      if (b.channel_id) await channelIn(req, b.channel_id);
      const r = await insert('mail.rules', {
        id: uid(),
        tenant_id: req.tenantId,
        channel_id: b.channel_id || null,
        match: b.match,
        value,
        action: b.action,
        active: 1,
        created_at: now(),
      });
      audit(req, 'setting_change', 'rule', r.id);
      return r;
    }),
  );
  S.delete(
    '/maildesk/rules/:id',
    wrap(async req => {
      await needSetup(req);
      await run('DELETE FROM mail.rules WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
      audit(req, 'setting_change', 'rule', req.params.id, { deleted: true });
      return { ok: true };
    }),
  );
  S.post(
    '/maildesk/routes',
    wrap(async req => {
      await needSetup(req);
      const b = req.body,
        category = str(b.category, 80);
      if (!category) throw bad('Category required');
      if (!(await one('SELECT 1 x FROM services WHERE id=? AND tenant_id=?', b.service_id, req.tenantId))) throw bad('Pick a service of this campus');
      await run(
        `INSERT INTO mail.routes (id, tenant_id, category, service_id, auto_forward, created_at) VALUES (?, ?, ?, ?, 0, ?) ON CONFLICT (tenant_id, category) DO UPDATE SET service_id=excluded.service_id`,
        uid(),
        req.tenantId,
        category,
        b.service_id,
        now(),
      );
      audit(req, 'setting_change', 'route', category);
      return { ok: true };
    }),
  ); // auto_forward stays off: the AI only suggests, an officer forwards
  S.delete(
    '/maildesk/routes/:id',
    wrap(async req => {
      await needSetup(req);
      await run('DELETE FROM mail.routes WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
      return { ok: true };
    }),
  );
  S.put(
    '/maildesk/roles',
    wrap(async req => {
      const a = await needSetup(req);
      const b = req.body;
      const u = await one('SELECT id, role FROM users WHERE id=? AND tenant_id=?', b.user_id, req.tenantId);
      if (!u) throw bad('Pick a person of this campus');
      // a mail admin can open every campus's mail: only a super admin may take that role away or change it
      if (!a.admin && (await one('SELECT role FROM mail.user_roles WHERE user_id=?', u.id))?.role === 'admin')
        throw forbid('Only a super admin can change a mail admin');
      if (b.role === null || b.role === '') await run('DELETE FROM mail.user_roles WHERE user_id=?', u.id);
      else {
        if (b.role !== 'manager') throw bad('A campus can add mail managers only');
        await run(
          'INSERT INTO mail.user_roles (user_id, role, created_at) VALUES (?, ?, ?) ON CONFLICT (user_id) DO UPDATE SET role=excluded.role',
          u.id,
          b.role,
          now(),
        );
      }
      audit(req, 'setting_change', 'user_role', u.id, { role: b.role || null });
      return { ok: true };
    }),
  );
  S.put(
    '/maildesk/switches',
    wrap(async req => {
      await needAdmin(req);
      await putSet('auto_reply_paused', req.body.auto_reply_paused ? '1' : '0');
      audit(req, 'setting_change', 'switch', 'auto_reply_paused', { on: !!req.body.auto_reply_paused });
      return { ok: true };
    }),
  );
}
