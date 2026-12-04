import { one, all, now, run, tx } from '../db.js';
import crypto from 'node:crypto';
import express from 'express';
import { isFood, campusOn, assertTransition } from '../../public/shared.js';
import { POINTS } from '../lib/sla.js';
import { OPEN_TEAM, addEvent, addH, award, dueFrom, handlersOf, holdReasons, normNo, saveFiles, targetHours, teamEmails, tenantBySlug } from './domain.js';
import { notify, queueInfo, ticketVars } from '../core/notify.js';
import { noteText, ownEvent, seenBy } from './ticket-kit.js';
import { HttpErr, bad, notFound, req_, wrap } from '../core/http.js';
import { limit, tooMany } from '../core/auth.js';
import { createTicket } from './create-ticket.js';

// ---------- public view ----------
// A provider as the requestor sees them. Students never see the provider's mobile number (only the name and email).
const providerCard = ({ name, email, phone }, type) => ((type || 'student') === 'student' ? { name, email } : { name, email, phone });
// Whose page this is: the row a number belongs to, or the ticket's first requestor (a ticket from before the rows is theirs alone).
const viewerOf = async (t, viewer) =>
  viewer ||
  (await one('SELECT * FROM ticket_requestors WHERE ticket_id=? AND is_first=1', t.id)) || {
    id: null,
    is_first: 1,
    requestor_id: t.requestor_id,
    name: (await one('SELECT name FROM requestors WHERE id=?', t.requestor_id))?.name,
  };
