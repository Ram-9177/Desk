import { now, all, uid, insert } from '../db.ts';
import { food } from '../modules/food/food.ts';
import { getSettings, setSetting } from '../lib/mailer.ts';
import { canteen } from '../modules/canteen/canteen.ts';
import { providersFor, tenantBySlug, tenantRow } from '../desk/domain.ts';
import { DEPT_SQL, periodOf } from '../desk/tickets.ts';
import { SECRET, app, base } from '../core/app.ts';
import { HttpErr, audit, bad, notFound, wrap } from '../core/http.ts';
import { adminMay, auth, limit, role } from '../core/auth.ts';
import { queue, queueInfo } from '../core/notify.ts';
import { createTicket } from '../desk/create-ticket.ts';
import { P } from '../desk/public.ts';
import { S } from '../core/sign-in.ts';

// the same counts as the Reports cards, so a campus's row equals its cards and the rows add up to the total:
// Raised and Closed in the period; Open (not queued), In progress, On hold, In queue and Overdue as of now; duplicates joined into another ticket left out
const GROUP_COUNTS = `count(t.id) FILTER (WHERE t.created_at>=? AND t.created_at<?)::int raised, count(t.id) FILTER (WHERE t.status='closed' AND t.closed_at>=? AND t.closed_at<?)::int closed,
  count(t.id) FILTER (WHERE t.status='open' AND t.queued=0)::int open, count(t.id) FILTER (WHERE t.status='in_progress')::int in_progress, count(t.id) FILTER (WHERE t.status='hold')::int hold,
  count(t.id) FILTER (WHERE t.status='open' AND t.queued=1)::int queued, count(t.id) FILTER (WHERE t.status IN ('open','in_progress') AND t.due_at<?)::int overdue`;
const GROUP_KEYS = ['raised', 'closed', 'open', 'in_progress', 'hold', 'queued', 'overdue'];
// the period and (optional) department of a group report, as SQL params for GROUP_COUNTS and the ticket join
async function groupScope(req) {
  const n = now(),
    tz = (await tenantRow(req.tenantId))?.timezone || 'Asia/Kolkata',
    { from, to } = periodOf(req, tz, n),
    dept = String(req.query.dept || '');
  return {
    counts: [from, to, from, to, n],
    join: `t.joined_into IS NULL${dept ? ` AND ${DEPT_SQL('t.service_id')}` : ''}`,
    jp: dept ? [dept, dept] : [],
  };
}
// every campus (or one tenant's: ?org=), for the period (?days= or ?from=&to=) and department (?dept=) the Reports page shows
app.get(
  '/api/group/report',
  auth,
  role('super_admin'),
  wrap(async req => {
    const g = await groupScope(req);
    return await all(
      `SELECT tn.id, tn.name, tn.code, tn.org_id, ${GROUP_COUNTS} FROM tenants tn LEFT JOIN tickets t ON t.tenant_id=tn.id AND ${g.join}${req.query.org ? ' WHERE tn.org_id=?' : ''} GROUP BY tn.id ORDER BY tn.name`,
      ...g.counts,
      ...g.jp,
      ...(req.query.org ? [req.query.org] : []),
    );
  }),
);
// one tenant by department: a reused department and its copies (same dept_key) add up across the tenant's campuses
app.get(
  '/api/group/report/departments',
  auth,
  role('super_admin'),
  wrap(async req => {
    if (!req.query.org) throw bad('Pick a tenant');
    const g = await groupScope(req);
    const rows = await all(
      `SELECT coalesce(s.dept_key, s.id) k, s.code, s.name, tn.code campus, ${GROUP_COUNTS}
    FROM services s JOIN tenants tn ON tn.id=s.tenant_id LEFT JOIN tickets t ON ${g.join} AND t.service_id IN (SELECT c.id FROM services c WHERE c.id=s.id OR c.parent_id=s.id)
    WHERE tn.org_id=? AND s.parent_id IS NULL${req.query.dept ? ' AND coalesce(s.dept_key, s.id)=?' : ''} GROUP BY s.id, tn.code ORDER BY s.name, tn.code`,
      ...g.counts,
      ...g.jp,
      req.query.org,
      ...(req.query.dept ? [req.query.dept] : []),
    );
    const by = new Map<any, any>();
    for (const r of rows) {
      const d = by.get(r.k) || { key: r.k, code: r.code, name: r.name, ...Object.fromEntries(GROUP_KEYS.map(k => [k, 0])), campuses: [] };
      by.set(r.k, d);
      for (const k of GROUP_KEYS) d[k] += r[k];
      d.campuses.push({ campus: r.campus, ...Object.fromEntries(GROUP_KEYS.map(k => [k, r[k]])) });
    }
    return [...by.values()].sort((x, y) => y.raised - x.raised || y.open - x.open || x.name.localeCompare(y.name));
  }),
);

// Food & catering: rate a meal (feedback) or report a problem (ticket); kitchen dashboard; scheduled reports (food.js)
food({
  adminMay,
  app,
  P,
  S,
  wrap,
  bad,
  notFound,
  HttpErr,
  limit,
  tenantBySlug,
  createTicket,
  tenantRow,
  base,
  SECRET,
  getSettings,
  setSetting,
  providersFor,
  queueInfo,
  audit,
  sendMail: async (tenant_id, to, key, subject, html, text) => {
    for (const r of [...new Set(to)]) {
      const id = uid();
      await insert('notifications', {
        id,
        tenant_id,
        recipient: r,
        template_key: key,
        subject,
        body: text,
        html,
        text_body: text,
        status: 'queued',
        created_at: now(),
      });
      queue.push(id);
    }
  },
});
// Canteen: students order from the campus link and collect with a token; canteen managers run the counter (canteen.js)
canteen({
  app,
  P,
  S,
  wrap,
  bad,
  notFound,
  HttpErr,
  limit,
  tenantBySlug,
  tenantRow,
  base,
  SECRET,
  sendMail: async (tenant_id, to, key, subject, html, text) => {
    for (const r of [...new Set(to)]) {
      const id = uid();
      await insert('notifications', {
        id,
        tenant_id,
        recipient: r,
        template_key: key,
        subject,
        body: text,
        html,
        text_body: text,
        status: 'queued',
        created_at: now(),
      });
      queue.push(id);
    }
  },
});
