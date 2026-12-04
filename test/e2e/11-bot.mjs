// End-to-end tests, part of test/e2e.mjs (run with npm test): bot.
import { T, api, check, q, sec } from './core.mjs';
import { alpha } from './02-super-admin.mjs';

export async function steps() {
  sec('ONE Desk Bot (answers from the app, by who is asking)');
  {
    const pb = q => api('/public/alpha/bot', { method: 'POST', body: { q } }),
      sb = (q, token) => api('/bot', { method: 'POST', token, body: { q } });
    let b = (await pb('hi')).data;
    check('requestor: a greeting with quick choices', /ONE Desk Bot/.test(b.text) && b.chips.includes('Track my ticket'));
    b = (await pb('status of ticket 0001')).data;
    check(
      'requestor: a ticket number gives its status, team and a link',
      /Ticket 0001 is/.test(b.text) && /Electrical/.test(b.text) && b.items[0].href === '#/d/alpha/track?no=0001' && !/r1@example\.com|Ria/.test(b.text),
      b.text,
    );
    check('requestor: no personal details of others (no requestor name or email)', !/@example\.com/.test(JSON.stringify(b)));
    check('requestor: by the number alone the bot gives no place and none of the replies', !/Room 214|Main block|Latest update/.test(b.text), b.text);
    b = (await pb('how do I raise a complaint?')).data;
    check('requestor: how to raise, with links to the form and the guide', /To raise a ticket/.test(b.text) && b.items.some(x => x.href === '#/d/alpha/raise'));
    b = (await pb('which teams can help')).data;
    check(
      'requestor: the campus teams, each linking to its form',
      b.items.some(x => x.href === '#/d/alpha/raise/ELEC'),
    );
    check('requestor: the daily limit from the campus settings', /5 tickets a day \(faculty 9/.test((await pb('daily limit')).data.text));
    check('requestor: an unknown ticket is said plainly', /couldn't find ticket 9999/.test((await pb('9999')).data.text));
    b = (await sb('overdue', T.pavan)).data;
    check(
      'provider: overdue lists only tickets in their services',
      b.items.every(x => /Electrical/.test(x.sub)),
      JSON.stringify(b.items.slice(0, 2)),
    );
    b = (await sb('my open tickets', T.pavan)).data;
    check('provider: open tickets, most urgent first, linking to each', /open ticket/.test(b.text) && b.items.every(x => x.href.startsWith('#/c/t/')));
    const examNo = (
      await q("SELECT t.ticket_no FROM tickets t JOIN services s ON s.id=t.service_id WHERE s.code='EXAM' AND t.tenant_id=? LIMIT 1", alpha.id)
    )[0]?.ticket_no;
    b = (await sb(`ticket ${examNo}`, T.pavan)).data;
    check("provider: another team's ticket is not shown", !!examNo && /not in your services/.test(b.text), b.text);
    check('provider: admin questions are for admins', /for admins/.test((await sb('services with no provider', T.pavan)).data.text));
    {
      const fp = (await api('/fair', { token: T.pavan })).data,
        fa = (await api('/fair', { token: T.asha })).data;
      check(
        'departments are ranked too, with points and the same four parts',
        Array.isArray(fp.departments) &&
          fp.departments.length > 0 &&
          fp.departments.every(d => typeof d.points === 'number' && ['pace', 'on_time', 'done_right', 'load'].every(k => typeof d.parts[k] === 'number')),
        JSON.stringify(fp.departments?.[0]),
      );
      check(
        'a provider sees the department ranking but not who is in each team',
        fp.departments.every(d => !('members' in d)),
      );
      check(
        "an admin sees each team's members and who is active",
        fa.departments.some(d => Array.isArray(d.members) && d.members.some(m => 'active' in m && 'closed' in m)),
      );
      check(
        'inside a team, people are ranked 1, 2, 3 … by Fair Score (unranked last)',
        fa.departments.every(d =>
          (d.members || []).every((m, i, a) =>
            m.rank == null ? a.slice(i).every(x => x.rank == null) : m.rank === i + 1 && (i === 0 || a[i - 1].score >= m.score),
          ),
        ),
      );
    }
    check(
      'provider: own Fair Score (or how many tickets are still needed)',
      /Fair Score is [\d.]+ \(rank \d+\)|closed tickets in \d+ days to be ranked/.test((await sb('my points', T.pavan)).data.text),
    );
    b = (await sb(`ticket ${examNo}`, T.asha)).data;
    check('admin: any ticket of the campus', new RegExp(`#${examNo}`).test(b.text) && /Raised by/.test(b.text), b.text);
    check("admin: today's summary for the campus", /Today at Alpha Campus: \d+ raised/.test((await sb("today's summary", T.asha)).data.text));
    check(
      'admin: provider workload',
      (await sb('provider workload', T.asha)).data.items.some(x => /Pavan/.test(x.title)),
    );
    check('the bot needs a sign-in for staff answers', (await api('/bot', { method: 'POST', body: { q: 'overdue' } })).status === 401);
  }
}