// The public page as one person sees it: the shared progress, under the number they opened, with only their own complaint, notes and photos.
async function publicTicket(t, viewer, shown_no) {
  viewer = await viewerOf(t, viewer);
  const svc = await one('SELECT name, code FROM services WHERE id=?', t.service_id),
    tn = await one('SELECT * FROM tenants WHERE id=?', t.tenant_id);
  const ev = await all(
    'SELECT id,event_type,from_value,to_value,body,actor_type,actor_name,created_at,meta FROM ticket_events WHERE ticket_id=? AND is_internal=0 ORDER BY id',
    t.id,
  );
  const att = await all('SELECT event_id,file_name,mime_type,storage_key,source,stamped_at FROM attachments WHERE ticket_id=?', t.id);
  const r = viewer.requestor_id && (await one('SELECT requestor_type FROM requestors WHERE id=?', viewer.requestor_id)); // the viewer's type decides the provider card (none: a student's)
  // no priority here: the service provider sets it, for the team only
  const mine = viewer.is_first
    ? null
    : {
        subject: viewer.subject || svc.name,
        description: viewer.description || '',
        raised_at: viewer.raised_at || null, // never the ticket's: that is the first student's
        files: viewer.event_id
          ? await all('SELECT event_id,file_name,mime_type,storage_key,source,stamped_at FROM attachments WHERE event_id=?', viewer.event_id)
          : [],
      };
  const evs = ev.map(({ meta, ...e }) => {
    let m = {};
    try {
      m = JSON.parse(meta || '{}');
    } catch {
      /* none */
    } // only the shared notices / policies leave the server, not staff-only meta
    return {
      ...e,
      requestor_row: m.requestor_row || null,
      shared: (m.shared || []).map(x => ({ id: x.id, kind: x.kind, title: x.title, team: x.team })),
      actor_name: e.actor_type === 'requestor' ? 'You' : e.actor_name,
      files: att.filter(a => a.event_id === e.id),
    };
  });
  return {
    ticket_no: shown_no || viewer.ticket_no || t.ticket_no,
    subject: mine ? mine.subject : t.subject,
    description: mine ? mine.description : t.description,
    location: t.location,
    mine,
    status: t.status,
    affected_count: t.affected_count || 1,
    queue: t.status === 'open' ? await queueInfo(t) : null,
    kind: t.kind || 'issue',
    reopen_request:
      t.reopen_requested_at && t.status === 'closed'
        ? { at: t.reopen_requested_at, with: (await reopenDeciders(t)).map(x => x.name.split(' ')[0]).join(' or ') }
        : null,
    due_at: t.due_at,
    created_at: t.created_at,
    closed_at: t.closed_at,
    reopen_count: t.reopen_count,
    service: svc.name,
    hold_label: t.status === 'hold' && t.hold_reason ? holdReasons(tn).find(r => r.key === t.hold_reason)?.label : null,
    hold_due_at: t.status === 'hold' ? t.hold_due_at : null,
    reopen_until: t.status === 'closed' ? addH(t.closed_at, tn.reopen_window_days * 24) : null,
    // the page shows a provider's name (and, to staff and visitors, the phone): the email address stays out of the browser
    providers: tn.show_provider_contact
      ? (await handlersOf(t.tenant_id, t.service_id)).map(p => {
          const { email, ...c } = providerCard(p, r?.requestor_type);
          return c;
        })
      : [],
    events: seenBy(viewer, evs, e => ({ ...e, actor_name: '', body: '', files: [], shared: [] })).map(({ requestor_row, ...e }) => e),
  };
}
// A number opens the ticket it is on: the ticket's own (its first requestor), or a joiner's (viewer = their row). A ticket joined into
// another opens the one it went into, as the same person there. The number alone opens it; it stays in the header as opened.
// Who may open a ticket's public page: whoever holds its link (the key in every email about it, and given when it is raised), or
// whoever knows its number AND the email or phone it was raised with. A number alone opens nothing: numbers run 0001, 0002, …
// and a page carries what the person wrote, their photos and the team's replies. A wrong try is answered like a number that
// does not exist, and counted per address, so neither the numbers nor the contacts can be tried one after another.
const sameText = (a, b) => {
  const x = Buffer.from(String(a ?? '')),
    y = Buffer.from(String(b ?? ''));
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
};
const contactKey = c => {
  const v = String(c ?? '')
    .trim()
    .toLowerCase();
  return v.includes('@') ? v : v.replace(/\D/g, '').slice(-10);
};
const PUBLIC_MISSES = 40; // wrong numbers, keys or contacts per address per hour
const proofOf = req => ({ k: req.query.k ?? req.body?.k, c: req.query.c ?? req.body?.c, ip: req.ip });
export async function findPublic(slug, no, proof) {
  const tn = await tenantBySlug(slug),
    shown_no = normNo(no),
    miss = () => {
      if (proof) limit('pub-miss:' + proof.ip, PUBLIC_MISSES);
      return notFound();
    };
  if (proof && tooMany('pub-miss:' + proof.ip, PUBLIC_MISSES, 3600e3)) throw new HttpErr(429, 'RATE_LIMIT', 'Too many tries. Please try again in an hour.');
  let t = await one('SELECT * FROM tickets WHERE tenant_id=? AND ticket_no=?', tn.id, shown_no),
    viewer = null;
  if (!t) {
    viewer = await one('SELECT * FROM ticket_requestors WHERE tenant_id=? AND ticket_no=? AND detached_at IS NULL', tn.id, shown_no);
    t = viewer && (await one('SELECT * FROM tickets WHERE id=?', viewer.ticket_id));
  }
  if (!t || t.is_internal) throw miss(); // a request between staff is not on the public side at all
  // the person this number belongs to: their key, and the contacts they gave
  const own = viewer || (await one('SELECT * FROM ticket_requestors WHERE ticket_id=? AND is_first=1', t.id)),
    key = (viewer ? viewer.tracking_token : t.tracking_token) || own?.tracking_token || null;
  if (proof) {
    const person = await one('SELECT email, phone FROM requestors WHERE id=?', own?.requestor_id || t.requestor_id),
      c = contactKey(proof.c),
      byContact = c.length >= 6 && [own?.contact, person?.email, person?.phone].some(x => x && contactKey(x) === c);
    if (!sameText(proof.k, key) && !byContact) throw miss();
  }
  if (!t.joined_into) return { t, viewer, shown_no, key };
  // joined away: the person is whoever the number was opened as, all the way along (never someone on a ticket in between)
  const opened =
    viewer ||
    (await one('SELECT * FROM ticket_requestors WHERE tenant_id=? AND ticket_no=? AND detached_at IS NULL', tn.id, shown_no)) || // its first student, wherever a join took them
    (await one('SELECT * FROM ticket_requestors WHERE ticket_id=? AND is_first=1', t.id));
  for (let hop = 0, to; t.joined_into && hop < 5 && (to = await one('SELECT * FROM tickets WHERE id=? AND tenant_id=?', t.joined_into, tn.id)); hop++) t = to;
  viewer = (opened &&
    (await one('SELECT * FROM ticket_requestors WHERE ticket_id=? AND tenant_id=? AND contact=? AND detached_at IS NULL', t.id, tn.id, opened.contact))) ||
    // not on it: the team's updates only, and their own complaint from the number they opened
    {
      id: null,
      is_first: 0,
      requestor_id: null,
      name: '',
      subject: opened?.subject,
      description: opened?.description,
      raised_at: opened?.raised_at,
      event_id: opened?.event_id,
    };
  return { t, viewer, shown_no, key };
}

