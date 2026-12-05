import { uid, now, insert, afterCommit, run, all, one } from '../db.ts';
import {
  mailConfig,
  eventOn,
  renderEmail,
  renderTemplate,
  toText,
  eventByKey,
  BLOCKS,
  forRequestor,
  maskSecret,
  PROVIDER_GUIDE,
  HOW_IT_WORKS,
  postToFlow,
  setSetting,
} from '../lib/mailer.ts';
import { fieldsOf, STATUS_WORDS, ACTIVE } from '../../public/shared.js';
import { SHOWN } from '../lib/images.ts';
import { BASE, base } from './app.ts';
import { addH, fmtIST, handlersOf, holdReasons, tenantRow } from '../desk/domain.ts';

// ---------- notifications (outbox + worker) ----------
export const queue: any[] = [];
// Queue one email per recipient, written from that step's template (Email page → Emails sent) and these values.
export async function notify(t, recipients, key, vars: Obj = {}, { hold }: Obj = {}) {
  // hold: write it but don't send (Resend later)
  const cfg = mailConfig(BASE),
    on = eventOn(cfg, key); // events switched off on the Email page are logged as skipped
  if (eventByKey(key)?.who === 'Requestor') vars = forRequestor(vars); // the priority is the team's own call: requestors never see it
  const v: Obj = { login_link: `${base()}/#/login`, ...vars },
    { subject, body } = renderTemplate(cfg, key, v);
  const blocks = Object.fromEntries(BLOCKS.filter(b => v[b]).map(b => [b, v[b]]));
  const requester = eventByKey(key)?.who === 'Requestor';
  const html = renderEmail({ subject, body, campus: t.tenant_id ? (await tenantRow(t.tenant_id))?.name : '', blocks, requester }),
    text_body = toText(body, blocks, requester);
  // an email that carries a password remembers it only until it is handed over (see scrub)
  const secret = PW_MAILS.includes(key) ? String(v.password || v.temp_password || '') || null : null;
  let queued = 0;
  for (const to of [...new Set(recipients.filter(Boolean))]) {
    const id = uid();
    await insert('notifications', {
      id,
      tenant_id: t.tenant_id,
      ticket_id: t.id || null,
      recipient: to,
      template_key: key,
      subject,
      body,
      html,
      text_body,
      secret,
      status: hold ? 'logged' : on ? 'queued' : 'skipped',
      last_error: hold ? 'Held: account added from provision/ at start-up. Use Resend to send it.' : null,
      created_at: now(),
    });
    if (on && !hold) {
      afterCommit(() => queue.push(id));
      queued++;
    } // inside a transaction the sender must not look before the row is there
  }
  return queued; // how many are on their way (0: this email is switched off, or held)
}
// Emails that carry a password. The stored copy keeps it only while the email may still have to go out: once it is handed
// over, the password is replaced by dots. A copy that never went is masked when the password in it has stopped working:
// a "forgot password" one after its hour, an invite or reset once the person has chosen their own password (or the
// temporary one ran out, TEMP_PW_DAYS after an admin issued it), a "password changed" notice as soon as it is not waiting.
export const PW_MAILS = ['invite', 'password_reset', 'password_forgot', 'password_changed'],
  TEMP_PW_DAYS = 14;
