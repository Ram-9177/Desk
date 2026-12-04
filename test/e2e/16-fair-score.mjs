// End-to-end tests, part of test/e2e.mjs (run with npm test): fair score.
import { T, api, check, fails, login, ok, q, sec } from './core.mjs';

export async function steps() {
  sec('Fair Score: busy and quiet teams ranked on equal terms');
  {
    const A = { token: T.sa, tenant: (await q("SELECT id FROM tenants WHERE slug='alpha'"))[0].id },
      tid = A.tenant;
    const mk = async (name, email) => (await ok(`provider ${name}`, '/users', { ...A, method: 'POST', body: { name, email, role: 'provider' } })).id;
    const [p1, p2, p3, p4, p5] = [
      await mk('Busy One', 'busy1@fair.example.com'),
      await mk('Busy Two', 'busy2@fair.example.com'),
      await mk('Quiet One', 'quiet1@fair.example.com'),
      await mk('Quiet Two', 'quiet2@fair.example.com'),
      await mk('New One', 'new1@fair.example.com'),
    ];
    const busy = await ok('a busy team with long jobs', '/services', {
      ...A,
      method: 'POST',
      body: { code: 'BUSYX', name: 'Busy Maintenance', form_schema: { form_type: 'general', fields: [] } },
    });
    const quiet = await ok('a quiet team with quick jobs', '/services', {
      ...A,
      method: 'POST',
      body: { code: 'QUIETX', name: 'Quiet Exams', form_schema: { form_type: 'general', fields: [] } },
    });
    const third = await ok('a third team', '/services', {
      ...A,
      method: 'POST',
      body: { code: 'NEWX', name: 'New Team', form_schema: { form_type: 'general', fields: [] } },
    });
    await ok('busy members', `/services/${busy.id}/members`, { ...A, method: 'PUT', body: { user_ids: [p1, p2] } });
    await ok('new team member', `/services/${third.id}/members`, { ...A, method: 'PUT', body: { user_ids: [p5] } });
    await ok('quiet members', `/services/${quiet.id}/members`, { ...A, method: 'PUT', body: { user_ids: [p3, p4] } });
    const { calendar, addWorking, dateStart } = await import('../../src/lib/sla.js'),
      tnr = (await q('SELECT * FROM tenants WHERE id=?', tid))[0],
      cal = calendar(tnr);
    let day = null;
    for (let b = 12; b < 30 && !day; b++) {
      const d = new Date(Date.now() - b * 864e5).toISOString().slice(0, 10);
      if (cal.days.has(new Date(d + 'T00:00:00Z').getUTCDay())) day = d;
    }
    const start = addWorking(cal, dateStart(cal.tz, day), 0);
    let seq = 0;
    // close n tickets for a provider, each taking `work` working minutes (all within their SLA)
    const closeN = async (svc, who, n, work) => {
      for (let i = 0; i < n; i++) {
        seq++;
        const t = await ok(`ticket ${seq}`, '/tickets', {
          ...A,
          method: 'POST',
          body: {
            channel: 'walk_in',
            service_id: svc,
            name: 'Fair ' + seq,
            email: `fair${seq}@fair.example.com`,
            phone: '90000' + String(10000 + seq),
            requestor_type: 'staff',
            subject: 'Fair job ' + seq,
            description: 'x',
            location: 'Room ' + seq,
          },
        });
        const closed = addWorking(cal, start, work);
        await q(
          "UPDATE tickets SET status='closed', closed_by=?, created_at=?, lands_at=NULL, closed_at=?, due_at=?, held_minutes=0, priority='medium' WHERE id=?",
          who,
          start,
          closed,
          addWorking(cal, closed, 60),
          t.id,
        );
      }
    };
    await closeN(busy.id, p1, 10, 600);
    await closeN(busy.id, p2, 10, 900);
    await closeN(quiet.id, p3, 6, 30);
    await closeN(quiet.id, p4, 6, 60);
    await closeN(third.id, p5, 2, 600);
    const f = (await api('/fair', A)).data,
      row = id => f.rows.find(x => x.id === id),
      order = f.rows.filter(x => [p1, p2, p3, p4].includes(x.id)).map(x => x.id);
    check(
      'each ticket is measured against its own team’s usual time (busy 12.5 h, quiet 45 min)',
      row(p1).team_typical_hours === 12.5 && row(p3).team_typical_hours === 0.8 && row(p1).team === 'Busy Maintenance' && row(p3).team === 'Quiet Exams',
      JSON.stringify([row(p1), row(p3)]),
    );
    check(
      'the quick provider of the quiet team (6 tickets, 3 work-hours) ranks with the best of the busy team (10 tickets, 100 work-hours)',
      order.join() === [p3, p1, p2, p4].join(),
      JSON.stringify(f.rows.filter(x => [p1, p2, p3, p4].includes(x.id)).map(x => [x.name, x.score, x.parts])),
    );
    check(
      'the math: Quiet One 78.9 = 0.4×68.2 pace + 0.3×100 on time + 0.15×100 done right + 0.15×44.4 load',
      row(p3).score === 78.9 && row(p3).parts.pace === 68 && row(p3).parts.load === 44 && row(p1).score === 78.3,
      JSON.stringify([row(p3), row(p1)]),
    );
    check('too few tickets: listed as not ranked yet', row(p5).eligible === false && row(p5).rank === undefined && row(p5).tickets === 2);
    await fails(
      'a provider can’t change the Fair Score settings',
      '/fair',
      { token: (await login('busy1@fair.example.com', (await q('SELECT 1'))[0] && 'x')) || T.pavan, method: 'PUT', body: { min_tickets: 1 } },
      403,
    );
    await fails('weights must be 0–100', '/fair', { ...A, method: 'PUT', body: { weights: { pace: 150 } } }, 400);
    await ok('admin lowers the minimum to 2', '/fair', { ...A, method: 'PUT', body: { min_tickets: 2 } });
    check('…then the new provider is ranked too', (await api('/fair', A)).data.rows.find(x => x.id === p5).eligible === true);
    await ok('(back to 5)', '/fair', { ...A, method: 'PUT', body: { min_tickets: 5 } });
    // --- rules the independent audit found unfair ---
    const board = async () => {
      await ok('(the board is worked out afresh)', '/fair', { ...A, method: 'PUT', body: { min_tickets: 5 } });
      const d = (await api('/fair', A)).data;
      return id => d.rows.find(x => x.id === id);
    };
    const mkT = async (svc, n) =>
      (
        await ok(`ticket “${n}”`, '/tickets', {
          ...A,
          method: 'POST',
          body: {
            channel: 'walk_in',
            service_id: svc,
            name: n,
            email: `${n.toLowerCase().replace(/\W/g, '')}@fair.example.com`,
            phone: '9000012345',
            requestor_type: 'staff',
            subject: n,
            description: 'x',
            location: 'Room ' + n,
          },
        })
      ).id;
    const soon = () => new Date(Date.now() + 1000).toISOString();
    // a ticket that waited with another team
    let b0 = await board(),
      h3 = b0(p3).hours,
      n3 = b0(p3).tickets;
    const tr = await mkT(busy.id, 'Moved job');
    await q('UPDATE tickets SET created_at=?, due_at=? WHERE id=?', start, addWorking(cal, start, 480), tr); // it sat with the busy team for 12 days or more
    await ok('a ticket that waited with one team is moved to another', `/tickets/${tr}/transfer`, {
      ...A,
      method: 'POST',
      body: { service_id: quiet.id, note: 'This is an exam matter.', approved: true },
    });
    await q("UPDATE tickets SET status='closed', closed_by=?, closed_at=? WHERE id=?", p3, soon(), tr);
    let b1 = await board();
    check(
      '…the days with the old team are not charged to whoever closes it in the new one',
      b1(p3).tickets === n3 + 1 && b1(p3).hours - h3 <= 0.1,
      `${h3} → ${b1(p3).hours} work hours`,
    );
    // a ticket that sat closed and was reopened
    const ro = await mkT(quiet.id, 'Reopened job'),
      roNo = (await q('SELECT ticket_no FROM tickets WHERE id=?', ro))[0].ticket_no,
      two = Date.now() - 2 * 864e5;
    await q(
      "UPDATE tickets SET status='closed', closed_by=?, created_at=?, closed_at=?, due_at=? WHERE id=?",
      p3,
      new Date(two - 30 * 60e3).toISOString(),
      new Date(two).toISOString(),
      new Date(two + 3600e3).toISOString(),
      ro,
    );
    b0 = await board();
    h3 = b0(p3).hours;
    const miss3 = b0(p3).reopens_holds;
    await ok('the requester asks to reopen a ticket closed two days ago', `/public/alpha/tickets/${roNo}/reopen`, {
      method: 'POST',
      body: { reason: 'It broke again.' },
    });
    await fails(
      'with that request waiting, staff cannot reopen it by a plain status change (that skipped the “done right” mark)',
      `/tickets/${ro}/status`,
      { ...A, method: 'POST', body: { to: 'open', note: 'reopening', is_internal: true } },
      409,
      'asked to reopen',
    );
    await ok('it is accepted', `/tickets/${ro}/reopen-request`, {
      ...A,
      method: 'POST',
      body: { decision: 'accept', note: 'We will look again.', approved: true },
    });
    await q("UPDATE tickets SET status='closed', closed_by=?, closed_at=? WHERE id=?", p3, soon(), ro);
    b1 = await board();
    check(
      '…the days it sat closed are not counted as work; the reopen itself is counted once, under Done right',
      b1(p3).hours <= h3 + 0.1 && b1(p3).reopens_holds === miss3 + 1,
      `${h3} → ${b1(p3).hours} work hours, ${miss3} → ${b1(p3).reopens_holds} misses`,
    );
    // a job done in the evening
    const nt = await mkT(quiet.id, 'Night job'),
      nine = new Date(Date.parse(dateStart(cal.tz, day)) + 21 * 3600e3).toISOString(); // 9 pm that day
    b0 = await board();
    h3 = b0(p3).hours;
    await q(
      "UPDATE tickets SET status='closed', closed_by=?, created_at=?, closed_at=?, due_at=? WHERE id=?",
      p3,
      nine,
      new Date(Date.parse(nine) + 30 * 60e3).toISOString(),
      addWorking(cal, nine, 60),
      nt,
    );
    b1 = await board();
    check(
      'a 30-minute job done at 9 in the evening counts 30 minutes (it used to count 1)',
      Math.abs(b1(p3).hours - h3 - 0.5) < 0.05,
      `${h3} → ${b1(p3).hours} work hours`,
    );
    // tickets someone raises and closes themselves
    const rp = await ok('(Quiet Two gets a password)', `/users/${p4}/reset-password`, { ...A, method: 'POST' });
    let t4 = await login('quiet2@fair.example.com', rp.temp_password);
    await ok('(and chooses their own)', '/me/password', { token: t4, method: 'POST', body: { current: rp.temp_password, password: 'Quiet#Two2026' } });
    t4 = await login('quiet2@fair.example.com', 'Quiet#Two2026');
    b0 = await board();
    const was = { n4: b0(p4).tickets, pace4: b0(p4).pace, pace3: b0(p3).pace, usual3: b0(p3).team_typical_hours };
    for (let i = 0; i < 6; i++) {
      const own = await ok('Quiet Two raises an internal ticket for the own team', '/tickets', {
        token: t4,
        method: 'POST',
        body: { channel: 'internal', service_id: quiet.id, name: 'Quiet Two', email: 'quiet2@fair.example.com', subject: 'Own job ' + i, description: 'x' },
      });
      await ok('…and closes it at once', `/tickets/${own.id}/status`, { token: t4, method: 'POST', body: { to: 'closed', note: 'Done.', approved: true } });
    }
    b1 = await board();
    check(
      '…six of them change nothing on the board: not their own place, not their colleagues’',
      b1(p4).tickets === was.n4 && b1(p4).pace === was.pace4 && b1(p3).pace === was.pace3 && b1(p3).team_typical_hours === was.usual3,
      JSON.stringify([was, { n4: b1(p4).tickets, pace4: b1(p4).pace, pace3: b1(p3).pace, usual3: b1(p3).team_typical_hours }]),
    );
    const wk = await ok('a walk-in they log at the counter', '/tickets', {
      token: t4,
      method: 'POST',
      body: {
        channel: 'walk_in',
        service_id: quiet.id,
        name: 'Walker',
        email: 'walker@fair.example.com',
        phone: '9000012346',
        requestor_type: 'staff',
        subject: 'Counter job',
        description: 'x',
        location: 'Counter',
      },
    });
    await ok('…and close at once', `/tickets/${wk.id}/status`, {
      token: t4,
      method: 'POST',
      body: { to: 'closed', note: 'Done at the counter.', approved: true },
    });
    b1 = await board();
    check(
      '…counts as their ticket, but not in Pace or in the team’s usual time',
      b1(p4).tickets === was.n4 + 1 && b1(p4).pace === was.pace4 && b1(p3).team_typical_hours === was.usual3,
      JSON.stringify([b1(p4).tickets, b1(p4).pace, b1(p3).team_typical_hours]),
    );
    check(
      'the real share closed on time is given with the score',
      b1(p3).on_time_of >= 6 && b1(p3).on_time_count <= b1(p3).on_time_of && b1(p3).on_time_count >= 6,
      JSON.stringify([b1(p3).on_time_count, b1(p3).on_time_of]),
    );
    // someone in two teams; equal scores
    const p6 = await mk('Both Teams', 'both@fair.example.com');
    await ok('(a person in two teams)', `/services/${busy.id}/members`, { ...A, method: 'PUT', body: { user_ids: [p1, p2, p6] } });
    await ok('(…the second)', `/services/${quiet.id}/members`, { ...A, method: 'PUT', body: { user_ids: [p3, p4, p6] } });
    const [w1, w2] = [await mk('Twin A', 'twina@fair.example.com'), await mk('Twin B', 'twinb@fair.example.com')];
    const twin = await ok('a team of two who do the same work', '/services', {
      ...A,
      method: 'POST',
      body: { code: 'TWINX', name: 'Twin Team', form_schema: { form_type: 'general', fields: [] } },
    });
    await ok('(its members)', `/services/${twin.id}/members`, { ...A, method: 'PUT', body: { user_ids: [w1, w2] } });
    await closeN(twin.id, w1, 5, 120);
    await closeN(twin.id, w2, 5, 120);
    b1 = await board();
    check(
      'someone in two teams with no closed ticket is listed under one team: its name and its id belong together',
      b1(p6).team === 'Busy Maintenance' && b1(p6).team_id === busy.id,
      JSON.stringify([b1(p6).team, b1(p6).team_id === busy.id]),
    );
    check(
      'equal scores share a place (both get the medal)',
      b1(w1).score === b1(w2).score && b1(w1).rank === b1(w2).rank && Number.isInteger(b1(w1).rank),
      JSON.stringify([b1(w1).score, b1(w1).rank, b1(w2).score, b1(w2).rank]),
    );
    // settings and targets
    await fails('an emptied weight is refused, not saved as 0', '/fair', { ...A, method: 'PUT', body: { weights: { pace: '' } } }, 400, 'whole number');
    await fails('weights are the four named numbers', '/fair', { ...A, method: 'PUT', body: { weights: 'junk' } }, 400);
    await fails('a setting the board does not have is refused, not ignored', '/fair', { ...A, method: 'PUT', body: { k: 0 } }, 400, 'Not a Fair Score setting');
    await fails(
      'the usual time must look back at least as far as the ranking window',
      '/fair',
      { ...A, method: 'PUT', body: { window_days: 90, baseline_days: 14 } },
      400,
      'look back',
    );
    const od = await mkT(quiet.id, 'Late job'),
      past = new Date(Date.now() - 3600e3).toISOString();
    await q('UPDATE tickets SET due_at=?, priority=? WHERE id=?', past, 'high', od);
    await ok('the priority of a ticket that already missed its target is lowered', `/tickets/${od}/priority`, {
      ...A,
      method: 'POST',
      body: { priority: 'low' },
    });
    check(
      '…the missed target stays where it was (it used to move ahead, so the ticket closed “on time”)',
      (await q('SELECT due_at FROM tickets WHERE id=?', od))[0].due_at === past,
    );
    for (const id of [p6, w1, w2]) await ok('(the extra accounts are switched off)', `/users/${id}`, { ...A, method: 'PATCH', body: { is_active: 0 } });
    await ok('(the extra team is switched off)', `/services/${twin.id}`, { ...A, method: 'PATCH', body: { is_active: 0 } });
  }
}