export const P = express.Router();
P.get(
  '/',
  wrap(async () => await all('SELECT name, code, slug FROM tenants WHERE is_active=1 ORDER BY name')),
);
P.get(
  '/:slug',
  wrap(async req => {
    const tn = await tenantBySlug(req.params.slug);
    return {
      tenant: { name: tn.name, code: tn.code, slug: tn.slug, features_off: tn.features_off || null },
      services: (
        await all(
          `SELECT id,code,name,description,form_schema,parent_id FROM services s WHERE s.tenant_id=? AND ${OPEN_TEAM('s')} ORDER BY sort_order,name`,
          tn.id,
        )
      )
        .map(s => ({ ...s, form_schema: JSON.parse(s.form_schema) }))
        .filter(s => campusOn(tn, 'canteen') || !isFood(s.form_schema)),
    }; // Canteen off: no food service. Provider names show only after a ticket is raised
  }),
);
P.post(
  '/:slug/tickets',
  wrap(async req => {
    const tn = await tenantBySlug(req.params.slug),
      b = req.body;
    if (b.website) throw bad('Rejected'); // honeypot
    limit('ip:' + req.ip, 300);
    limit(
      'c:' +
        String(b.email || b.phone || '')
          .trim()
          .toLowerCase(),
      12,
    ); // a hostel on one campus Wi-Fi shares one address
    const t = await createTicket(tn, b, { channel: 'portal', actor: { type: 'requestor', name: b.name } });
    const type = (await one('SELECT requestor_type FROM requestors WHERE id=?', t.requestor_id))?.requestor_type;
    return {
      ticket_no: t.own_no || t.ticket_no,
      tracking_token: t.own_token || t.tracking_token,
      due_at: t.due_at,
      merged: !!t.merged,
      affected_count: t.affected_count || 1,
      kind: t.kind || 'issue', // a joiner gets their own
      queue: t.status === 'open' ? await queueInfo(t) : null,
      providers: (await handlersOf(tn.id, t.service_id)).map(p => {
        const { email, ...c } = providerCard(p, type);
        return c;
      }),
    };
  }),
);
P.get(
  '/:slug/tickets/:no',
  wrap(async req => {
    const { t, viewer, shown_no, key } = await findPublic(req.params.slug, req.params.no, proofOf(req));
    return { ...(await publicTicket(t, viewer, shown_no)), key }; // the key goes on in the page's address, so the page keeps opening
  }),
);
// What a student does from their page is theirs: their name on it, their row in its meta (so only they, and the team, see it).
const asViewer = viewer => ({ type: 'requestor', id: viewer.requestor_id, name: viewer.name });
// Someone whose ticket was joined into one they are not on can follow it, but a note or reopen there would not be theirs.
const notOnIt = viewer => {
  if (!viewer.id && !viewer.is_first)
    throw new HttpErr(409, 'NOT_ON_TICKET', 'This ticket was joined into another one. Raise a new ticket if you need to tell the team more.');
};
P.post(
  '/:slug/tickets/:no/notes',
  wrap(async req => {
    const { t, viewer: v, shown_no } = await findPublic(req.params.slug, req.params.no, proofOf(req)),
      viewer = await viewerOf(t, v);
    limit('note:' + t.id + ':' + (viewer.id || 'first'), 20); // per student: one busy student does not silence the others
    notOnIt(viewer);
    if (t.status === 'rejected') throw new HttpErr(409, 'BAD_TRANSITION', 'This ticket is rejected; raise a new one');
    await tx(async () => {
      const ev = await addEvent(t, asViewer(viewer), 'note', { body: noteText(req_(req.body.body, 'Write a note')), meta: { requestor_row: viewer.id } });
      await saveFiles(t, ev, req.body.files, 'requestor');
      await run('UPDATE tickets SET updated_at=? WHERE id=?', now(), t.id);
    });
    await notify(t, await teamEmails(t.tenant_id, t.service_id), 'requestor_note', await ticketVars(t, { note: req.body.body }));
    return await publicTicket(await one('SELECT * FROM tickets WHERE id=?', t.id), viewer, shown_no);
  }),
);
P.post(
  '/:slug/tickets/:no/reopen',
  wrap(async req => {
    const { t, viewer: v, shown_no } = await findPublic(req.params.slug, req.params.no, proofOf(req)),
      viewer = await viewerOf(t, v),
      tn = await one('SELECT * FROM tenants WHERE id=?', t.tenant_id);
    notOnIt(viewer);
    assertTransition(t.status, 'open', 'requestor');
    if (Date.now() > new Date(addH(t.closed_at, tn.reopen_window_days * 24)).getTime())
      throw new HttpErr(409, 'BAD_TRANSITION', 'The reopen window has passed; raise a new ticket');
    if (t.reopen_requested_at) {
      // one request per ticket: whoever asked, the team answers it for everyone
      const asked = await one("SELECT meta FROM ticket_events WHERE ticket_id=? AND event_type='reopen_requested' ORDER BY id DESC LIMIT 1", t.id),
        by = JSON.parse(asked?.meta || '{}').requestor_row || null;
      throw new HttpErr(
        409,
        'ALREADY_REQUESTED',
        ownEvent(viewer, { requestor_row: by })
          ? 'You already asked to reopen this ticket. The team will answer soon; you can add a note meanwhile.'
          : 'Someone already asked to reopen this ticket. The team will answer soon. You can add a note meanwhile.',
      );
    }
    limit('reopen:' + t.id, 5);
    const reason = noteText(req_(req.body.reason, 'Give a reason')),
      ts = now();
    // a request, not a reopen: the provider who closed it accepts (it reopens) or declines (it stays closed)
    await tx(async () => {
      stillAs(
        await run(
          'UPDATE tickets SET reopen_requested_at=?, reopen_request_note=?, updated_at=? WHERE id=? AND status=? AND reopen_requested_at IS NULL',
          ts,
          String(reason).slice(0, 2000),
          ts,
          t.id,
          'closed',
        ),
      );
      await addEvent(t, asViewer(viewer), 'reopen_requested', { body: reason, meta: { requestor_row: viewer.id } });
    });
    await notify(
      t,
      (await reopenDeciders(t)).map(u => u.email),
      'reopen_requested',
      await ticketVars(t, { note: reason, actor_name: viewer.name }),
    );
    return await publicTicket(await one('SELECT * FROM tickets WHERE id=?', t.id), viewer, shown_no);
  }),
);
// a conditional UPDATE that matched nothing: someone else changed the ticket since we read it
export const stillAs = r => {
  if (!r.changes) throw new HttpErr(409, 'BAD_TRANSITION', 'This ticket was just changed by someone else. Reload it and try again.');
};
// Who decides a reopen request: the provider who closed the ticket; if they have left, the service's providers.
export async function reopenDeciders(t) {
  const closer = t.closed_by && (await one('SELECT id, name, email FROM users WHERE id=? AND is_active=1', t.closed_by));
  if (closer) return [closer];
  const team = await handlersOf(t.tenant_id, t.service_id); // nobody on the team (or its main team): a campus admin decides
  return team.length ? team : await all("SELECT id, name, email FROM users WHERE tenant_id=? AND is_active=1 AND role='tenant_admin'", t.tenant_id);
}
// penalty: the requestor asked for it (the ticket was not fixed), so the closer loses the reopen points
// internal: the staff member's note is for the team only. The requester still sees that the ticket was reopened, without the note.
export async function doReopen(t, actor, reason, { penalty = false, internal = false, meta = {}, files = null } = {}) {
  await tx(async () => {
    if (penalty) await award(t, t.closed_by, POINTS.reopened, 'Requestor reopened the ticket');
    // a new work period starts now: the days it sat closed are nobody's work time (Fair Score)
    stillAs(
      await run(
        'UPDATE tickets SET status=?, reopen_count=reopen_count+1, closed_at=NULL, closed_by=NULL, escalated_at=NULL, escalated_to=NULL, reopen_requested_at=NULL, reopen_request_note=NULL, due_at=?, work_from=?, work_held=0, updated_at=? WHERE id=? AND status=?',
        'open',
        t.kind === 'suggestion' ? null : await dueFrom(t.tenant_id, now(), (await targetHours(t.tenant_id, t.service_id, t.priority)) * 60, t.service_id),
        now(),
        now(),
        t.id,
        t.status,
      ),
    );
    const ev = await addEvent(t, actor, 'reopened', { from: 'closed', to: 'open', body: internal ? '' : reason, meta });
    const at = internal ? await addEvent(t, actor, 'note', { body: reason, internal: true }) : ev;
    if (files) await saveFiles(t, at, files, 'user'); // photos sent with the reopening go with its note (internal ones stay with the team)
  });
  await notify(
    t,
    await teamEmails(t.tenant_id, t.service_id),
    'reopened',
    await ticketVars(t, { note: reason, actor_name: actor.type === 'requestor' ? `the requestor (${actor.name})` : actor.name }),
  );
}
