import { now, one, all } from '../db.ts';
import { dayIn } from '../lib/merge.ts';
import { foodService, feedbackIn, summarize, mealsFor, goodChipsOf } from '../modules/food/food.ts';
import { localDay } from '../lib/sla.ts';
import { ACTIVE } from '../../public/shared.js';
import { isAdmin, limit, myServiceIds } from '../core/auth.ts';
import { addH, fmtIST, holdReasons, normNo, tenantRow } from './domain.ts';
import { queueInfo } from '../core/notify.ts';
import { BOT_ST, botNo, lastUpdate, said } from './bot-public.ts';
import { fairScores } from './fair.ts';
import { wrap } from '../core/http.ts';
import { S } from '../core/sign-in.ts';

// provider points: my total + history, and the campus leaderboard
// ONE Desk Bot for staff: the same data the desk shows them. Providers: their services and tickets escalated to them.
const STAFF_CHIPS = ['My open tickets', 'Overdue', 'Due today', 'On hold', 'Escalated', 'In the queue', 'My points', "Today's summary"];
const ADMIN_CHIPS = [...STAFF_CHIPS, 'Services with no provider', 'Most affected places', 'Provider workload'];
async function staffBot(req, q) {
  const u = req.user,
    admin = isAdmin(u),
    tid = req.tenantId,
    sids = await myServiceIds(u, tid),
    n = now(),
    tn = await tenantRow(tid);
  const scope = `t.tenant_id=? AND t.joined_into IS NULL AND (${sids.length ? `t.service_id IN (${sids.map(() => '?').join()}) OR ` : ''}t.escalated_to=? OR (t.escalated_at IS NOT NULL AND EXISTS
    (SELECT 1 FROM service_escalations e JOIN services sv ON sv.id=t.service_id WHERE e.user_id=? AND e.service_id IN (sv.id, sv.parent_id))))`,
    sa = [tid, ...sids, u.id, u.id]; // the same tickets Home lists
  const list = async (where, args, order = 't.due_at') =>
    all(
      `SELECT t.id, t.ticket_no, t.subject, t.status, t.priority, t.due_at, t.hold_due_at, t.location, t.affected_count, s.name service
    FROM tickets t JOIN services s ON s.id=t.service_id WHERE ${scope} AND t.queued=0 AND ${where} ORDER BY ${order} LIMIT 8`,
      ...sa,
      ...args,
    );
  const count = async (where, args = []) => (await one(`SELECT count(*)::int c FROM tickets t WHERE ${scope} AND t.queued=0 AND ${where}`, ...sa, ...args)).c;
  const items = rows =>
    rows.map(r => ({
      title: `#${r.ticket_no} · ${r.subject}`,
      sub: `${r.service}${r.location ? ' · ' + r.location : ''} · ${BOT_ST[r.status]}${r.affected_count > 1 ? ` · ${r.affected_count} students` : ''}${r.due_at && [...ACTIVE].includes(r.status) ? ` · due ${fmtIST(r.due_at)}` : ''}`,
      href: `#/c/t/${r.id}`,
    }));
  const act = ACTIVE.map(() => '?').join(),
    chips = admin ? ADMIN_CHIPS : STAFF_CHIPS;
  const no = botNo(q);
  if (no) {
    // a student's own number finds the ticket they are on (staff are told it is part of that one)
    const t = await one(
      `SELECT t.*, s.name service, r.name requestor FROM tickets t JOIN services s ON s.id=t.service_id JOIN requestors r ON r.id=t.requestor_id WHERE ${scope}
      AND (t.ticket_no=? OR EXISTS (SELECT 1 FROM ticket_requestors tr WHERE tr.ticket_id=t.id AND tr.detached_at IS NULL AND tr.ticket_no=?)) ORDER BY (t.ticket_no=?) DESC LIMIT 1`,
      ...sa,
      normNo(no),
      normNo(no),
      normNo(no),
    );
    if (!t) return { text: `Ticket ${normNo(no)} is not in your services (or does not exist).` };
    const up = await lastUpdate(t),
      late = ACTIVE.includes(t.status) && t.due_at < n,
      qi = t.status === 'open' ? await queueInfo(t) : null;
    const state = [
      qi ? `In the daily queue: number ${qi.queue_no} of ${qi.waiting}, reaches the team on ${qi.lands_on}` : '',
      t.status === 'hold'
        ? `On hold: ${holdReasons(tn).find(x => x.key === t.hold_reason)?.label || 'no reason given'}, resume by ${fmtIST(t.hold_due_at)}`
        : '',
      t.escalated_at && [...ACTIVE, 'hold'].includes(t.status) ? `Escalated on ${fmtIST(t.escalated_at)}` : '',
      t.status === 'closed' ? `Closed on ${fmtIST(t.closed_at)}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    return {
      text:
        `${t.ticket_no === normNo(no) ? '' : `Ticket ${normNo(no)} (part of #${t.ticket_no})\n`}#${t.ticket_no} · ${t.subject}\n${BOT_ST[t.status]} · ${t.priority} priority${late ? ' · OVERDUE' : ''}${state ? '\n' + state : ''}\n${t.service}${t.location ? ' · ' + t.location : ''}${t.problem_label ? ' · ' + t.problem_label : ''}` +
        `\nRaised by ${t.requestor}${t.affected_count > 1 ? ` and ${t.affected_count - 1} more` : ''} on ${fmtIST(t.created_at)}${[...ACTIVE, 'hold'].includes(t.status) && t.due_at ? `\nDue ${fmtIST(t.due_at)}` : ''}${up ? `\nLatest: ${up.body}` : ''}`,
      items: [{ title: `Open #${t.ticket_no}`, href: `#/c/t/${t.id}` }],
    };
  }
  if (said(q, /overdue|late|missed|breach/)) {
    const c = await count(`t.status IN (${act}) AND t.due_at<?`, [...ACTIVE, n]);
    return {
      text: c ? `${c} ticket${c === 1 ? ' is' : 's are'} overdue. Do these first:` : 'Nothing is overdue. Well done!',
      items: items(await list(`t.status IN (${act}) AND t.due_at<?`, [...ACTIVE, n])),
    };
  }
  if (said(q, /due today|today.*due|due soon/)) {
    const end = localDay(tn.timezone || 'Asia/Kolkata').next,
      c = await count(`t.status IN (${act}) AND t.due_at>=? AND t.due_at<?`, [...ACTIVE, n, end]);
    return {
      text: c ? `${c} ticket${c === 1 ? ' is' : 's are'} due before midnight:` : 'Nothing else is due today.',
      items: items(await list(`t.status IN (${act}) AND t.due_at>=? AND t.due_at<?`, [...ACTIVE, n, end])),
    };
  }
  if (said(q, /queue|queued|daily limit|tickets a day/)) {
    const rows = await all(
      `SELECT s.name, s.daily_cap, count(t.id)::int waiting, min(t.lands_at) next FROM services s LEFT JOIN tickets t ON t.service_id=s.id AND t.queued=1
      WHERE s.tenant_id=? AND s.is_active=1 ${sids.length ? `AND s.id IN (${sids.map(() => '?').join()})` : 'AND false'} AND s.daily_cap>0 GROUP BY s.name, s.daily_cap ORDER BY waiting DESC, s.name`,
      tid,
      ...sids,
    );
    const total = rows.reduce((a, r) => a + r.waiting, 0);
    return {
      text: !rows.length
        ? 'None of your teams has a daily ticket limit, so nothing waits in a queue.'
        : total
          ? `${total} ticket${total === 1 ? ' is' : 's are'} waiting in the daily queue:`
          : 'Nothing is waiting in the daily queue.',
      items: rows.map(r => ({
        title: r.name,
        sub: `Takes ${r.daily_cap} a day · ${r.waiting} waiting${r.next ? ` · next reach the team ${fmtIST(r.next)}` : ''}`,
        href: '#/c',
      })),
    };
  }
  if (said(q, /food|meal|rating|kitchen|mess|canteen|breakfast|lunch|snacks|dinner/)) {
    const fs = await foodService(tid);
    if (!fs || !sids.includes(fs.id)) return { text: 'Food scores are for the food team and admins.', chips };
    const day = dayIn(tn.timezone || 'Asia/Kolkata', n),
      rows_ = await feedbackIn(tid, day, day),
      sum = summarize(rows_, day, day, (await mealsFor(tid, rows_)) as Obj[]);
    const good = new Set(goodChipsOf(tn)),
      issues_ = sum.chips.filter(c => !good.has(c.chip)); // praise ("Good food") is not an issue
    const open = (await one(`SELECT count(*)::int c FROM tickets WHERE service_id=? AND status IN ('open','in_progress','hold')`, fs.id)).c;
    return {
      text: sum.total
        ? `Food today: ${sum.avg ?? '—'} ★ from ${sum.rated} rating${sum.rated === 1 ? '' : 's'}.\n${sum.keys.map(m => `${sum.name[m]}: ${sum.per_meal[m].avg == null ? 'no ratings' : sum.per_meal[m].avg + ' ★ (' + sum.per_meal[m].count + ')'}`).join('\n')}` +
          `${
            issues_.length
              ? `\nTop issues: ${issues_
                  .slice(0, 3)
                  .map(c => `${c.chip} ${c.count}`)
                  .join(', ')}`
              : ''
          }\nOpen complaints: ${open}.`
        : `No meal ratings yet today. Open complaints: ${open}.`,
      items: [{ title: 'Open Food scores', href: '#/c/food' }],
    };
  }
  if (said(q, /hold|paused|waiting/)) {
    const rows = await list("t.status='hold'", [], 't.hold_due_at');
    return {
      text: rows.length ? `${await count("t.status='hold'")} on hold. Resume these when you can:` : 'Nothing is on hold.',
      items: items(rows).map((x, i) => ({ ...x, sub: `${x.sub}${rows[i].hold_due_at ? ` · resume by ${fmtIST(rows[i].hold_due_at)}` : ''}` })),
    };
  }
  if (said(q, /escalat/)) {
    const w = `t.escalated_at IS NOT NULL AND t.status IN (${act},'hold')`;
    return { text: (await count(w, ACTIVE)) ? 'Escalated tickets still open:' : 'No open escalated tickets.', items: items(await list(w, ACTIVE)) };
  }
  if (said(q, /point|score|rank|leader/)) {
    const f = await fairScores(tid),
      me = f.rows.find(x => x.id === u.id),
      top = f.rows.filter(x => x.eligible).slice(0, 3);
    return {
      text:
        `${me ? (me.eligible ? `Your Fair Score is ${me.score} (rank ${me.rank}): pace ${me.parts.pace}, on time ${me.parts.on_time}, done right ${me.parts.done_right}, load ${me.parts.load}.` : `You need ${f.cfg.min_tickets} closed tickets in ${f.cfg.window_days} days to be ranked; you have ${me.tickets}.`) : ''}` +
        `\nEveryone is compared with their own team, so busy and quiet teams are ranked fairly.${top.length ? `\nTop: ${top.map(x => `${x.name} ${x.score}`).join(', ')}` : ''}`,
      items: [{ title: 'Open my score', href: '#/c/me' }],
    };
  }
  if (said(q, /no provider|unassigned|without provider/)) {
    if (!admin) return { text: 'That one is for admins.', chips };
    const rows = await all(
      'SELECT s.name, s.code FROM services s WHERE s.tenant_id=? AND s.is_active=1 AND NOT EXISTS (SELECT 1 FROM service_members m JOIN users x ON x.id=m.user_id AND x.is_active=1 WHERE m.service_id=s.id) ORDER BY s.name',
      tid,
    );
    return {
      text: rows.length ? `${rows.length} service${rows.length === 1 ? ' has' : 's have'} nobody to work on their tickets:` : 'Every service has a provider.',
      items: rows.map(r => ({ title: r.name, sub: r.code, href: '#/c/services' })),
    };
  }
  if (said(q, /affected|place|location|busiest|hotspot/)) {
    if (!admin) return { text: 'That one is for admins.', chips };
    const rows = await all(
      `SELECT s.name service, t.location, count(*)::int tickets, sum(t.affected_count)::int affected FROM tickets t JOIN services s ON s.id=t.service_id
      WHERE ${scope} AND t.created_at>=? AND coalesce(t.location,'')<>'' GROUP BY s.name, t.location ORDER BY affected DESC LIMIT 8`,
      ...sa,
      addH(n, -24 * 7),
    );
    return {
      text: rows.length ? 'Most affected places in the last 7 days:' : 'No tickets with a place in the last 7 days.',
      items: rows.map(r => ({
        title: r.location,
        sub: `${r.service} · ${r.affected} students · ${r.tickets} ticket${r.tickets === 1 ? '' : 's'}`,
        href: '#/c/reports',
      })),
    };
  }
  if (said(q, /workload|load|provider|who has|busy/)) {
    if (!admin) return { text: 'That one is for admins.', chips };
    const rows = await all(
      `SELECT u.name, count(t.id)::int open, count(t.id) FILTER (WHERE t.due_at<?)::int late FROM users u JOIN service_members m ON m.user_id=u.id
      LEFT JOIN tickets t ON t.queued=0 AND t.status IN (${act}) AND (t.service_id=m.service_id OR t.service_id IN (SELECT id FROM services WHERE parent_id=m.service_id)) WHERE m.tenant_id=? AND u.is_active=1 GROUP BY u.name ORDER BY open DESC`,
      n,
      ...ACTIVE,
      tid,
    );
    return {
      text: rows.length ? "Open tickets in each provider's services:" : 'No providers yet.',
      items: rows.map(r => ({ title: r.name, sub: `${r.open} open${r.late ? ` · ${r.late} overdue` : ''}`, href: '#/c/users' })),
    };
  }
  if (said(q, /summary|today|report|stat|how are we/)) {
    const day = localDay(tn.timezone || 'Asia/Kolkata');
    const c = await one(
      `SELECT count(*) FILTER (WHERE t.created_at>=?)::int raised, count(*) FILTER (WHERE t.status='closed' AND t.closed_at>=?)::int closed,
      count(*) FILTER (WHERE t.status IN (${act}) AND t.queued=0)::int open, count(*) FILTER (WHERE t.status IN (${act}) AND t.due_at<?)::int overdue, count(*) FILTER (WHERE t.status='hold')::int hold, count(*) FILTER (WHERE t.queued=1)::int queued,
      coalesce(sum(t.affected_count) FILTER (WHERE t.created_at>=?),0)::int affected FROM tickets t WHERE ${scope}`,
      day.start,
      day.start,
      ...ACTIVE,
      ...ACTIVE,
      n,
      day.start,
      ...sa,
    );
    return {
      text: `Today${admin ? ` at ${tn.name}` : ' in your services'}: ${c.raised} raised (${c.affected} people affected), ${c.closed} closed.\nRight now: ${c.open} open, ${c.hold} on hold, ${c.overdue} overdue${c.queued ? `, ${c.queued} waiting in the daily queue` : ''}.`,
      items: [{ title: 'Open Reports', href: '#/c/reports' }],
    };
  }
  if (said(q, /open|pending|my|queue|ticket|work|new/)) {
    const c = await count(`t.status IN (${act})`, ACTIVE);
    return {
      text: c ? `${c} open ticket${c === 1 ? '' : 's'}${admin ? '' : ' in your services'}. Most urgent first:` : 'No open tickets. All clear!',
      items: items(await list(`t.status IN (${act})`, ACTIVE)),
    };
  }
  if (said(q, /\b(hi|hello|hey|help|menu|start|namaste|namaskaram)\b/))
    return {
      text: `Hi ${u.name.split(' ')[0]}! I'm the ONE Desk Bot. Ask me about ${admin ? 'your campus' : 'your tickets'}, or type a ticket number like 0042.`,
      chips,
    };
  return { text: "Sorry, I didn't get that. Type a ticket number (like 0042), or pick one of these:", chips };
}
S.post(
  '/bot',
  wrap(async req => {
    limit('sbot:' + req.user.id, 600);
    return await staffBot(req, String(req.body.q || '').slice(0, 300));
  }),
);
