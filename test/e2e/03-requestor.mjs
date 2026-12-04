// End-to-end tests, part of test/e2e.mjs (run with npm test): requestor.
import { APP, PNG, api, check, fails, keyOf, mailsFor, ok, q, sec, waitFor } from './core.mjs';
import { alpha, elec, exam, gen, trans } from './02-super-admin.mjs';

let phoneNo = 9000000100; // a different phone per request, so requestors are not matched to each other by phone
export const raise = (slug, body) =>
  api(`/public/${slug}/tickets`, {
    method: 'POST',
    body: { phone: String(phoneNo++), description: 'Details of the problem', identifier: 'ID-1', department: 'General', ...body },
  });
export const elecBody = (n, email, extra = {}) => ({
  service_id: elec.id,
  name: n,
  email,
  subject: `Ticket from ${n}`,
  description: 'Something is broken.',
  form_data: { loc_block: 'Main block', loc_floor: '2nd floor', loc_room: n === 'Ria' ? 'Room 214' : `Room ${n}`, issue: 'Fan' },
  ...extra,
});

export async function steps() {
  // ======================= C. requestor =======================
  sec('Requestor raises tickets'); // own room each: same-day reports of one spot merge
  let r = await raise('alpha', { ...elecBody('Ria', ''), phone: '9000000001' });
  check('email is required', r.status === 400 && /email/i.test(r.error.message), r.error?.message);
  r = await raise('alpha', { ...elecBody('Spam', 'spam@example.com'), website: 'http://spam' });
  check('honeypot rejects bots', r.status === 400);
  r = await raise('alpha', { ...elecBody('Ph', 'ph@example.com'), phone: '' });
  check('public form: phone is required', r.status === 400 && /phone/i.test(r.error.message), r.error?.message);
  r = await raise('alpha', { ...elecBody('Id', 'id@example.com', { requestor_type: 'faculty' }), identifier: '' });
  check('public form: the ID question is required for everyone', r.status === 400 && /faculty ID/.test(r.error.message), r.error?.message);
  r = await raise('alpha', {
    service_id: exam.id,
    name: 'Sam',
    email: 's1@example.com',
    subject: 'Hall ticket',
    form_data: { what_do_you_need: 'Hall ticket' },
  });
  check(
    'student service needs Branch, Student ID, Department',
    r.status === 400 && /Student ID/.test(Object.values(r.error.details || {}).join(' ')),
    JSON.stringify(r.error),
  );
  r = await raise('alpha', elecBody('Ria', 'r1@example.com', { form_data: { loc_block: 'Main block', loc_floor: 'Mezzanine', loc_room: '1', issue: 'Fan' } }));
  check('floor must be one of the campus list', r.status === 400, r.error?.message);
  r = await raise('alpha', {
    ...elecBody('Ria', 'r1@example.com'),
    idempotency_key: 'idem-1',
    files: [{ name: 'fan.png', type: 'image/png', source: 'camera', data: PNG }],
  });
  check('ticket 0001 raised with a camera photo', r.status === 200 && r.data.ticket_no === '0001', JSON.stringify(r.error || r.data));
  r = await raise('alpha', { ...elecBody('Ria', 'r1@example.com'), idempotency_key: 'idem-1' });
  check('double submit returns the same ticket', r.data?.ticket_no === '0001');
  r = await raise('alpha', { ...elecBody('Bad', 'r9@example.com'), files: [{ name: 'notes.txt', type: 'text/plain', data: 'data:text/plain;base64,aGk=' }] });
  check('only images and PDFs are accepted', r.status === 400);
  r = await raise('alpha', {
    ...elecBody('Five', 'five@example.com'),
    files: Array.from({ length: 5 }, (_, i) => ({ name: `p${i}.png`, type: 'image/png', source: 'gallery', data: PNG })),
  });
  check('at most 4 photos per ticket', r.status === 400 && /at most 4/.test(r.error.message), r.error?.message);
  r = await raise('alpha', {
    service_id: exam.id,
    name: 'Sam',
    email: 's1@example.com',
    subject: 'Hall ticket missing',
    form_data: { stu_branch: 'BPT', stu_id: '23BPT014', stu_dept: 'Physio', what_do_you_need: 'Hall ticket' },
  });
  check('student ticket 0002 raised', r.data?.ticket_no === '0002', r.error?.message);
  r = await raise('alpha', { service_id: trans.id, name: 'Tom', email: 't1@example.com', subject: 'Bus late' });
  check('general service needs a location', r.status === 400 && /location/i.test(r.error.message));
  r = await raise('alpha', { service_id: trans.id, name: 'Tom', email: 't1@example.com', subject: 'Bus late', location: 'Gate 2' });
  check('general ticket 0003 raised', r.data?.ticket_no === '0003');
  r = await raise('beta', { service_id: gen.id, name: 'Ben', email: 'b1@example.com', subject: 'Beta ticket', location: 'Office' });
  check('each campus numbers from 0001', r.data?.ticket_no === '0001');
  const p1 = await ok('the link from the email opens ticket 0001', `/public/alpha/tickets/1`);
  // privacy: numbers run 0001, 0002, …, so a number alone must open nothing
  const key1 = await keyOf('alpha', '0001'),
    V = { bare: true, ip: '10.77.0.1' }; // another visitor, with no link
  check('…the ticket has a long random key', (key1 || '').length >= 30);
  await fails('a ticket number alone opens nothing', '/public/alpha/tickets/0001', V, 404);
  await fails('…nor with a wrong key', `/public/alpha/tickets/0001?k=${'x'.repeat(key1.length)}`, V, 404);
  await fails("…nor with another ticket's key", `/public/alpha/tickets/0002?k=${key1}`, V, 404);
  await fails("…nor with someone else's email", '/public/alpha/tickets/0001?c=r9@example.com', V, 404);
  await fails('…nor with an empty email', '/public/alpha/tickets/0001?c=', V, 404);
  const byMail = await api('/public/alpha/tickets/0001?c=R1@Example.com%20', V);
  check(
    'the number with the email it was raised with opens it, and gives the key to go on with',
    byMail.status === 200 && byMail.data.ticket_no === '0001' && byMail.data.key === key1,
    `${byMail.status} ${byMail.error?.message || ''}`,
  );
  await fails('a note needs the key too', '/public/alpha/tickets/0001/notes', { ...V, method: 'POST', body: { body: 'Not mine' } }, 404);
  await fails('…and so does a reopen request', '/public/alpha/tickets/0001/reopen', { ...V, method: 'POST', body: { reason: 'Not mine' } }, 404);
  check(
    '…nothing was written by those tries',
    (await q("SELECT count(*)::int n FROM ticket_events WHERE body IN ('Not mine') OR to_value='Not mine'"))[0].n === 0,
  );
  {
    // trying numbers or contacts one after another is cut off, per visitor
    const G = { bare: true, ip: '10.77.0.2' };
    let last;
    for (let i = 0; i < 45; i++) last = await api(`/public/alpha/tickets/${String(i + 1).padStart(4, '0')}`, G);
    check('guessing is cut off after 40 wrong tries in an hour', last.status === 429, String(last.status));
    check('…even a right guess is then refused, for that visitor', (await api(`/public/alpha/tickets/0001?k=${key1}`, G)).status === 429);
    check('…while the person with the link still opens it', (await api('/public/alpha/tickets/0001')).status === 200);
  }
  check(
    'ticket page shows provider, location and the stamped photo',
    p1.providers[0].name === 'Pavan Provider' &&
      p1.location === 'Main block · 2nd floor · Room 214' &&
      p1.events[0].files?.length === 1 &&
      !!p1.events[0].files[0].stamped_at,
  );
  const img = await fetch(`${APP}/api/files/${p1.events[0].files[0].storage_key}`);
  check('photo is served', img.status === 200 && img.headers.get('content-type')?.includes('image/png'));
  check(
    'student answers saved on the requestor',
    (
      await q(
        "SELECT r.identifier, r.department, r.requestor_type FROM tickets t JOIN requestors r ON r.id=t.requestor_id WHERE t.ticket_no='0002' AND t.tenant_id=?",
        alpha.id,
      )
    )[0]?.identifier === '23BPT014',
  );
  await fails('unknown number is 404', '/public/alpha/tickets/0099', {}, 404);
  await fails(
    'a file that is not a file answers plainly (it used to answer 500)',
    '/public/beta/tickets/0001/notes',
    { method: 'POST', body: { body: 'x', files: [null] } },
    400,
    'photos',
  );
  const tif = 'data:image/tiff;base64,' + Buffer.from('II*\0<script>alert(1)</script>' + 'x'.repeat(40), 'latin1').toString('base64');
  await fails(
    'a file that only starts like a TIFF is not taken (it was kept and offered as “evil.html”)',
    '/public/beta/tickets/0001/notes',
    { method: 'POST', body: { body: 'see file', files: [{ name: 'evil.html', data: tif }] } },
    400,
    'photos',
  );
  await ok('a photo sent under a misleading name', '/public/beta/tickets/0001/notes', {
    method: 'POST',
    body: { body: 'photo of the gate', files: [{ name: 'invoice.pdf.exe', type: 'image/png', source: 'gallery', data: PNG }] },
  });
  check(
    '…is kept under a name that ends the way the file really is',
    (
      await q(
        "SELECT file_name FROM attachments WHERE ticket_id=(SELECT id FROM tickets WHERE ticket_no='0001' AND tenant_id=(SELECT id FROM tenants WHERE slug='beta')) ORDER BY created_at DESC LIMIT 1",
      )
    )[0]?.file_name === 'invoice.pdf.png',
  );
  const pn = await ok('requestor adds a note', '/public/alpha/tickets/0001/notes', { method: 'POST', body: { body: 'It sparks when switched on.' } });
  check(
    'note appears on the public timeline',
    pn.events.some(e => e.event_type === 'note'),
  );
  await fails('an open ticket cannot be reopened', '/public/alpha/tickets/0001/reopen', { method: 'POST', body: { reason: 'x' } }, 409);
  const m1 = await mailsFor('0001');
  check(
    'emails: received → requestor, new ticket → provider, note → provider',
    ['created', 'new_ticket', 'requestor_note'].every(k => m1.some(m => m.k === k)) && m1.find(m => m.k === 'new_ticket').recipient === 'pavan@example.com',
  );
  check(
    'with no flow connected, emails are logged, not sent',
    !!(await waitFor(async () => (await mailsFor('0001')).every(m => m.status === 'logged'))),
    JSON.stringify((await mailsFor('0001')).map(m => m.status)),
  );
}
