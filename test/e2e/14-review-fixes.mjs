// End-to-end tests, part of test/e2e.mjs (run with npm test): review fixes.
import crypto from 'node:crypto';
import { PNG, T, api, check, q, run, sec, start, stop } from './core.mjs';
import { alpha } from './02-super-admin.mjs';
import { elecBody, raise } from './03-requestor.mjs';
import { act } from './04-provider.mjs';

export async function steps() {
  sec('Final review fixes');
  {
    await stop();
    await start(); // fresh rate limits
    const tk = async no => (await q('SELECT * FROM tickets WHERE tenant_id=? AND ticket_no=?', alpha.id, no))[0];
    const rowOf = async no => (await q('SELECT * FROM ticket_requestors WHERE tenant_id=? AND ticket_no=? AND detached_at IS NULL', alpha.id, no))[0];
    const fx = (n, room, issue = 'Fan', extra = {}) =>
      raise('alpha', {
        ...elecBody(n, `${n.toLowerCase()}@fix.example.com`),
        ...extra,
        form_data: { loc_block: 'Main block', loc_floor: 'Ground floor', loc_room: room, issue },
      }).then(r => r.data || r);
    const join = (into, no) => api(`/tickets/${into}/join`, { token: T.pavan, method: 'POST', body: { ticket_no: no } });
    const split = (id, rid) => api(`/tickets/${id}/requestors/${rid}/split`, { token: T.pavan, method: 'POST', body: {} });
    const word = n => new RegExp(`\\b${n}\\b`);
    // C1: a student who joined the old way (a row with no number of its own) and is moved by a Join gets a number and token of their own
    const la = await fx('Legfirst', 'F1', 'Fan', {
      description: 'Fan sparks at the regulator',
      files: [{ name: 'legfirst.png', type: 'image/png', source: 'camera', data: PNG }],
    });
    const lo = await fx('Legold', 'F1', 'Light'),
      tA = await tk(la.ticket_no),
      tO = await tk(lo.ticket_no);
    await run(
      "INSERT INTO ticket_requestors (id, tenant_id, ticket_id, name, contact, raised_at, is_first) VALUES (?, ?, ?, 'Legacy', 'legacy@fix.example.com', ?, 0)",
      crypto.randomUUID(),
      alpha.id,
      tO.id,
      new Date().toISOString(),
    );
    const jr = await join(tA.id, lo.ticket_no);
    const leg = (await q("SELECT * FROM ticket_requestors WHERE contact='legacy@fix.example.com' AND detached_at IS NULL"))[0] || {};
    check(
      'C1: a legacy joiner moved by a Join gets a number and token of their own',
      jr.status === 200 &&
        leg.ticket_id === tA.id &&
        !!leg.ticket_no &&
        ![la.ticket_no, lo.ticket_no].includes(leg.ticket_no) &&
        !!leg.tracking_token &&
        ![tA.tracking_token, tO.tracking_token].includes(leg.tracking_token),
      JSON.stringify([jr.error, leg]),
    );
    const legMail = (await q("SELECT subject, text_body FROM notifications WHERE template_key='joined_into' AND recipient='legacy@fix.example.com'"))[0] || {
      subject: '',
      text_body: '',
    };
    const leaks = m =>
      [la.ticket_no, lo.ticket_no].some(n => word(n).test(m.subject + m.text_body)) ||
      [tA.tracking_token, tO.tracking_token].some(k => m.text_body.includes(k)) ||
      /Legfirst|Fan sparks|legfirst\.png|\/api\/files\//.test(m.subject + m.text_body);
    check(
      "C1: …their join email carries only that number and link, never the first student's subject, complaint or photo",
      legMail.subject.includes(`[${leg.ticket_no}]`) && legMail.text_body.includes(`k=${leg.tracking_token}`) && !leaks(legMail),
      legMail.subject + '\n' + legMail.text_body,
    );
    await act(tA.id, { to: 'in_progress', note: 'Electrician on the way' });
    const legUp = (
      await q("SELECT subject, text_body FROM notifications WHERE template_key='status_in_progress' AND recipient='legacy@fix.example.com'")
    )[0] || { subject: '', text_body: '' };
    check(
      'C1: …and so does every later update',
      legUp.subject.includes(`[${leg.ticket_no}]`) && legUp.text_body.includes(`k=${leg.tracking_token}`) && !leaks(legUp),
      legUp.text_body,
    );
    // C1 backfill (and M3): a restart gives every live row still without a number one from the campus counter; the tr_no index is kept as it is
    const lb = await fx('Legback', 'F2'),
      tB = await tk(lb.ticket_no),
      before = (await q('SELECT last_number n FROM ticket_counters WHERE tenant_id=? AND year=0', alpha.id))[0].n;
    await run(
      "INSERT INTO ticket_requestors (id, tenant_id, ticket_id, name, contact, raised_at, is_first) VALUES (?, ?, ?, 'Legacy Two', 'legacy2@fix.example.com', ?, 0)",
      crypto.randomUUID(),
      alpha.id,
      tB.id,
      new Date().toISOString(),
    );
    const idx = async () => (await q("SELECT 'tr_no'::regclass::oid::text o"))[0].o,
      idx0 = await idx();
    await stop();
    await start();
    const l2 = (await q("SELECT * FROM ticket_requestors WHERE contact='legacy2@fix.example.com'"))[0],
      after = (await q('SELECT last_number n FROM ticket_counters WHERE tenant_id=? AND year=0', alpha.id))[0].n;
    check(
      'C1 backfill: after a restart every live row has a number; the legacy one takes the next from the counter, with a token of its own',
      (await q('SELECT count(*)::int n FROM ticket_requestors WHERE detached_at IS NULL AND ticket_no IS NULL'))[0].n === 0 &&
        l2.ticket_no === String(before + 1).padStart(4, '0') &&
        after === before + 1 &&
        l2.tracking_token?.length >= 32 &&
        l2.tracking_token !== tB.tracking_token,
      JSON.stringify({ before, after, l2 }),
    );
    check(
      'C1 backfill: …and their number opens the shared ticket as them',
      (p => p.ticket_no === l2.ticket_no && !!p.mine && !/Legback/.test(JSON.stringify(p)))((await api(`/public/alpha/tickets/${l2.ticket_no}`)).data || {}),
    );
    check('M3: a restart keeps the tr_no index (no drop and rebuild)', (await idx()) === idx0);
    // I1: a joined ticket is worked on the ticket it went into
    const ha = await fx('Histy', 'F4', 'Fan'),
      hb = await fx('Histy', 'F4', 'Light'),
      tHa = await tk(ha.ticket_no),
      tHb = await tk(hb.ticket_no);
    await join(tHa.id, hb.ticket_no);
    const help = (await q("SELECT id FROM services WHERE code='HELP'"))[0].id,
      w = (p, body, token = T.pavan) => api(`/tickets/${tHb.id}/${p}`, { token, method: 'POST', body });
    const rs = [
      await w('status', { to: 'open', note: 'Reopening it', approved: true }),
      await w('notes', { body: 'A note', approved: true }),
      await w('transfer', { service_id: help, note: 'Moving it', approved: true }),
      await w('priority', { priority: 'low' }),
      await w('reminders', { in: 'day', note: 'Check it' }),
      await w('extend', { hours: 2, reason: 'More time' }, T.asha),
    ];
    check(
      'I1: a joined ticket answers 409 "Joined into #X; work it there" to every staff write',
      rs.every(r => r.status === 409 && r.error.message.includes(`Joined into #${ha.ticket_no}; work it there`)) &&
        (await tk(hb.ticket_no)).status === 'closed',
      JSON.stringify(rs.map(r => [r.status, r.error?.message])),
    );
    check(
      'I1: "Previous tickets" leaves out a ticket joined away',
      !(await api(`/tickets/${tHa.id}`, { token: T.pavan })).data.requestor_history.some(h => h.id === tHb.id),
    );
    // I2: a report that found a ticket open just before a Join committed joins the ticket it went into, never the joined one
    const ra = await fx('Racea', 'F3', 'Fan'),
      rb = await fx('Raceb', 'F3', 'Light'),
      tRa = await tk(ra.ticket_no),
      tRb = await tk(rb.ticket_no);
    await join(tRa.id, rb.ticket_no);
    await run("UPDATE tickets SET status='open' WHERE id=?", tRb.id); // the stale read: findMatch saw it open
    const rc = await fx('Racec', 'F3', 'Light');
    await run("UPDATE tickets SET status='closed' WHERE id=?", tRb.id);
    check(
      'I2: a report racing a join lands on the ticket it went into, never on the joined one',
      rc.merged && (await rowOf(rc.ticket_no))?.ticket_id === tRa.id && (await tk(ra.ticket_no)).affected_count === 3,
      JSON.stringify([rc, await rowOf(rc.ticket_no)]),
    );
    // I3: staff find a student by that student's own number
    check(
      "I3: Home search by a joiner's own number finds the shared ticket",
      ((await api(`/tickets?status=all&q=${rc.ticket_no}`, { token: T.pavan })).data || []).some(x => x.id === tRa.id),
    );
    const sbt = (await api('/bot', { method: 'POST', token: T.pavan, body: { q: `ticket ${rc.ticket_no}` } })).data || {};
    check(
      "I3: the staff bot answers a joiner's number with the shared ticket",
      sbt.text?.startsWith(`Ticket ${rc.ticket_no} (part of #${ra.ticket_no})`) && sbt.items?.[0]?.href === `#/c/t/${tRa.id}`,
      sbt.text,
    );
    // I5: the group report counts a joined ticket's close nowhere
    const grp = (await api('/group/report', { token: T.sa })).data.find(g => g.code === 'ALPHA');
    check(
      'I5: the group report leaves joined tickets out of "closed"',
      grp.closed === (await q("SELECT count(*)::int n FROM tickets WHERE tenant_id=? AND status='closed' AND joined_into IS NULL", alpha.id))[0].n,
      JSON.stringify(grp),
    );
    // M2: a split-created ticket keeps the place but not the problem key, so today's reports never join it and "close earlier" never closes it
    const pa = await fx('Probone', 'F5'),
      pb2 = await fx('Probtwo', 'F5'),
      tPa = await tk(pa.ticket_no);
    const sp = await split(tPa.id, (await rowOf(pb2.ticket_no)).id),
      nP = await tk(pb2.ticket_no);
    check(
      'M2: the split ticket keeps the place and problem label, not the problem key',
      sp.status === 200 && nP.problem_key === null && nP.location_key === tPa.location_key && nP.problem_label === tPa.problem_label,
      JSON.stringify(nP),
    );
    const pc = await fx('Probthree', 'F5');
    check('M2: …a later report joins the shared ticket', pc.merged && (await rowOf(pc.ticket_no)).ticket_id === tPa.id);
    // M5: a split-created ticket does not count against the student's daily limit
    await fx('Limhost', 'F6');
    const ls = await fx('Limsplit', 'F6');
    await split((await rowOf(ls.ticket_no)).ticket_id, (await rowOf(ls.ticket_no)).id);
    const more = [];
    for (const room of ['G1', 'G2', 'G3', 'G4', 'G5', 'G6'])
      more.push(
        await raise('alpha', {
          ...elecBody('Limsplit', 'limsplit@fix.example.com'),
          form_data: { loc_block: 'Main block', loc_floor: 'Ground floor', loc_room: room, issue: 'Fan' },
        }),
      );
    check(
      'M5: after a split the student can still raise five tickets today, and the sixth is refused',
      more.slice(0, 5).every(x => x.status === 200) && more[5].status === 429,
      JSON.stringify(more.map(x => x.status)),
    );
    // M4: one reopen request per ticket, worded for whoever asks; the note limit is per student
    const oa = await fx('Reoa', 'F7'),
      ob = await fx('Reob', 'F7'),
      tR = await tk(oa.ticket_no);
    await act(tR.id, { to: 'closed', note: 'Fixed the fan' });
    const reo = no => api(`/public/alpha/tickets/${no}/reopen`, { method: 'POST', body: { reason: 'Still broken' } });
    const rB = await reo(ob.ticket_no),
      rA = await reo(oa.ticket_no),
      rB2 = await reo(ob.ticket_no);
    check(
      'M4: a second student is told someone already asked; the same one is told they did',
      rB.status === 200 &&
        rA.status === 409 &&
        /^Someone already asked to reopen this ticket\. The team will answer soon\./.test(rA.error.message) &&
        rB2.status === 409 &&
        /^You already asked/.test(rB2.error.message),
      JSON.stringify([rB.status, rA.error?.message, rB2.error?.message]),
    );
    check('M4: the staff reopen card names the student who asked', (await api(`/tickets/${tR.id}`, { token: T.pavan })).data.reopen_request?.by === 'Reob');
    for (let i = 0; i < 20; i++) await api(`/public/alpha/tickets/${oa.ticket_no}/notes`, { method: 'POST', body: { body: `Note ${i}` } });
    const nA = await api(`/public/alpha/tickets/${oa.ticket_no}/notes`, { method: 'POST', body: { body: 'One more' } }),
      nB = await api(`/public/alpha/tickets/${ob.ticket_no}/notes`, { method: 'POST', body: { body: 'Mine' } });
    check("M4: one student's notes do not use up another's limit", nA.status === 429 && nB.status === 200, JSON.stringify([nA.status, nB.status]));
  }
}