export const tempPwDead = iso => !!iso && iso < addH(now(), -24 * TEMP_PW_DAYS);
async function scrub(n) {
  if (!n?.secret) return;
  await run(
    'UPDATE notifications SET body=?, html=?, text_body=?, secret=NULL WHERE id=?',
    maskSecret(n.body, n.secret),
    maskSecret(n.html, n.secret),
    maskSecret(n.text_body, n.secret),
    n.id,
  );
}
async function scrubOld() {
  for (const n of await all(
    `SELECT n.id, n.body, n.html, n.text_body, n.secret FROM notifications n WHERE n.secret IS NOT NULL AND (n.status='sent'
    OR (n.template_key='password_forgot' AND n.created_at<?) OR (n.template_key='password_changed' AND n.status<>'queued')
    OR (n.template_key IN ('invite','password_reset') AND NOT EXISTS (SELECT 1 FROM users u WHERE lower(u.email)=lower(n.recipient) AND u.is_active=1 AND u.must_change_pw=1 AND (u.pw_issued_at IS NULL OR u.pw_issued_at>=?))))
    LIMIT 500`,
    addH(now(), -1),
    addH(now(), -24 * TEMP_PW_DAYS),
  ))
    await scrub(n);
}
setInterval(() => scrubOld().catch(e => console.error('mask passwords', e.message)), Number(process.env.SCRUB_TICK_MS) || 600e3);
setTimeout(() => scrubOld().catch(e => console.error('mask passwords', e.message)), 8000);
// A ticket waiting in its team's daily queue: its place in the line (1 = next), how many wait, and the day it reaches the team.
export async function queueInfo(t) {
  if (!t.queued) return null;
  const svc = await one('SELECT name, daily_cap FROM services WHERE id=?', t.service_id);
  const { pos, waiting } = await one(
    `SELECT count(*) FILTER (WHERE queue_day<? OR (queue_day=? AND (created_at<? OR (created_at=? AND id<=?))))::int pos, count(*)::int waiting
    FROM tickets WHERE service_id=? AND queued=1`,
    t.queue_day,
    t.queue_day,
    t.created_at,
    t.created_at,
    t.id,
    t.service_id,
  );
  const lands_on = new Date(t.lands_at).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
  return { queue_no: pos, ahead: Math.max(0, pos - 1), waiting, daily_cap: svc?.daily_cap || 0, service: svc?.name || '', lands_at: t.lands_at, lands_on };
}
const queueNote = q =>
  q
    ? `${q.service} takes ${q.daily_cap} tickets a day and today's are full, so your ticket is in the queue. Queue number: ${q.queue_no}` +
      ` (${q.ahead ? `${q.ahead} ticket${q.ahead === 1 ? '' : 's'} ahead of you` : 'you are next'}). It reaches the team on ${q.lands_on}.`
    : '';
// The questions of a service's form a ticket email lists (the place fields go in Location), and one report's answers to them.
const answerFields = schema => fieldsOf(schema).filter(f => !f.key.startsWith('loc_'));
export const formAnswers = (fields, fd) =>
  fields.map(f => [f.label, Array.isArray(fd[f.key]) ? fd[f.key].join(', ') : fd[f.key]]).filter(([, a]) => a !== undefined && a !== '');
