// End-to-end tests, part of test/e2e.mjs (run with npm test): emails.
import { APP, FLOW_URL, SUPER, T, api, check, fails, flow, login, mailsFor, ok, q, sec, sleep, waitFor } from './core.mjs';
import { elecBody, raise } from './03-requestor.mjs';
import { alpha } from './02-super-admin.mjs';

export async function steps() {
  let r; // this part's own (it sets before it reads)
  // ======================= F. emails =======================
  sec('Email connection, delivery, templates');
  T.sa = await login(SUPER.email, SUPER.password);
  const cfg0 = await ok('super admin reads mail config', '/mail/config', { token: T.sa });
  check('29 email steps listed, none connected yet', cfg0.events.length === 29 && !cfg0.url);
  await fails('campus admin cannot read the connection', '/mail/config', { token: T.asha }, 403);
  await fails('flow URL must be https', '/mail/config', { token: T.sa, method: 'PUT', body: { url: 'ftp://x' } }, 400);
  await fails('short key rejected', '/mail/config', { token: T.sa, method: 'PUT', body: { key: 'short' } }, 400);
  const tst = await ok('test send with a wrong key', '/mail/test', {
    token: T.sa,
    method: 'POST',
    body: { to: 'me@example.com', url: FLOW_URL, key: 'wrong-key-000000000000' },
  });
  check('reports the key mismatch', tst.ok === false && tst.status === 401 && /key/i.test(tst.hint));
  await ok('connect the flow', '/mail/config', { token: T.sa, method: 'PUT', body: { url: FLOW_URL, key: flow.key, base: APP, sending: true } });
  const cfg1 = (await api('/mail/config', { token: T.sa })).data;
  check('key stored masked, status connected', cfg1.has_key && cfg1.key_masked.endsWith(flow.key.slice(-4)) && cfg1.url === FLOW_URL);
  check('saved key can be copied by the super admin', (await api('/mail/key', { token: T.sa })).data.key === flow.key);
  const tst2 = await ok('test send with the right key', '/mail/test', { token: T.sa, method: 'POST', body: { to: 'me@example.com' } });
  // (found by its address, not "the last one received": an email queued a moment earlier may reach the flow right after it)
  const tmail = flow.received.filter(m => m.to === 'me@example.com' && /Test email/.test(m.subject)).at(-1);
  check('flow accepted it', tst2.ok === true && tst2.status === 200 && !!tmail);
  check(
    'the test email carries real buttons to try: Sign in and the guide',
    tmail?.html.includes(`href="${APP}/#/login"`) &&
      tmail?.html.includes(`href="${APP}/guide/requestor.html"`) &&
      tmail?.text.includes(`Sign in to ONE Desk: ${APP}/#/login`),
  );
  flow.received.length = 0;
  r = await raise('alpha', elecBody('Mail', 'r8@example.com'));
  const noM = r.data.ticket_no;
  const sent = await waitFor(async () => {
    const m = await mailsFor(noM);
    return m.length >= 2 && m.every(x => x.status === 'sent') ? m : null;
  });
  check('new ticket emails delivered through the flow', !!sent, JSON.stringify(await mailsFor(noM)));
  const got = flow.received.find(x => x.to === 'r8@example.com');
  check(
    'flow received to / subject / html / text with the designed sections',
    !!got && /\[.*\] Ticket received/.test(got.subject) && /Progress/.test(got.html) && /View your ticket/.test(got.html) && /Ticket details/.test(got.text),
  );
  await ok('switch off “update from the provider”', '/mail/config', { token: T.sa, method: 'PUT', body: { events: { note: false } } });
  const idM = (await q('SELECT id FROM tickets WHERE ticket_no=? AND tenant_id=?', noM, alpha.id))[0].id;
  await ok('provider adds a public note', `/tickets/${idM}/notes`, { token: T.pavan, method: 'POST', body: { body: 'Coming today' } });
  check('switched-off step is logged as skipped', (await mailsFor(noM)).find(m => m.k === 'note')?.status === 'skipped');
  await ok('switch it back on', '/mail/config', { token: T.sa, method: 'PUT', body: { events: { note: true } } });
  await fails(
    'template with a field this email lacks is rejected',
    '/mail/template/created',
    { token: T.sa, method: 'PUT', body: { subject: 'x {{temp_password}}', body: 'y' } },
    400,
  );
  await ok('customise the “received” template', '/mail/template/created', {
    token: T.sa,
    method: 'PUT',
    body: { subject: '[{{ticket_no}}] Got it, {{requestor_name}}', body: 'Hi {{requestor_name}}\n[[Open|{{ticket_link}}]]' },
  });
  r = await raise('alpha', elecBody('Tpl', 'r10@example.com'));
  const noT = r.data.ticket_no;
  check('custom template used', (await mailsFor(noT)).find(m => m.k === 'created')?.subject === `[${noT}] Got it, Tpl`);
  check('marked customised', (await api('/mail/config', { token: T.sa })).data.events.find(e => e.key === 'created').custom === true);
  await ok('reset to default', '/mail/template/created', { token: T.sa, method: 'PUT', body: { subject: '', body: '' } });
  check('back to default', (await api('/mail/config', { token: T.sa })).data.events.find(e => e.key === 'created').custom === false);
  const pv = await ok('preview with sample values', '/mail/preview', { token: T.sa, method: 'POST', body: { key: 'status_hold' } });
  const pvs = await Promise.all(
    (await api('/mail/config', { token: T.sa })).data.events.map(e =>
      api('/mail/preview', { token: T.sa, method: 'POST', body: { key: e.key, subject: e.default_subject, body: e.default_body } }).then(r => [
        e.key,
        r.data.html,
      ]),
    ),
  );
  const broken = pvs
    .filter(([, h]) => h.includes('[[') || !/href="/.test(h) || [...h.matchAll(/href="([^"]+)"/g)].some(m => !/^https?:\/\//.test(m[1])))
    .map(([k]) => k);
  check(`every email's button is a working link (all ${pvs.length} emails)`, pvs.length >= 18 && !broken.length, broken.join(', '));
  const inl = (
    await api('/mail/preview', {
      token: T.sa,
      method: 'POST',
      body: { key: 'created', body: 'Hi {{requestor_name}}, see [[your ticket|{{ticket_link}}]] any time.' },
    })
  ).data.html;
  check(
    '[[Text|link]] inside a sentence becomes a plain link',
    /Hi Meena, see <a href="http[^"]+"[^>]*>your ticket<\/a> any time\./.test(inl),
    inl.slice(-400),
  );
  check('preview renders subject and sections', /0042/.test(pv.subject) && /Progress/.test(pv.html) && /On hold/.test(pv.html));
  const logS = await ok('delivery log (sent)', '/mail/log?status=sent', { token: T.sa });
  check('log lists sent emails with campus', logS.length >= 2 && logS[0].campus);
  const logA = await ok('campus admin sees her campus’s log', '/mail/log?status=all', { token: T.asha });
  check(
    'campus admin log has no Beta emails',
    logA.every(m => m.campus !== 'BETA'),
  );
  const logged = (await q("SELECT id FROM notifications WHERE status='logged' LIMIT 1"))[0];
  await ok('resend a logged email', '/mail/resend', { token: T.sa, method: 'POST', body: { ids: [logged.id] } });
  check('resent through the flow', !!(await waitFor(async () => (await q('SELECT status FROM notifications WHERE id=?', logged.id))[0].status === 'sent')));
  await ok('pause sending', '/mail/config', { token: T.sa, method: 'PUT', body: { sending: false } });
  r = await raise('alpha', elecBody('Paused', 'r11@example.com'));
  await sleep(1500);
  check('paused: email logged with the reason', (await mailsFor(r.data.ticket_no)).find(m => m.k === 'created')?.last_error === 'Sending is paused');
  await ok('resume sending', '/mail/config', { token: T.sa, method: 'PUT', body: { sending: true } });
}
