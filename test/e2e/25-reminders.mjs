// End-to-end tests, part of test/e2e.mjs (run with npm test): reminders.
import { T, api, check, fails, ids, ok, q, sec, start, stop } from './core.mjs';
import { elecBody, raise } from './03-requestor.mjs';

export async function steps() {
  sec('Remind me later (a provider’s reminder on a ticket)');
  {
    const tk = (
      await q(
        "SELECT id, status, due_at, ticket_no, subject FROM tickets WHERE service_id=? AND status IN ('open','in_progress') ORDER BY created_at LIMIT 1",
        ids.elec,
      )
    )[0];
    const r1 = await ok('a provider sets a reminder for a week', `/tickets/${tk.id}/reminders`, {
      token: T.pavan,
      method: 'POST',
      body: { in: 'week', note: 'Check the new bulb still works' },
    });
    check('it lands about 7 days ahead', Math.abs(new Date(r1.remind_at) - Date.now() - 7 * 864e5) < 120e3);
    await fails('a reminder needs a note', `/tickets/${tk.id}/reminders`, { token: T.pavan, method: 'POST', body: { in: 'day', note: ' ' } }, 400);
    await fails(
      'a reminder must be in the future',
      `/tickets/${tk.id}/reminders`,
      { token: T.pavan, method: 'POST', body: { at: new Date(Date.now() - 3600e3).toISOString(), note: 'x' } },
      400,
    );
    await fails(
      'and within a year',
      `/tickets/${tk.id}/reminders`,
      { token: T.pavan, method: 'POST', body: { at: new Date(Date.now() + 400 * 864e5).toISOString(), note: 'x' } },
      400,
    );
    const at = new Date(Date.now() + 3 * 3600e3).toISOString();
    const r2 = await ok('or for a picked date and time', `/tickets/${tk.id}/reminders`, {
      token: T.pavan,
      method: 'POST',
      body: { at, note: 'Call the electrician' },
    });
    const after = (await q('SELECT status, due_at FROM tickets WHERE id=?', tk.id))[0];
    check('the ticket itself does not change', after.status === tk.status && after.due_at === tk.due_at);
    const tv = (await api(`/tickets/${tk.id}`, { token: T.pavan })).data;
    check('the ticket page lists my reminders, soonest first', tv.reminders.length === 2 && tv.reminders[0].id === r2.id);
    check(
      'the admin on the same ticket does not see them (they are mine)',
      (await api(`/tickets/${tk.id}`, { token: T.sa, tenant: (await q('SELECT tenant_id FROM tickets WHERE id=?', tk.id))[0].tenant_id })).data?.reminders
        ?.length === 0,
    );
    await fails(
      'someone without the ticket cannot set one',
      `/tickets/${tk.id}/reminders`,
      { token: T.bina, method: 'POST', body: { in: 'day', note: 'x' } },
      404,
    );
    // what is typed: only text for the note; a date and time without a zone is campus time
    await fails(
      'a note that is not text is refused (it used to answer 500)',
      `/tickets/${tk.id}/reminders`,
      { token: T.pavan, method: 'POST', body: { in: 'day', note: 12345 } },
      400,
    );
    await fails('…a list too', `/tickets/${tk.id}/reminders`, { token: T.pavan, method: 'POST', body: { in: 'day', note: ['a', 'b'] } }, 400);
    const d10 = new Date(Date.now() + 10 * 864e5).toISOString().slice(0, 10);
    const r3 = await ok('a date and time as typed in the box, with no time zone', `/tickets/${tk.id}/reminders`, {
      token: T.pavan,
      method: 'POST',
      body: { at: `${d10}T10:00`, note: 'Ten in the morning' },
    });
    check('…is campus time: 10:00 in India, whatever the device or the server is set to', r3.remind_at === `${d10}T04:30:00.000Z`, r3.remind_at);
    await ok('(that one is cleared)', `/reminders/${r3.id}/done`, { token: T.pavan, method: 'POST' });
    // a reminder on a ticket that then moves to a team its owner is not in
    const tidR = (await q('SELECT tenant_id FROM tickets WHERE id=?', tk.id))[0].tenant_id,
      mvR = await raise('alpha', elecBody('Remmove', 'remmove@example.com')),
      mvT = (await q('SELECT id FROM tickets WHERE ticket_no=? AND tenant_id=?', mvR.data?.ticket_no, tidR))[0].id;
    const away = (
      await q(
        "SELECT id FROM services s WHERE tenant_id=? AND is_active=1 AND parent_id IS NULL AND coalesce(form_schema::jsonb->>'form_type','')<>'food' AND id NOT IN (SELECT service_id FROM service_members WHERE user_id=(SELECT id FROM users WHERE email='pavan@example.com')) ORDER BY name LIMIT 1",
        tidR,
      )
    )[0].id;
    const r4 = await ok('a reminder on another ticket', `/tickets/${mvT}/reminders`, {
      token: T.pavan,
      method: 'POST',
      body: { in: 'day', note: 'Check the fan' },
    });
    await ok('…which is then moved to a team the provider is not in', `/tickets/${mvT}/transfer`, {
      token: T.pavan,
      method: 'POST',
      body: { service_id: away, note: 'This belongs to another team.', approved: true },
    });
    await q('UPDATE ticket_reminders SET remind_at=? WHERE id IN (?, ?)', new Date(Date.now() - 60e3).toISOString(), r2.id, r4.id);
    await stop();
    await start();
    await new Promise(r => setTimeout(r, 6500)); // the worker runs 5 s after start
    const mail = await q("SELECT recipient, subject, body, text_body FROM notifications WHERE template_key='reminder' AND ticket_id=?", tk.id);
    check(
      'when it comes due the provider is emailed once; the note is in the email, never in its subject (subjects show in the Email log)',
      mail.length === 1 &&
        mail[0].subject === `[${tk.ticket_no}] Reminder: ${tk.subject}` &&
        mail[0].body.includes('> Call the electrician') &&
        /Status: /.test(mail[0].text_body) &&
        !/We'll email you|You can reopen|ask to reopen/.test(mail[0].text_body),
      JSON.stringify(mail.map(m => [m.subject, m.text_body.slice(0, 300)])),
    );
    check(
      'a reminder on a ticket its owner can no longer open is not mailed, and leaves their list',
      (await q("SELECT 1 FROM notifications WHERE template_key='reminder' AND ticket_id=?", mvT)).length === 0 &&
        (await q('SELECT done_at FROM ticket_reminders WHERE id=?', r4.id))[0].done_at !== null &&
        !(await api('/reminders', { token: T.pavan })).data.due.some(m => m.id === r4.id),
    );
    const mine = (await api('/reminders', { token: T.pavan })).data;
    check(
      'it shows as due on Home; the week one is still upcoming',
      mine.due.length === 1 && mine.due[0].id === r2.id && mine.upcoming.some(m => m.id === r1.id),
    );
    await fails('only its owner can clear it', `/reminders/${r2.id}/done`, { token: T.lata, method: 'POST' }, 404);
    await ok('marking it done', `/reminders/${r2.id}/done`, { token: T.pavan, method: 'POST' });
    check('done reminders leave the list', (await api('/reminders', { token: T.pavan })).data.due.length === 0);
  }

  sec('Start-up and staff New ticket (18 Nov audit)');
  {
    const idx = (
      await q("SELECT indexname FROM pg_indexes WHERE indexname IN ('t_closed_by','att_ticket','att_key','nf_notice','ntf_ticket','ntf_queue')")
    ).map(r => r.indexname);
    check(
      "indexes for the look-ups that used to read whole tables (closed tickets, a ticket's files, a notice's files, the email queue)",
      idx.length === 6,
      idx.join(','),
    );
    const body = {
      channel: 'walk_in',
      service_id: ids.elec,
      name: 'Twice Sent',
      email: 'twice@example.com',
      subject: 'Sent twice on a slow line',
      idempotency_key: 'staff-idem-1',
      form_data: { loc_block: 'Main block', loc_floor: 'Ground floor', loc_room: 'Lobby', issue: 'Light' },
    };
    const a1 = await ok('staff New ticket sent once', '/tickets', { token: T.pavan, method: 'POST', body });
    const a2 = await ok('…and the same form again (a second tap)', '/tickets', { token: T.pavan, method: 'POST', body });
    check(
      'the same form sent twice makes one ticket',
      a1?.id && a1.id === a2?.id && (await q("SELECT count(*)::int n FROM tickets WHERE idempotency_key='staff-idem-1'"))[0].n === 1,
    );
    check(
      'the start-up lock on the tables is let go once they are up to date (a helper script is never kept waiting)',
      (await q("SELECT count(*)::int n FROM pg_locks WHERE locktype='advisory' AND objid=746100"))[0].n === 0,
    );
  }
}
