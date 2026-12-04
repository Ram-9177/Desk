// End-to-end tests, part of test/e2e.mjs (run with npm test): campus features owner.
import { SUPER, T, api, check, fails, login, ok, q, run, sec, start, stop } from './core.mjs';

export async function steps() {
  sec('Campus features: Canteen, Notice board, Policies switched on/off per campus');
  {
    const aid = (await q("SELECT id FROM tenants WHERE slug='alpha'"))[0].id,
      A = { token: T.sa, tenant: aid };
    const elecId = (await q("SELECT id FROM services WHERE code='ELEC' AND tenant_id=?", aid))[0].id,
      foodId = (await q("SELECT id FROM services WHERE code='FOODX' AND tenant_id=?", aid))[0].id;
    await fails(
      'a campus admin cannot switch campus features',
      `/tenants/${aid}`,
      { token: T.asha, method: 'PATCH', body: { features_off: ['canteen'] } },
      403,
    );
    await fails('unknown campus features are refused', `/tenants/${aid}`, { token: T.sa, method: 'PATCH', body: { features_off: ['rockets'] } }, 400);
    check(
      'before: the campus page lists the food service',
      (await api('/public/alpha')).data.services.some(x => x.id === foodId),
    );
    await ok('super admin switches the Canteen off for Alpha', `/tenants/${aid}`, { token: T.sa, method: 'PATCH', body: { features_off: ['canteen'] } });
    check('Canteen off: no food service on the campus page', !(await api('/public/alpha')).data.services.some(x => x.id === foodId));
    check('…the food screens have no service', (await api('/public/alpha/food')).data.service === null);
    await fails('…a food complaint is refused', '/public/alpha/food/complaint', { method: 'POST', body: { category: 'hygiene', description: 'x' } }, 404);
    await fails(
      '…a ticket to the food service is refused',
      '/public/alpha/tickets',
      { method: 'POST', body: { service_id: foodId, name: 'N', email: 'n@example.com', phone: '9000077711', subject: 's', description: 'd' } },
      404,
    );
    check(
      '…Food scores closed for the kitchen team and admins',
      (await api('/food/access', { token: T.pavan })).data.ok === false && (await api('/food/access', { token: T.asha })).data.ok === false,
    );
    check('…other campuses keep theirs (Beta untouched)', !(await api('/me', { token: T.sa })).data.tenants.find(t => t.slug === 'beta').features_off);
    await ok('Notice board off too (Policies stay)', `/tenants/${aid}`, { token: T.sa, method: 'PATCH', body: { features_off: ['canteen', 'notices'] } });
    check(
      'Notice board off: no notices on the campus page or before raising',
      (await api('/public/alpha/notices')).data.length === 0 && (await api(`/public/alpha/notices/for/${elecId}`)).data.length === 0,
    );
    await fails(
      '…staff cannot post a notice',
      '/notices',
      { token: T.pavan, method: 'POST', body: { service_id: elecId, title: 'x', status: 'published' } },
      403,
      'switched off',
    );
    const sp = await ok('…but a policy still can be posted', '/notices', {
      token: T.pavan,
      method: 'POST',
      body: { kind: 'policy', service_id: elecId, title: 'Still a policy', status: 'published' },
    });
    check('…the staff page offers only Policies', JSON.stringify((await api('/notices', { token: T.pavan })).data.kinds) === '["policy"]');
    check(
      '…policies still show on the form',
      (await api(`/public/alpha/policies/for/${elecId}`)).data.some(x => x.id === sp.id),
    );
    await ok('Policies off as well', `/tenants/${aid}`, { token: T.sa, method: 'PATCH', body: { features_off: ['canteen', 'notices', 'policies'] } });
    check(
      'Policies off: none on the form, none to share, the page is closed',
      (await api(`/public/alpha/policies/for/${elecId}`)).data.length === 0 && (await api(`/public/alpha/notices/${sp.id}`)).status === 404,
    );
    const anyT = (await q('SELECT id FROM tickets WHERE service_id=? LIMIT 1', elecId))[0].id;
    check('…nothing to share in a reply', (await api(`/tickets/${anyT}/shareable`, { token: T.pavan })).data.length === 0);
    await ok('everything switched back on', `/tenants/${aid}`, { token: T.sa, method: 'PATCH', body: { features_off: [] } });
    check(
      'all back: food service, notices and the policy return',
      (await api('/public/alpha')).data.services.some(x => x.id === foodId) &&
        (await api(`/public/alpha/policies/for/${elecId}`)).data.some(x => x.id === sp.id) &&
        (await api('/food/access', { token: T.asha })).data.ok === true,
    );
    await api(`/notices/${sp.id}`, { token: T.pavan, method: 'DELETE' });
    // the Mail desk: loaded by default (MAIL_ENABLED unset), but off for every campus until a super admin turns it on
    const bid = (await q("SELECT id FROM tenants WHERE slug='beta'"))[0].id,
      role = async o => (await api('/maildesk/me', o)).data?.role;
    check(
      'Mail desk off by default: no mail role (no Mail tab) for the super admin, the campus admin or a provider',
      (await role(A)) === null && (await role({ token: T.asha })) === null && (await role({ token: T.pavan })) === null,
    );
    await fails('…its routes answer 404', '/maildesk/settings', A, 404);
    await fails('…for the campus admin too', '/maildesk/threads', { token: T.asha }, 404);
    await fails('a campus admin cannot turn the Mail desk on', `/tenants/${aid}`, { token: T.asha, method: 'PATCH', body: { features_on: ['mail'] } }, 403);
    await ok('super admin turns the Mail desk on for Alpha', `/tenants/${aid}`, { token: T.sa, method: 'PATCH', body: { features_on: ['mail'] } });
    check(
      '…at once, no restart: the super admin is mail admin, the campus admin a mail manager',
      (await role(A)) === 'admin' && (await role({ token: T.asha })) === 'manager',
    );
    const mset = await api('/maildesk/settings', { token: T.asha }),
      mcx = await api('/maildesk/connections', A);
    check(
      '…Mail → Settings opens, with the Microsoft 365 connection for the super admin',
      mset.status === 200 && mset.data.setup !== false && mcx.status === 200 && mcx.data.ms365?.connected === false,
      JSON.stringify(mcx.error || mset.error),
    );
    await fails('…a campus admin cannot change the Microsoft 365 connection', '/maildesk/connections/ms365', { token: T.asha, method: 'PUT', body: {} }, 403);
    await fails(
      '…a bad Microsoft 365 ID is refused on screen',
      '/maildesk/connections/ms365',
      { ...A, method: 'PUT', body: { tenant_id: 'abc', client_id: 'x', client_secret: 'y' } },
      400,
    );
    const mbx = await ok('…the super admin adds a mailbox (it starts off)', '/maildesk/channels', {
      ...A,
      method: 'POST',
      body: { address: 'reach@alpha.example.com', display_name: 'Admissions' },
    });
    check(
      '…listed on Mail → Settings',
      (await api('/maildesk/settings', A)).data.channels.some(c => c.id === mbx.id && c.mode === 'off'),
    );
    check('…Beta keeps it off', (await role({ token: T.sa, tenant: bid })) === null);
    check(
      '…"everything back on" for Beta does not turn its Mail desk on',
      (await api(`/tenants/${bid}`, { token: T.sa, method: 'PATCH', body: { features_off: [] } })).status === 200 &&
        (await role({ token: T.sa, tenant: bid })) === null,
    );
    await ok('Mail desk off again for Alpha', `/tenants/${aid}`, { token: T.sa, method: 'PATCH', body: { features_off: ['mail'] } });
    check(
      '…no mail role again, nothing deleted',
      (await role(A)) === null && (await role({ token: T.asha })) === null && (await q('SELECT 1 FROM mail.channels WHERE id=?', mbx.id)).length === 1,
    );
    await fails('…its routes answer 404 again', `/maildesk/channels/${mbx.id}`, { ...A, method: 'PATCH', body: { display_name: 'x' } }, 404);
    check('…the super admin pages for all campuses still open', (await api('/maildesk/connections', A)).status === 200);
    await run('DELETE FROM mail.channels WHERE id=?', mbx.id);
  }

  sec('Super admin from .env on a live database');
  const mustChange = async e => (await q('SELECT must_change_pw m FROM users WHERE email=?', e))[0]?.m;
  // email only (no password in .env): created with a generated temporary password, emailed; once
  {
    const mc = async e => (await q('SELECT must_change_pw m FROM users WHERE email=?', e))[0]?.m;
    await stop();
    const s3 = await start({ SUPER_ADMIN_EMAIL: 'boss@example.com' });
    const inv = await q("SELECT body FROM notifications WHERE recipient='boss@example.com' AND template_key='invite'");
    const pw3 = inv[0]?.body.match(/Temporary password: (\S+)/)?.[1];
    check(
      'SUPER_ADMIN_EMAIL alone: super admin created and the temporary password emailed',
      /boss@example.com: created/.test(s3.out()) &&
        inv.length === 1 &&
        !!pw3 &&
        !!(await login('boss@example.com', pw3)) &&
        (await mc('boss@example.com')) === 1,
      s3.out().slice(-400),
    );
    await stop();
    const s4 = await start({ SUPER_ADMIN_EMAIL: 'boss@example.com' });
    check(
      '…and not again on the next deploy',
      /already set up/.test(s4.out()) &&
        (await q("SELECT count(*)::int n FROM notifications WHERE recipient='boss@example.com'"))[0].n === 1 &&
        !!(await login('boss@example.com', pw3)),
    );
  }
  // the built-in owner (OWNER_EMAIL; in production the code's default): always an active super admin, temp password emailed and logged
  {
    await stop();
    const so = await start({ OWNER_EMAIL: 'owner@smru.example.com' });
    const opw = so.out().match(/owner@smru.example.com: created;.*Temporary password: (\S+)/)?.[1];
    const inv = await q("SELECT 1 FROM notifications WHERE recipient='owner@smru.example.com' AND template_key='invite'");
    check(
      'the built-in owner is created as super admin; the temporary password is emailed and in the server log',
      !!opw && inv.length === 1 && !!(await login('owner@smru.example.com', opw)),
      so.out().slice(-300),
    );
    check(
      '…that temporary password expires like an invite (it is in the log)',
      !!(await q("SELECT pw_issued_at FROM users WHERE email='owner@smru.example.com'"))[0]?.pw_issued_at,
    );
    await q("UPDATE users SET role='provider', tenant_id=(SELECT id FROM tenants LIMIT 1) WHERE email='owner@smru.example.com'");
    await login('owner@smru.example.com', opw);
    check(
      'the owner signs in as super admin even if someone changed their role',
      (await q("SELECT role, tenant_id FROM users WHERE email='owner@smru.example.com'"))[0].role === 'super_admin',
    );
    // the owner has chosen their own password, and is (say) a campus admin when the deploy names them owner
    const otk = await login('owner@smru.example.com', opw);
    await ok('(the owner chooses their own password)', '/me/password', { token: otk, method: 'POST', body: { current: opw, password: 'Owner#Own2026' } });
    const mailsTo = async () => (await q("SELECT count(*)::int n FROM notifications WHERE recipient='owner@smru.example.com'"))[0].n,
      before = await mailsTo();
    await q("UPDATE users SET role='tenant_admin', tenant_id=(SELECT id FROM tenants LIMIT 1) WHERE email='owner@smru.example.com'");
    await stop();
    const so1 = await start({ OWNER_EMAIL: 'owner@smru.example.com' });
    check(
      'an existing campus admin with the owner email, who chose their own password, is made super admin on deploy: password unchanged, no email',
      /owner@smru.example.com: made super admin \(was tenant_admin\); password unchanged/.test(so1.out()) &&
        (await q("SELECT role, tenant_id FROM users WHERE email='owner@smru.example.com'"))[0].role === 'super_admin' &&
        !!(await login('owner@smru.example.com', 'Owner#Own2026')) &&
        (await mailsTo()) === before,
      so1.out().slice(-300),
    );
    await stop();
    const so2 = await start({ OWNER_EMAIL: 'owner@smru.example.com' });
    check('next deploy: already set up, no second email', /owner@smru.example.com: already set up/.test(so2.out()) && (await mailsTo()) === before);
    // …but a password somebody else issued (an account an admin created or reset, that never chose its own) is not trusted with every campus
    const oid = (await q("SELECT id FROM users WHERE email='owner@smru.example.com'"))[0].id,
      anyTeam = (await q('SELECT id, tenant_id FROM services WHERE is_active=1 LIMIT 1'))[0];
    await q("UPDATE users SET role='provider', tenant_id=?, must_change_pw=1 WHERE id=?", anyTeam.tenant_id, oid);
    await q(
      'INSERT INTO service_members (id, tenant_id, service_id, user_id, created_at) VALUES (?, ?, ?, ?, ?)',
      'own-team-row',
      anyTeam.tenant_id,
      anyTeam.id,
      oid,
      new Date().toISOString(),
    );
    await stop();
    const so3 = await start({ OWNER_EMAIL: 'owner@smru.example.com' });
    check(
      'an account with the owner email whose password an admin issued gets a fresh temporary password by email: whoever issued the old one cannot sign in as super admin',
      /owner@smru.example.com: temporary password set/.test(so3.out()) &&
        !(await login('owner@smru.example.com', 'Owner#Own2026')) &&
        (await mailsTo()) === before + 1 &&
        (await q('SELECT role FROM users WHERE id=?', oid))[0].role === 'super_admin',
      so3.out().slice(-300),
    );
    check(
      '…and it leaves its teams: a super admin belongs to no campus',
      (await q('SELECT count(*)::int n FROM service_members WHERE user_id=?', oid))[0].n === 0,
    );
  }
  await stop();
  let s2 = await start({ SUPER_ADMIN_EMAIL: 'second@example.com', SUPER_ADMIN_PASSWORD: 'SecondAdmin#2026' });
  let t2 = await login('second@example.com', 'SecondAdmin#2026');
  check(
    'a new email in SUPER_ADMIN_* becomes another super admin, with a temporary password',
    /second@example.com: created/.test(s2.out()) && !!t2 && (await mustChange('second@example.com')) === 1 && !!(await login(SUPER.email, SUPER.password)),
  );
  check(
    'their sign-in details are emailed: welcome with the temporary password',
    (await q("SELECT body FROM notifications WHERE template_key='invite' AND recipient='second@example.com'"))[0]?.body.includes('SecondAdmin#2026'),
  );
  check('the app says they must choose a new password', (await api('/me', { token: t2 })).data.user.must_change_pw === 1);
  await ok('first sign-in: they choose their own password', '/me/password', {
    token: t2,
    method: 'POST',
    body: { current: 'SecondAdmin#2026', password: 'MyOwnChoice2026' },
  });
  await stop();
  s2 = await start({ SUPER_ADMIN_EMAIL: 'second@example.com', SUPER_ADMIN_PASSWORD: 'SecondAdmin#2026' });
  check(
    'the same lines on later starts never undo the chosen password',
    !/SUPER_ADMIN_\*/.test(s2.out()) &&
      !!(await login('second@example.com', 'MyOwnChoice2026')) &&
      !(await login('second@example.com', 'SecondAdmin#2026')) &&
      (await mustChange('second@example.com')) === 0,
  );
  await stop();
  s2 = await start({ SUPER_ADMIN_EMAIL: 'second@example.com', SUPER_ADMIN_PASSWORD: 'Forgotten#Reset1' });
  check(
    'a reset is emailed too, with the new temporary password',
    (await q("SELECT body FROM notifications WHERE template_key='password_reset' AND recipient='second@example.com'"))[0]?.body.includes('Forgotten#Reset1'),
  );
  check(
    'a changed SUPER_ADMIN_PASSWORD is a reset: temporary again, others untouched',
    /temporary password set/.test(s2.out()) &&
      !!(await login('second@example.com', 'Forgotten#Reset1')) &&
      (await mustChange('second@example.com')) === 1 &&
      !!(await login(SUPER.email, SUPER.password)),
  );
  // a template saved before the joined timeline existed gets the block once; a later edit by the admin is left alone
  const tplBefore = (await q("SELECT value FROM app_settings WHERE key='mail_templates'"))[0]?.value;
  await run(
    "INSERT INTO app_settings (key, value) VALUES ('mail_templates', ?) ON CONFLICT (key) DO UPDATE SET value=excluded.value",
    JSON.stringify({
      status_in_progress: { subject: '[{{ticket_no}}] Started', body: 'Hi {{requestor_name}},\nWe started.\n{{ticket_details}}' },
      status_rejected: { subject: '[{{ticket_no}}] No', body: 'Sorry.' },
      note: { subject: 'x', body: 'Plain note.' },
    }),
  );
  await run("DELETE FROM app_settings WHERE key='migr_timeline_v1'");
  await stop();
  const sm = await start({ FOOD_REPORT_KEY: 'food-report-key-0123456789' });
  const tpl = async () => JSON.parse((await q("SELECT value FROM app_settings WHERE key='mail_templates'"))[0].value);
  check(
    'saved templates get “Latest updates” once (before the ticket details, or at the end); others are untouched',
    (await tpl()).status_in_progress.body === 'Hi {{requestor_name}},\nWe started.\n{{timeline}}\n{{ticket_details}}' &&
      (await tpl()).status_rejected.body === 'Sorry.\n{{timeline}}' &&
      (await tpl()).note.body === 'Plain note.' &&
      /added to 2 saved email templates/.test(sm.out()),
    JSON.stringify(await tpl()),
  );
  await run(
    "UPDATE app_settings SET value=? WHERE key='mail_templates'",
    JSON.stringify({ status_rejected: { subject: '[{{ticket_no}}] No', body: 'Sorry, no timeline here.' } }),
  );
  // …and two people who had become one record through a shared phone number (the old rule)
  const alone = (
    await q(
      "SELECT t.id, t.requestor_id, tr.contact FROM tickets t JOIN ticket_requestors tr ON tr.ticket_id=t.id AND tr.is_first=1 AND tr.detached_at IS NULL WHERE t.joined_into IS NULL AND NOT EXISTS (SELECT 1 FROM ticket_requestors x WHERE x.ticket_id=t.id AND x.is_first=0) AND tr.contact LIKE '%@%' AND t.is_internal=0 ORDER BY t.created_at LIMIT 1",
    )
  )[0];
  await run("UPDATE requestors SET email='took.over@example.com' WHERE id=?", alone.requestor_id);
  await run("DELETE FROM app_settings WHERE key='migr_requestors_v1'");
  await stop();
  const sk = await start({ FOOD_REPORT_KEY: 'food-report-key-0123456789' });
  const alone2 = (await q('SELECT r.email, r.id FROM tickets t JOIN requestors r ON r.id=t.requestor_id WHERE t.id=?', alone.id))[0];
  check(
    'a ticket whose requester record had been taken over through a shared phone number goes back to the person who raised it',
    alone2.email === alone.contact.toLowerCase() && alone2.id !== alone.requestor_id && /given back to the record/.test(sk.out()),
    JSON.stringify(alone2),
  );
  check('…and never again: an admin who takes the block out keeps it out', (await tpl()).status_rejected.body === 'Sorry, no timeline here.');
  if (tplBefore === undefined) await run("DELETE FROM app_settings WHERE key='mail_templates'");
  else await run("UPDATE app_settings SET value=? WHERE key='mail_templates'", tplBefore);
  await stop();
  await start({ FOOD_REPORT_KEY: 'food-report-key-0123456789' });
}
