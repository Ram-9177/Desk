// End-to-end tests, part of test/e2e.mjs (run with npm test): escalation.
import { SUPER, T, api, check, ids, mailsFor, ok, q, run, sec, sleep, start, stop } from './core.mjs';
import { elecBody, raise } from './03-requestor.mjs';
import { A, alpha, lata, sla } from './02-super-admin.mjs';
import { act, wi } from './04-provider.mjs';

export async function steps() {
  let r; // this part's own (it sets before it reads)
  // ======================= E. escalation =======================
  sec('Escalation');
  r = await raise('alpha', elecBody('Esc', 'r6@example.com'));
  const noA = r.data.ticket_no;
  ids.tA = (await q('SELECT id FROM tickets WHERE ticket_no=? AND tenant_id=?', noA, alpha.id))[0].id;
  r = await raise('alpha', elecBody('Esh', 'r7@example.com'));
  const noB = r.data.ticket_no;
  ids.tB = (await q('SELECT id FROM tickets WHERE ticket_no=? AND tenant_id=?', noB, alpha.id))[0].id;
  await act(ids.tB, { to: 'hold', note: 'Waiting', hold_reason: 'parts' });
  check('Lata does not see them before escalation', !(await api('/tickets?status=all', { token: T.lata })).data.some(t => [noA, noB].includes(t.ticket_no)));
  const past = new Date(Date.now() - 2 * 3600e3).toISOString();
  await run('UPDATE tickets SET due_at=? WHERE id=?', past, ids.tA);
  await run('UPDATE tickets SET hold_due_at=? WHERE id=?', past, ids.tB);
  await ok('rule: escalate 1 day after the target', '/sla', { ...A, method: 'PUT', body: { ...sla, work_days: sla.work_days, escalate_after_days: 1 } });
  await stop();
  await start();
  await sleep(4500); // the escalation check runs a few seconds after start
  check(
    '2 hours overdue with a 1-day rule: not escalated',
    (await q('SELECT escalated_at FROM tickets WHERE id IN (?,?)', ids.tA, ids.tB)).every(t => !t.escalated_at),
  );
  // a campus with no campus admin and no escalation person: escalation goes to the super admin
  const gamma = await ok('create campus GAMMA with no campus admin', '/tenants', {
    method: 'POST',
    token: T.sa,
    body: { code: 'GAMMA', name: 'Gamma Campus', slug: 'gamma' },
  });
  const G = { token: T.sa, tenant: gamma.id };
  const gu = await ok('add a provider', '/users', { ...G, method: 'POST', body: { name: 'Gita Provider', email: 'gita@example.com', role: 'provider' } });
  const gs = await ok('add a service without an escalation person', '/services', {
    ...G,
    method: 'POST',
    body: { code: 'GHELP', name: 'Help', form_schema: { form_type: 'general', fields: [] } },
  });
  await ok('assign the provider', `/services/${gs.id}/members`, { ...G, method: 'PUT', body: { user_ids: [gu.id] } });
  r = await raise('gamma', { service_id: gs.id, name: 'Gus', email: 'g1@example.com', subject: 'Need help', location: 'Office' });
  const idG = (await q('SELECT id FROM tickets WHERE tenant_id=? AND ticket_no=?', gamma.id, r.data.ticket_no))[0].id;
  await run('UPDATE tickets SET due_at=? WHERE id=?', past, idG);
  await ok('rule: escalate as soon as the target is missed', '/sla', { ...A, method: 'PUT', body: { ...sla, escalate_after_days: 0 } });
  await stop();
  await start();
  await sleep(4500);
  const esc = await q('SELECT escalated_at, escalated_to FROM tickets WHERE id IN (?,?)', ids.tA, ids.tB);
  check(
    'overdue ticket and overdue hold both escalated to Lata',
    esc.every(t => t.escalated_at && t.escalated_to === lata.id),
  );
  const superId = (await q("SELECT id FROM users WHERE role='super_admin'"))[0].id,
    eg = (await q('SELECT escalated_to FROM tickets WHERE id=?', idG))[0];
  check('no escalation person and no campus admin: escalated to the super admin', eg.escalated_to === superId);
  check(
    'super admin is emailed and sees it as escalated',
    (await q("SELECT count(*) n FROM notifications WHERE template_key='escalated' AND recipient=?", SUPER.email))[0].n >= 1 &&
      (await api('/tickets?status=escalated', { token: T.sa, tenant: gamma.id })).data.some(t => t.id === idG),
  );
  const lq = await ok('Lata’s Escalated tab', '/tickets?status=escalated', { token: T.lata });
  check('escalated tickets appear in her queue, marked', lq.length === 2 && lq.every(t => t.escalated_name === 'Lata Lead'));
  const ld = await ok('Lata opens the escalated ticket', `/tickets/${ids.tA}`, { token: T.lata });
  check('workspace shows the escalation and the timeline entry', ld.escalated_name === 'Lata Lead' && ld.events.some(e => e.event_type === 'escalated'));
  check('Lata’s home tiles count it', (await api('/reports?days=7', { token: T.lata })).data.counts.open >= 1);
  const mA = await mailsFor(noA);
  check(
    'escalation emails: only the escalation person (not the provider), and the requestor acknowledgement',
    mA.some(m => m.k === 'escalated' && m.recipient === 'lata@example.com') &&
      !mA.some(m => m.k === 'escalated' && m.recipient === 'pavan@example.com') &&
      mA.some(m => m.k === 'escalated_requestor' && m.recipient === 'r6@example.com'),
  );
  check(
    'requestor timeline says who it went to',
    (await api(`/public/alpha/tickets/${noA}`)).data.events.some(e => e.event_type === 'escalated' && e.to_value === 'Lata Lead'),
  );
  r = await act(ids.tA, { to: 'closed', note: 'Fixed by the lead' }, T.lata);
  check('escalation person can close it', r.status === 200);
  await ok('requestor asks to reopen it', `/public/alpha/tickets/${noA}/reopen`, { method: 'POST', body: { reason: 'Still broken' } });
  check(
    'only the provider who closed it (or an admin) decides',
    (await api(`/tickets/${ids.tA}/reopen-request`, { token: T.pavan, method: 'POST', body: { decision: 'accept', note: 'x' } })).status === 403,
  );
  await ok('the lead who closed it declines first', `/tickets/${ids.tA}/reopen-request`, {
    token: T.lata,
    method: 'POST',
    body: { decision: 'decline', note: 'Please check the switch first' },
  });
  const dec = (await api(`/public/alpha/tickets/${noA}`)).data;
  check(
    'declined: stays closed, the requester sees why and is emailed',
    dec.status === 'closed' &&
      !dec.reopen_request &&
      dec.events.some(e => e.event_type === 'reopen_declined' && /switch/.test(e.body)) &&
      (await mailsFor(noA)).some(m => m.k === 'reopen_declined'),
  );
  await ok('the requester asks again', `/public/alpha/tickets/${noA}/reopen`, { method: 'POST', body: { reason: 'Checked the switch, still broken' } });
  await ok('this time the lead accepts', `/tickets/${ids.tA}/reopen-request`, {
    token: T.lata,
    method: 'POST',
    body: { decision: 'accept', note: 'Reopening' },
  });
  check('reopen clears the escalation', !(await q('SELECT escalated_at FROM tickets WHERE id=?', ids.tA))[0].escalated_at);
  await run('UPDATE tickets SET due_at=? WHERE id=?', past, wi.id); // make the walk-in ticket overdue
  const att = await ok('attention list', '/attention', { token: T.asha });
  check(
    'attention: no-provider service, escalated and overdue lists',
    att.no_provider.some(s => s.code === 'TRANS') && att.escalated.some(t => t.ticket_no === noB) && att.overdue.length >= 1,
  );
}
