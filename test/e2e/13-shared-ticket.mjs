// End-to-end tests, part of test/e2e.mjs (run with npm test): shared ticket.
import { API, PNG, T, api, check, fails, ids, ok, q, run, sec, start, stop } from './core.mjs';
import { alpha } from './02-super-admin.mjs';
import { elecBody, raise } from './03-requestor.mjs';
import { act } from './04-provider.mjs';

export async function steps() {
  let r; // this part's own (it sets before it reads)
  sec('Own numbers on a shared ticket');
  {
    await stop();
    await start(); // fresh rate limits
    const { stripFiller, SIMILARITY_STRICT, similarity } = await import('../../src/lib/merge.js');
    const oth = (await q("SELECT id FROM services WHERE code='HELP'"))[0],
      qHelp = (await api('/services', { token: T.asha })).data.find(x => x.code === 'HELP').form_schema.fields[0].key;
    const base = n => ({ service_id: oth.id, name: n, email: n.toLowerCase() + '@example.com', subject: 'Need help', location: 'Library' });
    check(
      'filler words go, "not" stays',
      stripFiller('The fan is not working, please') === 'fan not working' && stripFiller('fan not working') === 'fan not working',
    );
    check(
      '"fan not working" vs "fan is not working" is identical once stripped',
      similarity(stripFiller('fan not working'), stripFiller('fan is not working')) === 1,
    );
    check(
      '"fan not working" vs "fan making noise" is well under the bar',
      similarity(stripFiller('fan not working'), stripFiller('fan making noise')) < SIMILARITY_STRICT - 0.2,
    );
    const s1 = (await raise('alpha', { ...base('Stra'), form_data: { [qHelp]: 'Other: Projector is not turning on' } })).data;
    const s2 = (await raise('alpha', { ...base('Strb'), form_data: { [qHelp]: 'Other: projector not turning on!!' } })).data;
    const s3 = (await raise('alpha', { ...base('Strc'), form_data: { [qHelp]: 'Other: projector remote missing' } })).data;
    check('nearly identical "Other" text joins; a different problem in the same place does not', s2.merged && !s3.merged, JSON.stringify([s1, s2, s3]));
    const cols = (await q("SELECT column_name c FROM information_schema.columns WHERE table_name='ticket_requestors'")).map(x => x.c);
    check(
      'ticket_requestors carries number, token and complaint',
      ['tenant_id', 'ticket_no', 'tracking_token', 'subject', 'description', 'form_data', 'detached_at', 'detached_to'].every(c => cols.includes(c)),
    );
    const firstRows = await q(
      'SELECT count(*)::int n FROM ticket_requestors r JOIN tickets t ON t.id=r.ticket_id WHERE r.is_first=1 AND (r.ticket_no IS DISTINCT FROM t.ticket_no OR r.tenant_id IS NULL)',
    );
    check('every first requestor row carries its ticket number', firstRows[0].n === 0);
    const own = async (n, extra = {}) =>
      (
        await raise('alpha', {
          ...elecBody(n, `${n.toLowerCase()}@own.example.com`),
          form_data: { loc_block: 'Science block', loc_floor: '1st floor', loc_room: '101', issue: 'Fan' },
          ...extra,
        })
      ).data;
    const a1 = await own('Owna'),
      a2 = await own('Ownb'),
      a3 = await own('Ownc');
    check(
      'the first report keeps its number; each joiner gets the next number, not the shared one',
      !a1.merged &&
        a2.merged &&
        a3.merged &&
        a2.ticket_no !== a1.ticket_no &&
        a3.ticket_no !== a2.ticket_no &&
        a2.tracking_token &&
        a2.tracking_token !== a1.tracking_token,
      JSON.stringify([a1, a2, a3]),
    );
    const rows = await q(
      'SELECT ticket_no, is_first, description FROM ticket_requestors WHERE ticket_id=(SELECT id FROM tickets WHERE tenant_id=? AND ticket_no=?) ORDER BY raised_at',
      alpha.id,
      a1.ticket_no,
    );
    check(
      'three rows on one ticket, each with its own number and complaint',
      rows.length === 3 &&
        rows.map(r => r.ticket_no).join() === [a1, a2, a3].map(x => x.ticket_no).join() &&
        rows.every(r => r.description === 'Something is broken.'),
    );
    const again = await own('Ownb');
    check(
      'the same person reporting again gets the number they already have, no new one',
      again.ticket_no === a2.ticket_no &&
        (await q('SELECT last_number FROM ticket_counters WHERE tenant_id=?', alpha.id))[0].last_number === Number(a3.ticket_no),
    );
    check(
      "the joiner's email carries their own number and link",
      (await q("SELECT subject, body FROM notifications WHERE template_key='created' AND recipient='ownb@own.example.com'"))[0]?.subject.includes(
        `[${a2.ticket_no}]`,
      ) &&
        (await q("SELECT body FROM notifications WHERE template_key='created' AND recipient='ownb@own.example.com'"))[0].body.includes(
          `/t/${a2.ticket_no}?k=${a2.tracking_token}`,
        ),
    );
    const burst = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        own(`Many${i}`, { form_data: { loc_block: 'Science block', loc_floor: '1st floor', loc_room: '150', issue: 'Light' } }),
      ),
    );
    check(
      '50 at once: one ticket, 50 different numbers',
      new Set(burst.map(x => x.ticket_no)).size === 50 &&
        (await q("SELECT count(*)::int n FROM tickets WHERE tenant_id=? AND location_key='science block:150'", alpha.id))[0].n === 1,
    );
    const tk = async no => (await q('SELECT * FROM tickets WHERE tenant_id=? AND ticket_no=?', alpha.id, no))[0];
    const shared = await tk(a1.ticket_no);
    r = await act(shared.id, { to: 'in_progress', note: 'Electrician on the way' });
    const mails = await q(
      "SELECT recipient, subject, body FROM notifications WHERE template_key='status_in_progress' AND ticket_id=? ORDER BY recipient",
      shared.id,
    );
    check(
      'one status change: three emails, each under its own number',
      r.status === 200 &&
        mails.length === 3 &&
        mails.find(m => m.recipient === 'ownb@own.example.com')?.subject.includes(`[${a2.ticket_no}]`) &&
        mails.find(m => m.recipient === 'ownc@own.example.com')?.subject.includes(`[${a3.ticket_no}]`),
    );
    check("a joiner's email never carries the first student's name", !mails.find(m => m.recipient === 'ownb@own.example.com').body.includes('Owna'));
    const strMail = async to => (await q("SELECT text_body FROM notifications WHERE template_key='created' AND recipient=?", to))[0]?.text_body || '';
    const stra = await strMail('stra@example.com'),
      strb = await strMail('strb@example.com');
    check(
      "a joiner's email lists their own form answer, not the first student's",
      strb.includes('projector not turning on!!') && !strb.includes('Projector is not turning on') && stra.includes('Projector is not turning on'),
      strb,
    );
    await run("UPDATE ticket_requestors SET raised_at='2026-01-05T06:30:00.000Z' WHERE tenant_id=? AND ticket_no=?", alpha.id, a2.ticket_no);
    r = await act(shared.id, { to: 'closed', note: 'Rewired the fan' });
    const closedB =
      (await q("SELECT text_body FROM notifications WHERE template_key='status_closed' AND recipient='ownb@own.example.com'"))[0]?.text_body || '';
    check("a joiner's details say when they reported it", r.status === 200 && closedB.includes('Raised on: 5 Jan 2026, 12:00 pm'), closedB);
    r = await api(`/public/alpha/tickets/${a1.ticket_no}/reopen`, { method: 'POST', body: { reason: 'Still sparking near the switch' } });
    const acc = await api(`/tickets/${shared.id}/reopen-request`, {
      token: T.pavan,
      method: 'POST',
      body: { decision: 'accept', note: 'We will look again', approved: true },
    });
    const reo = async to => (await q("SELECT text_body FROM notifications WHERE template_key='reopen_accepted' AND recipient=?", to))[0]?.text_body || '';
    const reoA = await reo('owna@own.example.com'),
      reoB = await reo('ownb@own.example.com');
    check(
      "after the first student reopens, the joiner's timeline says Reopened, without their name or words",
      r.status === 200 && acc.status === 200 && reoB.includes('Reopened') && !reoB.includes('Owna') && !reoB.includes('Still sparking'),
      reoB,
    );
    check('the first student still sees their own reopen reason', reoA.includes('Still sparking near the switch'), reoA);
    r = await act(shared.id, { to: 'in_progress', note: 'Looking again' }); // the reopen above left it open
    const pageB = (await api(`/public/alpha/tickets/${a2.ticket_no}`)).data,
      pageA = (await api(`/public/alpha/tickets/${a1.ticket_no}`)).data;
    check(
      "a joiner's number opens the shared ticket under their own number, with their own complaint",
      pageB.ticket_no === a2.ticket_no &&
        pageB.status === 'in_progress' &&
        pageB.affected_count === 3 &&
        pageB.mine?.description === 'Something is broken.' &&
        pageA.mine == null,
    );
    await ok('the joiner adds a note from their page', `/public/alpha/tickets/${a2.ticket_no}/notes`, {
      method: 'POST',
      body: { body: 'Still not working at 2 pm' },
    });
    const pA = (await api(`/public/alpha/tickets/${a1.ticket_no}`)).data,
      pB = (await api(`/public/alpha/tickets/${a2.ticket_no}`)).data,
      pC = (await api(`/public/alpha/tickets/${a3.ticket_no}`)).data;
    check(
      'the note shows on their page only; staff updates show on all three',
      pB.events.some(e => e.body === 'Still not working at 2 pm') &&
        !pA.events.some(e => e.body === 'Still not working at 2 pm') &&
        !pC.events.some(e => e.body === 'Still not working at 2 pm') &&
        [pA, pB, pC].every(p => p.events.some(e => e.body?.startsWith('Electrician on the way'))),
    );
    check(
      'the provider sees the note with the student and their number',
      (await api(`/tickets/${shared.id}`, { token: T.pavan })).data.events.some(e => e.body === 'Still not working at 2 pm' && e.actor_name === 'Ownb'),
    );
    r = await act(shared.id, { to: 'closed', note: 'Fixed' });
    const closedMails = await q(
      "SELECT recipient, text_body body FROM notifications WHERE template_key='status_closed' AND ticket_id=? ORDER BY created_at DESC",
      shared.id,
    ); // newest first (it was closed once before); the text as sent, not the template
    check(
      "the closed email to the first student does not carry the joiner's note",
      !closedMails.find(m => m.recipient === 'owna@own.example.com').body.includes('Still not working') &&
        closedMails.find(m => m.recipient === 'ownb@own.example.com').body.includes('Still not working'),
    );
    check(
      'the bot answers a joiner number with that number',
      (await api('/public/alpha/bot', { method: 'POST', body: { q: a2.ticket_no } })).data.text.startsWith(`Ticket ${a2.ticket_no}`),
    );
    ids.joinerNo = a2.ticket_no;
    ids.closedId = shared.id; // for the Chrome screens (the shared ticket ends closed: no Split out there)
    // a joiner's page never carries the first student's name, complaint or photos
    const hopForm = { loc_block: 'Science block', loc_floor: '1st floor', loc_room: '170', issue: 'Fan' };
    const h1 = await own('Hopa', {
      form_data: hopForm,
      description: 'Sparks from the socket',
      files: [{ name: 'spark.png', type: 'image/png', source: 'camera', data: PNG }],
    });
    const h2 = await own('Hopb', { form_data: hopForm, description: 'Socket smells burnt' });
    const ph1 = (await api(`/public/alpha/tickets/${h1.ticket_no}`)).data,
      ph2 = (await api(`/public/alpha/tickets/${h2.ticket_no}`)).data,
      sph2 = JSON.stringify(ph2);
    check(
      "a joiner's page omits the first student's name, complaint and photos",
      h2.merged &&
        ph2.mine?.description === 'Socket smells burnt' &&
        !sph2.includes('Hopa') &&
        !sph2.includes('Sparks from the socket') &&
        ph2.events.find(e => e.event_type === 'created')?.files.length === 0 &&
        ph1.events.find(e => e.event_type === 'created')?.files.length === 1,
      sph2.slice(0, 600),
    );
    r = await api(`/public/alpha/tickets/${a2.ticket_no}/reopen`, { method: 'POST', body: { reason: 'Fan stopped again tonight' } });
    const reqEv = (await api(`/tickets/${shared.id}`, { token: T.pavan })).data.events.find(
      e => e.event_type === 'reopen_requested' && e.body === 'Fan stopped again tonight',
    );
    const rowB = (await q('SELECT id FROM ticket_requestors WHERE tenant_id=? AND ticket_no=?', alpha.id, a2.ticket_no))[0];
    const rA = (await api(`/public/alpha/tickets/${a1.ticket_no}`)).data,
      rB = (await api(`/public/alpha/tickets/${a2.ticket_no}`)).data;
    check(
      'a joiner asks to reopen from their page: under their own row, seen by the provider and on their page only',
      r.status === 200 &&
        reqEv?.actor_name === 'Ownb' &&
        JSON.parse(reqEv.meta).requestor_row === rowB.id &&
        rB.events.some(e => e.body === 'Fan stopped again tonight') &&
        !rA.events.some(e => e.body === 'Fan stopped again tonight') &&
        !!rA.reopen_request,
      r.error?.message || JSON.stringify(reqEv),
    );
    // a ticket joined into another (Task 7 will set joined_into; here it is set by hand): h → g → the shared ticket. Ownc is on g and on the shared ticket.
    const g = await own('Ownc', { form_data: { ...hopForm, loc_room: '171' } }),
      hT = await tk(h1.ticket_no),
      gT = await tk(g.ticket_no);
    await run('UPDATE tickets SET joined_into=? WHERE id=?', gT.id, hT.id);
    await run('UPDATE tickets SET joined_into=? WHERE id=?', shared.id, gT.id);
    const viaG = (await api(`/public/alpha/tickets/${g.ticket_no}`)).data,
      viaH1 = (await api(`/public/alpha/tickets/${h1.ticket_no}`)).data,
      viaH2 = (await api(`/public/alpha/tickets/${h2.ticket_no}`)).data;
    const others = /Still not working|Fan stopped again|Still sparking|Owna|Ownb|Hopa|Hopb/;
    check(
      'a joined-away number opens the ticket it went into, as the same person there, under the number opened',
      !g.merged &&
        viaG.ticket_no === g.ticket_no &&
        viaG.status === 'closed' &&
        viaG.mine?.description === 'Something is broken.' &&
        !others.test(JSON.stringify(viaG.events)),
      JSON.stringify(viaG).slice(0, 600),
    );
    check(
      "two hops on, someone not on that ticket sees the team's updates and their own complaint only, never another student's",
      [
        [viaH1, h1, 'Sparks from the socket'],
        [viaH2, h2, 'Socket smells burnt'],
      ].every(
        ([p, n, d]) =>
          p.ticket_no === n.ticket_no &&
          p.mine?.description === d &&
          !others.test(JSON.stringify(p.events)) &&
          !/Ownc/.test(JSON.stringify(p)) &&
          p.events.some(e => e.body?.startsWith('Electrician on the way')),
      ),
      JSON.stringify([viaH1, viaH2]).slice(0, 800),
    );
    await fails(
      'someone not on the ticket it went into cannot add a note there',
      `/public/alpha/tickets/${h2.ticket_no}/notes`,
      { method: 'POST', body: { body: 'Anyone?' } },
      409,
    );
    await run('UPDATE tickets SET joined_into=NULL WHERE id IN (?, ?)', hT.id, gT.id); // the rest of the suite sees ordinary tickets
    ids.sharedId = hT.id; // the Chrome screens' live shared ticket (Hopa first, Hopb joined): the Fan one above is closed, so it shows no Split out
    // a provider joins another ticket for the same room and service into this one: students keep their numbers, the joined ticket counts nowhere
    const j1 = await own('Joina', { form_data: { loc_block: 'Science block', loc_floor: '1st floor', loc_room: '202', issue: 'Fan' } }); // Fan and Light: two problems in one room, two tickets
    const j2 = await own('Joinb', {
      form_data: { loc_block: 'Science block', loc_floor: '1st floor', loc_room: '202', issue: 'Light' },
      files: [{ name: 'light.png', type: 'image/png', source: 'camera', data: PNG }],
    }); // Joinb stays on it: their photo goes under the summary
    const j3 = await own('Joinc', { form_data: { loc_block: 'Science block', loc_floor: '1st floor', loc_room: '202', issue: 'Light' } }); // joins j2
    const other = await own('Joind', { form_data: { loc_block: 'Science block', loc_floor: '1st floor', loc_room: '203', issue: 'Light' } });
    const t1 = await tk(j1.ticket_no),
      t2 = await tk(j2.ticket_no);
    await fails(
      'join refuses a different room',
      `/tickets/${t1.id}/join`,
      { token: T.pavan, method: 'POST', body: { ticket_no: other.ticket_no } },
      400,
      'Different room',
    );
    const help = (await raise('alpha', { ...base('Joinx'), form_data: { [qHelp]: 'Other: join test across teams' } })).data;
    await fails(
      'join refuses another service',
      `/tickets/${t1.id}/join`,
      { token: T.pavan, method: 'POST', body: { ticket_no: help.ticket_no } },
      400,
      'Different service',
    );
    const jg = await own('Joing', { form_data: { loc_block: 'Science block', loc_floor: '1st floor', loc_room: '204', issue: 'Light' } }),
      tg = await tk(jg.ticket_no);
    await run('UPDATE tickets SET location_key=NULL WHERE id=?', tg.id); // a ticket with no place (as a general form gives)
    await fails(
      'join refuses when this ticket has no place',
      `/tickets/${tg.id}/join`,
      { token: T.pavan, method: 'POST', body: { ticket_no: other.ticket_no } },
      400,
      'No place on this ticket',
    );
    await fails(
      'join refuses when that ticket has no place',
      `/tickets/${t1.id}/join`,
      { token: T.pavan, method: 'POST', body: { ticket_no: jg.ticket_no } },
      400,
      'No place on that ticket',
    );
    await fails('join refuses itself', `/tickets/${t1.id}/join`, { token: T.pavan, method: 'POST', body: { ticket_no: j1.ticket_no } }, 400);
    const both = await own('Joinb', { form_data: { loc_block: 'Science block', loc_floor: '1st floor', loc_room: '202', issue: 'Fan' } });
    check('Joinb reports on both tickets (already on the survivor)', both.merged);
    const closedBefore = (await api('/reports?days=1', { token: T.asha })).data.counts.closed_period;
    const jr = await ok('provider joins the Light ticket into the Fan ticket (same room, same service)', `/tickets/${t1.id}/join`, {
      token: T.pavan,
      method: 'POST',
      body: { ticket_no: j2.ticket_no },
    });
    const t1b = await tk(j1.ticket_no),
      t2b = await tk(j2.ticket_no);
    check(
      'people moved, one row per person, count and priority recomputed',
      jr.moved === 1 &&
        t1b.affected_count === 3 &&
        t1b.priority === 'high' &&
        (await q('SELECT count(*)::int n FROM ticket_requestors WHERE ticket_id=? AND contact=?', t1.id, 'joinb@own.example.com'))[0].n === 1,
    );
    check(
      'the joined ticket is closed with no closer, pointing at the survivor',
      t2b.status === 'closed' && t2b.closed_by === null && t2b.joined_into === t1.id,
    );
    check(
      '…through no close path: no closed email, no points',
      (await q("SELECT count(*)::int n FROM notifications WHERE ticket_id=? AND template_key='status_closed'", t2.id))[0].n === 0 &&
        (await q('SELECT count(*)::int n FROM provider_points WHERE ticket_id=?', t2.id))[0].n === 0,
    );
    const jev = (await q("SELECT id FROM ticket_events WHERE ticket_id=? AND event_type='joined' ORDER BY id DESC LIMIT 1", t1.id))[0],
      lp = (await q("SELECT ticket_id, event_id FROM attachments WHERE file_name='light.png' AND ticket_id IN (?, ?)", t1.id, t2.id))[0];
    check(
      "the joined ticket's other photos move to the survivor, under the summary event",
      lp?.ticket_id === t1.id && lp?.event_id === jev?.id,
      JSON.stringify([lp, jev]),
    );
    const jcMail = (await q("SELECT text_body FROM notifications WHERE template_key='joined_into' AND recipient='joinc@own.example.com'"))[0]?.text_body || '';
    const otherNos = [j1, j2, other, both].map(x => x.ticket_no).filter(n => n !== j3.ticket_no); // a number alone opens that ticket's page: a requestor's email carries their own only
    check(
      "the moved student's email carries their own number only and names no other student",
      jcMail.includes(`Your ticket ${j3.ticket_no} reports the same problem`) &&
        !otherNos.some(n => new RegExp(`\\b${n}\\b`).test(jcMail)) &&
        !/Joina|Joinb|Joind/.test(jcMail),
      jcMail,
    );
    check(
      'the moved student is emailed once, under their own number',
      (await q("SELECT count(*)::int n FROM notifications WHERE template_key='joined_into' AND recipient='joinc@own.example.com'"))[0].n === 1 &&
        (await q("SELECT subject FROM notifications WHERE template_key='joined_into' AND recipient='joinc@own.example.com'"))[0].subject.includes(
          `[${j3.ticket_no}]`,
        ),
    );
    const oldPage = (await api(`/public/alpha/tickets/${j2.ticket_no}`)).data;
    check(
      "the joined ticket's number opens the survivor under that number, with that person's own complaint",
      oldPage.ticket_no === j2.ticket_no &&
        oldPage.affected_count === 3 &&
        oldPage.subject === 'Ticket from Joinb' &&
        !JSON.stringify(oldPage).includes('Joina'),
      JSON.stringify(oldPage).slice(0, 600),
    );
    const j5 = await own('Joine', {
      form_data: { loc_block: 'Science block', loc_floor: '1st floor', loc_room: '202', issue: 'Light' },
      description: 'Tube light flickers',
      files: [{ name: 'tube.png', type: 'image/png', source: 'camera', data: PNG }],
    }); // a new Light ticket (the old one is closed)
    const jr5 = await ok('a ticket whose first student is not on the survivor joins too', `/tickets/${t1.id}/join`, {
      token: T.pavan,
      method: 'POST',
      body: { ticket_no: j5.ticket_no },
    });
    const p5 = (await api(`/public/alpha/tickets/${j5.ticket_no}`)).data;
    check(
      'its first student moves, and their number opens the survivor as them, with their own photo',
      !j5.merged &&
        jr5.moved === 1 &&
        p5.ticket_no === j5.ticket_no &&
        p5.affected_count === 4 &&
        p5.mine?.description === 'Tube light flickers' &&
        p5.mine?.files.length === 1,
      JSON.stringify(p5).slice(0, 600),
    );
    const j6 = await own('Joinf', { form_data: { loc_block: 'Science block', loc_floor: '1st floor', loc_room: '202', issue: 'Light' } }),
      t6 = await tk(j6.ticket_no);
    await run('UPDATE tickets SET created_date=created_date - 1 WHERE id=?', t6.id); // raised yesterday: a provider may join across days
    const jr6 = await ok('a ticket from another day joins too', `/tickets/${t1.id}/join`, {
      token: T.pavan,
      method: 'POST',
      body: { ticket_no: j6.ticket_no },
    });
    ids.joinedId = t2.id; // the Chrome screens' joined ticket: banner, no update form
    check('…its student moves', jr6.moved === 1 && (await tk(j6.ticket_no)).joined_into === t1.id);
    await fails(
      'a ticket already joined cannot be joined again',
      `/tickets/${t1.id}/join`,
      { token: T.pavan, method: 'POST', body: { ticket_no: j2.ticket_no } },
      400,
      `already joined into #${j1.ticket_no}`,
    );
    check(
      'the joined ticket is out of the list, the CSV and the reports',
      !(await api('/tickets?status=closed', { token: T.pavan })).data.some(x => x.id === t2.id) &&
        !(await (await fetch(`${API}/tickets.csv?status=all`, { headers: { authorization: 'Bearer ' + T.pavan } })).text()).includes(`"${j2.ticket_no}"`) &&
        (await api('/reports?days=1', { token: T.asha })).data.counts.closed_period === closedBefore,
    );
    check(
      'the provider sees every complaint on the survivor',
      (await api(`/tickets/${t1.id}`, { token: T.pavan })).data.events.some(e => e.event_type === 'joined' && e.body.includes(`#${j2.ticket_no}`)),
    );
    // a provider splits a student out: they keep their number and token and get a ticket of their own, its clock starting now.
    // t1 holds five people here (Joina first, Joinb and Joinc on numbers of their own, Joine and Joinf whose numbers were the tickets joined in) at High.
    const rowC = (await q('SELECT id FROM ticket_requestors WHERE ticket_no=?', j3.ticket_no))[0];
    await fails(
      'the first requester cannot be split out',
      `/tickets/${t1.id}/requestors/${(await q('SELECT id FROM ticket_requestors WHERE ticket_id=? AND is_first=1', t1.id))[0].id}/split`,
      { token: T.pavan, method: 'POST', body: {} },
      400,
      'first',
    );
    await fails(
      'a closed ticket cannot split anyone out',
      `/tickets/${shared.id}/requestors/${rowB.id}/split`,
      { token: T.pavan, method: 'POST', body: {} },
      400,
      'closed',
    );
    const sp = await ok('provider splits Joinc out', `/tickets/${t1.id}/requestors/${rowC.id}/split`, {
      token: T.pavan,
      method: 'POST',
      body: { note: 'Different fixture' },
    });
    const nt = await tk(j3.ticket_no),
      t1c = await tk(j1.ticket_no);
    check(
      'the new ticket keeps the number and token, starts its clock now, and the old one drops to 4',
      sp.ticket_no === j3.ticket_no &&
        nt.id === sp.ticket_id &&
        nt.tracking_token === j3.tracking_token &&
        nt.status === 'open' &&
        nt.created_at > t1.created_at &&
        nt.due_at > nt.created_at &&
        nt.affected_count === 1 &&
        t1c.affected_count === 4 &&
        t1c.priority === 'high',
      JSON.stringify([sp, nt?.tracking_token === j3.tracking_token, t1c.affected_count, t1c.priority]),
    );
    const spMail = (await q("SELECT text_body FROM notifications WHERE template_key='split_out' AND recipient='joinc@own.example.com'"))[0]?.text_body || '';
    check(
      'the student is emailed and their page now shows the new ticket',
      (await q("SELECT 1 FROM notifications WHERE template_key='split_out' AND recipient='joinc@own.example.com'")).length === 1 &&
        (await api(`/public/alpha/tickets/${j3.ticket_no}`)).data.affected_count === 1,
    );
    check(
      "the split student's email carries their own number only, never the old ticket's",
      new RegExp(`\\b${j3.ticket_no}\\b`).test(spMail) &&
        !otherNos.some(n => new RegExp(`\\b${n}\\b`).test(spMail)) &&
        spMail.includes('Different fixture') &&
        !/Joina|Joinb|Joind/.test(spMail),
      spMail,
    );
    check(
      'both tickets record the split, the photos follow, and no new-ticket email goes to the providers',
      (await q("SELECT 1 FROM ticket_events WHERE ticket_id=? AND event_type='split_out'", t1.id)).length === 1 &&
        (e =>
          JSON.parse(e?.meta || '{}').split_from === j1.ticket_no &&
          e.body.startsWith('Split out of a shared ticket; first reported') &&
          e.body.includes('Different fixture'))((await q("SELECT body, meta FROM ticket_events WHERE ticket_id=? AND event_type='created'", nt.id))[0]) &&
        (await q("SELECT 1 FROM notifications WHERE ticket_id=? AND template_key='new_ticket'", nt.id)).length === 0 &&
        (await q("SELECT 1 FROM audit_logs WHERE action='ticket.split' AND entity_id=?", t1.id)).length === 1,
    );
    check(
      "the student's page shows no other ticket's number either",
      (sp3 => !otherNos.some(n => new RegExp(`\\b${n}\\b`).test(sp3)))(JSON.stringify((await api(`/public/alpha/tickets/${j3.ticket_no}`)).data)),
    );
    await fails(
      'a split-out row cannot be split again',
      `/tickets/${t1.id}/requestors/${rowC.id}/split`,
      { token: T.pavan, method: 'POST', body: {} },
      400,
      'Already',
    );
    // the split ticket joined back: the student moves with their own number and token (never the survivor's), and can be split out again
    await ok('the split ticket is joined back into the shared one', `/tickets/${t1.id}/join`, {
      token: T.pavan,
      method: 'POST',
      body: { ticket_no: j3.ticket_no },
    });
    const backRow = (await q("SELECT * FROM ticket_requestors WHERE ticket_id=? AND contact='joinc@own.example.com' AND detached_at IS NULL", t1.id))[0];
    check(
      'the moved row carries their own number and token',
      backRow?.ticket_no === j3.ticket_no && backRow?.tracking_token === j3.tracking_token && !backRow.is_first,
      JSON.stringify(backRow),
    );
    const backMail =
      (
        await q("SELECT text_body FROM notifications WHERE template_key='joined_into' AND recipient='joinc@own.example.com' ORDER BY created_at DESC LIMIT 1")
      )[0]?.text_body || '';
    check(
      "their join email carries only their number and their own link, not the survivor's",
      backMail.includes(`k=${j3.tracking_token}`) &&
        !backMail.includes(`k=${t1.tracking_token}`) &&
        new RegExp(`\\b${j3.ticket_no}\\b`).test(backMail) &&
        !otherNos.some(n => new RegExp(`\\b${n}\\b`).test(backMail)),
      backMail,
    );
    const backPage = (await api(`/public/alpha/tickets/${j3.ticket_no}`)).data;
    check(
      'their number opens the shared ticket as them',
      backPage.ticket_no === j3.ticket_no && !!backPage.mine && !/Joina|Joinb|Joind|Joine|Joinf/.test(JSON.stringify(backPage)),
      JSON.stringify(backPage).slice(0, 600),
    );
    check(
      'M1: the Requesters card lists them once (their split-out copy is hidden while they are back on it)',
      (await api(`/tickets/${t1.id}`, { token: T.pavan })).data.requestors.filter(x => x.ticket_no === j3.ticket_no).length === 1,
    );
    const sp2 = await ok('…and they can be split out again', `/tickets/${t1.id}/requestors/${backRow.id}/split`, { token: T.pavan, method: 'POST', body: {} });
    check(
      '…back to their own ticket, open',
      sp2.revived &&
        sp2.ticket_id === nt.id &&
        (await tk(j3.ticket_no)).status === 'open' &&
        (await api(`/public/alpha/tickets/${j3.ticket_no}`)).data.affected_count === 1,
      JSON.stringify(sp2),
    );
    const csvT1 =
      (await (await fetch(`${API}/tickets.csv?status=all&q=${j1.ticket_no}`, { headers: { authorization: 'Bearer ' + T.pavan } })).text())
        .split('\r\n')
        .find(l => l.startsWith(`"${j1.ticket_no}"`)) || '';
    check('M1: the CSV "Also reported by" leaves out students split out of the ticket', csvT1.includes('Joinb') && !csvT1.includes('Joinc'), csvT1);
    // a wrong join undone: the first student of a ticket that was joined in gets that ticket back, open again under their own number
    const rf = { loc_block: 'Science block', loc_floor: '1st floor', loc_room: '206' };
    const m1 = await own('Revs', { form_data: { ...rf, issue: 'Fan' } }),
      m2 = await own('Reva', { form_data: { ...rf, issue: 'Light' }, files: [{ name: 'reva.png', type: 'image/png', source: 'camera', data: PNG }] }),
      m3 = await own('Revb', { form_data: { ...rf, issue: 'Light' } });
    const tS = await tk(m1.ticket_no),
      tO = await tk(m2.ticket_no),
      openBefore = (await api('/reports?days=1', { token: T.asha })).data.counts.open;
    await ok('provider joins a two-report ticket into another', `/tickets/${tS.id}/join`, {
      token: T.pavan,
      method: 'POST',
      body: { ticket_no: m2.ticket_no },
    });
    check(
      '…both its students move',
      m3.merged &&
        (await tk(m1.ticket_no)).affected_count === 3 &&
        (await tk(m1.ticket_no)).priority === 'high' &&
        (await tk(m2.ticket_no)).joined_into === tS.id,
    );
    const rowA = (await q('SELECT id FROM ticket_requestors WHERE tenant_id=? AND ticket_no=?', alpha.id, m2.ticket_no))[0],
      splitAt = new Date().toISOString();
    const sb = await ok('provider splits the moved first student out', `/tickets/${tS.id}/requestors/${rowA.id}/split`, {
      token: T.pavan,
      method: 'POST',
      body: { note: 'The light is a separate job' },
    });
    const pO = (await api(`/public/alpha/tickets/${m2.ticket_no}`)).data,
      tO2 = await tk(m2.ticket_no),
      tS2 = await tk(m1.ticket_no);
    check(
      'their old number opens as their own open ticket again, with a fresh target and their photo',
      sb.revived &&
        sb.ticket_id === tO.id &&
        sb.ticket_no === m2.ticket_no &&
        pO.ticket_no === m2.ticket_no &&
        pO.affected_count === 1 &&
        pO.status === 'open' &&
        tO2.joined_into === null &&
        tO2.closed_at === null &&
        tO2.due_at > splitAt &&
        pO.events.find(e => e.event_type === 'created')?.files.length === 1 &&
        pO.events.some(e => e.body?.startsWith('Split out of a shared ticket; handled separately again') && e.body.includes('separate job')),
      JSON.stringify([sb, tO2, pO]).slice(0, 900),
    );
    check(
      'the survivor counts one fewer and its priority follows the count down',
      tS2.affected_count === 2 &&
        tS2.priority === 'medium' &&
        (await q("SELECT 1 FROM ticket_events WHERE ticket_id=? AND event_type='split_back'", tS.id)).length === 1,
    );
    const revMail = (await q("SELECT text_body FROM notifications WHERE template_key='split_out' AND recipient='reva@own.example.com'"))[0]?.text_body || '',
      revNos = [m1, m3, j1, j2, j3].map(x => x.ticket_no);
    check(
      'they get the split-out email naming only their own number',
      new RegExp(`\\b${m2.ticket_no}\\b`).test(revMail) &&
        !revNos.some(n => new RegExp(`\\b${n}\\b`).test(revMail)) &&
        revMail.includes('The light is a separate job') &&
        !/Revs|Revb/.test(revMail),
      revMail,
    );
    check(
      "the revived ticket is back in the provider's list and counts once in the reports",
      (await api('/tickets?status=open', { token: T.pavan })).data.some(x => x.id === tO.id) &&
        (await api('/reports?days=1', { token: T.asha })).data.counts.open === openBefore,
    );
    // the count going down: three in room 205 raise a ticket to High; splitting one takes it back to Medium; a priority set by hand stays
    const kf = { form_data: { loc_block: 'Science block', loc_floor: '1st floor', loc_room: '205', issue: 'Fan' } },
      k1 = await own('Splita', kf),
      k2 = await own('Splitb', kf),
      k3 = await own('Splitc', { ...kf, files: [{ name: 'own.png', type: 'image/png', source: 'camera', data: PNG }] });
    const tK = await tk(k1.ticket_no),
      rowK = no => q('SELECT id, event_id FROM ticket_requestors WHERE ticket_no=?', no).then(r => r[0]);
    check('three reports in one room make one High ticket', k2.merged && k3.merged && tK.affected_count === 3 && tK.priority === 'high');
    const r3 = await rowK(k3.ticket_no),
      spK = await ok('provider splits Splitc out', `/tickets/${tK.id}/requestors/${r3.id}/split`, { token: T.pavan, method: 'POST', body: {} });
    const nK = await tk(k3.ticket_no),
      cEv = (await q("SELECT id FROM ticket_events WHERE ticket_id=? AND event_type='created'", nK.id))[0];
    check(
      "fewer people bring a priority raised by the count back down; the student's photo goes with them",
      (await tk(k1.ticket_no)).affected_count === 2 &&
        (await tk(k1.ticket_no)).priority === 'medium' &&
        (ps => ps.length === 1 && ps[0].ticket_id === nK.id && ps[0].event_id === cEv?.id)(
          await q("SELECT ticket_id, event_id FROM attachments WHERE file_name='own.png' AND ticket_id IN (?, ?)", tK.id, nK.id),
        ) &&
        spK.ticket_id === nK.id,
    );
    await ok('provider sets the priority by hand', `/tickets/${tK.id}/priority`, { token: T.pavan, method: 'POST', body: { priority: 'critical' } });
    await ok('…and splits another out', `/tickets/${tK.id}/requestors/${(await rowK(k2.ticket_no)).id}/split`, { token: T.pavan, method: 'POST', body: {} });
    check('a priority set by hand is left alone by a split', (await tk(k1.ticket_no)).priority === 'critical' && (await tk(k1.ticket_no)).affected_count === 1);
  }
}
