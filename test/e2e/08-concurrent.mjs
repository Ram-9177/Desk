// End-to-end tests, part of test/e2e.mjs (run with npm test): concurrent.
import { T, api, check, q, sec } from './core.mjs';
import { elecBody, raise } from './03-requestor.mjs';
import { alpha } from './02-super-admin.mjs';

export async function steps() {
  let r; // this part's own (it sets before it reads)
  // ======================= G2. concurrent requests =======================
  sec('Concurrent requests');
  r = await raise('alpha', elecBody('Race', 'race@example.com'));
  const idR = (await q('SELECT id FROM tickets WHERE ticket_no=? AND tenant_id=?', r.data.ticket_no, alpha.id))[0].id;
  const before = (await api('/points', { token: T.pavan })).data.me;
  const both = await Promise.all(
    [1, 2].map(() => api(`/tickets/${idR}/status`, { method: 'POST', token: T.pavan, body: { to: 'closed', note: 'Double click' } })),
  );
  check(
    'two closes at once: one wins, the other gets 409',
    both
      .map(x => x.status)
      .sort()
      .join() === '200,409',
    both.map(x => x.status).join(),
  );
  check('…and points are awarded once', (await api('/points', { token: T.pavan })).data.me - before === both.find(x => x.status === 200)?.data.points);
  check(
    '…and one close event is recorded',
    (await q("SELECT count(*) n FROM ticket_events WHERE ticket_id=? AND event_type='status_changed'", idR))[0].n === 1,
  );
}
