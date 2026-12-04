// End-to-end tests, part of test/e2e.mjs (run with npm test): provider.
import { PNG, T, api, check, fails, ids, login, mailsFor, ok, q, run, sec } from './core.mjs';
import { alpha, asha, bina, elec, hostel, lata, pavan, trans } from './02-super-admin.mjs';
import { elecBody, raise } from './03-requestor.mjs';

export const act = (id, body, token = T.pavan) => api(`/tickets/${id}/status`, { method: 'POST', token, body });
export let wi; // set in steps()

export async function steps() {
  let r; // this part's own (it sets before it reads)
  // ======================= D. provider =======================
  sec('Provider signs in');
  let tok = await login(pavan.email, pavan.temp);
  check('temporary password works', !!tok);
  check('must set a new password first', (await api('/me', { token: tok })).data.user.must_change_pw === 1);
  await fails('first change needs the temporary password', '/me/password', { token: tok, method: 'POST', body: { password: 'Pavan2026ok' } }, 400, 'Temporary');
  await fails('weak password rejected', '/me/password', { token: tok, method: 'POST', body: { current: pavan.temp, password: 'abcdefgh' } }, 400);
  await ok('sets own password', '/me/password', { token: tok, method: 'POST', body: { current: pavan.temp, password: 'Pavan2026ok' } });
  const pwMail = (await q("SELECT subject, body FROM notifications WHERE template_key='password_changed' AND recipient='pavan@example.com'"))[0];
  check(
    'a "password changed" email is sent, without the password in it',
    !!pwMail && !pwMail.body.includes('Pavan2026ok') && pwMail.body.includes('pavan@example.com') && pwMail.body.includes('/#/login'),
  );
  T.pavan = await login(pavan.email, 'Pavan2026ok');
  check('new password works', !!T.pavan);
  check('old temporary password no longer works', !(await login(pavan.email, pavan.temp)));
  await fails('later changes need the current password', '/me/password', { token: T.pavan, method: 'POST', body: { password: 'Another2026' } }, 400, 'current');
  for (const [u, pw] of [
    [lata, 'Lata2026ok'],
    [asha, 'Asha2026ok'],
    [bina, 'Bina2026ok'],
  ]) {
    const t0 = await login(u.email, u.temp);
    await api('/me/password', { token: t0, method: 'POST', body: { current: u.temp, password: pw } });
    T[u.name.split(' ')[0].toLowerCase()] = await login(u.email, pw);
  }
  check('all staff signed in', !!T.lata && !!T.asha && !!T.bina);

  sec('Provider works tickets');
  const mine = await ok('Pavan’s queue', '/tickets?status=all', { token: T.pavan });
  check('provider sees only his service’s tickets', mine.length === 1 && mine[0].ticket_no === '0001');
  ids.t1 = mine[0].id;
  ids.t2 = (await q("SELECT id FROM tickets WHERE ticket_no='0002' AND tenant_id=?", alpha.id))[0].id;
  await fails('cannot open another service’s ticket', `/tickets/${ids.t2}`, { token: T.pavan }, 404);
  const d1 = await ok('open ticket 0001', `/tickets/${ids.t1}`, { token: T.pavan });
  check(
    'workspace has details, requestor, providers, SLA minutes',
    d1.form_data.issue === 'Fan' &&
      d1.requestor.email === 'r1@example.com' &&
      d1.providers[0].id === pavan.id &&
      typeof d1.sla_left_min === 'number' &&
      d1.attachments.length === 1,
  );
  r = await act(ids.t1, { to: 'in_progress', note: 'On it' });
  check(
    'start work → in progress, requestor told',
    r.status === 200 &&
      (await api('/public/alpha/tickets/0001')).data.status === 'in_progress' &&
      (await mailsFor('0001')).some(m => m.k === 'status_in_progress'),
    r.error?.message,
  );
  check('status change needs a note', (await act(ids.t1, { to: 'hold' })).status === 400);
  check('hold needs a reason', (await act(ids.t1, { to: 'hold', note: 'wait' })).status === 400);
  check('invalid transition is 409', (await act(ids.t1, { to: 'open', note: 'x' })).status === 409);
  r = await act(ids.t1, { to: 'hold', note: 'Motor ordered', hold_reason: 'parts' });
  check('put on hold', r.status === 200, r.error?.message);
  const ph = (await api('/public/alpha/tickets/0001')).data;
  check('requestor sees the hold reason and resume time', ph.status === 'hold' && ph.hold_label === 'Waiting for parts' && !!ph.hold_due_at);
  r = await act(ids.t1, { to: 'in_progress', note: 'Motor arrived' });
  check(
    'resumed → in progress, “work resumed” email',
    r.status === 200 && (await api('/public/alpha/tickets/0001')).data.status === 'in_progress' && (await mailsFor('0001')).some(m => m.k === 'status_open'),
    r.error?.message,
  );
  const dueBefore = (await api(`/tickets/${ids.t1}`, { token: T.pavan })).data.due_at;
  await ok('priority → critical', `/tickets/${ids.t1}/priority`, { token: T.pavan, method: 'POST', body: { priority: 'critical' } });
  check('due time moved earlier', (await api(`/tickets/${ids.t1}`, { token: T.pavan })).data.due_at < dueBefore);
  await ok('internal note', `/tickets/${ids.t1}/notes`, { token: T.pavan, method: 'POST', body: { body: 'Secret: check the wiring', is_internal: true } });
  await ok('public note', `/tickets/${ids.t1}/notes`, { token: T.pavan, method: 'POST', body: { body: 'Electrician visits at 3 pm' } });
  const pe = (await api('/public/alpha/tickets/0001')).data.events;
  check('internal note hidden from the requestor, public note shown', !pe.some(e => /Secret/.test(e.body || '')) && pe.some(e => /3 pm/.test(e.body || '')));
  r = await act(ids.t1, { to: 'hold', note: 'Secret: the supplier is slow', hold_reason: 'parts', is_internal: true });
  const ih = (await api('/public/alpha/tickets/0001')).data;
  check(
    'an internal status change shows the requester the step, never its note',
    r.status === 200 &&
      ih.status === 'hold' &&
      ih.events.some(e => e.event_type === 'status_changed' && e.to_value === 'hold' && !e.body) &&
      !JSON.stringify(ih).includes('supplier'),
    JSON.stringify(r.error || ih.events.slice(-2)),
  );
  check(
    '…the note stays with the team',
    (await q("SELECT 1 FROM ticket_events WHERE ticket_id=? AND event_type='note' AND is_internal=1 AND body LIKE '%supplier is slow%'", ids.t1)).length === 1,
  );
  r = await act(ids.t1, { to: 'in_progress', note: 'Secret: resumed quietly', is_internal: true });
  check('(resumed again)', r.status === 200 && !JSON.stringify((await api('/public/alpha/tickets/0001')).data).includes('quietly'), r.error?.message);
  await fails('extend due is admin-only', `/tickets/${ids.t1}/extend`, { token: T.pavan, method: 'POST', body: { hours: 2, reason: 'x' } }, 403);
  const dueA = (await api(`/tickets/${ids.t1}`, { token: T.asha })).data.due_at;
  await ok('admin extends the due time', `/tickets/${ids.t1}/extend`, { token: T.asha, method: 'POST', body: { hours: 2, reason: 'Parts delayed' } });
  check('due time moved later', (await api(`/tickets/${ids.t1}`, { token: T.asha })).data.due_at > dueA);
  await ok('transfer 0001 to Hostel', `/tickets/${ids.t1}/transfer`, {
    token: T.pavan,
    method: 'POST',
    body: { service_id: hostel.id, note: 'Hostel wiring' },
  });
  await fails('after transfer the old provider no longer sees it', `/tickets/${ids.t1}`, { token: T.pavan }, 404);
  check('hostel provider (Asha) sees it', (await api(`/tickets/${ids.t1}`, { token: T.asha })).status === 200);
  check(
    'transfer emails: old + new providers and the requestor',
    (await mailsFor('0001')).some(m => m.k === 'transferred' && m.recipient === 'pavan@example.com') &&
      (await mailsFor('0001')).some(m => m.k === 'transferred' && m.recipient === 'asha@example.com') &&
      (await mailsFor('0001')).some(m => m.k === 'transferred_requestor'),
  );
  await ok('admin transfers it back to Electrical', `/tickets/${ids.t1}/transfer`, {
    token: T.asha,
    method: 'POST',
    body: { service_id: elec.id, note: 'Back to Electrical' },
  });
  r = await act(ids.t1, { to: 'closed', note: 'Fan motor replaced', files: [{ name: 'proof.png', type: 'image/png', source: 'camera', data: PNG }] });
  check('closed fast: +10 points', r.status === 200 && r.data.points === 10, JSON.stringify(r.data || r.error));
  check('points total 10', (await api('/points', { token: T.pavan })).data.me === 10);
  check(
    'close email has the reopen offer',
    /reopen/i.test(
      (await mailsFor('0001')).find(m => m.k === 'status_closed')?.subject +
        (await q("SELECT body FROM notifications WHERE template_key='status_closed' AND subject LIKE '%[0001]%'"))[0]?.body,
    ),
  );
  check('closed → hold is refused', (await act(ids.t1, { to: 'hold', note: 'x', hold_reason: 'parts' })).status === 409);
  const rp = await ok('requestor asks to reopen within the window', '/public/alpha/tickets/0001/reopen', { method: 'POST', body: { reason: 'Noisy again' } });
  check(
    'a reopen is a request: still closed, waiting for the provider who closed it',
    rp.status === 'closed' && !!rp.reopen_request && /Pavan/.test(rp.reopen_request.with) && rp.events.some(e => e.event_type === 'reopen_requested'),
  );
  check('asking twice is refused', (await api('/public/alpha/tickets/0001/reopen', { method: 'POST', body: { reason: 'Again' } })).status === 409);
  check(
    'the provider who closed it is emailed to accept or decline',
    (await mailsFor('0001')).some(m => m.k === 'reopen_requested' && m.recipient === 'pavan@example.com'),
  );
  check(
    'it shows in their Reopen requests list',
    (await api('/tickets?status=reopen', { token: T.pavan })).data.some(t => t.ticket_no === '0001') &&
      (await api('/reports?days=7', { token: T.pavan })).data.counts.reopen_requests === 1,
  );
  await ok('they talk first: the provider replies with a note', `/tickets/${ids.t1}/notes`, {
    token: T.pavan,
    method: 'POST',
    body: { body: 'Is it the regulator or the motor?' },
  });
  await ok('the requester answers on the ticket page', '/public/alpha/tickets/0001/notes', { method: 'POST', body: { body: 'The motor hums.' } });
  check(
    'the note conversation is on the closed ticket',
    (await api('/public/alpha/tickets/0001')).data.events.filter(e => e.event_type === 'note').length >= 2,
  );
  const dWho = (await api(`/tickets/${ids.t1}`, { token: T.pavan })).data.reopen_request;
  check('the ticket page tells the closer they decide', dWho?.can_decide === true && dWho.note === 'Noisy again');
  check(
    'decline needs a note',
    (await api(`/tickets/${ids.t1}/reopen-request`, { token: T.pavan, method: 'POST', body: { decision: 'accept' } })).status === 400,
  );
  await ok('the closer accepts', `/tickets/${ids.t1}/reopen-request`, {
    token: T.pavan,
    method: 'POST',
    body: { decision: 'accept', note: 'Sending the electrician again' },
  });
  const rp2 = (await api('/public/alpha/tickets/0001')).data;
  check('ticket is open again, request cleared', rp2.status === 'open' && rp2.reopen_count === 1 && !rp2.reopen_request);
  check('reopen costs the closer 5 points', (await api('/points', { token: T.pavan })).data.me === 5);
  check(
    'providers emailed about the reopen, the requester told it was accepted',
    (await mailsFor('0001')).some(m => m.k === 'reopened' && m.recipient === 'pavan@example.com') &&
      (await mailsFor('0001')).some(m => m.k === 'reopen_accepted' && m.recipient === 'r1@example.com'),
  );
  r = await raise('alpha', elecBody('Raj', 'r4@example.com'));
  ids.t4 = (await q("SELECT id FROM tickets WHERE ticket_no='0004' AND tenant_id=?", alpha.id))[0].id;
  r = await act(ids.t4, { to: 'rejected', note: 'Duplicate of 0001' });
  check('reject with reason', r.status === 200);
  check(
    'requestor sees rejected and cannot reopen',
    (await api('/public/alpha/tickets/0004')).data.status === 'rejected' &&
      (await api('/public/alpha/tickets/0004/reopen', { method: 'POST', body: { reason: 'x' } })).status === 409,
  );
  r = await raise('alpha', elecBody('Rao', 'r5@example.com'));
  ids.t5 = (await q("SELECT id FROM tickets WHERE ticket_no='0005' AND tenant_id=?", alpha.id))[0].id;
  await act(ids.t5, { to: 'hold', note: 'Waiting', hold_reason: 'parts' });
  await run('UPDATE tickets SET hold_due_at=? WHERE id=?', new Date(Date.now() - 3600e3).toISOString(), ids.t5);
  await act(ids.t5, { to: 'in_progress', note: 'Resumed late' });
  check('hold past its limit costs 3 points', (await api('/points', { token: T.pavan })).data.me === 2);
  await run('UPDATE tickets SET due_at=? WHERE id=?', new Date(Date.now() - 7 * 864e5).toISOString(), ids.t5);
  r = await act(ids.t5, { to: 'closed', note: 'Done, very late' });
  check('closing very late: −5 points', r.data?.points === -5 && (await api('/points', { token: T.pavan })).data.me === -3, JSON.stringify(r.data));
  const hist = (await api('/points', { token: T.pavan })).data.history.map(h => h.points);
  check('points history recorded', hist.length === 4);
  wi = await ok('walk-in ticket on behalf of a requestor', '/tickets', {
    token: T.pavan,
    method: 'POST',
    body: {
      channel: 'walk_in',
      service_id: elec.id,
      name: 'Walk In',
      email: 'w1@example.com',
      subject: 'Walked in',
      form_data: { loc_block: 'Main block', loc_floor: 'Ground floor', loc_room: 'Lobby', issue: 'Light' },
    },
  });
  check('walk-in recorded with its channel', wi.channel === 'walk_in' && wi.ticket_no === '0006');
  await fails(
    'walk-in also needs the requestor’s email',
    '/tickets',
    {
      token: T.pavan,
      method: 'POST',
      body: {
        channel: 'walk_in',
        service_id: elec.id,
        name: 'No Mail',
        subject: 'x',
        form_data: { loc_block: 'a', loc_floor: 'Ground floor', loc_room: 'b', issue: 'Fan' },
      },
    },
    400,
  );
  const it = await ok('internal ticket to another service', '/tickets', {
    token: T.pavan,
    method: 'POST',
    body: { channel: 'internal', service_id: trans.id, subject: 'Need a van for the generator', description: 'Tomorrow 10 am' },
  });
  check(
    'internal ticket uses the staff member as requestor',
    it.is_internal === 1 &&
      (await q('SELECT r.email FROM tickets t JOIN requestors r ON r.id=t.requestor_id WHERE t.id=?', it.id))[0].email === 'pavan@example.com',
  );
  const csv = await api('/tickets.csv?status=all', { token: T.asha, raw: true });
  const csvText = (await csv.text()).replace(/^\ufeff/, ''),
    csvHead = csvText.split('\r\n')[0];
  check(
    'CSV export: every detail (requester, contact, form answers, times, SLA, latest update)',
    csv.headers.get('content-type')?.includes('text/csv') &&
      [
        '"Ticket"',
        '"Description"',
        '"Requester"',
        '"Email"',
        '"Phone"',
        '"People affected"',
        '"Raised on"',
        '"Target"',
        '"Within SLA"',
        '"Closed by"',
        '"Latest update"',
      ].every(h => csvHead.includes(h)),
    csvHead.slice(0, 300),
  );
  const csvRows = t => t.replace(/^\ufeff/, '').split('\r\n').length - 1;
  const listAll = (await api('/tickets?status=all', { token: T.asha })).data.length,
    listOpen = (await api('/tickets?status=open', { token: T.asha })).data.length;
  const csvOpen = await (await api('/tickets.csv?status=open', { token: T.asha, raw: true })).text();
  check(
    'CSV follows the filter: All tab = all rows, Open tab = only open rows',
    csvRows(csvText) === listAll &&
      csvRows(csvOpen) === listOpen &&
      listOpen < listAll &&
      !/"Closed"/.test(
        csvOpen
          .split('\r\n')
          .slice(1)
          .map(l => l.split('","')[6])
          .join(),
      ),
    `${csvRows(csvText)}/${listAll} ${csvRows(csvOpen)}/${listOpen}`,
  );
  const csvSearch = await (await api('/tickets.csv?status=all&q=generator', { token: T.asha, raw: true })).text();
  check('CSV follows the search too', csvRows(csvSearch) === 1 && csvSearch.includes('Need a van for the generator'));
}
