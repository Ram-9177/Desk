// End-to-end tests, part of test/e2e.mjs (run with npm test): teams brief.
import { T, api, check, fails, ids, ok, q, sec } from './core.mjs';
import { raise } from './03-requestor.mjs';

export async function steps() {
  let r; // this part's own (it sets before it reads)
  sec('Teams: a closed main team closes its sub-teams; only real values are saved');
  {
    const A = { token: T.sa, tenant: ids.alpha };
    const mainZ = await ok('a main team', '/services', {
      ...A,
      method: 'POST',
      body: { code: 'MAINZ', name: 'Main Zed', form_schema: { form_type: 'general', fields: [] } },
    });
    const subZ = await ok('…with a sub-team', '/services', {
      ...A,
      method: 'POST',
      body: { code: 'SUBZ', name: 'Sub Zed', parent_id: mainZ.id, form_schema: { form_type: 'general', fields: [] } },
    });
    const listed = async () => (await api('/public/alpha')).data.services.map(s => s.code);
    check('both are on the portal', (await listed()).includes('MAINZ') && (await listed()).includes('SUBZ'));
    await ok('the main team is deactivated', `/services/${mainZ.id}`, { ...A, method: 'PATCH', body: { is_active: 0 } });
    check(
      '…its sub-team leaves the portal with it (it used to stay on, as a team of its own)',
      !(await listed()).includes('MAINZ') && !(await listed()).includes('SUBZ'),
    );
    r = await raise('alpha', { service_id: subZ.id, name: 'Zed', email: 'zed@teams.example.com', subject: 'x', location: 'y' });
    check('…and takes no new tickets', r.status === 404, String(r.status));
    await ok('the main team is activated again', `/services/${mainZ.id}`, { ...A, method: 'PATCH', body: { is_active: 1 } });
    check('…and the sub-team is back with it', (await listed()).includes('SUBZ'));
    await fails('is_active is 1 or 0, nothing else', `/services/${mainZ.id}`, { ...A, method: 'PATCH', body: { is_active: 2 } }, 400);
    await fails('…not a word either (it used to answer 500)', `/services/${mainZ.id}`, { ...A, method: 'PATCH', body: { is_active: 'yes' } }, 400);
    await fails('a team’s name cannot be made blank', `/services/${mainZ.id}`, { ...A, method: 'PATCH', body: { name: '   ' } }, 400);
    for (const id of [subZ.id, mainZ.id]) await ok('(the test teams are removed)', `/services/${id}`, { ...A, method: 'DELETE' });
  }

  sec('Morning brief: whole campus for admins, own team for providers');
  {
    const tid = (await q("SELECT id FROM tenants WHERE slug='alpha'"))[0].id,
      pav = (await q("SELECT id, email FROM users WHERE email='pavan@example.com'"))[0];
    await fails('a provider can’t send it', '/digest/send', { token: T.pavan, method: 'POST' }, 403);
    const r = await ok('admin sends this campus’s morning brief now', '/digest/send', { token: T.asha, method: 'POST' });
    const mails = await q(
      "SELECT recipient, template_key, subject, body FROM notifications WHERE template_key IN ('digest','digest_admin') ORDER BY created_at DESC LIMIT ?",
      r.sent,
    );
    const adm = mails.find(m => m.template_key === 'digest_admin' && m.recipient === 'asha@example.com'),
      mine = mails.find(m => m.template_key === 'digest' && m.recipient === pav.email);
    check(
      'the campus admin gets the whole campus: counts, then every open ticket by group',
      !!adm &&
        /\d+ open · Overdue \d+ · Due today \d+/.test(adm.body) &&
        /(Yesterday|Since \w+): \d+ raised, \d+ closed/.test(adm.body) &&
        /OVERDUE \(\d+\)/.test(adm.body),
      adm?.body?.slice(0, 400),
    );
    const myS = (
      await q(
        'SELECT m.service_id FROM service_members m WHERE m.user_id=? UNION SELECT s.id FROM services s JOIN service_members m ON m.service_id=s.parent_id WHERE m.user_id=?',
        pav.id,
        pav.id,
      )
    ).map(x => x.service_id);
    const other = (
      await q(
        `SELECT ticket_no FROM tickets WHERE tenant_id=? AND status IN ('open','in_progress') AND queued=0 AND coalesce(kind,'issue')<>'suggestion' AND NOT (service_id = ANY(?::text[])) LIMIT 1`,
        tid,
        myS,
      )
    )[0];
    const own = (
      await q(
        `SELECT ticket_no FROM tickets WHERE tenant_id=? AND status IN ('open','in_progress') AND queued=0 AND coalesce(kind,'issue')<>'suggestion' AND service_id = ANY(?::text[]) LIMIT 1`,
        tid,
        myS,
      )
    )[0];
    check(
      'a provider gets only their own team’s tickets',
      !!mine &&
        (!own || mine.body.includes('#' + own.ticket_no)) &&
        (!other || !mine.body.includes('#' + other.ticket_no)) &&
        /Morning brief\] .+: (\d+ open tickets?|nothing open) · /.test(mine.subject),
      mine?.subject,
    );
    check('…and the admin’s list has the other teams’ tickets too', !other || adm.body.includes('#' + other.ticket_no));
    check('no brief for another campus’s admin', !mails.some(m => m.recipient === 'bina@example.com'));
    check(
      'one email per person',
      new Set(mails.map(m => m.recipient + m.template_key)).size === mails.length && mails.length === r.sent && r.sent >= 2,
      String(r.sent),
    );
  }
}
