import { MERGE_MODES, SIMILARITY_STRICT, MERGEABLE, similarity, RANK, priorityFor } from '../lib/merge.ts';
import { getSettings } from '../lib/mailer.ts';
import { one, all, trgm, uid, run, insert, sameOrg } from '../db.ts';
import crypto from 'node:crypto';
import { SHOWN } from '../lib/images.ts';
import { addEvent, dueFrom, fmtIST, nextTicketNo, saveFiles, targetHours } from './domain.ts';
import { base } from '../core/app.ts';
import { formAnswers, notify, trackUrl } from '../core/notify.ts';
import { myServiceIds } from '../core/auth.ts';
import { bad } from '../core/http.ts';

// ---------- same-day duplicate reports (rules in merge.js) ----------
export const mergeMode = () => [getSettings().merge_mode, process.env.DUPLICATE_MERGE_MODE].find(m => MERGE_MODES.includes(m)) || 'silent';
// The ticket a report joins: same campus, service, place and problem, raised the same day, not closed or rejected
export async function findMatch(tn, svcId, lkey, prob, day) {
  const base = `tenant_id=? AND service_id=? AND location_key=? AND created_date=? AND status IN (${MERGEABLE.map(() => '?').join()})`,
    a = [tn.id, svcId, lkey, day, ...MERGEABLE];
  if (!prob.fuzzy) return one(`SELECT * FROM tickets WHERE ${base} AND problem_key=? ORDER BY created_at LIMIT 1`, ...a, prob.key);
  const typed = prob.key.slice(6); // "Other": the typed words, matched by similarity
  if (trgm)
    return one(
      `SELECT * FROM tickets WHERE ${base} AND problem_key LIKE 'other:%' AND similarity(substr(problem_key, 7), ?) >= ?
    ORDER BY similarity(substr(problem_key, 7), ?) DESC, created_at LIMIT 1`,
      ...a,
      typed,
      SIMILARITY_STRICT,
      typed,
    );
  return (await all(`SELECT * FROM tickets WHERE ${base} AND problem_key LIKE 'other:%' ORDER BY created_at`, ...a))
    .map(t => [t, similarity(t.problem_key.slice(6), typed)])
    .filter(([, x]) => x >= SIMILARITY_STRICT)
    .sort((x, y) => y[1] - x[1])[0]?.[0];
}
// A later report of the same problem: one more requestor (and their photos) on the ticket, under their own number and link
// from the campus counter, so no two students share a number. The same person never counts twice, and keeps the number they have.
// The match was read without a lock: a Join may have taken that ticket since. Locked and read again, a joined ticket hands the report to the
// one it went into (same service and place: the join checked both); a ticket closed meanwhile takes none (null: the caller raises a new one).
export async function joinTicket(m, r, b, contact, actor, ts, tenant) {
  let t = await one('SELECT * FROM tickets WHERE id=? FOR UPDATE', m.id);
  for (let hop = 0; t?.joined_into && hop < 5; hop++) t = await one('SELECT * FROM tickets WHERE id=? FOR UPDATE', t.joined_into);
  if (!t || t.joined_into || !MERGEABLE.includes(t.status)) return null;
  const had = await one('SELECT * FROM ticket_requestors WHERE ticket_id=? AND contact=? AND detached_at IS NULL', t.id, contact);
  if (had) {
    // the same person reports it again: what is new (other words, a photo) is added as their own note, never dropped
    const words = String(b.description || '')
        .trim()
        .slice(0, 5000),
      files = Array.isArray(b.files) ? b.files.filter(Boolean) : [];
    const told =
      (words && [had.description, t.description].some(x => String(x || '').trim() === words)) ||
      (words &&
        (await all("SELECT body FROM ticket_events WHERE ticket_id=? AND event_type IN ('merged','note')", t.id)).some(e =>
          String(e.body || '').includes(words),
        ));
    if ((words && !told) || files.length) {
      const added = words && !told ? words : 'Sent another photo.';
      const ev = await addEvent(t, { type: 'requestor', id: r.id, name: had.name || b.name }, 'note', {
        body: words && !told ? `Reported again: ${words}` : added,
        meta: { requestor_row: had.id },
      });
      await saveFiles(t, ev, files, actor.type);
      await run('UPDATE tickets SET updated_at=? WHERE id=?', ts, t.id);
      return { ticket: t, again: true, added, count: t.affected_count, row: had };
    }
    return { ticket: t, again: true, count: t.affected_count, row: had };
  }
  const ev = await addEvent(t, actor, 'merged', {
    body: `Also reported by ${b.name}${b.description ? `: ${b.description}` : ''}`,
    internal: true,
    meta: { contact },
  });
  await saveFiles(t, ev, b.files, actor.type);
  const pic = await one('SELECT storage_key FROM attachments WHERE event_id=? ORDER BY created_at LIMIT 1', ev);
  const row = await insert('ticket_requestors', {
    id: uid(),
    tenant_id: tenant.id,
    ticket_id: t.id,
    ticket_no: await nextTicketNo(tenant),
    tracking_token: crypto.randomBytes(24).toString('base64url'),
    requestor_id: r.id,
    name: b.name,
    contact,
    photo_url: pic ? `/api/files/${pic.storage_key}` : null,
    event_id: ev,
    raised_at: ts,
    is_first: 0,
    subject: String(b.subject).slice(0, 200),
    description: b.description,
    form_data: JSON.stringify(b.form_data || {}),
  });
  const { n, priority, due_at } = await recount(t, ts);
  return { ticket: { ...t, affected_count: n, priority, due_at }, again: false, count: n, row };
}
// The people on a ticket changed: count the reports still on it, set the priority that count calls for and the target time that follows.
// More people always raise it; fewer lower it only when asked (allowDown, after a split), and a priority a provider set by hand is left alone.
export async function recount(t, ts, { allowDown = false }: Obj = {}) {
  const { n } = await one('SELECT count(*)::int n FROM ticket_requestors WHERE ticket_id=? AND detached_at IS NULL', t.id),
    want = priorityFor(n);
  const p = !t.priority_by_staff && (RANK[want] > RANK[t.priority] || (allowDown && RANK[want] < RANK[t.priority])) ? want : t.priority;
  const due =
    p === t.priority
      ? t.due_at
      : await dueFrom(
          t.tenant_id,
          t.work_from || t.lands_at || t.created_at,
          (await targetHours(t.tenant_id, t.service_id, p)) * 60 + (t.work_from ? t.work_held || 0 : t.held_minutes),
          t.service_id,
        );
  await run('UPDATE tickets SET affected_count=?, priority=?, due_at=?, updated_at=? WHERE id=?', n, p, due, ts, t.id);
  if (p !== t.priority)
    await addEvent(t, { type: 'system', name: 'ONE Desk' }, 'priority_changed', {
      from: t.priority,
      to: p,
      internal: true,
      meta: { reason: `${n} people affected` },
    });
  return { n, priority: p, due_at: due };
}
// An update seen by one person on a shared ticket: everything the team does, but of the students' own notes and reopen requests
// only theirs (a requestor event from before notes carried their row is the first requestor's).
export const ownEvent = (row, e) => (e.requestor_row ? e.requestor_row === row.id : !!row.is_first);
const visibleTo = row => e => (e.event_type !== 'note' && e.event_type !== 'reopen_requested') || e.actor_type !== 'requestor' || ownEvent(row, e);
// A shared ticket's timeline as one person sees it (their email, their page): another student's step they may see goes through `neutral`.
// The `created` step is the first report's, whoever recorded it (a provider can raise a ticket for a student).
export const seenBy = (row, events, neutral) =>
  events.filter(visibleTo(row)).map(e => ((e.actor_type === 'requestor' || e.event_type === 'created') && !ownEvent(row, e) ? neutral(e) : e));
