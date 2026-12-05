import { one, now, all } from '../db.ts';
import { polish } from '../lib/polish.ts';
import { localDay, dateStart, workingBetween } from '../lib/sla.ts';
import { ACTIVE, fieldsOf, CHANNELS } from '../../public/shared.js';
import { HttpErr, bad, notFound, wrap } from '../core/http.ts';
import { NOTE_MAX, actorOf, canOpen, noteText } from './ticket-kit.ts';
import { addH, calFor, handlersOf, holdReasons, tenantRow } from './domain.ts';
import { isAdmin, myServiceIds, workOf } from '../core/auth.ts';
import { S } from '../core/sign-in.ts';
import { queueInfo, trackUrl } from '../core/notify.ts';
import { reopenDeciders } from './public.ts';
import { createTicket } from './create-ticket.ts';

export async function loadTicket(req) {
  const t = await one('SELECT * FROM tickets WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
  if (!t || !(await canOpen(req.user, t))) throw notFound();
  return t;
}
// A ticket joined into another is that one now: it is worked there. Reopened or changed here it would count, escalate and score the problem twice.
export async function loadWork(req) {
  const t = await loadTicket(req);
  if (t.joined_into)
    throw new HttpErr(409, 'JOINED', `Joined into #${(await one('SELECT ticket_no FROM tickets WHERE id=?', t.joined_into))?.ticket_no || '?'}; work it there`);
  return t;
}
// Tidying writes short forms out ("asap" → "as soon as possible"), so a text can grow. It must still fit where the typed
// text did: when it would not, the words are kept exactly as typed.
export const tidyFit = (text, max, opts?): Obj => {
  const r = polish(text, opts);
  return r.text.length > max ? { text: String(text).trim(), changes: [], as_typed: true } : r;
};
export async function requesterNote(t, raw, approved, typed?) {
  noteText(raw);
  if (typed != null && typeof typed !== 'string') throw bad('Write the note as text');
  const body = String(raw ?? '').trim(),
    orig = String(typed ?? '').trim();
  if (approved) return { body, meta: orig && orig !== body ? { original: orig.slice(0, 4000) } : {} };
  const r = tidyFit(body, NOTE_MAX, { keep: await keepWords(t) });
  return { body: r.text, meta: r.text !== body ? { original: body } : {} };
}
export const keepWords = async t => {
  const r = await one('SELECT name FROM requestors WHERE id=?', t.requestor_id),
    s = await one('SELECT name FROM services WHERE id=?', t.service_id);
  return [t.location, r?.name, s?.name, (await tenantRow(t.tenant_id))?.name];
}; // names and places of this ticket (not its subject: that is free text, typing slips included)
// What a person's lists and reports cover: the campus of the request, or (?campus=all, a provider on teams in several campuses
// of the tenant) every campus they work on; their services there; and, with ?dept=, one department (a reused department's
// copies on every campus, with their sub-teams)
export const DEPT_SQL = col =>
  `${col} IN (SELECT d.id FROM services d WHERE coalesce(d.dept_key, d.id)=? OR d.parent_id IN (SELECT p.id FROM services p WHERE coalesce(p.dept_key, p.id)=?))`;
// the report period: ?days= back from now (default 30), or ?from=&to= whole local days. Every report table uses this one.
export function periodOf(req, tz, n = now()) {
  const ymd = /^\d{4}-\d{2}-\d{2}$/;
  if (req.query.from || req.query.to) {
    if (!ymd.test(req.query.from || '') || !ymd.test(req.query.to || '')) throw bad('Pick both a From and a To date');
    if (req.query.from > req.query.to) throw bad('From must be on or before To');
    return { from: dateStart(tz, req.query.from), to: localDay(tz, dateStart(tz, req.query.to)).next };
  }
  return { from: addH(n, -24 * (Number(req.query.days) || 30)), to: '9999' };
}
export async function scopeOf(req) {
  const every = req.query.campus === 'all' && req.user.role === 'provider',
    camps = every ? await workOf(req.user) : [req.tenantId];
  const sids = every ? [...new Set((await Promise.all(camps.map(c => myServiceIds(req.user, c)))).flat())] : await myServiceIds(req.user, req.tenantId);
  const dept = typeof req.query.dept === 'string' && req.query.dept ? req.query.dept : null;
  return { camps, sids, dept, campsIn: col => `${col} IN (${camps.map(() => '?').join()})` };
}
// the departments in that scope, for the filters: one entry per department (a reused one once, whatever campus it is on)
S.get(
  '/depts',
  wrap(async req => {
    const { camps, sids } = await scopeOf(req);
    if (!sids.length) return [];
    const rows = await all(
      `SELECT coalesce(s.dept_key, s.id) k, s.name, s.tenant_id FROM services s WHERE s.id = ANY(?::text[]) AND s.parent_id IS NULL AND s.tenant_id = ANY(?::text[]) ORDER BY s.name`,
      sids,
      camps,
    );
    const by = new Map<any, any>();
    for (const r of rows) if (!by.has(r.k)) by.set(r.k, { key: r.k, name: r.name });
    return [...by.values()];
  }),
);
const ticketQuery = async req => {
  // "All my campuses" (a provider on teams in several campuses of the tenant): their services on every one of them
  const { camps, sids, dept } = await scopeOf(req);
  // my services' tickets, plus any ticket escalated to me
  const esc = `t.escalated_to=? OR (t.escalated_at IS NOT NULL AND EXISTS (SELECT 1 FROM service_escalations e JOIN services sv ON sv.id=t.service_id WHERE e.user_id=? AND e.service_id IN (sv.id, sv.parent_id)))`;
  const w = [`t.tenant_id IN (${camps.map(() => '?').join()})`, sids.length ? `(t.service_id IN (${sids.map(() => '?').join()}) OR ${esc})` : `(${esc})`],
    a = [...camps, ...sids, req.user.id, req.user.id],
    q = req.query;
  // tickets waiting in a team's daily queue show only under "In queue" until the day they land
  w.push(q.status === 'queued' ? 't.queued=1' : 't.queued=0');
  w.push('t.joined_into IS NULL'); // a ticket joined into another is that one now: it is listed and counted nowhere
  if (q.status === 'reopen') w.push("t.status='closed' AND t.reopen_requested_at IS NOT NULL");
  else if (q.status === 'suggestions') w.push("t.kind='suggestion'");
  else if (q.status === 'overdue') {
    w.push("t.status IN ('open','in_progress') AND t.due_at<?");
    a.push(now());
  } else if (q.status === 'escalated') w.push("t.escalated_at IS NOT NULL AND t.status IN ('open','in_progress','hold')");
  else if (q.status && !['all', 'queued', 'reopen', 'suggestions'].includes(q.status)) {
    w.push('t.status=?');
    a.push(q.status);
  }
  if (q.service) {
    w.push('t.service_id=?');
    a.push(q.service);
  }
  if (dept) {
    w.push(DEPT_SQL('t.service_id'));
    a.push(dept, dept);
  }
  if (q.internal === '0') w.push('t.is_internal=0');
  if (q.q) {
    w.push(
      '(t.ticket_no ILIKE ? OR t.subject ILIKE ? OR r.name ILIKE ? OR EXISTS (SELECT 1 FROM ticket_requestors tr WHERE tr.ticket_id=t.id AND tr.detached_at IS NULL AND tr.ticket_no ILIKE ?))',
    );
    a.push(...Array(4).fill(`%${q.q}%`));
  } // a student's own number finds the ticket they are on
  return { sql: w.join(' AND '), args: a };
};
export const LIST_SQL = `SELECT t.id,t.ticket_no,t.subject,t.status,t.priority,t.channel,t.is_internal,t.location,t.due_at,t.created_at,t.updated_at,t.closed_at,t.hold_due_at,t.hold_reason,
  t.escalated_at, t.affected_count, t.problem_label, t.queued, t.queue_day, t.lands_at, t.kind, t.reopen_requested_at, r.requestor_type, eu.name escalated_name, s.name service, s.code service_code, r.name requestor,
  t.tenant_id, (SELECT code FROM tenants ct WHERE ct.id=t.tenant_id) campus_code
  FROM tickets t JOIN services s ON s.id=t.service_id JOIN requestors r ON r.id=t.requestor_id LEFT JOIN users eu ON eu.id=t.escalated_to`;
S.get(
  '/tickets',
  wrap(async req => {
    const { sql, args } = await ticketQuery(req);
    if (req.query.status === 'queued') return await all(`${LIST_SQL} WHERE ${sql} ORDER BY t.queue_day, t.created_at, t.id LIMIT 500`, ...args);
    return (
      await all(
        `${LIST_SQL} WHERE ${sql} ORDER BY CASE t.status WHEN 'open' THEN 0 WHEN 'in_progress' THEN 0 WHEN 'hold' THEN 1 ELSE 2 END, t.due_at LIMIT 500`,
        ...args,
      )
    ).map(x => ({ ...x, overdue: ACTIVE.includes(x.status) && x.due_at < now() }));
  }),
);
// CSV of exactly the tickets the Home list shows (same status tab, service and search), with every detail: requester,
// form answers (one column per question), people affected, times in IST, SLA, hold, escalation, reopen and the latest note.
S.get('/tickets.csv', async (req, res, next) => {
  try {
    const { sql, args } = await ticketQuery(req),
      n = now();
    const rows = await all(
      `SELECT t.*, s.name service, s.code service_code, s.form_schema, p.name main_team, r.name requestor, r.email requestor_email, r.phone requestor_phone,
      r.requestor_type, r.identifier, r.department, cu.name closed_by_name, eu.name escalated_name,
      (SELECT count(*)::int FROM attachments a WHERE a.ticket_id=t.id) photos,
      (SELECT e.body FROM ticket_events e WHERE e.ticket_id=t.id AND e.is_internal=0 AND coalesce(e.body,'')<>'' AND e.event_type<>'created' ORDER BY e.id DESC LIMIT 1) last_note,
      (SELECT string_agg(tr.name, '; ' ORDER BY tr.raised_at) FROM ticket_requestors tr WHERE tr.ticket_id=t.id AND coalesce(tr.is_first,0)=0 AND tr.detached_at IS NULL) also_reported_by
    FROM tickets t JOIN services s ON s.id=t.service_id LEFT JOIN services p ON p.id=s.parent_id JOIN requestors r ON r.id=t.requestor_id
    LEFT JOIN users cu ON cu.id=t.closed_by LEFT JOIN users eu ON eu.id=t.escalated_to WHERE ${sql} ORDER BY t.created_at DESC`,
      ...args,
    );
    const tn = await tenantRow(req.tenantId),
      holdLabel = k => holdReasons(tn).find(x => x.key === k)?.label || k || '';
    const ist = v =>
      v
        ? new Date(v).toLocaleString('en-GB', {
            timeZone: 'Asia/Kolkata',
            day: '2-digit',
            month: 'short',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            hourCycle: 'h23',
          })
        : '';
    const cap = v => (v ? String(v)[0].toUpperCase() + String(v).slice(1).replace(/_/g, ' ') : '');
    // one column per form question, in the order first seen across the exported tickets' services
    const qs = new Map<any, any>();
    for (const t of rows) for (const f of fieldsOf(JSON.parse(t.form_schema || '{}'))) if (!qs.has(f.key)) qs.set(f.key, f.label);
    const fixed = [
      ['Ticket', t => t.ticket_no],
      ['Type', t => (t.kind === 'suggestion' ? 'Suggestion' : 'Problem')],
      ['Service', t => t.service],
      ['Main team', t => t.main_team || ''],
      ['Subject', t => t.subject],
      ['Description', t => t.description],
      [
        'Status',
        t =>
          t.queued
            ? 'In queue'
            : { open: 'Open', in_progress: 'In progress', hold: 'On hold', closed: 'Closed', rejected: 'Rejected' }[t.status] || cap(t.status),
      ],
      ['Priority', t => cap(t.priority)],
      ['Overdue', t => (ACTIVE.includes(t.status) && t.due_at && t.due_at < n ? 'Yes' : 'No')],
      ['Requester', t => t.requestor],
      ['Requester type', t => cap(t.requestor_type)],
      ['Email', t => t.requestor_email],
      ['Phone', t => t.requestor_phone],
      ['ID / roll no', t => t.identifier],
      ['Department / branch', t => t.department],
      ['People affected', t => t.affected_count || 1],
      ['Also reported by', t => t.also_reported_by || ''],
      ['Location', t => t.location],
      ['Problem', t => t.problem_label],
    ];
    const tail = [
      ['Channel', t => cap(t.channel)],
      ['Internal', t => (t.is_internal ? 'Yes' : 'No')],
      ['Raised on', t => ist(t.created_at)],
      ['Reached the team', t => ist(t.lands_at || t.created_at)],
      ['Target', t => ist(t.due_at)],
      ['Closed on', t => ist(t.closed_at)],
      ['Closed by', t => t.closed_by_name || ''],
      ['Within SLA', t => (t.status === 'closed' && t.due_at ? (t.closed_at <= t.due_at ? 'Yes' : 'No') : '')],
      ['On hold for', t => (t.status === 'hold' ? holdLabel(t.hold_reason) : '')],
      ['Hold time (working min)', t => t.held_minutes || 0],
      ['Escalated to', t => t.escalated_name || ''],
      ['Escalated on', t => ist(t.escalated_at)],
      ['Reopened (times)', t => t.reopen_count || 0],
      ['Reopen requested', t => ist(t.reopen_requested_at)],
      ['Photos', t => t.photos],
      ['Latest update', t => t.last_note || ''],
      ['Last changed', t => ist(t.updated_at)],
    ];
    const ans = v => (Array.isArray(v) ? v.join(', ') : (v ?? ''));
    const cols = [...fixed, ...[...qs].map(([k, l]) => [l, t => ans(JSON.parse(t.form_data || '{}')[k])]), ...tail];
    const cell = v => {
      let x = String(v ?? '').replace(/\r?\n/g, ' ');
      if (/^[=+\-@\t]/.test(x)) x = "'" + x;
      return `"${x.replace(/"/g, '""')}"`;
    }; // no spreadsheet formulas from typed text
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const name = `tickets-${String(req.query.status || 'all').replace(/[^a-z_]/g, '')}${req.query.service ? '-' + (rows[0]?.service_code || 'team').toLowerCase() : ''}${req.query.q ? '-search' : ''}-${day}.csv`;
    res
      .type('text/csv; charset=utf-8')
      .attachment(name)
      .send('﻿' + [cols.map(c => cell(c[0])).join(','), ...rows.map(t => cols.map(c => cell(c[1](t))).join(','))].join('\r\n')); // BOM: Excel reads Telugu / ₹ correctly
  } catch (e) {
    next(e);
  }
});
S.get(
  '/tickets/:id',
  wrap(async req => {
    const t = await loadTicket(req);
    const tn = await tenantRow(t.tenant_id),
      cal = await calFor(tn, t.service_id),
      n = now();
    return {
      ...t,
      form_data: JSON.parse(t.form_data),
      overdue: ACTIVE.includes(t.status) && t.due_at < n,
      sla_left_min: ACTIVE.includes(t.status) && t.due_at ? (n <= t.due_at ? workingBetween(cal, n, t.due_at) : -workingBetween(cal, t.due_at, n)) : null,
      hold_label: t.hold_reason ? holdReasons(tn).find(r => r.key === t.hold_reason)?.label || t.hold_reason : null,
      hold_over: t.status === 'hold' && t.hold_due_at && t.hold_due_at < n,
      hold_reasons: holdReasons(tn),
      escalated_name: t.escalated_to ? (await one('SELECT name FROM users WHERE id=?', t.escalated_to))?.name || null : null,
      service: await one('SELECT id,name,code,form_schema FROM services WHERE id=?', t.service_id),
      providers: await handlersOf(req.tenantId, t.service_id),
      requestor: await one('SELECT * FROM requestors WHERE id=?', t.requestor_id),
      requestors: await all(
        `SELECT tr.id, tr.name, tr.contact, tr.raised_at, tr.is_first, tr.event_id, tr.photo_url, tr.ticket_no, tr.description, tr.detached_at, tr.detached_to, r.identifier, r.department
      FROM ticket_requestors tr LEFT JOIN requestors r ON r.id = tr.requestor_id WHERE tr.ticket_id=? ORDER BY tr.raised_at`,
        t.id,
      )
        // split out and joined back: their live row stands for them (the split-out copy's link would lead to a ticket joined away)
        .then(rs => rs.filter(q => !q.detached_at || !rs.some(x => !x.detached_at && x.ticket_no && x.ticket_no === q.ticket_no))),
      // the requester's other tickets: only those this person may open (a Wellness request is not a line on an Electrical provider's screen)
      requestor_history: await (async () => {
        const ids = await myServiceIds(req.user, req.tenantId),
          out: any[] = [];
        for (const x of await all(
          'SELECT * FROM tickets WHERE requestor_id=? AND id!=? AND tenant_id=? AND joined_into IS NULL ORDER BY created_at DESC LIMIT 50',
          t.requestor_id,
          t.id,
          req.tenantId,
        ))
          if (out.length < 5 && (await canOpen(req.user, x, ids)))
            out.push({ id: x.id, ticket_no: x.ticket_no, subject: x.subject, status: x.status, created_at: x.created_at });
        return out;
      })(),
      events: await all('SELECT * FROM ticket_events WHERE ticket_id=? ORDER BY id', t.id),
      attachments: await all('SELECT * FROM attachments WHERE ticket_id=?', t.id),
      reminders: await all(
        'SELECT id, remind_at, note, fired_at FROM ticket_reminders WHERE ticket_id=? AND user_id=? AND done_at IS NULL ORDER BY remind_at',
        t.id,
        req.user.id,
      ),
      tracking_url: await trackUrl(t),
      queue: t.status === 'open' ? await queueInfo(t) : null,
      joined_into_no: t.joined_into ? (await one('SELECT ticket_no FROM tickets WHERE id=?', t.joined_into))?.ticket_no || null : null,
      reopen_request:
        t.reopen_requested_at && t.status === 'closed'
          ? await (async () => {
              const d = await reopenDeciders(t);
              const ev = await one("SELECT meta FROM ticket_events WHERE ticket_id=? AND event_type='reopen_requested' ORDER BY id DESC LIMIT 1", t.id),
                row = JSON.parse(ev?.meta || '{}').requestor_row;
              return {
                at: t.reopen_requested_at,
                note: t.reopen_request_note,
                by: row ? (await one('SELECT name FROM ticket_requestors WHERE id=?', row))?.name || null : null, // the student who asked (none: the first)
                deciders: d.map(x => x.name),
                can_decide: isAdmin(req.user) || d.some(x => x.id === req.user.id),
              };
            })()
          : null,
    };
  }),
);
S.post(
  '/tickets',
  wrap(async req => {
    const b = req.body,
      channel = CHANNELS.includes(b.channel) && b.channel !== 'portal' ? b.channel : 'walk_in';
    const tn = await one('SELECT * FROM tenants WHERE id=?', req.tenantId);
    if (channel === 'internal') Object.assign(b, { name: req.user.name, email: req.user.email, phone: req.user.phone, requestor_type: 'staff' });
    return await createTicket(tn, b, { channel, actor: actorOf(req) });
  }),
);
