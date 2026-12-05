import { one, now, all } from '../db.ts';
import { foodService } from '../modules/food/food.ts';
import { PRIORITIES, ACTIVE } from '../../public/shared.js';
import { OPEN_TEAM, fmtIST, handlersOf, normNo, targetHours, tenantBySlug } from './domain.ts';
import { queueInfo } from '../core/notify.ts';
import { dailyLimits } from './create-ticket.ts';
import { P, findPublic } from './public.ts';
import { wrap } from '../core/http.ts';
import { limit } from '../core/auth.ts';

// ---------- ONE Desk Bot: answers from the app's own live data (no AI, nothing leaves the server) ----------
// Requestors (no sign-in) get what their ticket page shows; providers their own services; admins the whole campus.
export const BOT_ST = { open: 'Open', in_progress: 'In progress', hold: 'On hold', closed: 'Closed', rejected: 'Rejected' };
export const botNo = q => (q.match(/(?:#|\bno\.?\s*|\bticket\s*(?:no\.?|number)?\s*)(\d{1,6})\b/i) || q.match(/^\s*(\d{1,6})\s*$/))?.[1];
export const said = (q, re) => re.test(q.toLowerCase());
export const lastUpdate = async t =>
  await one("SELECT body, created_at FROM ticket_events WHERE ticket_id=? AND is_internal=0 AND coalesce(body,'')<>'' ORDER BY id DESC LIMIT 1", t.id);
const REQ_CHIPS = ['Track my ticket', 'How to raise a ticket', 'Which teams can help?', 'How long will it take?', 'Daily limit', 'Reopen a ticket'];
async function publicBot(tn, q) {
  const no = botNo(q),
    raiseLink = { title: 'Raise a ticket', href: `#/d/${tn.slug}/raise` };
  if (no) {
    // by its number alone the bot says where a ticket stands (status, team, target): nothing the person wrote, and no replies
    const { t, shown_no: tno } = await findPublic(tn.slug, no).catch((e): Obj => {
      if (e.status === 404) return {};
      throw e;
    });
    if (!t || t.is_internal)
      return {
        text: `I couldn't find ticket ${normNo(no)}. Check the number in your email, it looks like 0042.`,
        chips: ['Track my ticket', 'How to raise a ticket'],
      };
    const svc = await one('SELECT name FROM services WHERE id=?', t.service_id),
      names = (await handlersOf(tn.id, t.service_id)).map(p => p.name.split(' ')[0]).join(', ');
    const qi = t.status === 'open' ? await queueInfo(t) : null;
    const when =
      t.kind === 'suggestion'
        ? t.status === 'closed'
          ? `Your suggestion was closed on ${fmtIST(t.closed_at)}. Thank you!`
          : `Your suggestion is with the ${svc.name} team. Thank you!`
        : qi
          ? `It is in the ${svc.name} queue: number ${qi.queue_no}, reaching the team on ${qi.lands_on}. Target: ${fmtIST(t.due_at)}.`
          : ACTIVE.includes(t.status) && t.due_at < now()
            ? `It is taking longer than planned (the target was ${fmtIST(t.due_at)})${t.escalated_at ? ' and has been escalated for faster help' : ''}. We are sorry for the wait.`
            : t.status === 'hold'
              ? `It is on hold${t.hold_due_at ? `, expected to resume by ${fmtIST(t.hold_due_at)}` : ''}.`
              : ACTIVE.includes(t.status)
                ? `Target: ${fmtIST(t.due_at)}.`
                : t.status === 'closed'
                  ? `Closed on ${fmtIST(t.closed_at)}. Not fixed? You can reopen it within ${tn.reopen_window_days} days.`
                  : 'This ticket was not accepted. You can raise a new one.';
    return {
      text:
        `Ticket ${tno} is ${BOT_ST[t.status]}.\n${svc.name}\n${when}${names ? `\nHandled by ${names}.` : ''}` +
        `${t.affected_count > 1 ? `\nKnown issue: ${t.affected_count} people reported this.` : ''}\nTo see the team's replies, open the link in your email, or open the ticket with the email or phone you gave.`,
      items: [{ title: `Open ticket ${tno}`, href: `#/d/${tn.slug}/track?no=${tno}` }],
      chips: ['Reopen a ticket', 'How long will it take?'],
    };
  }
  if (said(q, /\b(food|meal|mess|canteen|breakfast|lunch|snacks|dinner|rate|rating)/)) {
    const fs = await foodService(tn.id);
    if (fs)
      return {
        text: "For food you can do two things:\n• Share feedback: pick the day and meal, give stars and a short review. It goes to the kitchen team's report; no ticket.\n• Report a problem (insect, spoiled food, hygiene, billing, staff behaviour): this raises a ticket you can track. A photo helps but is not needed.",
        items: [
          { title: 'Share feedback', href: `#/d/${tn.slug}/raise/${fs.code}?flow=rate` },
          { title: 'Report a problem', href: `#/d/${tn.slug}/raise/${fs.code}?flow=report` },
        ],
      };
  }
  if (said(q, /\b(track|status|where|find|check|my ticket)/))
    return { text: 'Type your ticket number, for example 0042. You find it on the screen after raising and in every email.' };
  if (said(q, /\b(raise|new|complain|report|problem|broken|not working|issue)/))
    return {
      text: 'To raise a ticket:\n1. Pick the team that can help.\n2. Fill in your details, where the problem is and what happened.\n3. Add up to 4 photos if you like, then tap Raise ticket.\nYou get a ticket number straight away, and an email at every step. No login needed.',
      items: [raiseLink, { title: 'Step-by-step guide (2 min, with voice)', href: 'guide/requestor.html' }],
    };
  if (said(q, /\b(team|service|which|who can|department)/)) {
    const svcs = await all(`SELECT code, name, description FROM services s WHERE s.tenant_id=? AND ${OPEN_TEAM('s')} ORDER BY sort_order, name`, tn.id);
    return {
      text: `${svcs.length} teams can help at ${tn.name}. Tap one to raise a ticket with it.`,
      items: svcs.map(s => ({ title: s.name, sub: s.description || '', href: `#/d/${tn.slug}/raise/${s.code}` })),
    };
  }
  if (said(q, /\b(limit|how many|per day|a day)/)) {
    const l = dailyLimits(tn);
    return {
      text: `Each email can raise ${l.student} tickets a day (faculty ${l.faculty}, staff ${l.staff}). After that, the form tells you when you can raise the next one. For something urgent, add a note to one of today's tickets.`,
    };
  }
  if (said(q, /\b(reopen|again|not fixed)/))
    return {
      text: `If a closed ticket is not fixed, open it (type its number here), tap Ask to reopen and say in a line what is still wrong. You can ask within ${tn.reopen_window_days} days of closing; after that, raise a new ticket.`,
    };
  if (said(q, /\b(photo|image|picture|camera|attach)/))
    return {
      text: 'You can add up to 4 photos from the camera or gallery, in any format, including iPhone HEIC. Big photos are made smaller on your phone before they upload.',
    };
  if (said(q, /\b(time|long|when|soon|sla|hours|target)/)) {
    const h = (await Promise.all(PRIORITIES.map(p => targetHours(tn.id, null, p)))).sort((a, b) => a - b);
    return {
      text:
        `Each ticket gets a target time in working hours (${tn.work_start}–${tn.work_end}), from ${h[0]} to ${h[h.length - 1]} working hours. The team decides how urgent each ticket is. Your ticket shows its own target time.` +
        '\nSome teams take a set number of tickets a day. When a day is full, your ticket gets a queue number and reaches the team on the next free day; the ticket page shows the date.',
    };
  }
  if (said(q, /\b(guide|learn|how does|how to use)/))
    return {
      text: 'The 2-minute guide shows every step, with voice in English or Telugu.',
      items: [{ title: 'Open the guide', href: 'guide/requestor.html' }],
    };
  if (said(q, /\b(hi|hello|hey|namaste|namaskaram|help|menu|start)\b/))
    return { text: `Hi! I'm the ONE Desk Bot for ${tn.name}. I can check your ticket, or tell you how ONE Desk works. What do you need?`, chips: REQ_CHIPS };
  return { text: "Sorry, I didn't get that. Type your ticket number (like 0042), or pick one of these:", chips: REQ_CHIPS };
}
P.post(
  '/:slug/bot',
  wrap(async req => {
    const tn = await tenantBySlug(req.params.slug);
    limit('bot:' + req.ip, 600);
    return await publicBot(tn, String(req.body.q || '').slice(0, 300));
  }),
);
