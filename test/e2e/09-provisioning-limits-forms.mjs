// End-to-end tests, part of test/e2e.mjs (run with npm test): provisioning limits forms.
import path from 'node:path';
import fs from 'node:fs';
import { T, TMP, api, check, fails, ok, q, sec, start, stop } from './core.mjs';
import { A, alpha, exam, mkSvc, trans } from './02-super-admin.mjs';
import { raise } from './03-requestor.mjs';

let oth; // set in steps()

export let qHelp, qFac; // set in steps()

export const base = n => ({ service_id: oth.id, name: n, email: n.toLowerCase() + '@example.com', subject: 'Need help', location: 'Library' });

export async function steps() {
  let r; // this part's own (it sets before it reads)
  // ======================= G3. start-up provisioning =======================
  sec('Start-up provisioning (provision/ files)');
  const PDIR = path.join(TMP, 'provision');
  fs.mkdirSync(PDIR, { recursive: true });
  fs.writeFileSync(
    path.join(PDIR, 'delta.json'),
    JSON.stringify({
      campus: { code: 'DELTA', name: 'Delta Campus', slug: 'delta' },
      services: [
        { code: 'DHELP', name: 'Delta help', form_schema: { form_type: 'general', fields: [] } },
        { code: 'DEXAM', name: 'Delta exams', form_schema: { form_type: 'student', fields: [] } },
        { code: 'bad code', name: 'Broken' },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(PDIR, 'delta.private.json'),
    JSON.stringify({
      campus: { code: 'DELTA' },
      people: [
        { name: 'Dev Provider', email: 'dev@example.com', phone: '9000000099' },
        { name: 'Esha Lead', email: 'esha@example.com' },
        { name: 'Pavan again', email: 'PAVAN@example.com' },
      ],
      assign: { DHELP: { providers: ['dev@example.com'], escalation: 'esha@example.com' }, DEXAM: { providers: ['dev@example.com', 'esha@example.com'] } },
      mail: { url: 'https://example.com/other-flow', key: 'another-key-0123456789', base: 'https://elsewhere.example.com' },
    }),
  );
  const mailBefore = (await api('/mail/config', { token: T.sa })).data;
  await stop();
  await start();
  const delta = (await q("SELECT id FROM tenants WHERE code='DELTA'"))[0];
  check('campus created from the file', !!delta && (await api('/public/delta')).data?.services.length === 2);
  const dsv = delta ? (await api('/services', { token: T.sa, tenant: delta.id })).data : [];
  check('services added; a bad one is skipped', dsv.length === 2 && !dsv.some(x => x.name === 'Broken'));
  check(
    'staff added as providers who must set a password',
    (await q("SELECT count(*) n FROM users WHERE email IN ('dev@example.com','esha@example.com') AND role='provider' AND must_change_pw=1"))[0].n === 2,
  );
  check(
    'an existing email is not duplicated or moved',
    (await q("SELECT count(*) n FROM users WHERE lower(email)='pavan@example.com'"))[0].n === 1 &&
      (await q("SELECT tenant_id FROM users WHERE lower(email)='pavan@example.com'"))[0].tenant_id === alpha.id,
  );
  check(
    'providers and escalation person assigned',
    dsv.find(x => x.code === 'DHELP')?.members[0]?.email === 'dev@example.com' &&
      dsv.find(x => x.code === 'DHELP')?.escalation_user?.name === 'Esha Lead' &&
      dsv.find(x => x.code === 'DEXAM')?.members.length === 2,
  );
  const mailAfter = (await api('/mail/config', { token: T.sa })).data;
  check(
    'an existing email connection is not overwritten by the file',
    mailAfter.url === mailBefore.url && mailAfter.base === mailBefore.base && mailAfter.key_masked === mailBefore.key_masked,
  );
  check(
    'invites are held, not sent',
    (await q("SELECT status FROM notifications WHERE template_key='invite' AND recipient IN ('dev@example.com','esha@example.com')")).every(
      n => n.status === 'logged',
    ),
  );
  const devWelcome = (await q("SELECT body FROM notifications WHERE template_key='invite' AND recipient='dev@example.com'"))[0];
  check('held welcome email lists the services the file assigned', devWelcome.body.includes(dsv.find(x => x.code === 'DHELP').name));
  const DT = { token: T.sa, tenant: delta.id },
    open1 = dsv.find(x => x.members.length < 2),
    full = dsv.find(x => x.members.length >= 2);
  const zed = await ok('add a provider with a service', '/users', {
    ...DT,
    method: 'POST',
    body: { name: 'Zed Provider', email: 'zed@example.com', role: 'provider', service_ids: [open1.id] },
  });
  check(
    'new provider is on the service and their welcome lists it',
    (await api('/services', DT)).data.find(x => x.id === open1.id).members.some(m => m.email === 'zed@example.com') &&
      (await q("SELECT body FROM notifications WHERE template_key='invite' AND recipient='zed@example.com'"))[0].body.includes(open1.name),
  );
  if (full)
    await ok('a third provider can join a team', '/users', {
      ...DT,
      method: 'POST',
      body: { name: 'Yan', email: 'yan@example.com', role: 'provider', service_ids: [full.id] },
    });
  await ok('deactivate the extra provider', `/users/${zed.id}`, { ...DT, method: 'PATCH', body: { is_active: 0 } });
  await ok('admin removes DEXAM’s providers', `/services/${dsv.find(x => x.code === 'DEXAM').id}/members`, {
    token: T.sa,
    tenant: delta.id,
    method: 'PUT',
    body: { user_ids: [] },
  });
  await ok('admin renames DHELP', `/services/${dsv.find(x => x.code === 'DHELP').id}`, {
    token: T.sa,
    tenant: delta.id,
    method: 'PATCH',
    body: { name: 'Delta helpdesk' },
  });
  await stop();
  await start();
  const dsv2 = (await api('/services', { token: T.sa, tenant: delta.id })).data;
  check(
    'restart: nothing duplicated, admin changes kept',
    dsv2.length === 2 &&
      dsv2.find(x => x.code === 'DHELP')?.name === 'Delta helpdesk' &&
      dsv2.find(x => x.code === 'DEXAM')?.members.length === 0 &&
      (await q("SELECT count(*) n FROM users WHERE email IN ('dev@example.com','esha@example.com')"))[0].n === 2,
  );
  check('provisioning is in the audit log', (await q("SELECT count(*) n FROM audit_logs WHERE action='provision'"))[0].n >= 1);
  fs.rmSync(PDIR, { recursive: true, force: true });

  sec('Daily ticket limit and report dates');
  await stop();
  await start(); // fresh hourly counters
  const day = async (email, type, n) => {
    let r;
    for (let i = 0; i < n; i++)
      r = await raise('alpha', { service_id: trans.id, name: 'Day', email, subject: 'Daily ' + i, location: 'Gate', requestor_type: type });
    return r;
  };
  check(
    'limits are on the SLA page: 5 a day, 9 for faculty',
    (await api('/sla', { token: T.asha })).data.daily_limits?.student === 5 && (await api('/sla', { token: T.asha })).data.daily_limits?.faculty === 9,
  );
  check('a student email raises 5 tickets today', (await day('stud@example.com', 'student', 5)).status === 200);
  const studMails = await q(
    "SELECT n.html FROM notifications n JOIN tickets t ON t.id=n.ticket_id WHERE n.template_key='created' AND n.recipient='stud@example.com' ORDER BY t.ticket_no",
  );
  check(
    'only the first ticket’s email links the requestor guide',
    studMails.length === 5 && studMails[0].html.includes('/guide/requestor.html') && studMails.slice(1).every(m => !m.html.includes('/guide/')),
    studMails.map(m => m.html.includes('/guide/')).join(','),
  );
  r = await day('stud@example.com', 'student', 1);
  check(
    '6th is refused with when they can raise again',
    r.status === 429 && r.error.code === 'DAILY_LIMIT' && /5 tickets a day/.test(r.error.message) && /after/.test(r.error.message),
    r.error?.message,
  );
  check('a faculty email raises 9 tickets today', (await day('fac@example.com', 'faculty', 9)).status === 200);
  r = await day('fac@example.com', 'faculty', 1);
  check('10th faculty ticket is refused', r.status === 429 && /9 tickets a day/.test(r.error.message), r.error?.message);
  const todayIST = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const repToday = await ok('report for a custom range (today)', `/reports?from=${todayIST}&to=${todayIST}`, { token: T.asha });
  check("custom range counts today's tickets", repToday.counts.created_period >= 14 && repToday.range.from < repToday.range.to);
  const repOld = await ok('report for an old range', '/reports?from=2020-01-01&to=2020-01-31', { token: T.asha });
  check('a range with no tickets shows zero', Number(repOld.counts.created_period) === 0 && repOld.daily.length === 0 && repOld.by_service.length === 0);
  await fails('From after To is refused', '/reports?from=2026-02-10&to=2026-02-01', { token: T.asha }, 400);

  sec('Raise form: who you are, questions to tick, Other');
  await stop();
  await start(); // fresh hourly counters
  oth = await mkSvc(A, {
    code: 'HELP',
    name: 'Help desk',
    form_schema: {
      form_type: 'general',
      fields: [
        { label: 'What do you need help with?', type: 'select', required: true, options: ['Bus pass', 'Other'] },
        { label: 'Faculty name (if related)', type: 'short_text', required: false },
      ],
    },
  });
  [qHelp, qFac] = (await api('/services', { token: T.asha })).data.find(x => x.code === 'HELP').form_schema.fields.map(f => f.key);
  r = await raise('alpha', { ...base('Opt'), description: '', form_data: { [qHelp]: 'Bus pass' } });
  check('description and unticked questions can be left empty', r.status === 200, r.error?.message);
  r = await raise('alpha', { ...base('Oth'), form_data: { [qHelp]: 'Other: Lost my ID card', [qFac]: '' } });
  check(
    '"Other" with typed words is accepted and saved',
    r.status === 200 && (await q("SELECT count(*) n FROM tickets WHERE service_id=? AND form_data LIKE '%Other: Lost my ID card%'", oth.id))[0].n === 1,
    r.error?.message,
  );
  r = await raise('alpha', { ...base('Bad'), form_data: { [qHelp]: 'Something else' } });
  check('an answer that is not an option is refused', r.status === 400);
  r = await raise('alpha', {
    service_id: exam.id,
    name: 'Prof Rao',
    email: 'prof.rao@example.com',
    subject: 'Exam duty',
    requestor_type: 'faculty',
    identifier: 'FAC9',
    department: 'Physio',
    form_data: { what_do_you_need: 'Results' },
  });
  check(
    'faculty on a student service give a faculty ID, not student details',
    r.status === 200 &&
      (await q("SELECT r.identifier, r.requestor_type FROM requestors r WHERE lower(r.email)='prof.rao@example.com'"))[0]?.identifier === 'FAC9',
    r.error?.message,
  );
  {
    // anyone can type Prof Rao's email: that report must not rename him or change his phone or ID on his older tickets
    const before = (await q("SELECT name, phone, identifier, requestor_type FROM requestors WHERE lower(email)='prof.rao@example.com'"))[0];
    const rr = await raise('alpha', {
      service_id: exam.id,
      name: 'Mallory Other',
      email: 'Prof.Rao@example.com',
      phone: '9111111111',
      subject: 'Exam duty again',
      requestor_type: 'faculty',
      identifier: 'FAC99',
      department: 'Other dept',
      form_data: { what_do_you_need: 'Results' },
    });
    const after = (await q("SELECT name, phone, identifier, requestor_type FROM requestors WHERE lower(email)='prof.rao@example.com'"))[0];
    check(
      "a report with someone's email keeps their name, phone, ID and type",
      rr.status === 200 && JSON.stringify(before) === JSON.stringify(after) && after.name === 'Prof Rao',
      JSON.stringify({ status: rr.status, err: rr.error, before, after }),
    );
    check(
      '…the new report keeps the name typed on it',
      (await q('SELECT name FROM ticket_requestors WHERE tenant_id=? AND ticket_no=?', alpha.id, rr.data?.ticket_no))[0]?.name === 'Mallory Other',
    );
  }
  r = await raise('alpha', {
    service_id: exam.id,
    name: 'Stu Dent',
    email: 'stu.dent@example.com',
    subject: 'Results',
    requestor_type: 'student',
    form_data: { what_do_you_need: 'Results' },
  });
  check(
    'a student on a student service still gives student details',
    r.status === 400 && /Student ID/.test(Object.values(r.error.details || {}).join(' ')),
    JSON.stringify(r.error),
  );
  check(
    'one plain line names every empty box, without the word required',
    /^Please fill in: .*Student ID.*Department/.test(r.error.message) && !/required|optional|mandatory/i.test(r.error.message),
    r.error.message,
  );
  r = await raise('alpha', { ...base('Nob'), subject: '' });
  check('a skipped subject is asked for in plain words', r.status === 400 && r.error.message === 'Please fill in the subject', r.error?.message);
}
