import { calendar, localDay } from '../lib/sla.ts';
import { now, one, all } from '../db.ts';
import { setSetting, getSettings } from '../lib/mailer.ts';
import { fmtIST } from './domain.ts';
import { myServiceIds } from '../core/auth.ts';
import { notify } from '../core/notify.ts';
import { job } from '../core/http.ts';

// ---------- morning brief (08:30 campus time, working days) ----------
// Campus admins: counts + every open ticket of the campus, by team. Service providers: the same for the tickets of their
// own team(s) only (a main team includes its sub-teams). Sent once a day per campus (remembered across restarts);
// a team with nothing open gets no email. Admins can also send it now from the Email page.
const DIGEST_MAX = Number(process.env.BRIEF_MAX_LINES) || 150; // lines per email; the rest is summed up at the end
// "Yesterday" in the brief is the last working day (and any days off after it): after a weekend it reads "Since Saturday",
// so what was raised and closed on the last working day and on the days off is never left out.
function briefSince(tn, day) {
  const cal = calendar(tn),
    wdOf = iso => new Date(new Intl.DateTimeFormat('en-CA', { timeZone: cal.tz }).format(new Date(iso)) + 'T12:00:00Z').getUTCDay();
  let d = localDay(cal.tz, new Date(Date.parse(day.start) - 3600e3).toISOString()),
    back = 1;
  while (back < 7 && cal.days.size && !cal.days.has(wdOf(d.start))) {
    d = localDay(cal.tz, new Date(Date.parse(d.start) - 3600e3).toISOString());
    back++;
  }
  return { start: d.start, label: back === 1 ? 'Yesterday' : `Since ${new Date(d.start).toLocaleDateString('en-IN', { timeZone: cal.tz, weekday: 'long' })}` };
}
async function briefFor(tn, sids) {
  // sids: null = whole campus
  const n = now(),
    day = localDay(tn.timezone || 'Asia/Kolkata', n),
    since = briefSince(tn, day);
  const w = `t.tenant_id=? AND t.joined_into IS NULL${sids ? ` AND t.service_id IN (${sids.map(() => '?').join()})` : ''}`,
    a = [tn.id, ...(sids || [])];
  const open = await all(
    `SELECT t.ticket_no, t.subject, t.status, t.due_at, t.hold_due_at, t.location, t.kind, t.queued, s.name team, t.created_at
    FROM tickets t JOIN services s ON s.id=t.service_id WHERE ${w} AND t.status IN ('open','in_progress','hold') ORDER BY s.name, t.due_at NULLS LAST, t.created_at`,
    ...a,
  );
  const y = await one(
    `SELECT count(*) FILTER (WHERE t.created_at>=? AND t.created_at<?)::int raised, count(*) FILTER (WHERE t.status='closed' AND t.closed_at>=? AND t.closed_at<?)::int closed FROM tickets t WHERE ${w}`,
    since.start,
    day.start,
    since.start,
    day.start,
    ...a,
  );
  const live = open.filter(t => !t.queued),
    sug = live.filter(t => t.kind === 'suggestion'),
    work = live.filter(t => t.kind !== 'suggestion');
  const stuck = (t): number => +(t.status === 'hold' && !!t.hold_due_at && t.hold_due_at < n); // on hold past the limit its reason allows
  const group = t => (t.status === 'hold' ? 'hold' : !t.due_at ? 'open' : t.due_at < n ? 'overdue' : t.due_at < day.next ? 'today' : 'open');
  const by = { overdue: [], today: [], hold: [], open: [] };
  for (const t of work) by[group(t)].push(t);
  by.hold.sort((x, z) => stuck(z) - stuck(x)); // the ones past their limit first
  const c = {
    open: work.filter(t => t.status === 'open').length,
    in_progress: work.filter(t => t.status === 'in_progress').length,
    hold: by.hold.length,
    stuck: by.hold.filter(stuck).length,
    overdue: by.overdue.length,
    today: by.today.length,
    queued: open.filter(t => t.queued).length,
    suggestions: sug.length,
    raised: y.raised,
    closed: y.closed,
  };
  const counts = `${work.length} open · Overdue ${c.overdue} · Due today ${c.today} · In progress ${c.in_progress} · On hold ${c.hold}${c.stuck ? ` (${c.stuck} past the hold limit)` : ''}${c.queued ? ` · In queue ${c.queued}` : ''}${c.suggestions ? ` · Suggestions ${c.suggestions}` : ''}\n${since.label}: ${c.raised} raised, ${c.closed} closed`;
  const line = t =>
    `#${t.ticket_no} · ${t.subject}${t.location ? ` · ${t.location}` : ''}${sids && sids.length < 2 ? '' : ` · ${t.team}`} · ${t.status === 'hold' ? (stuck(t) ? `hold limit passed ${fmtIST(t.hold_due_at)}` : `resume by ${t.hold_due_at ? fmtIST(t.hold_due_at) : '—'}`) : t.due_at ? `${t.due_at < n ? 'was due' : 'due'} ${fmtIST(t.due_at)}` : 'no target'}`;
  // at most DIGEST_MAX lines in one email: a heading is printed only above lines that are shown, and the rest is summed up at the end
  let left = DIGEST_MAX;
  const out: any[] = [],
    rest: any[] = [];
  const add = (label, list, text, noun) => {
    const show = list.slice(0, left);
    left -= show.length;
    if (show.length) out.push(`\n${label.toUpperCase()} (${list.length}${show.length < list.length ? `, first ${show.length} shown` : ''})`, ...show.map(text));
    if (show.length < list.length) rest.push(`${list.length - show.length} ${noun}`);
  };
  for (const [k, label, noun] of [
    ['overdue', 'Overdue', 'overdue'],
    ['today', 'Due today', 'due today'],
    ['hold', 'On hold', 'on hold'],
    ['open', 'Other open', 'other open'],
  ])
    if (by[k].length) add(label, by[k], line, noun);
  if (sug.length) add('Suggestions waiting', sug, t => `#${t.ticket_no} · ${t.subject} · ${t.team}`, `suggestion${sug.length === 1 ? '' : 's'}`);
  if (rest.length) out.push(`\n…and more in ONE Desk: ${rest.join(', ')}.`);
  return {
    count: work.length,
    open_text: work.length ? `${work.length} open ticket${work.length === 1 ? '' : 's'}` : 'nothing open',
    counts,
    list: out.join('\n') || 'Nothing open. All clear!',
    any: work.length + sug.length + c.queued + c.raised + c.closed > 0,
  };
}
// Returns { written, sent }: emails written to the log, and how many of them are on their way (0 when this email is switched off).
export async function sendBriefs(tn, { force }: Obj = {}) {
  const dayKey = localDay(tn.timezone || 'Asia/Kolkata').start.slice(0, 10),
    date = new Date().toLocaleDateString('en-IN', { timeZone: tn.timezone || 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' });
  // the day is marked before the first email: whatever goes wrong half-way, nobody gets this morning's brief a second time
  if (!force) await setSetting('digest:' + tn.id, dayKey);
  let written = 0,
    sent = 0;
  const post = async (u, key, vars) => {
    try {
      sent += await notify({ tenant_id: tn.id }, [u.email], key, vars);
      written++;
    } catch (e) {
      console.error('morning brief', tn.code, u.email, e.message);
    }
  }; // one person's failure never stops the others
  // campus admins: the whole campus
  const admins = await all("SELECT * FROM users WHERE tenant_id=? AND is_active=1 AND role='tenant_admin'", tn.id);
  if (admins.length) {
    const b = await briefFor(tn, null);
    if (b.any || force)
      for (const u of admins)
        await post(u, 'digest_admin', {
          staff_name: u.name,
          campus: tn.name,
          date,
          count: b.count,
          open_text: b.open_text,
          counts: b.counts,
          ticket_list: b.list,
        });
  }
  // service providers: their own team(s) only
  for (const u of await all(
    `SELECT DISTINCT u.* FROM users u JOIN service_members m ON m.user_id=u.id WHERE m.tenant_id=? AND u.is_active=1 AND u.role='provider'`,
    tn.id,
  )) {
    try {
      const sids = await myServiceIds(u, tn.id);
      if (!sids.length) continue;
      const b = await briefFor(tn, sids);
      if (!b.count && !force) continue;
      const teams = (
        await all(`SELECT s.name FROM service_members m JOIN services s ON s.id=m.service_id WHERE m.user_id=? AND s.tenant_id=? ORDER BY s.name`, u.id, tn.id)
      ).map(r => r.name);
      await post(u, 'digest', {
        staff_name: u.name,
        campus: tn.name,
        team: teams.join(', ') || 'Your team',
        date,
        count: b.count,
        open_text: b.open_text,
        counts: b.counts,
        ticket_list: b.list,
      });
    } catch (e) {
      console.error('morning brief', tn.code, u.email, e.message);
    }
  }
  return { written, sent };
}
// Sent between 08:30 and BRIEF_UNTIL campus time. A server that was down all morning does not send "Good morning" in the evening.
const BRIEF_FROM = '08:30',
  BRIEF_UNTIL = '11:00';
async function digest() {
  for (const tn of await all('SELECT * FROM tenants WHERE is_active=1')) {
    try {
      // one campus's trouble (a wrong setting, a database hiccup) never holds up the campuses after it
      const cal = calendar(tn),
        hm = new Intl.DateTimeFormat('en-GB', { timeZone: cal.tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
      const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: cal.tz }).format(new Date()),
        wd = new Date(ymd + 'T12:00:00Z').getUTCDay();
      if (hm < BRIEF_FROM || hm >= BRIEF_UNTIL || !cal.days.has(wd) || getSettings()['digest:' + tn.id] === localDay(cal.tz).start.slice(0, 10)) continue;
      await sendBriefs(tn);
    } catch (e) {
      console.error('morning brief', tn.code, e.message);
    }
  }
}
setInterval(job('digest', digest), Number(process.env.BRIEF_TICK_MS) || 60e3);