// Everything a ticket email can show; `extra` adds the values for one step (note, hold reason…).
// sim = { ticket, event }: a change that is about to happen (the reply preview shows the email as it will be once it is saved)
export async function ticketVars(t, extra: Obj = {}, sim = null) {
  t = (await one('SELECT * FROM tickets WHERE id=?', t.id)) || t;
  if (sim?.ticket) t = { ...t, ...sim.ticket };
  const tn = await tenantRow(t.tenant_id),
    svc = await one('SELECT name FROM services WHERE id=?', t.service_id),
    r = await one('SELECT name FROM requestors WHERE id=?', t.requestor_id);
  const svcRow = await one('SELECT name, form_schema FROM services WHERE id=?', t.service_id),
    fd = JSON.parse(t.form_data || '{}'),
    held = t.status === 'hold';
  const fields = answerFields(JSON.parse(svcRow?.form_schema || '{}')),
    answers = formAnswers(fields, fd);
  const provs = await handlersOf(t.tenant_id, t.service_id),
    provNames = provs.map(p => p.name).join(', ');
  const escName = t.escalated_to ? (await one('SELECT name FROM users WHERE id=?', t.escalated_to))?.name || '' : '';
  const q = t.status === 'open' ? await queueInfo(t) : null;
  const sug = t.kind === 'suggestion';
  const progress = {
    suggestion: sug,
    ...(q ? { queue_no: q.queue_no, queue_ahead: q.ahead, lands_on: q.lands_on, daily_cap: q.daily_cap } : {}),
    escalated_to: [...ACTIVE, 'hold'].includes(t.status) ? escName : '',
    status: t.status,
    service: svc?.name,
    due: sug ? '' : fmtIST(t.due_at),
    reopen_days: tn.reopen_window_days,
    closed_at: t.closed_at ? fmtIST(t.closed_at) : '',
    hold_reason: held && t.hold_reason ? holdReasons(tn).find(x => x.key === t.hold_reason)?.label || '' : '',
    resume_by: held && t.hold_due_at ? fmtIST(t.hold_due_at) : '',
  };
  const ticket_details = [
    ['Ticket', t.ticket_no],
    ['Service', svc?.name],
    ['Subject', t.subject],
    ['Description', t.description],
    ['Location', t.location],
    ...answers,
    ['Priority', t.priority[0].toUpperCase() + t.priority.slice(1)],
    ['Raised on', fmtIST(t.created_at)],
    ...(q ? [['Queue number', `${q.queue_no} · reaches the team on ${q.lands_on}`]] : []),
    ...(!sug && [...ACTIVE, 'hold'].includes(t.status) ? [['Target', fmtIST(t.due_at)]] : []),
    ['Handled by', provNames || 'Being assigned'],
  ]
    .filter(([, x]) => x !== undefined && x !== null && String(x).trim() !== '')
    .map(([k, x]) => [k, String(x)]);
  // photos: the ones sent with the ticket go with its details, later ones with the update they came with
  const files = await all('SELECT event_id, file_name, mime_type, storage_key FROM attachments WHERE ticket_id=? ORDER BY created_at', t.id);
  const pics = id =>
    files
      .filter(f => f.event_id === id && Object.values(SHOWN).includes(f.mime_type))
      .map(f => ({ url: `${base()}/api/files/${f.storage_key}`, name: f.file_name }));
  const first = await one("SELECT id FROM ticket_events WHERE ticket_id=? AND event_type='created' ORDER BY id LIMIT 1", t.id);
  if (first && pics(first.id).length) ticket_details.push(['Photos', pics(first.id)]);
  // Latest updates: the last 5, newest first. Each says who did it, what happened (coloured by step) and the note.
  // (staff emails: every public update; one requester's email: what they may see, see requestorVars)
  const SW = { hold: 'On hold', in_progress: 'Work started', open: 'Work resumed', closed: 'Resolved', rejected: 'Not accepted' };
  const TONE = {
    created: '#17B26A',
    landed: '#2E90FA',
    escalated: '#D92D20',
    hold: '#F79009',
    in_progress: '#7A5AF8',
    open: '#7A5AF8',
    closed: '#039855',
    rejected: '#667085',
    note: '#1e4b8f',
    reopened: '#0E9384',
    reopen_requested: '#0E9384',
    reopen_declined: '#667085',
    transferred: '#6172F3',
    separated: '#6172F3',
  };
  const inTeam = new Set(provs.map(p => p.id));
  const evs = [
    ...(sim?.event ? [sim.event] : []),
    ...(await all('SELECT * FROM ticket_events WHERE ticket_id=? AND is_internal=0 ORDER BY id DESC LIMIT 40', t.id)),
  ];
  const events = evs.map(e => {
    const m = JSON.parse(e.meta || '{}'),
      staff = e.actor_type === 'user',
      st = e.event_type === 'status_changed';
    const title =
      {
        created: 'Ticket received',
        separated: 'Handled separately',
        landed: `Reached the ${e.to_value} team`,
        escalated: `Escalated to ${e.to_value}`,
        note: staff ? 'Reply from the team' : 'Note added',
        reopened: 'Reopened',
        reopen_requested: 'Asked to reopen',
        reopen_declined: 'Kept closed',
        transferred: `Moved to the ${e.to_value} team`,
        status_changed: `${e.from_value === 'hold' && e.to_value === 'in_progress' ? 'Work resumed' : SW[e.to_value] || e.to_value}${m.hold_reason ? ` · ${m.hold_reason}` : ''}`,
      }[e.event_type] || e.event_type.replace(/_/g, ' ');
    const auto = /^Escalated automatically: the ticket passed (.+?)\.?$/.exec(e.body || ''); // rows written before the wording changed
    return {
      id: e.id,
      event_type: e.event_type,
      actor_type: e.actor_type,
      requestor_row: m.requestor_row || null,
      item: {
        at: new Date(e.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }),
        title,
        tone: e.event_type === 'note' && !staff ? '#0BA5EC' : TONE[st ? e.to_value : e.event_type] || '#1e4b8f',
        by:
          staff || e.actor_type === 'requestor'
            ? {
                id: e.actor_id || (staff ? null : t.requestor_id),
                name: e.actor_name || '',
                requestor: !staff,
                team: staff && inTeam.has(e.actor_id) ? svc?.name || '' : '',
              }
            : null,
        body: ['created', 'landed'].includes(e.event_type)
          ? ''
          : auto
            ? `The ticket passed ${auto[1]}, so a senior officer is now following it up.`
            : e.body || '',
        photos: e.event_type === 'created' || !e.id ? [] : pics(e.id),
      },
    };
  });
  const ticket_link = await trackUrl(t),
    staff_link = `${base()}/#/c/t/${t.id}?c=${t.tenant_id}`; // ?c=: a super admin lands in the ticket's campus
  const timeline = { more: events.length > 5, ticket_link, staff_link, items: events.slice(0, 5).map(x => x.item) };
  return {
    progress,
    ticket_details,
    timeline,
    _events: events,
    _fields: fields,
    _slug: tn.slug,
    escalated_to_name: escName,
    ticket_no: t.ticket_no,
    subject: t.subject,
    description: t.description || '',
    location: t.location || '',
    service: svc?.name || '',
    campus: tn.name,
    requestor_name: r?.name || '',
    status: STATUS_WORDS[t.status] || t.status,
    priority: t.priority[0].toUpperCase() + t.priority.slice(1),
    kind: sug ? 'Suggestion' : 'Ticket',
    due: sug ? 'No target (suggestion)' : fmtIST(t.due_at),
    providers: provNames,
    ticket_link,
    staff_link,
    portal_link: `${base()}/#/d/${tn.slug}`,
    reopen_days: tn.reopen_window_days,
    queue_no: q?.queue_no ?? '',
    lands_on: q?.lands_on || '',
    queue_note: queueNote(q),
    ...extra,
  };
}
export const ROLE_NAMES = { provider: 'Service provider', tenant_admin: 'Campus admin', super_admin: 'Super admin' },
  UNIVERSITY = "St. Mary's Rehabilitation University";
