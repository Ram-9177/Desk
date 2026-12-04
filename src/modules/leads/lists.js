import { all, now, one, run } from '../../db.js';
import { localDay } from '../../lib/sla.js';
import { CLOSED, LEAD_STATUS, LOST_REASONS, OPEN_SQL, OUTCOMES, SOURCES, cfgOf, dueFrom, event, intake, normPhone, str } from './core.js';
import { HttpErr, S, bad, wrap } from './ctx.js';
import { forbid, isoIn, leadFor, namesOf, need, pub, range } from './access.js';

// Runs once at start, in order with the other leads files (see leads.js).
export function register() {
  // ---------- the lists ----------
  S.get(
    '/leads',
    wrap(async req => {
      const a = await need(req),
        tn = a.tenant,
        q = req.query,
        t = now(),
        view = q.view === 'all' ? 'all' : 'tocall';
      const callerF = a.admin ? String(q.caller || '') : '',
        mineSql = a.admin ? (callerF === 'none' ? 'assigned_to IS NULL' : callerF ? 'assigned_to=?' : 'true') : '(assigned_to=? OR assigned_to IS NULL)';
      const mineArgs = a.admin ? (callerF && callerF !== 'none' ? [callerF] : []) : [req.user.id];
      if (view === 'tocall') {
        const end = localDay(tn.timezone || 'Asia/Kolkata').next;
        const rows = await all(
          `SELECT * FROM leads WHERE tenant_id=? AND status IN ${OPEN_SQL} AND ${mineSql} AND assigned_to IS NOT NULL AND (status='new' OR next_call_at IS NULL OR next_call_at < ?) ORDER BY created_at LIMIT 500`,
          tn.id,
          ...mineArgs,
          end,
        );
        const pool_ = await all(`SELECT * FROM leads WHERE tenant_id=? AND status IN ${OPEN_SQL} AND assigned_to IS NULL ORDER BY created_at LIMIT 100`, tn.id);
        const later = await one(
          `SELECT count(*)::int n, min(next_call_at) next FROM leads WHERE tenant_id=? AND status IN ${OPEN_SQL} AND ${mineSql} AND assigned_to IS NOT NULL AND status<>'new' AND next_call_at >= ?`,
          tn.id,
          ...mineArgs,
          end,
        );
        const names = await namesOf(rows.map(r => r.assigned_to)),
          list = rows.map(r => pub(r, names, t));
        const rank = l => (l.late ? 0 : l.status === 'new' ? 1 : l.next_call_at <= t ? 2 : 3),
          when = l => (l.status === 'new' ? l.due_at : l.next_call_at);
        list.sort((x, y) => rank(x) - rank(y) || String(when(x)).localeCompare(String(when(y))));
        const cut = new Date(Date.now() - 3600e3).toISOString(); // the counts cover every lead for today, not only the first 500 shown (the same rules as lateOf)
        const counts = await one(
          `SELECT count(*) FILTER (WHERE (status='new' AND due_at < ?) OR (status<>'new' AND next_call_at < ?))::int late, count(*) FILTER (WHERE status='new')::int new,
        count(*) FILTER (WHERE status<>'new' AND next_call_at >= ? AND next_call_at <= ?)::int due, count(*) FILTER (WHERE status<>'new' AND next_call_at > ?)::int today, count(*)::int total
        FROM leads WHERE tenant_id=? AND status IN ${OPEN_SQL} AND ${mineSql} AND assigned_to IS NOT NULL AND (status='new' OR next_call_at IS NULL OR next_call_at < ?)`,
          t,
          cut,
          cut,
          t,
          t,
          tn.id,
          ...mineArgs,
          end,
        );
        return { view, rows: list, pool: callerF && callerF !== 'none' ? [] : pool_.map(r => pub(r, {}, t)), later: later.n, later_next: later.next, counts };
      }
      const where = [`tenant_id=?`, mineSql],
        args = [tn.id, ...mineArgs];
      const st = String(q.status || '');
      if (st === 'open') where.push(`status IN ${OPEN_SQL}`);
      else if (st === 'closed') where.push(`status NOT IN ${OPEN_SQL}`);
      else if (st === 'late') {
        where.push(`status IN ${OPEN_SQL} AND ((status='new' AND due_at < ?) OR (status<>'new' AND next_call_at < ?))`);
        args.push(t, new Date(Date.now() - 3600e3).toISOString());
      } // the same rule as lateOf
      else if (LEAD_STATUS[st]) {
        where.push('status=?');
        args.push(st);
      }
      if (SOURCES[q.source]) {
        where.push('source=?');
        args.push(q.source);
      }
      const s = str(q.q, 80);
      if (/^l\s*\d{1,6}$/i.test(s)) {
        where.push('lead_no=?');
        args.push(Number(s.replace(/\D/g, '')));
      } // "L0042": that lead only
      else if (s) {
        const digits = s.replace(/\D/g, ''),
          no = /^\d{1,6}$/.test(s) ? Number(s) : null,
          like = `%${s.replace(/[%_\\]/g, m => '\\' + m)}%`;
        where.push(
          `(name ILIKE ? OR course ILIKE ? OR city ILIKE ? OR email ILIKE ?${digits.length >= 4 ? ' OR phone LIKE ?' : ''}${no ? ' OR lead_no=?' : ''})`,
        );
        args.push(like, like, like, like, ...(digits.length >= 4 ? [`%${digits}%`] : []), ...(no ? [no] : []));
      }
      if (q.from || q.to) {
        const r = range(tn, q);
        where.push('created_at >= ? AND created_at < ?');
        args.push(r.start, r.end);
      }
      const total = (await one(`SELECT count(*)::int n FROM leads WHERE ${where.join(' AND ')}`, ...args)).n,
        off = Math.max(0, Math.floor(Number(q.offset) || 0));
      const rows = await all(`SELECT * FROM leads WHERE ${where.join(' AND ')} ORDER BY created_at DESC, lead_no DESC LIMIT 50 OFFSET ?`, ...args, off);
      const names = await namesOf(rows.map(r => r.assigned_to));
      return { view, total, offset: off, rows: rows.map(r => pub(r, names, t)) };
    }),
  );
  S.get(
    '/leads/:id',
    wrap(async req => {
      const a = await need(req),
        l = await leadFor(req, a);
      if (l.unread && l.assigned_to === req.user.id) {
        await run('UPDATE leads SET unread=0 WHERE id=?', l.id);
        l.unread = 0;
      }
      const events = await all(
        'SELECT kind, outcome, body, actor_name, next_call_at, created_at FROM lead_events WHERE lead_id=? ORDER BY created_at, id',
        l.id,
      );
      const callers = a.admin
        ? await all(
            'SELECT u.id, u.name FROM lead_callers c JOIN users u ON u.id=c.user_id AND u.is_active=1 WHERE c.tenant_id=? ORDER BY u.name',
            req.tenantId,
          )
        : [];
      return {
        lead: pub(l, await namesOf([l.assigned_to])),
        events,
        callers,
        outcomes: OUTCOMES,
        lost_reasons: LOST_REASONS,
        retry_min: cfgOf(a.tenant).retry_min,
        can: { assign: a.admin, take: !l.assigned_to && a.caller, log: a.admin || l.assigned_to === req.user.id || !l.assigned_to },
      };
    }),
  );
  // what happened on a call; the status and the next call follow from it
  S.post(
    '/leads/:id/call',
    wrap(async req => {
      const a = await need(req),
        l = await leadFor(req, a),
        b = req.body,
        oc = String(b.outcome || ''),
        t = now();
      if (!OUTCOMES[oc]) throw bad('Pick what happened on the call');
      const note = str(b.note, 1000),
        reason = oc === 'lost' ? str(b.reason, 80) : '';
      let next = null;
      if (oc === 'no_answer') next = b.next_call_at ? isoIn(b.next_call_at, 'when to try again') : dueFrom(a.tenant, t, cfgOf(a.tenant).retry_min);
      if (oc === 'callback' || oc === 'interested') {
        if (!b.next_call_at) throw bad(oc === 'callback' ? 'Pick when to call back' : 'Pick when to follow up');
        next = isoIn(b.next_call_at, 'the next call');
      }
      const status = oc === 'no_answer' ? (['callback', 'interested'].includes(l.status) ? l.status : 'trying') : oc,
        closing = CLOSED.includes(status);
      const take = !l.assigned_to && !a.admin; // a tele-caller who calls a lead from the pool takes it
      await run(
        `UPDATE leads SET status=?, next_call_at=?, attempts=attempts+1, first_call_at=coalesce(first_call_at, ?), last_call_at=?, unread=0, updated_at=?,
      closed_at=?, closed_by=?, close_reason=?, assigned_to=coalesce(assigned_to, ?), assigned_at=coalesce(assigned_at, ?) WHERE id=?`,
        status,
        closing ? null : next,
        t,
        t,
        t,
        closing ? t : null,
        closing ? req.user.id : null,
        closing ? reason || (oc === 'invalid' ? note : '') || null : null,
        take ? req.user.id : null,
        take ? t : null,
        l.id,
      );
      await event(l, 'call', { outcome: oc, body: [reason, note].filter(Boolean).join(' · ') || null, actor: req.user, next: closing ? null : next });
      const nl = await one('SELECT * FROM leads WHERE id=?', l.id);
      return pub(nl, await namesOf([nl.assigned_to]));
    }),
  );
  S.post(
    '/leads/:id/note',
    wrap(async req => {
      const a = await need(req),
        l = await leadFor(req, a),
        note = str(req.body.note, 1000);
      if (!note) throw bad('Write the note first');
      await event(l, 'note', { body: note, actor: req.user });
      await run('UPDATE leads SET updated_at=? WHERE id=?', now(), l.id);
      return { ok: true };
    }),
  );
  // details learnt on the call (name, course, email, city)
  S.patch(
    '/leads/:id',
    wrap(async req => {
      const a = await need(req),
        l = await leadFor(req, a),
        b = req.body,
        f = {};
      for (const [k, max] of [
        ['name', 80],
        ['course', 120],
        ['email', 120],
        ['city', 120],
      ])
        if (b[k] !== undefined) f[k] = str(b[k], max) || null;
      if (f.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) throw bad('That email does not look right');
      if (!Object.keys(f).length) throw bad('Nothing to change');
      await run(
        `UPDATE leads SET ${Object.keys(f)
          .map(k => `${k}=?`)
          .join(', ')}, updated_at=? WHERE id=?`,
        ...Object.values(f),
        now(),
        l.id,
      );
      await event(l, 'edited', {
        body: Object.entries(f)
          .map(([k, v]) => `${k[0].toUpperCase() + k.slice(1)}: ${v || '—'}`)
          .join(' · '),
        actor: req.user,
      });
      const nl = await one('SELECT * FROM leads WHERE id=?', l.id);
      return pub(nl, await namesOf([nl.assigned_to]));
    }),
  );
  // admins give a lead to a tele-caller (or back to the pool); a tele-caller takes one from the pool
  S.post(
    '/leads/:id/assign',
    wrap(async req => {
      const a = await need(req),
        l = await leadFor(req, a),
        to = req.body.user_id === 'me' ? req.user.id : req.body.user_id ? String(req.body.user_id) : null;
      if (!a.admin && (to !== req.user.id || l.assigned_to)) throw forbid('Only campus admins can move leads between tele-callers');
      const u = to
        ? await one(
            'SELECT u.id, u.name FROM lead_callers c JOIN users u ON u.id=c.user_id AND u.is_active=1 WHERE c.tenant_id=? AND c.user_id=?',
            req.tenantId,
            to,
          )
        : null;
      if (to && !u) throw bad('Pick one of the tele-callers');
      if (to === l.assigned_to) return { ok: true };
      const r = await run(
        `UPDATE leads SET assigned_to=?, assigned_at=?, updated_at=? WHERE id=? ${a.admin ? '' : 'AND assigned_to IS NULL'}`,
        to,
        to ? now() : null,
        now(),
        l.id,
      );
      if (!r.changes) throw new HttpErr(409, 'CONFLICT', 'Someone else took this lead just now');
      await event(l, 'assigned', {
        body: u ? (u.id === req.user.id && !a.admin ? `${u.name} took it` : `Given to ${u.name}`) : 'Back to the pool (nobody has it)',
        actor: req.user,
      });
      return { ok: true };
    }),
  );
  // a lead from a phone call or a walk-in, typed in by a tele-caller or an admin
  S.post(
    '/leads',
    wrap(async req => {
      const a = await need(req),
        b = req.body;
      const it = {
        phone: str(b.phone, 30),
        name: str(b.name, 80),
        course: str(b.course, 120),
        message: str(b.message, 2000),
        email: str(b.email, 120).toLowerCase(),
        city: str(b.city, 120),
        extra: {},
      };
      if (!normPhone(it.phone, cfgOf(a.tenant).country_code)) throw bad('Enter the phone number (10 digits, or with the country code)');
      if (it.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(it.email)) throw bad('That email does not look right');
      const me = a.caller ? { id: req.user.id, name: req.user.name } : undefined;
      const r = await intake(a.tenant, it, { source: 'manual', caller: me, actor: req.user });
      return { result: r.result, lead: pub(r.lead, await namesOf([r.lead.assigned_to])) };
    }),
  );
}