// One person's email on a shared ticket: the ticket's shared values, with their own number, link, name, complaint, answers, photos and notes.
export async function requestorVars(t, vars, row) {
  const { _events = [], _fields = [], _slug, ...v } = vars,
    joiner = !row.is_first;
  const ticket_no = row.ticket_no || v.ticket_no,
    subject = row.subject || (joiner ? v.service : v.subject), // a joiner from before own complaints: never the first student's subject
    description = row.description ?? (joiner ? '' : v.description) ?? '';
  const files = joiner ? await all('SELECT file_name, mime_type, storage_key FROM attachments WHERE event_id=? ORDER BY created_at', row.event_id) : null;
  const photos =
    files && files.filter(f => Object.values(SHOWN).includes(f.mime_type)).map(f => ({ url: `${base()}/api/files/${f.storage_key}`, name: f.file_name }));
  let details = v.ticket_details;
  if (Array.isArray(details)) {
    // a joiner's own form answers stand where the ticket's were (the first row's are the ticket's)
    const asked = new Set(_fields.map(f => f.label)),
      mine = joiner ? formAnswers(_fields, JSON.parse(row.form_data || '{}')).map(([k, x]) => [k, String(x)]) : null,
      out: any[] = [];
    for (const [k, x] of details) {
      if (k === 'Subject' || k === 'Description' || (photos && k === 'Photos') || (mine && asked.has(k))) continue;
      if (mine && (k === 'Priority' || k === 'Raised on')) out.push(...mine.splice(0));
      out.push([k, k === 'Ticket' ? String(ticket_no) : k === 'Raised on' && joiner && row.raised_at ? fmtIST(row.raised_at) : x]);
    }
    const at =
      Math.max(
        out.findIndex(([k]) => k === 'Ticket'),
        out.findIndex(([k]) => k === 'Service'),
      ) + 1;
    out.splice(
      at,
      0,
      ...[
        ['Subject', subject],
        ['Description', description],
      ]
        .filter(([, x]) => x && String(x).trim())
        .map(([k, x]) => [k, String(x)]),
    );
    if (photos?.length) out.push(['Photos', photos]);
    details = out;
  }
  // "Latest updates" as this person sees it: their own steps read "You"; another reporter is not named, and their words and photos are left out
  const ticket_link = await trackUrl(t, row, _slug),
    mine = e => (e.actor_type === 'requestor' || e.event_type === 'created') && e.item.by?.requestor && ownEvent(row, e);
  const seen = seenBy(row, _events, e => ({
    ...e,
    item: { ...e.item, by: { requestor: true, name: 'Someone else who reported this' }, body: '', photos: [] },
  })).map(e => (mine(e) ? { ...e, item: { ...e.item, by: { ...e.item.by, id: 'me' } } } : e));
  return {
    ...v,
    ticket_no,
    ticket_link,
    requestor_name: row.name || v.requestor_name,
    subject,
    description: description || '',
    ticket_details: details,
    timeline: v.timeline && { ...v.timeline, ticket_link, reader: 'me', more: seen.length > 5, items: seen.slice(0, 5).map(e => e.item) },
  };
}
// One email per person who reported the ticket (and is still on it), each under their own number and link. A long list goes out after the reply (the outbox sends it).
export async function notifyRequestors(t, key, vars) {
  const list = await all("SELECT * FROM ticket_requestors WHERE ticket_id=? AND detached_at IS NULL AND contact LIKE '%@%' ORDER BY raised_at", t.id);
  const send = async () => {
    for (const r of list) await notify(t, [r.contact], key, await requestorVars(t, vars, r));
  };
  if (list.length <= 25) return send();
  send().catch(e => console.error('requestor emails', e.message));
}