// The requestor's step-by-step guide the app serves (public/guide), linked from a requestor's first ticket email.
export const guideLink = kind => ({ kind, url: `${base()}/guide/${kind}.html` });
export const staffVars = async (u, pw?): Promise<Obj> => {
  const svcs = (
    await all('SELECT s.name FROM service_members m JOIN services s ON s.id=m.service_id WHERE m.user_id=? AND s.is_active=1 ORDER BY s.name', u.id)
  ).map(r => r.name);
  // each role reads what is true for it: a campus admin gets no "new ticket" emails, a super admin has every campus
  return {
    staff_name: u.name,
    staff_email: u.email,
    temp_password: pw,
    campus: u.tenant_id ? (await tenantRow(u.tenant_id))?.name : UNIVERSITY,
    role_name: ROLE_NAMES[u.role] || 'Staff',
    how_it_works: HOW_IT_WORKS[u.role] || HOW_IT_WORKS.provider,
    ...(u.role === 'super_admin' ? {} : { guide: { kind: 'provider', url: PROVIDER_GUIDE } }), // the welcome email links the provider guide (how tickets are worked)
    services: svcs.length
      ? svcs.join(', ')
      : u.role === 'provider'
        ? 'Not assigned yet. Your admin will add you to a service.'
        : u.role === 'super_admin'
          ? 'All campuses'
          : 'All services of your campus',
  };
};
// A ticket's public page; given a person's row on it, that person's own number and link (every row has its own: db.js gives one to rows from before).
// `slug`: the campus's, when the caller already has it (one email per person on a ticket looks it up once).
// A request between staff (Internal) is not on the public side: its "View your ticket" opens it in the staff app.
export const trackUrl = async (t, row = null, slug = null) => {
  if (t.is_internal) return `${base()}/#/c/t/${t.id}?c=${t.tenant_id}`;
  slug ||= (await one('SELECT slug FROM tenants WHERE id=?', t.tenant_id)).slug;
  const k = row?.ticket_no ? row : t;
  return `${base()}/#/d/${slug}/t/${k.ticket_no}?k=${k.tracking_token}`;
};
// Statuses: queued → sent | failed (after 4 tries); 'logged' = no flow connected or sending paused (printed to the server log only).
const RETRY_MS = [60e3, 300e3, 1800e3],
  sending = new Set<any>(),
  waiting = new Set<any>(); // sending: being handed over now · waiting: a retry is timed
