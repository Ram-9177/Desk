// End-to-end tests, part of test/e2e.mjs (run with npm test): people isolation.
import { T, api, check, fails, ids, login, ok, q, sec } from './core.mjs';
import { A, asha, beta, elec, gen, pavan } from './02-super-admin.mjs';
import { raise } from './03-requestor.mjs';

export async function steps() {
  // ======================= G. people, roles, isolation =======================
  sec('People management');
  const omarR = await ok('campus admin adds a provider', '/users', {
    token: T.asha,
    method: 'POST',
    body: { name: 'Omar Ops', email: 'omar@example.com', role: 'provider' },
  });
  await fails(
    'campus admin cannot create an admin',
    '/users',
    { token: T.asha, method: 'POST', body: { name: 'X', email: 'x@example.com', role: 'tenant_admin' } },
    403,
  );
  await ok('super admin promotes Omar to campus admin', `/users/${omarR.id}`, { ...A, method: 'PATCH', body: { role: 'tenant_admin' } });
  await fails('campus admin cannot change roles', `/users/${omarR.id}`, { token: T.asha, method: 'PATCH', body: { role: 'provider' } }, 403);
  await ok('super admin sets Omar back to provider', `/users/${omarR.id}`, { ...A, method: 'PATCH', body: { role: 'provider' } });
  await ok('edit Omar’s phone', `/users/${omarR.id}`, { token: T.asha, method: 'PATCH', body: { phone: '9000012345' } });
  {
    // the sign-in email moves only with the current password; the old address is told and a pending forgot-password stops
    const me_ = (await api('/me', { token: T.asha })).data.user;
    await fails(
      'changing your own email needs your current password',
      `/users/${me_.id}`,
      {
        token: T.asha,
        method: 'PATCH',
        body: { email: 'asha.new@example.com' },
      },
      400,
    );
    await fails(
      '…a wrong one is refused',
      `/users/${me_.id}`,
      {
        token: T.asha,
        method: 'PATCH',
        body: { email: 'asha.new@example.com', current_password: 'Wrong2026ok' },
      },
      400,
    );
    await api('/auth/forgot', { method: 'POST', body: { email: 'asha@example.com' } });
    await ok('…the right one moves it', `/users/${me_.id}`, {
      token: T.asha,
      method: 'PATCH',
      body: { email: 'asha.new@example.com', current_password: 'Asha2026ok' },
    });
    const told = (await q("SELECT body FROM notifications WHERE template_key='email_changed' AND recipient='asha@example.com'"))[0];
    check('…the old address is told, with the new one', !!told && told.body.includes('asha.new@example.com'));
    check('…a forgot-password sent before stops working', !(await q('SELECT temp_pw_hash FROM users WHERE id=?', me_.id))[0].temp_pw_hash);
    await q("DELETE FROM notifications WHERE template_key='password_forgot' AND recipient='asha@example.com'"); // the forgot-password test below counts its own
    check('…the password is not kept in the audit log', !(await q("SELECT 1 FROM audit_logs WHERE entity_id=? AND meta LIKE '%Asha2026ok%'", me_.id)).length);
    await ok('…and back', `/users/${me_.id}`, { token: T.asha, method: 'PATCH', body: { email: 'asha@example.com', current_password: 'Asha2026ok' } });
    await ok('an admin changes Omar’s email without a password of theirs', `/users/${omarR.id}`, {
      token: T.asha,
      method: 'PATCH',
      body: { email: 'omar.ops@example.com' },
    });
    check(
      '…Omar’s old address is told',
      (await q("SELECT 1 FROM notifications WHERE template_key='email_changed' AND recipient='omar@example.com'")).length === 1,
    );
    await ok('…and back', `/users/${omarR.id}`, { token: T.asha, method: 'PATCH', body: { email: 'omar@example.com' } });
  }
  const rs = await ok('reset Omar’s password', `/users/${omarR.id}/reset-password`, { token: T.asha, method: 'POST' });
  check(
    'old temporary password stops working, new one works and must be changed',
    !(await login('omar@example.com', omarR.temp_password)) &&
      (await api('/me', { token: await login('omar@example.com', rs.temp_password) })).data.user.must_change_pw === 1,
  );
  check('reset was emailed', (await q("SELECT count(*) n FROM notifications WHERE template_key='password_reset' AND recipient='omar@example.com'"))[0].n === 1);
  await fails('cannot deactivate yourself', `/users/${asha.id}`, { token: T.asha, method: 'PATCH', body: { is_active: 0 } }, 400);
  await fails('cannot reset your own password here', `/users/${asha.id}/reset-password`, { token: T.asha, method: 'POST' }, 400);
  await ok('add Omar to Electrical', `/services/${elec.id}/members`, { token: T.asha, method: 'PUT', body: { user_ids: [pavan.id, omarR.id] } });
  await ok('deactivate Omar', `/users/${omarR.id}`, { token: T.asha, method: 'PATCH', body: { is_active: 0 } });
  check(
    'deactivated: cannot sign in, removed from the service',
    !(await login('omar@example.com', rs.temp_password)) && (await api('/services', { token: T.asha })).data.find(x => x.code === 'ELEC').members.length === 1,
  );

  // a limited campus admin: the super admin turns features off; the server refuses them, not just the menus
  const lim = await ok('super admin adds a limited campus admin (no Email, People, Audit)', '/users', {
    ...A,
    method: 'POST',
    body: { name: 'Lina Limited', email: 'lina@example.com', role: 'tenant_admin', features_off: ['email', 'people', 'audit'] },
  });
  await api('/me/password', {
    token: await login('lina@example.com', lim.temp_password),
    method: 'POST',
    body: { current: lim.temp_password, password: 'Lina2026okay' },
  });
  const TL = await login('lina@example.com', 'Lina2026okay');
  check(
    'her account carries the features turned off',
    JSON.stringify((await api('/me', { token: TL })).data.user.perm_off && JSON.parse((await api('/me', { token: TL })).data.user.perm_off).sort()) ===
      JSON.stringify(['audit', 'email', 'people']),
  );
  for (const [what, path] of [
    ['People', '/users'],
    ['Audit', '/audit'],
    ['Email log', '/mail/log?status=all'],
  ])
    await fails(`limited admin: ${what} refused`, path, { token: TL }, 403, 'turned off');
  await fails('limited admin: cannot add people either', '/users', { token: TL, method: 'POST', body: { name: 'Y', email: 'y@example.com' } }, 403);
  await ok('limited admin: Attention still works', '/attention', { token: TL });
  await ok('limited admin: Reports still works', '/reports?days=30', { token: TL });
  await fails(
    'a campus admin cannot change features (not even their own)',
    `/users/${lim.id}`,
    { token: T.asha, method: 'PATCH', body: { features_off: [] } },
    403,
  );
  await fails('unknown feature names are refused', `/users/${lim.id}`, { ...A, method: 'PATCH', body: { features_off: ['launch_rockets'] } }, 400);
  await fails('features are only for campus admins', `/users/${pavan.id}`, { ...A, method: 'PATCH', body: { features_off: ['email'] } }, 400);
  await ok('super admin also turns off Reports, Notices, SLA and Services', `/users/${lim.id}`, {
    ...A,
    method: 'PATCH',
    body: { features_off: ['email', 'people', 'audit', 'reports', 'notices', 'sla', 'services'] },
  });
  await fails('limited admin: Reports page refused', '/reports?days=30', { token: TL }, 403);
  const homeOnly = await ok("…but Home's own counts still load", '/reports?days=7&for=home', { token: TL });
  check('…the counts only: not the report itself by another address', JSON.stringify(Object.keys(homeOnly)) === '["counts"]', Object.keys(homeOnly).join());
  await fails('limited admin: Notices refused', '/notices', { token: TL }, 403);
  await fails('limited admin: cannot post a campus notice', '/notices', { token: TL, method: 'POST', body: { title: 'x', status: 'published' } }, 403);
  await fails('limited admin: SLA settings refused', '/sla', { token: TL, method: 'PUT', body: {} }, 403);
  await fails('limited admin: cannot add a service', '/services', { token: TL, method: 'POST', body: { code: 'ZZ', name: 'Z' } }, 403);
  await ok('limited admin: still sees and works the campus tickets', '/tickets?status=all', { token: TL });
  check('a full admin is untouched', (await api('/users', { token: T.asha })).status === 200 && (await api('/audit', { token: T.asha })).status === 200);
  await ok('super admin ticks everything back on', `/users/${lim.id}`, { ...A, method: 'PATCH', body: { features_off: [] } });
  check(
    'all features again: People and Audit open',
    (await api('/users', { token: TL })).status === 200 &&
      (await api('/audit', { token: TL })).status === 200 &&
      (await api('/me', { token: TL })).data.user.perm_off === null,
  );
  await ok('deactivate Lina', `/users/${lim.id}`, { ...A, method: 'PATCH', body: { is_active: 0 } });
  await fails('providers cannot manage people', '/users', { token: T.pavan }, 403);
  const users = await ok('people list', '/users', { token: T.asha });
  check('list shows services per person', users.find(u => u.email === 'pavan@example.com')?.services?.includes('Electrical'));
  const audit = await ok('audit log', '/audit', { token: T.asha });
  check(
    'admin actions are audited',
    ['user.create', 'user.reset_password', 'service.create', 'sla.update'].every(a => audit.some(x => x.action === a)),
  );

  sec('Campus isolation');
  check(
    'Beta admin sees only Beta tickets',
    (await api('/tickets?status=all', { token: T.bina })).data.every(t => t.ticket_no === '0001' && t.service_code === 'GEN'),
  );
  await fails('Beta admin cannot open an Alpha ticket', `/tickets/${ids.t1}`, { token: T.bina }, 404);
  await fails('a provider cannot switch campus with the header', '/tickets', { token: T.pavan, tenant: beta.id }, 403);
  check('super admin can look into Beta', (await api('/services', { token: T.sa, tenant: beta.id })).data[0].code === 'GEN');
  const grp = await ok('group-wide report', '/group/report', { token: T.sa });
  check('group report has every campus', grp.length === 3 && ['ALPHA', 'BETA', 'GAMMA'].every(c => grp.some(g => g.code === c)));
  const repA = await ok('Alpha reports', '/reports?days=30', { token: T.asha });
  check('reports have counts and per-service rows', repA.counts.created_period >= 8 && repA.by_service.some(x => x.name === 'Electrical'));
  let last;
  for (let i = 0; i < 6; i++) last = await raise('beta', { service_id: gen.id, name: 'Lim', email: 'limit@example.com', subject: 'Many', location: 'x' });
  check('6th ticket in an hour from one email is rate-limited', last.status === 429);
  check(
    'deactivated campus hides its portal',
    (await api('/tenants/' + beta.id, { token: T.sa, method: 'PATCH', body: { is_active: 0 } })).status === 200 && (await api('/public/beta')).status === 404,
  );
}
