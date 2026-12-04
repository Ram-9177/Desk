// End-to-end tests, part of test/e2e.mjs (run with npm test): super admin.
import { APP, SUPER, T, api, check, fails, ids, ok, q, sec } from './core.mjs';

export let alpha; // set in steps()

export let beta; // set in steps()

export let A, Bt; // set in steps()

const mkUser = async (t, name, email, role) => {
  const r = await ok(`add ${role} ${name}`, '/users', { ...t, method: 'POST', body: { name, email, role } });
  return { id: r.id, email, temp: r.temp_password, name };
};
export let asha; // set in steps()

export let pavan; // set in steps()

export let lata; // set in steps()

export let bina; // set in steps()

export const mkSvc = async (t, body) => ok(`create service ${body.code}`, '/services', { ...t, method: 'POST', body });
export let elec; // set in steps()

export let exam; // set in steps()

export let hostel; // set in steps()

export let trans; // set in steps()

export let gen; // set in steps()

export let sla; // set in steps()

export async function steps() {
  // ======================= B. super admin: campuses, people, services, rules =======================
  sec('Super admin sets up campuses');
  const me = await ok('GET /me', '/me', { token: T.sa });
  check('super admin has no campus yet', me.user.role === 'super_admin' && me.tenants.length === 0);
  await fails('tenant-scoped call without a campus is refused', '/tickets', { token: T.sa }, 400, 'Pick a campus');
  alpha = await ok('create campus ALPHA', '/tenants', { method: 'POST', token: T.sa, body: { code: 'alpha', name: 'Alpha Campus', slug: 'Alpha' } });
  check('code upper-cased and slug lower-cased', alpha.code === 'ALPHA' && alpha.slug === 'alpha');
  await fails('duplicate campus code is 409', '/tenants', { method: 'POST', token: T.sa, body: { code: 'ALPHA', name: 'Again', slug: 'again' } }, 409);
  await fails('bad slug is 400', '/tenants', { method: 'POST', token: T.sa, body: { code: 'GAMMA', name: 'G', slug: 'has space' } }, 400);
  beta = await ok('create campus BETA', '/tenants', { method: 'POST', token: T.sa, body: { code: 'BETA', name: 'Beta Campus', slug: 'beta' } });
  ids.alpha = alpha.id;
  ids.beta = beta.id;
  A = { token: T.sa, tenant: alpha.id };
  Bt = { token: T.sa, tenant: beta.id };
  check('unknown API route is 404', (await api('/nope', A)).status === 404);
  asha = await mkUser(A, 'Asha Admin', 'asha@example.com', 'tenant_admin');
  pavan = await mkUser(A, 'Pavan Provider', 'pavan@example.com', 'provider');
  lata = await mkUser(A, 'Lata Lead', 'lata@example.com', 'provider');
  bina = await mkUser(Bt, 'Bina Admin', 'bina@example.com', 'tenant_admin');
  check(
    'temporary passwords are issued',
    [asha, pavan, lata, bina].every(u => u.temp?.length >= 8),
  );
  await fails('duplicate staff email is 409', '/users', { ...A, method: 'POST', body: { name: 'Dup', email: 'pavan@example.com', role: 'provider' } }, 409);
  check('invite emails were queued', (await q("SELECT count(*) n FROM notifications WHERE template_key='invite' AND recipient<>?", SUPER.email))[0].n === 4);
  const welcome = (await q("SELECT subject, body FROM notifications WHERE template_key='invite' AND recipient='pavan@example.com'"))[0];
  check(
    'welcome email has role, services, sign-in link and password',
    /Welcome/.test(welcome.subject) &&
      welcome.body.includes('Service provider') &&
      welcome.body.includes('Not assigned yet') &&
      welcome.body.includes('pavan@example.com') &&
      welcome.body.includes(pavan.temp) &&
      welcome.body.includes('/#/login'),
  );
  const inviteTo = async to => (await q("SELECT html, text_body FROM notifications WHERE template_key='invite' AND recipient=?", to))[0];
  check(
    'every welcome email links the provider guide',
    (await inviteTo('pavan@example.com')).html.includes('https://claude.ai/artifact/XwZ2wYi78wQ7t8PcCMpHhv') &&
      (await inviteTo('asha@example.com')).html.includes('Open the provider guide') &&
      (await inviteTo('pavan@example.com')).text_body.includes('https://claude.ai/artifact/XwZ2wYi78wQ7t8PcCMpHhv'),
  );
  const gp = await fetch(APP + '/guide/requestor.html');
  check(
    'the app serves only the requestor guide (/guide/ opens it; no staff guides)',
    gp.ok &&
      (await gp.text()).includes("key: 'requestor'") &&
      (await fetch(APP + '/guide/provider.html')).status === 404 &&
      (await fetch(APP + '/guide/admin.html')).status === 404 &&
      (await (await fetch(APP + '/guide/')).text()).includes('requestor.html') &&
      (await fetch(APP + '/guide/img/r1-portal.jpg')).ok,
  );

  sec('Services and form types');
  elec = await mkSvc(A, {
    code: 'ELEC',
    name: 'Electrical',
    description: 'Power, fans, lights',
    escalation_user_id: lata.id,
    form_schema: {
      icon: 'bolt',
      form_type: 'location',
      lists: { block: ['Main block', 'Hostel block', 'Science block'] },
      fields: [{ key: 'issue', label: 'Issue', type: 'select', required: true, options: ['Fan', 'Light', 'Switch'] }],
    },
  });
  exam = await mkSvc(A, {
    code: 'EXAM',
    name: 'Examinations',
    form_schema: {
      icon: 'book',
      form_type: 'student',
      fields: [{ label: 'What do you need?', type: 'select', required: true, options: ['Hall ticket', 'Results'] }],
    },
  });
  hostel = await mkSvc(A, { code: 'HOSTEL', name: 'Hostel', form_schema: { form_type: 'both', fields: [] } });
  trans = await mkSvc(A, { code: 'TRANS', name: 'Transport', form_schema: { form_type: 'general', fields: [] } });
  gen = await mkSvc(Bt, { code: 'GEN', name: 'General help', form_schema: { form_type: 'general', fields: [] } });
  ids.elec = elec.id;
  ids.exam = exam.id;
  ids.hostel = hostel.id;
  ids.trans = trans.id;
  ids.gen = gen.id;
  await fails('duplicate service code is 409', '/services', { ...A, method: 'POST', body: { code: 'ELEC', name: 'Again' } }, 409);
  await fails(
    'a dropdown with one choice is rejected',
    '/services',
    { ...A, method: 'POST', body: { code: 'BADQ', name: 'x', form_schema: { fields: [{ label: 'Pick', type: 'select', options: ['only'] }] } } },
    400,
    'two choices',
  );
  await fails(
    'reserved question keys are rejected',
    '/services',
    { ...A, method: 'POST', body: { code: 'BADK', name: 'x', form_schema: { fields: [{ key: 'loc_block', label: 'Block', type: 'short_text' }] } } },
    400,
    'reserved',
  );
  await fails(
    'escalation person must belong to this campus',
    '/services',
    { ...A, method: 'POST', body: { code: 'BADE', name: 'x', escalation_user_id: bina.id } },
    400,
  );
  await ok('ELEC → Pavan', `/services/${elec.id}/members`, { ...A, method: 'PUT', body: { user_ids: [pavan.id] } });
  await ok('EXAM → Lata', `/services/${exam.id}/members`, { ...A, method: 'PUT', body: { user_ids: [lata.id] } });
  await ok('HOSTEL → Asha (an admin can be a provider)', `/services/${hostel.id}/members`, { ...A, method: 'PUT', body: { user_ids: [asha.id] } });
  await ok('GEN (Beta) → Bina', `/services/${gen.id}/members`, { ...Bt, method: 'PUT', body: { user_ids: [bina.id] } });
  await ok('any number of providers can serve one team', `/services/${elec.id}/members`, {
    ...A,
    method: 'PUT',
    body: { user_ids: [pavan.id, lata.id, asha.id] },
  });
  await ok('back to Pavan alone', `/services/${elec.id}/members`, { ...A, method: 'PUT', body: { user_ids: [pavan.id] } });
  await fails('a provider from another campus is rejected', `/services/${elec.id}/members`, { ...A, method: 'PUT', body: { user_ids: [bina.id] } }, 404);
  const svcs = await ok('list services', '/services', A);
  check(
    'service list shows members, form type and escalation person',
    svcs.find(x => x.code === 'ELEC')?.members[0]?.name === 'Pavan Provider' &&
      svcs.find(x => x.code === 'ELEC')?.form_schema.form_type === 'location' &&
      svcs.find(x => x.code === 'ELEC')?.escalation_user?.name === 'Lata Lead',
  );
  const pub = await ok('public campus page', '/public/alpha');
  check(
    'portal lists active services without provider names (shown after raising)',
    pub.services.length === 4 && !('providers' in pub.services.find(x => x.code === 'ELEC')),
  );

  sec('SLA and escalation rules');
  await fails(
    'end before start is rejected',
    '/sla',
    { ...A, method: 'PUT', body: { work_start: '17:00', work_end: '09:00', work_days: [1], hold_reasons: [{ label: 'x', hours: 1 }] } },
    400,
  );
  await ok('save SLA: 9–5, Mon–Sat, escalate after 0 days', '/sla', {
    ...A,
    method: 'PUT',
    body: {
      work_start: '09:00',
      work_end: '17:00',
      work_days: [1, 2, 3, 4, 5, 6],
      targets: { critical: 3, high: 5, medium: 8, low: 24 },
      hold_reasons: [
        { key: 'parts', label: 'Waiting for parts', hours: 16 },
        { label: 'Waiting for exam cell', hours: 4 },
      ],
      escalate_after_days: 0,
      escalate_holds: true,
    },
  });
  sla = await ok('read SLA', '/sla', A);
  check(
    'SLA saved as sent',
    sla.targets.critical === 3 &&
      sla.hold_reasons.length === 2 &&
      sla.hold_reasons[1].key === 'waiting_for_exam_cell' &&
      sla.escalate_after_days === 0 &&
      sla.escalate_holds === true,
  );
  // a department's own settings, then back to the campus's
  await fails(
    'department: end before start is rejected',
    `/sla/service/${elec.id}`,
    { ...A, method: 'PUT', body: { own_hours: true, work_start: '18:00', work_end: '08:00', work_days: [1] } },
    400,
  );
  await ok('department: own hours 08:00–20:00 every day, Critical 2 h, escalate after 4 h', `/sla/service/${elec.id}`, {
    ...A,
    method: 'PUT',
    body: {
      own_hours: true,
      work_start: '08:00',
      work_end: '20:00',
      work_days: [0, 1, 2, 3, 4, 5, 6],
      targets: { critical: 2 },
      escalate_after_hours: 4,
      escalate_holds: false,
    },
  });
  let ds = await ok('department: read its settings', `/sla/service/${elec.id}`, A);
  check(
    'department settings saved, other priorities follow the campus',
    ds.own_hours &&
      ds.work_start === '08:00' &&
      ds.work_days.length === 7 &&
      ds.targets.critical === 2 &&
      !ds.targets.high &&
      ds.base_targets.high === 5 &&
      ds.escalate_after_hours === 4 &&
      ds.escalate_holds === 0,
    JSON.stringify(ds),
  );
  await ok('department: back to the campus settings', `/sla/service/${elec.id}`, {
    ...A,
    method: 'PUT',
    body: { own_hours: false, targets: {}, escalate_after_hours: '', escalate_holds: null },
  });
  ds = await ok('department: read again', `/sla/service/${elec.id}`, A);
  check(
    'department follows the campus again',
    !ds.own_hours && ds.work_start === '09:00' && !Object.keys(ds.targets).length && ds.escalate_after_hours === null && ds.escalate_holds === null,
    JSON.stringify(ds),
  );
}