// tickets
// May this person open the ticket: it is in one of their teams (admins: any team of the campus), or it is escalated to them
export const canOpen = async (u, t, ids?) =>
  !!u &&
  (u.role === 'super_admin' || u.tenant_id === t.tenant_id || (u.role === 'provider' && (await sameOrg(u.tenant_id, t.tenant_id)))) &&
  ((ids || (await myServiceIds(u, t.tenant_id))).includes(t.service_id) ||
    t.escalated_to === u.id ||
    !!(
      t.escalated_at &&
      (await one(
        'SELECT 1 AS x FROM service_escalations e LEFT JOIN services s ON s.id=? WHERE e.user_id=? AND e.service_id IN (s.id, s.parent_id)',
        t.service_id,
        u.id,
      ))
    ));
export const actorOf = req => ({ type: 'user', id: req.user.id, name: req.user.name });
// A note the requester will see: tidied on this server (spelling, short-forms, sentences) unless the provider already
// approved the exact text in the preview. Returns { body, meta } where meta keeps the provider's original wording for staff.
export const NOTE_MAX = 5000;
export const noteText = raw => {
  if (typeof raw !== 'string') throw bad('Write the note as text');
  if (raw.length > NOTE_MAX) throw bad(`That note is too long: at most ${NOTE_MAX.toLocaleString('en-IN')} characters`);
  return raw;
};
export const phrasesOf = tn => {
  try {
    return JSON.parse(tn.reply_phrases || '{}') || {};
  } catch {
    return {};
  }
};
