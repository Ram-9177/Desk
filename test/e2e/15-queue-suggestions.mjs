// End-to-end tests, part of test/e2e.mjs (run with npm test): queue suggestions.
import { T, api, check, fails, ids, ok, q, run, sec, sleep, start, stop, waitFor } from './core.mjs';
import { elecBody, raise } from './03-requestor.mjs';
import { act } from './04-provider.mjs';

export async function steps() {
  let r; // this part's own (it sets before it reads)
  sec('Team daily queue, provider phone and priority for requestors');
  {
    // its own block, so its names don't clash with the rest
    await stop();
    await start(); // fresh rate limits
    const A = { token: T.sa, tenant: (await q("SELECT id FROM tenants WHERE slug='alpha'"))[0].id },
      aid = A.tenant;
    const pavanId = (await q("SELECT id FROM users WHERE email='pavan@example.com'"))[0].id;
    await ok('Pavan has a mobile number', `/users/${pavanId}`, { ...A, method: 'PATCH', body: { phone: '9000055555' } });
    const { n: today } = (
      await q(
        "SELECT count(*)::int n FROM tickets WHERE service_id=? AND joined_into IS NULL AND (queue_day=(now() AT TIME ZONE 'Asia/Kolkata')::date OR (queue_day IS NULL AND created_date=(now() AT TIME ZONE 'Asia/Kolkata')::date))",
        ids.elec,
      )
    )[0];
    await ok('admin sets Electrical to take today’s tickets + 2 a day', `/services/${ids.elec}`, { ...A, method: 'PATCH', body: { daily_cap: today + 2 } });
    await fails('tickets a day must be a whole number', `/services/${ids.elec}`, { ...A, method: 'PATCH', body: { daily_cap: -3 } }, 400);
    check('the service shows its daily limit', (await api('/services', A)).data.find(x => x.id === ids.elec)?.daily_cap === today + 2);
    const qb = (n, type) =>
      raise('alpha', {
        ...elecBody(n, `${n.toLowerCase()}@queue.example.com`, { requestor_type: type }),
        form_data: { loc_block: 'Main block', loc_floor: '2nd floor', loc_room: `Q-${n}`, issue: 'Fan' },
      });
    const r1 = (await qb('Qa', 'student')).data,
      r2 = (await qb('Qb', 'faculty')).data,
      r3 = (await qb('Qc', 'student')).data,
      r4 = (await qb('Qd', 'faculty')).data;
    check('the first tickets within the limit land today, no queue number', r1?.ticket_no && !r1.queue && !r2.queue, JSON.stringify(r1));
    check(
      'past the limit: queue number 1 and 2, how many ahead, and the day it reaches the team',
      r3.queue?.queue_no === 1 && r3.queue.ahead === 0 && r4.queue?.queue_no === 2 && r4.queue.ahead === 1 && r4.queue.waiting === 2 && !!r4.queue.lands_on,
      JSON.stringify(r4.queue),
    );
    const t3 = (await q('SELECT * FROM tickets WHERE tenant_id=? AND ticket_no=?', aid, r3.ticket_no))[0];
    check(
      'a queued ticket waits for the next working day, its target counted from then',
      t3.queued === 1 && t3.queue_day > t3.created_date && t3.lands_at > t3.created_at && t3.due_at > t3.lands_at,
      JSON.stringify({ d: t3.queue_day, l: t3.lands_at, due: t3.due_at }),
    );
    check(
      'students never see the provider’s mobile number; others do',
      r1.providers.every(p => !('phone' in p)) && r2.providers.some(p => p.phone === '9000055555'),
      JSON.stringify([r1.providers, r2.providers]),
    );
    const pub1 = (await api(`/public/alpha/tickets/${r1.ticket_no}`)).data,
      pub2 = (await api(`/public/alpha/tickets/${r2.ticket_no}`)).data,
      pub3 = (await api(`/public/alpha/tickets/${r3.ticket_no}`)).data;
    check('ticket page: no phone for a student, phone for faculty', pub1.providers.every(p => !p.phone) && pub2.providers.some(p => p.phone === '9000055555'));
    check('ticket page never shows the priority to the requestor', !('priority' in pub1) && !('priority' in pub3));
    check('ticket page shows the queue number', pub3.queue?.queue_no === 1 && !pub1.queue);
    const mails = async (key, id) => q('SELECT recipient, html, text_body FROM notifications WHERE template_key=? AND ticket_id=?', key, id);
    const c3 = (await mails('created', t3.id))[0];
    check('the received email gives the queue number and the day', /Queue number: 1/.test(c3?.text_body) && /In queue/.test(c3.html), c3?.text_body);
    check('no new-ticket email to the providers while it waits', (await mails('new_ticket', t3.id)).length === 0);
    check(
      'requestor emails never show the priority; provider emails do',
      !/Priority/.test(c3.html) &&
        !/Priority/.test((await mails('created', (await q('SELECT id FROM tickets WHERE tenant_id=? AND ticket_no=?', aid, r1.ticket_no))[0].id))[0].html) &&
        /Priority/.test(
          (await mails('new_ticket', (await q('SELECT id FROM tickets WHERE tenant_id=? AND ticket_no=?', aid, r1.ticket_no))[0].id))[0]?.html || '',
        ),
    );
    const list = (await api('/tickets?status=all', { token: T.pavan })).data,
      inq = (await api('/tickets?status=queued', { token: T.pavan })).data;
    check(
      'the provider’s list holds only what landed; "In queue" holds the rest, in order',
      !list.some(x => x.ticket_no === r3.ticket_no) &&
        list.some(x => x.ticket_no === r1.ticket_no) &&
        inq.map(x => x.ticket_no).join() === [r3.ticket_no, r4.ticket_no].join(),
    );
    check('reports count the queue apart from open', (await api('/reports?days=1', { token: T.pavan })).data.counts.queued === 2);
    // the day comes: the queue lands at the start of working hours, the team and the requestor are emailed
    await run('UPDATE tickets SET lands_at=? WHERE id=?', new Date(Date.now() - 60e3).toISOString(), t3.id);
    await stop();
    await start(); // the release runs a few seconds after start
    const landed = await waitFor(async () => (await q('SELECT queued FROM tickets WHERE id=?', t3.id))[0].queued === 0, 9000);
    check('on its day the ticket reaches the team', landed && (await mails('new_ticket', t3.id)).some(m => m.recipient === 'pavan@example.com'));
    check('the requestor is told it reached the team', (await mails('queue_landed', t3.id)).length === 1);
    check('the one behind it moves up to number 1', (await api(`/public/alpha/tickets/${r4.ticket_no}`)).data.queue?.queue_no === 1);
    const t4 = (await q('SELECT id FROM tickets WHERE tenant_id=? AND ticket_no=?', aid, r4.ticket_no))[0];
    r = await act(t4.id, { to: 'in_progress', note: 'Taking it early' });
    check('a provider can take a queued ticket early', r.status === 200 && (await q('SELECT queued FROM tickets WHERE id=?', t4.id))[0].queued === 0);
    await ok('limit off again', `/services/${ids.elec}`, { ...A, method: 'PATCH', body: { daily_cap: '' } });

    // sub-teams: Maintenance → Plumbing, each with its own providers, escalation officers, limit and queue
    const latId = (await q("SELECT id FROM users WHERE email='lata@example.com'"))[0].id,
      ashaId = (await q("SELECT id FROM users WHERE email='asha@example.com'"))[0].id;
    const maint = await ok('main team Maintenance', '/services', {
      ...A,
      method: 'POST',
      body: { code: 'MAINT', name: 'Maintenance', form_schema: { form_type: 'general', fields: [] } },
    });
    await ok('Lata is Maintenance’s nodal officer', `/services/${maint.id}/members`, { ...A, method: 'PUT', body: { user_ids: [latId] } });
    const plumb = await ok('sub-team Plumbing with two escalation officers and 1 ticket a day', '/services', {
      ...A,
      method: 'POST',
      body: {
        code: 'PLUMB',
        name: 'Plumbing',
        parent_id: maint.id,
        daily_cap: 1,
        escalation_user_ids: [latId, ashaId],
        form_schema: { form_type: 'general', fields: [] },
      },
    });
    await ok('Plumbing’s providers', `/services/${plumb.id}/members`, { ...A, method: 'PUT', body: { user_ids: [pavanId] } });
    await fails('a sub-team cannot have sub-teams', '/services', { ...A, method: 'POST', body: { code: 'DEEP', name: 'Deep', parent_id: plumb.id } }, 400);
    const sv = (await api('/services', A)).data.find(x => x.id === plumb.id);
    check('the sub-team shows its main team and every escalation officer', sv.parent_id === maint.id && sv.escalation_users.length === 2);
    check(
      'the portal knows which team a sub-team belongs to',
      (await api('/public/alpha')).data.services.find(x => x.code === 'PLUMB')?.parent_id === maint.id,
    );
    const pr = n =>
      raise('alpha', {
        service_id: plumb.id,
        name: n,
        email: `${n.toLowerCase()}@plumb.example.com`,
        subject: 'Tap leaking ' + n,
        location: 'Washroom ' + n,
        requestor_type: 'staff',
      });
    const p1 = (await pr('Pa')).data,
      p2 = (await pr('Pb')).data;
    check('the sub-team has its own limit and queue', p1?.ticket_no && !p1.queue && p2?.queue?.queue_no === 1, JSON.stringify(p2));
    check(
      'the main team’s nodal officer sees the sub-team’s tickets',
      (await api('/tickets?status=all', { token: T.lata })).data.some(x => x.ticket_no === p1.ticket_no),
    );
    check(
      'the sub-team’s provider sees them too',
      (await api('/tickets?status=all', { token: T.pavan })).data.some(x => x.ticket_no === p1.ticket_no),
    );
    const pt = (await q('SELECT id FROM tickets WHERE tenant_id=? AND ticket_no=?', aid, p1.ticket_no))[0];
    await run('UPDATE tickets SET escalated_at=?, escalated_to=? WHERE id=?', new Date().toISOString(), latId, pt.id);
    await ok('admin changes Plumbing’s escalation officers to Asha only', `/services/${plumb.id}`, {
      ...A,
      method: 'PATCH',
      body: { escalation_user_ids: [ashaId] },
    });
    check(
      'the change is saved',
      (await api('/services', A)).data
        .find(x => x.id === plumb.id)
        .escalation_users.map(u => u.id)
        .join() === ashaId,
    );
    check(
      'open escalated tickets move to the new escalation officer, who is emailed',
      (await q('SELECT escalated_to FROM tickets WHERE id=?', pt.id))[0].escalated_to === ashaId &&
        (await q("SELECT 1 FROM notifications WHERE template_key='escalated' AND ticket_id=? AND recipient='asha@example.com'", pt.id)).length === 1,
    );
    // the team's own escalation time, and only its escalation officers are told
    const late = (await pr('Pc')).data,
      lt = (await q('SELECT id FROM tickets WHERE tenant_id=? AND ticket_no=?', aid, late.ticket_no))[0];
    await run('UPDATE tickets SET queued=0, due_at=? WHERE id=?', new Date(Date.now() - 60e3).toISOString(), lt.id); // missed its target a minute ago
    await ok('Plumbing escalates 200 working hours after the target', `/services/${plumb.id}`, { ...A, method: 'PATCH', body: { escalate_after_hours: 200 } });
    await stop();
    await start();
    await sleep(5000);
    check('not escalated before the team’s time is up', !(await q('SELECT escalated_at FROM tickets WHERE id=?', lt.id))[0].escalated_at);
    await ok('Plumbing escalates the moment the target is missed', `/services/${plumb.id}`, { ...A, method: 'PATCH', body: { escalate_after_hours: 0 } });
    await stop();
    await start();
    const escd = await waitFor(async () => (await q('SELECT escalated_to FROM tickets WHERE id=? AND escalated_at IS NOT NULL', lt.id))[0], 9000);
    const em = (
      (await waitFor(async () => {
        const r = await q("SELECT recipient FROM notifications WHERE template_key='escalated' AND ticket_id=?", lt.id);
        return r.length ? r : null;
      }, 5000)) || []
    ).map(r => r.recipient);
    check('on time it escalates to the chosen officer', escd?.escalated_to === ashaId, JSON.stringify(escd));
    check('only the escalation officer is emailed, not the team’s providers', em.length === 1 && em[0] === 'asha@example.com', JSON.stringify(em));
  }

  sec('Suggestion box and team SLA');
  {
    const A = { token: T.sa, tenant: (await q("SELECT id FROM tenants WHERE slug='alpha'"))[0].id };
    await stop();
    await start();
    const sg = await api('/public/alpha/tickets', {
      method: 'POST',
      body: {
        kind: 'suggestion',
        service_id: ids.elec,
        name: 'Sia',
        email: 'sia@sugg.example.com',
        phone: '9000066666',
        requestor_type: 'faculty',
        identifier: 'FAC9',
        department: 'Physio',
        subject: 'Motion-sensor lights in corridors',
        description: 'Lights stay on all night; sensors would save power.',
        form_data: { loc_block: '', issue: '' },
      },
    });
    const st_ = (await q('SELECT * FROM tickets WHERE ticket_no=? AND tenant_id=?', sg.data?.ticket_no, A.tenant))[0];
    check(
      'a suggestion goes through the same form: no location or service questions needed',
      sg.status === 200 && sg.data.kind === 'suggestion',
      JSON.stringify(sg.error || sg.data),
    );
    check('it has no target time, low priority, and never counts as overdue', st_.kind === 'suggestion' && st_.due_at === null && st_.priority === 'low');
    check(
      'a suggestion needs words',
      (
        await api('/public/alpha/tickets', {
          method: 'POST',
          body: {
            kind: 'suggestion',
            service_id: ids.elec,
            name: 'Sia',
            email: 'sia2@sugg.example.com',
            phone: '9000066667',
            requestor_type: 'faculty',
            identifier: 'F',
            department: 'D',
            subject: 'x',
          },
        })
      ).status === 400,
    );
    check(
      'the provider sees it under Suggestions, with the requester type',
      (await api('/tickets?status=suggestions', { token: T.pavan })).data.some(t => t.id === st_.id && t.requestor_type === 'faculty'),
    );
    const sd = (await api(`/tickets/${st_.id}`, { token: T.pavan })).data;
    check('its page has no SLA clock', sd.kind === 'suggestion' && sd.sla_left_min === null);
    check(
      'the received email says the team will read it (no target)',
      (await q("SELECT body, html FROM notifications WHERE template_key='created' AND ticket_id=?", st_.id))[0]?.html.includes('will read your suggestion'),
    );
    await ok('priority can still change, without a target', `/tickets/${st_.id}/priority`, { token: T.pavan, method: 'POST', body: { priority: 'high' } });
    check('still no target after that', (await q('SELECT due_at FROM tickets WHERE id=?', st_.id))[0].due_at === null);
    const cl = await api(`/tickets/${st_.id}/status`, { token: T.pavan, method: 'POST', body: { to: 'closed', note: 'Added to next year’s plan' } });
    check('closing a suggestion gives no SLA points', cl.status === 200 && cl.data.points === undefined);
    // team SLA: a sub-team without its own targets uses its main team's
    const main = await ok('main team with its own SLA', '/services', {
      ...A,
      method: 'POST',
      body: { code: 'CIVIL', name: 'Civil works', sla: { critical: 2, high: 4, medium: 6, low: 12 }, form_schema: { form_type: 'general', fields: [] } },
    });
    const sub = await ok('sub-team with none', '/services', {
      ...A,
      method: 'POST',
      body: { code: 'PAINT', name: 'Painting', parent_id: main.id, form_schema: { form_type: 'general', fields: [] } },
    });
    check('the team’s SLA is saved', (await api('/services', A)).data.find(x => x.id === main.id)?.sla.medium === 6);
    const pt = await api('/public/alpha/tickets', {
      method: 'POST',
      body: {
        service_id: sub.id,
        name: 'Pi',
        email: 'pi@sla.example.com',
        phone: '9000077771',
        requestor_type: 'staff',
        identifier: 'S1',
        department: 'Admin',
        subject: 'Wall paint peeling',
        location: 'Block C',
      },
    });
    const pr_ = (await q('SELECT created_at, due_at FROM tickets WHERE ticket_no=? AND tenant_id=?', pt.data.ticket_no, A.tenant))[0];
    const { calendar, workingBetween } = await import('../../src/lib/sla.js'),
      tnr = (await q('SELECT * FROM tenants WHERE id=?', A.tenant))[0];
    check(
      'a sub-team ticket uses its main team’s target (6 working hours, not the campus 8)',
      workingBetween(calendar(tnr), pr_.created_at, pr_.due_at) === 6 * 60,
      JSON.stringify(pr_),
    );
    // deactivate and delete a service
    await fails('a team with tickets cannot be deleted', `/services/${ids.elec}`, { ...A, method: 'DELETE' }, 409, 'deactivate it instead');
    await fails('a main team with sub-teams cannot be deleted', `/services/${main.id}`, { ...A, method: 'DELETE' }, 409, 'sub-teams');
    const tmp = await ok('a new unused service', '/services', {
      ...A,
      method: 'POST',
      body: { code: 'TMPX', name: 'Temp service', form_schema: { form_type: 'general', fields: [] } },
    });
    await ok('…with a provider', `/services/${tmp.id}/members`, {
      ...A,
      method: 'PUT',
      body: { user_ids: [(await q("SELECT id FROM users WHERE email LIKE 'pavan%'"))[0].id] },
    });
    await ok('deactivate it', `/services/${tmp.id}`, { ...A, method: 'PATCH', body: { is_active: 0 } });
    check('a deactivated service leaves the portal', !(await api('/public/alpha')).data.services.some(x => x.id === tmp.id));
    await fails('a provider cannot delete a service', `/services/${tmp.id}`, { token: T.pavan, method: 'DELETE' }, 403);
    await ok('an admin deletes the unused service', `/services/${tmp.id}`, { ...A, method: 'DELETE' });
    check(
      'it is gone, with its providers list',
      !(await api('/services', A)).data.some(x => x.id === tmp.id) && !(await q('SELECT 1 FROM service_members WHERE service_id=?', tmp.id)).length,
    );
  }
}