const retryLater = (id, a) => {
  waiting.add(id);
  setTimeout(
    () => {
      waiting.delete(id);
      queue.push(id);
    },
    RETRY_MS[Math.min(a, RETRY_MS.length) - 1],
  );
};
async function sendOne(id) {
  if (sending.has(id)) return; // the same email asked for twice (two taps on Resend): it goes once
  sending.add(id);
  try {
    const n = await one('SELECT * FROM notifications WHERE id=?', id);
    if (!n || n.status !== 'queued') return;
    const cfg = mailConfig(BASE);
    if (!cfg.url || !cfg.sending) {
      console.log(`✉  ${n.recipient} — ${n.subject}`);
      return await run(
        "UPDATE notifications SET status='logged', last_error=? WHERE id=?",
        cfg.url ? 'Sending is paused' : 'No Power Automate flow connected',
        id,
      );
    }
    const campus = n.tenant_id ? (await one('SELECT name FROM tenants WHERE id=?', n.tenant_id))?.name : '';
    const r = await postToFlow(cfg, {
      to: n.recipient,
      subject: n.subject,
      html: n.html || renderEmail({ subject: n.subject, body: n.body, campus }),
      text: n.text_body || toText(n.body),
    });
    if (r.ok) {
      // sent and masked in one step: nobody ever sees a sent copy with the password still in it
      if (n.secret)
        await run(
          "UPDATE notifications SET status='sent', sent_at=?, attempts=attempts+1, last_error=NULL, body=?, html=?, text_body=?, secret=NULL WHERE id=?",
          now(),
          maskSecret(n.body, n.secret),
          maskSecret(n.html, n.secret),
          maskSecret(n.text_body, n.secret),
          id,
        );
      else await run("UPDATE notifications SET status='sent', sent_at=?, attempts=attempts+1, last_error=NULL WHERE id=?", now(), id);
      await setSetting('mail_last_ok_at', now());
      return;
    }
    const a = n.attempts + 1;
    await run(
      'UPDATE notifications SET attempts=?, last_error=?, status=? WHERE id=?',
      a,
      `${r.status || 'network'}: ${r.hint}`,
      a >= 4 ? 'failed' : 'queued',
      id,
    );
    if (a < 4) retryLater(id, a);
  } catch (e) {
    // something went wrong on this side (the database, most likely): it counts as a try, so the email is retried or shown as failed, never left waiting unseen
    console.error('mail', e.message);
    try {
      const n = await one('SELECT attempts, status FROM notifications WHERE id=?', id);
      if (n?.status === 'queued') {
        const a = n.attempts + 1;
        await run(
          'UPDATE notifications SET attempts=?, last_error=?, status=? WHERE id=?',
          a,
          `server: ${String(e.message).slice(0, 200)}`,
          a >= 4 ? 'failed' : 'queued',
          id,
        );
        if (a < 4) retryLater(id, a);
      }
    } catch (e2) {
      console.error('mail', e2.message);
      retryLater(id, 1);
    } // even that failed: try again in a minute
  } finally {
    sending.delete(id);
  }
}
setInterval(() => {
  while (queue.length) sendOne(queue.shift());
}, 1000);
// Emails still waiting: after a restart, and every few minutes any that fell out of the line (nothing in memory knows them any more)
const requeue = async () => {
  for (const r of await all("SELECT id FROM notifications WHERE status='queued'"))
    if (!queue.includes(r.id) && !sending.has(r.id) && !waiting.has(r.id)) queue.push(r.id);
};
await requeue();
setInterval(() => requeue().catch(e => console.error('mail', e.message)), 300e3);
