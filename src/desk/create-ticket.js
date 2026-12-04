import { DAILY_LIMITS, isFood, campusOn, PRIORITIES, REQUESTOR_TYPES, hasLocation, hasStudent, isGeneral } from '../../public/shared.js';
import { one, now, run, uid, tx, insert } from '../db.js';
import { localDay } from '../lib/sla.js';
import crypto from 'node:crypto';
import { locationKey, problemOf, dayIn } from '../lib/merge.js';
import { HttpErr, UUID, bad, notFound, oneEmail, oneLine, req_ } from '../core/http.js';
import { OPEN_TEAM, addEvent, buildFormCheck, dueFrom, nextTicketNo, saveFiles, targetHours, teamEmails, tenantRow } from './domain.js';
import { guideLink, notify, ticketVars } from '../core/notify.js';
import { queueSlot } from './intake.js';
import { findMatch, joinTicket, mergeMode, requestorVars } from './ticket-kit.js';

// ---------- ticket creation (shared by portal and staff) ----------
export const dailyLimits = tn => ({ ...DAILY_LIMITS, ...(tn.daily_limits ? JSON.parse(tn.daily_limits) : {}) });
// Public form: each email may raise N tickets per local day (5 by default, 9 for faculty). Staff-entered tickets don't count.
async function checkDailyLimit(tn, b) {
  const type = b.requestor_type || 'student',
    max = dailyLimits(tn)[type] ?? DAILY_LIMITS.student,
    day = localDay(tn.timezone || 'Asia/Kolkata');
  const { n } = await one(
    `SELECT count(*)::int n FROM tickets t JOIN requestors r ON r.id=t.requestor_id
    WHERE t.tenant_id=? AND t.channel='portal' AND lower(r.email)=? AND t.created_at>=?
      AND NOT EXISTS (SELECT 1 FROM ticket_events e WHERE e.ticket_id=t.id AND e.event_type='created' AND e.meta LIKE '%"split_from"%')`,
    tn.id,
    String(b.email).toLowerCase().trim(),
    day.start,
  );
  if (n < max) return;
  const when = new Date(day.next).toLocaleString('en-IN', { timeZone: tn.timezone || 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
  throw new HttpErr(
    429,
    'DAILY_LIMIT',
    `Daily limit reached: ${{ student: 'students', faculty: 'faculty', staff: 'staff', parent: 'parents', visitor: 'visitors' }[type] || 'each person'} can raise ${max} tickets a day, and ${String(b.email).trim()} has raised ${n} today. ` +
      `You can raise a new ticket after ${when}. For something urgent, add a note to one of today's tickets or contact the help desk.`,
  );
}
const DESC_MAX = 5000; // characters in a ticket's description
// The team's notices the requester read before raising the ticket: noted for the team (an internal line) and counted on
// the notice. Only published, started notices of the ticket's own team or its main team count: those are the ones the pop-up shows.
async function noticesRead(t, svc, ids) {
  const seen = Array.isArray(ids) ? [...new Set(ids.map(String))].filter(x => UUID.test(x)).slice(0, 10) : [],
    n = now();
  for (const nid of seen) {
    const nt = await one(
      `SELECT id, title, kind FROM notices WHERE id=? AND tenant_id=? AND service_id IN (?, ?) AND deleted_at IS NULL AND status='published' AND (starts_at IS NULL OR starts_at<=?)`,
      nid,
      t.tenant_id,
      svc.id,
      svc.parent_id || svc.id,
      n,
    );
    if (!nt) continue;
    await run('UPDATE notices SET raised=raised+1 WHERE id=?', nt.id);
    await addEvent(t, { type: 'system', name: 'ONE Desk' }, 'notice_seen', {
      body: `The requester read the ${nt.kind === 'policy' ? 'policy' : 'notice'} "${nt.title}" and still raised this ticket.`,
      internal: true,
      meta: { notice_id: nt.id },
    });
  }
}
export async function createTicket(tenant, b, opts) {
  const svc = await one(`SELECT * FROM services s WHERE s.id=? AND s.tenant_id=? AND ${OPEN_TEAM('s')}`, b.service_id, tenant.id);
  if (!svc || (isFood(JSON.parse(svc.form_schema || '{}')) && !campusOn(await tenantRow(tenant.id), 'canteen'))) throw notFound(); // Canteen switched off
  // a name and a subject are one line each (they go into email subjects); the description has a length limit
  b.name = oneLine(b.name, 120);
  b.subject = oneLine(b.subject, 200);
  req_(b.name, opts.actor?.type === 'user' ? 'Please fill in the requester’s name' : 'Please fill in your name');
  req_(b.subject, 'Please fill in the subject');
  if (b.description !== undefined && b.description !== null && opts.channel !== 'mail') {
    // a forwarded mail keeps the whole mail (the mail desk limits it)
    if (!['string', 'number'].includes(typeof b.description)) throw bad('The description must be text');
    b.description = String(b.description).replace(/\u0000/g, '');
    if (b.description.length > DESC_MAX)
      throw bad(
        `Please keep the description under ${DESC_MAX.toLocaleString('en-IN')} characters (it has ${b.description.length.toLocaleString('en-IN')}). A photo or a second note can carry the rest.`,
      );
  }
  // exactly one address, trimmed and lower-cased once: every email about this ticket goes to it (a forwarded mail keeps its sender's address)
  b.email =
    oneEmail(b.email) ||
    (opts.channel === 'mail'
      ? String(b.email || '')
          .trim()
          .toLowerCase()
      : '');
  if (!b.email) throw bad('Please enter a valid email address, so we can send you updates');
  if (b.requestor_type && !REQUESTOR_TYPES.includes(b.requestor_type)) throw bad('Bad requestor type');
  const schema = JSON.parse(svc.form_schema || '{}'),
    portal = opts.channel === 'portal';
  // Suggestion box (on the same form): an idea for the team, not a problem; no location, no service questions, no target time
  const suggestion = b.kind === 'suggestion';
  // a suggestion keeps only the student's own details (branch, ID, department); the service's problem questions are skipped
  const fd = suggestion ? Object.fromEntries(Object.entries(b.form_data || {}).filter(([k]) => k.startsWith('stu_'))) : b.form_data || {};
  if (suggestion) b.form_data = fd;
  // student details (branch, student ID, department) are asked only when the person says they are a student;
  // everyone else gives the ID and department that match who they are (faculty ID, staff ID, ward's ID…)
  const asStudent = hasStudent(schema) && (b.requestor_type || 'student') === 'student';
  if (!asStudent) for (const k of Object.keys(fd)) if (k.startsWith('stu_')) delete fd[k];
  // public form: the requestor's own details are required; the service's questions follow their Required setting
  if (portal) {
    if (!/^\+?[0-9 -]{7,15}$/.test(String(b.phone || '').trim())) throw bad('Please enter a valid phone number (7–15 digits)');
    if (!asStudent && !opts.food) {
      req_(b.identifier, 'Please fill in your ID (student ID, faculty ID, staff ID, or for visitors where you are from)');
      req_(b.department, 'Please fill in your department (or for visitors the purpose of the visit)');
    }
  }
  if (!opts.food) buildFormCheck(schema, fd, f => (f.key.startsWith('stu_') && !asStudent) || (suggestion && !f.key.startsWith('stu_'))); // a food complaint has its own questions (meal, problem, photo)
  // the form type's answers fill the ticket's location and the requestor's ID / department
  if (b.location !== undefined && b.location !== null) b.location = oneLine(b.location, 200); // one line, like the subject
  if (suggestion) {
    req_(b.description, 'Please write your suggestion');
    b.location = b.location || null;
  } else if (hasLocation(schema)) b.location = oneLine([fd.loc_block, fd.loc_floor, fd.loc_room].filter(Boolean).join(' · '), 200);
  else if (isGeneral(schema) && opts.channel !== 'internal') req_(b.location, 'Please fill in the location');
  if (asStudent) Object.assign(b, { identifier: fd.stu_id, department: fd.stu_dept, requestor_type: 'student' });
  if (b.idempotency_key) {
    const ex = await one('SELECT * FROM tickets WHERE tenant_id=? AND idempotency_key=?', tenant.id, b.idempotency_key);
    if (ex) return ex;
  }
  if (portal) await checkDailyLimit(tenant, b);
  // same-day duplicates: a report from the portal joins today's open ticket for the same place and problem (merge.js)
  const ts = now(),
    day = dayIn(tenant.timezone, ts),
    lkey = opts.channel === 'internal' ? null : locationKey(schema, fd, b.location),
    prob = problemOf(schema, fd);
  const mergeable = !suggestion && portal && lkey && prob && b.merge !== 'no';
  let t,
    first = false,
    merged = null; // first: this person's first report here, so the email also links the guide
  try {
    t = await tx(async () => {
      // every report for this place today waits its turn here, so 200 at once still make one ticket
      if (mergeable) await one('SELECT pg_advisory_xact_lock(hashtext(?)) AS x', `${tenant.id}|${svc.id}|${lkey}|${day}`);
      const email = b.email ? String(b.email).toLowerCase().trim() : null,
        phone = b.phone ? String(b.phone).trim() : null,
        contact = email || phone;
      // a person is found by their email; by phone only when no email was given. A phone number someone else also typed
      // must never hand that person's record (and the name on their older tickets) to the new person.
      let r = email
        ? await one('SELECT * FROM requestors WHERE tenant_id=? AND lower(email)=?', tenant.id, email)
        : phone
          ? await one('SELECT * FROM requestors WHERE tenant_id=? AND phone=?', tenant.id, phone)
          : null;
      first = !r || !(await one('SELECT 1 AS x FROM ticket_requestors WHERE requestor_id=? LIMIT 1', r.id));
      // anyone can type any email on the public form, so a new report only fills what the record lacks: it never changes the
      // name, phone or details on someone's older tickets (this report keeps the name typed here on its own requestor row)
      if (r)
        await run(
          'UPDATE requestors SET email=coalesce(email,?), phone=coalesce(phone,?), requestor_type=coalesce(requestor_type,?), identifier=coalesce(identifier,?), department=coalesce(department,?) WHERE id=?',
          email,
          phone,
          b.requestor_type || null,
          b.identifier || null,
          b.department || null,
          r.id,
        );
      else
        r = await insert('requestors', {
          id: uid(),
          tenant_id: tenant.id,
          name: b.name,
          email,
          phone,
          requestor_type: b.requestor_type,
          identifier: b.identifier,
          department: b.department,
        });
      const m = mergeable && (await findMatch(tenant, svc.id, lkey, prob, day));
      if (m) {
        if (mergeMode() === 'confirm' && b.merge !== 'yes') // the form asks "Same issue?" first
        {
          const n = m.affected_count || 1; // how many and the problem in the asker's own words: a number or subject would be another student's
          throw new HttpErr(409, 'POSSIBLE_DUPLICATE', `This problem was already reported here today (${n} ${n === 1 ? 'person' : 'people'}). Same issue?`, {
            affected_count: n,
            service: svc.name,
            problem: prob.label,
          });
        }
        merged = await joinTicket(m, r, b, contact, opts.actor, ts, tenant);
        if (merged) {
          if (!merged.again) await noticesRead(merged.ticket, svc, b.seen_notices);
          return merged.ticket;
        } // a report that joins an existing ticket counts too
      }
      const byStaff = PRIORITIES.includes(b.priority) && opts.actor.type === 'user',
        priority = byStaff ? b.priority : suggestion ? 'low' : 'medium';
      // the team's daily intake: past it, a portal ticket waits in the team's queue (staff-entered tickets always land now)
      const slot = !suggestion && portal && svc.daily_cap > 0 ? await queueSlot(tenant, svc, day) : { day };
      const t = await insert('tickets', {
        id: uid(),
        tenant_id: tenant.id,
        ticket_no: await nextTicketNo(tenant),
        service_id: svc.id,
        requestor_id: r.id,
        subject: String(b.subject).slice(0, 200),
        description: b.description,
        location: b.location,
        form_data: JSON.stringify(b.form_data || {}),
        priority,
        status: 'open',
        channel: opts.channel,
        is_internal: opts.channel === 'internal' ? 1 : 0,
        created_by_user_id: opts.actor.type === 'user' ? opts.actor.id : null,
        due_at: suggestion ? null : await dueFrom(tenant.id, slot.lands_at || ts, (await targetHours(tenant.id, svc.id, priority)) * 60, svc.id),
        kind: suggestion ? 'suggestion' : 'issue',
        tracking_token: crypto.randomBytes(24).toString('base64url'),
        idempotency_key: b.idempotency_key || null,
        created_at: ts,
        updated_at: ts,
        held_minutes: 0,
        reopen_count: 0,
        location_key: lkey,
        problem_key: prob?.key,
        problem_label: prob?.label,
        created_date: day,
        affected_count: 1,
        priority_by_staff: byStaff ? 1 : 0,
        not_merged: b.merge === 'no' ? 1 : 0,
        queued: slot.queued ? 1 : 0,
        queue_day: slot.day,
        lands_at: slot.lands_at || null,
      });
      await insert('ticket_requestors', {
        id: uid(),
        tenant_id: tenant.id,
        ticket_id: t.id,
        ticket_no: t.ticket_no,
        tracking_token: t.tracking_token,
        requestor_id: r.id,
        name: b.name,
        contact,
        raised_at: ts,
        is_first: 1,
        subject: t.subject,
        description: b.description,
        form_data: t.form_data,
      });
      const ev = await addEvent(t, opts.actor, 'created', { to: svc.name, meta: b.related_ticket_no ? { related_ticket_no: b.related_ticket_no } : {} });
      await saveFiles(t, ev, b.files, opts.actor.type);
      await noticesRead(t, svc, b.seen_notices);
      return t;
    });
  } catch (e) {
    // the same submission arriving twice at once: the unique index keeps one, return it
    const ex =
      e.code === '23505' && b.idempotency_key && (await one('SELECT * FROM tickets WHERE tenant_id=? AND idempotency_key=?', tenant.id, b.idempotency_key));
    if (ex) return ex;
    throw e;
  }
  if (merged) {
    // the person gets their own acknowledgement, under their own number and link; the providers already have it
    const others = merged.count - 1,
      guide = first ? { guide: guideLink('requestor') } : {},
      row = merged.row;
    const note = `Known issue: ${others} other${others === 1 ? '' : 's'} reported this too. The team is fixing it as one job. You will get every update by email, under your own number.`;
    if (merged.added)
      await notify(t, await teamEmails(t.tenant_id, t.service_id), 'requestor_note', await ticketVars(t, { note: merged.added, requestor_name: b.name }));
    if (!merged.again)
      await notify(t, [b.email || null], 'created', { ...(await requestorVars(t, await ticketVars(t, { affected_note: note }), row)), ...guide });
    return Object.assign(t, { merged: true, affected_count: merged.count, own_no: row.ticket_no, own_token: row.tracking_token });
  }
  const v = await ticketVars(t);
  await notify(t, [b.email || null], 'created', first ? { ...v, guide: guideLink('requestor') } : v);
  if (!t.queued) await notify(t, await teamEmails(tenant.id, svc.id), 'new_ticket', v); // a queued ticket reaches the providers on the day it lands
  return t;
}
