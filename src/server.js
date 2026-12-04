// Load order matters: routes and middleware register as each file runs, so the files load in their original order.
import 'express';
import 'node:crypto';
import 'node:fs';
import 'node:path';
import 'node:url';
import 'node:child_process';
import './db.js';
import './lib/merge.js';
import './lib/polish.js';
import './modules/food/food.js';
import './modules/canteen/canteen.js';
import './modules/leads/leads.js';
import './lib/images.js';
import './lib/mailer.js';
import './lib/netguard.js';
import './lib/sla.js';
import '../public/shared.js';
import './core/app.js';
import './core/http.js';
import './core/auth.js';
import './desk/domain.js';
import './core/notify.js';
import './desk/ticket-kit.js';
import './desk/brief.js';
import './desk/escalation.js';
import './desk/intake.js';
import './desk/create-ticket.js';
import './desk/duplicates.js';
import './desk/public.js';
import './desk/bot-public.js';
import './desk/notices-public.js';
import './core/version.js';
import './core/sign-in.js';
import './admin/tenants.js';
import './admin/users.js';
import './admin/services.js';
import './admin/sla.js';
import './desk/fair.js';
import './desk/bot-staff.js';
import './desk/tickets.js';
import './desk/ticket-actions.js';
import './desk/reminders.js';
import './desk/reply-phrases.js';
import './desk/notices.js';
import './desk/reports.js';
import './admin/email.js';
import './admin/group-report.js';
import './admin/provision.js';

import { uid, now, insert, one, run, all, pool } from './db.js';
import { leads } from './modules/leads/leads.js';
import express from 'express';
import path from 'node:path';
import { getSettings, setSetting, HOW_IT_WORKS } from './lib/mailer.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { kindOf, heicToJpeg, MIME } from './lib/images.js';
import { PORT, ROOT, SECRET, UPLOAD_DIR, app, base } from './core/app.js';
import { HttpErr, bad, closing, jobsRunning, notFound, startClosing, tzOk, wrap } from './core/http.js';
import { limit, workOf } from './core/auth.js';
import { tenantRow } from './desk/domain.js';
import { queue } from './core/notify.js';
import { createTicket } from './desk/create-ticket.js';
import { S } from './core/sign-in.js';
import { defaultOrg, provision } from './admin/provision.js';

// Mail desk: the shared mailboxes (reach@, hr@ …) beside the ticket desk (mail.js). Loaded by default; each campus has it off until a
// super admin turns it on (Tenants → Features → Mail desk). MAIL_ENABLED=false (or 0/no/off) is the emergency off: the file is never loaded.
// Fenced off: if the mail desk cannot start (a database or file problem), it says why and the desk starts without it.
if (/^(0|false|no|off)$/i.test(String(process.env.MAIL_ENABLED || '').trim())) console.log('Mail desk off (MAIL_ENABLED=false)');
else
  try {
    await (
      await import('./modules/mail/mail.js')
    ).mail({
      app,
      S,
      wrap,
      bad,
      notFound,
      HttpErr,
      limit,
      tenantRow,
      base,
      SECRET,
      createTicket,
      workOf,
      sendMail: async (tenant_id, to, key, subject, html, text) => {
        for (const r of [...new Set(to)]) {
          const id = uid();
          await insert('notifications', {
            id,
            tenant_id,
            recipient: r,
            template_key: key,
            subject,
            body: text,
            html,
            text_body: text,
            status: 'queued',
            created_at: now(),
          });
          queue.push(id);
        }
      },
    });
  } catch (e) {
    console.error('Mail desk NOT started (the desk runs without it):', e.message);
  }
// Leads: enquiries from the campus WhatsApp bot (and old ones imported) for tele-callers to call back (leads.js)
leads({ app, S, wrap, bad, notFound, HttpErr, limit, tenantRow, base });
app.use('/api', S);

app.use('/api', (_q, _r, next) => next(notFound()));
app.use((e, _req, res, _next) => {
  if (e.code === '23505')
    e = new HttpErr(409, 'CONFLICT', 'That already exists'); // a unique index caught a race the checks above missed
  else if (e.code === '22021' || e.code === '22P05')
    e = bad('That has a character that cannot be saved. Please type it again.'); // e.g. %00 in a link
  else if (!(e instanceof HttpErr) && e.status && e.status !== 500)
    // raised by Express itself (a body that is not JSON or is too large, a stored file that is gone): its own text can name server folders
    e = new HttpErr(
      e.status,
      e.status === 413 ? 'TOO_LARGE' : e.status === 404 ? 'NOT_FOUND' : 'BAD_REQUEST',
      e.status === 413 ? 'That is too large to send. Use smaller photos or files.' : e.status === 404 ? 'Not found' : 'That request could not be read',
    );
  const status = e.status || 500;
  if (status === 500) console.error(e);
  res
    .status(status)
    .json({ error: { code: (status !== 500 && e.code) || 'INTERNAL', message: status === 500 ? 'Something went wrong' : e.message, details: e.details } });
});

// The styles live as one file per area in public/styles/ (numbered in load order); browsers get them joined, in that
// order, as one /styles.css: one request instead of 27. Joined once at start (a deploy restarts the server).
const STYLES = fs
  .readdirSync(path.join(ROOT, 'public/styles'))
  .filter(f => f.endsWith('.css'))
  .sort()
  .map(f => `/* ---- styles/${f} ---- */\n` + fs.readFileSync(path.join(ROOT, 'public/styles', f), 'utf8'))
  .join('\n');
const STYLES_TAG = `"${crypto.createHash('sha1').update(STYLES).digest('hex').slice(0, 20)}"`;
app.get(['/styles.css', '/desk/styles.css'], (req, res) => {
  res.set({ 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'public, max-age=0', ETag: STYLES_TAG });
  if (req.headers['if-none-match'] === STYLES_TAG) return res.status(304).end();
  res.send(STYLES);
});
app.use('/desk', express.static(path.join(ROOT, 'public')));
app.use('/', express.static(path.join(ROOT, 'public')));
// Campuses with no tenant yet (every campus before tenants existed) go in one tenant, St. Mary's, made once; before the
// provision/ files run, so the people they assign are found on their campus. A campus made in the app always names its tenant.
if (await one('SELECT 1 FROM tenants WHERE org_id IS NULL LIMIT 1')) await run('UPDATE tenants SET org_id=? WHERE org_id IS NULL', await defaultOrg());
await provision();
// One time: the campus's FOOD service (set up as a Location form) becomes a Food service, so tapping it offers
// Share feedback / Report a problem. Only where the campus has no Food service yet; remembered, so an admin's later change stays.
// One time: the super admin account shown as "Digital Services" in emails becomes "ONE DESK"
if (getSettings().migr_onedesk_name_v1 !== '1') {
  await run("UPDATE users SET name='ONE DESK' WHERE role='super_admin' AND name='Digital Services'");
  await setSetting('migr_onedesk_name_v1', '1');
}
// One time: email templates an admin saved before the joined timeline existed get the "Latest updates" block where the standard text now has it
if (getSettings().migr_timeline_v1 !== '1') {
  let saved = {};
  try {
    saved = JSON.parse(getSettings().mail_templates || '{}') || {};
  } catch {
    saved = {};
  }
  let n = 0;
  for (const k of ['status_in_progress', 'status_rejected', 'queue_landed', 'transferred_requestor', 'escalated_requestor']) {
    const t = saved[k];
    if (typeof t?.body !== 'string' || t.body.includes('{{timeline}}')) continue;
    t.body = t.body.includes('\n{{ticket_details}}') ? t.body.replace('\n{{ticket_details}}', '\n{{timeline}}\n{{ticket_details}}') : `${t.body}\n{{timeline}}`;
    n++;
  }
  if (n) {
    await setSetting('mail_templates', JSON.stringify(saved));
    console.log(`"Latest updates" added to ${n} saved email template${n === 1 ? '' : 's'}.`);
  }
  await setSetting('migr_timeline_v1', '1');
}
// A campus whose time zone the server does not know (saved before zones were checked) runs on India time, and says so once
for (const tn of await all('SELECT id, code, timezone FROM tenants'))
  if (tn.timezone && !tzOk(tn.timezone)) {
    console.log(`Campus ${tn.code}: unknown time zone "${tn.timezone}", using Asia/Kolkata.`);
    await run("UPDATE tenants SET timezone='Asia/Kolkata' WHERE id=?", tn.id);
  }
// One time: wording fixes for email templates an admin saved earlier (the standard texts already have them)
if (getSettings().migr_mailtext_v2 !== '1') {
  let saved = {};
  try {
    saved = JSON.parse(getSettings().mail_templates || '{}') || {};
  } catch {
    saved = {};
  }
  let n = 0;
  const fix = (k, fn) => {
    const t = saved[k];
    if (typeof t?.body !== 'string') return;
    const b = fn(t.body);
    if (b !== t.body) {
      t.body = b;
      n++;
    }
  };
  // the provider's note in its highlighted box, like the other emails to requesters
  for (const k of ['transferred_requestor', 'reopen_accepted', 'reopen_declined'])
    fix(k, b =>
      b
        .split('\n')
        .map(l => (l.trim() === '{{note}}' ? '> {{note}}' : l))
        .join('\n'),
    );
  // the reopen offer once: the progress section already says it
  fix('status_closed', b => (b.includes('{{progress}}') ? b.replace('\nStill not fixed? You can ask to reopen it within {{reopen_days}} days.', '') : b));
  // "How it works" by role, and how long a temporary password works
  fix('invite', b => b.replace(HOW_IT_WORKS.provider, '{{how_it_works}}'));
  fix('invite', b =>
    b.includes('14 days')
      ? b
      : b.replace(
          'You will be asked to choose your own password the first time you sign in.',
          'You will be asked to choose your own password the first time you sign in. The temporary password works for 14 days.',
        ),
  );
  fix('password_reset', b =>
    b.includes('14 days')
      ? b
      : b.replace(
          'You will be asked to choose a new password when you sign in.',
          'It works for 14 days. You will be asked to choose a new password when you sign in.',
        ),
  );
  if (n) {
    await setSetting('mail_templates', JSON.stringify(saved));
    console.log(`Wording brought up to date in ${n} saved email template${n === 1 ? '' : 's'}.`);
  }
  await setSetting('migr_mailtext_v2', '1');
}
// One time: changes to the mail connection and to email wording were logged under whichever campus was selected. They belong
// to no campus, and the log never holds the flow's address.
if (getSettings().migr_audit_all_v1 !== '1') {
  for (const a of await all("SELECT id, meta FROM audit_logs WHERE action='mail.config' AND meta LIKE '%\"url\"%'")) {
    try {
      const m = JSON.parse(a.meta || '{}');
      if (m.url !== undefined) {
        m.url = '(changed)';
        await run('UPDATE audit_logs SET meta=? WHERE id=?', JSON.stringify(m), a.id);
      }
    } catch {
      /* not JSON: leave it */
    }
  }
  await run("UPDATE audit_logs SET tenant_id=NULL WHERE action IN ('mail.config','mail.template','merge.mode')");
  await setSetting('migr_audit_all_v1', '1');
}
// One time: the old rule also matched a requester by phone number, so two people who typed the same number became one record
// (the second one's name and email on the first one's tickets). Each such ticket goes back to a record of the person who raised it.
if (getSettings().migr_requestors_v1 !== '1') {
  let n = 0;
  try {
    for (const x of await all(`SELECT t.id, t.tenant_id, tr.id tr_id, tr.name, tr.contact, r.requestor_type FROM tickets t JOIN ticket_requestors tr ON tr.ticket_id=t.id AND tr.is_first=1 AND tr.detached_at IS NULL
      JOIN requestors r ON r.id=t.requestor_id WHERE tr.contact LIKE '%@%' AND lower(tr.contact)<>lower(coalesce(r.email,''))`)) {
      const email = String(x.contact).trim().toLowerCase();
      const own =
        (await one('SELECT id FROM requestors WHERE tenant_id=? AND lower(email)=?', x.tenant_id, email)) ||
        (await insert('requestors', { id: uid(), tenant_id: x.tenant_id, name: x.name, email, phone: null, requestor_type: x.requestor_type }));
      await run('UPDATE tickets SET requestor_id=? WHERE id=?', own.id, x.id);
      await run('UPDATE ticket_requestors SET requestor_id=? WHERE id=?', own.id, x.tr_id);
      n++;
    }
    if (n)
      console.log(
        `${n} ticket${n === 1 ? ' was' : 's were'} given back to the record of the person who raised ${n === 1 ? 'it' : 'them'} (two people had shared one record through the same phone number).`,
      );
  } catch (e) {
    console.error('Requester records check skipped:', e.message);
  }
  await setSetting('migr_requestors_v1', '1');
}
// One time: emails sent before passwords were masked. A copy that was handed over, or whose password no longer works, loses it.
if (getSettings().migr_mask_pw_v1 !== '1') {
  const dots = '••••••',
    line = /^(.*password:[ \t]*)(\S.*)$/gim,
    cell = /(password:<\/span>\s*<b[^>]*>)([^<]*)(<\/b>)/gi;
  const old =
    await all(`SELECT n.id, n.body, n.html, n.text_body FROM notifications n WHERE n.template_key IN ('invite','password_reset','password_forgot','password_changed') AND n.secret IS NULL
    AND (n.status='sent' OR n.template_key IN ('password_forgot','password_changed')
      OR NOT EXISTS (SELECT 1 FROM users u WHERE lower(u.email)=lower(n.recipient) AND u.is_active=1 AND u.must_change_pw=1))`);
  let n = 0;
  for (const m of old) {
    const body = String(m.body || '').replace(line, `$1${dots}`),
      html = m.html && m.html.replace(cell, `$1${dots}$3`),
      text_body = m.text_body && m.text_body.replace(line, `$1${dots}`);
    if (body !== m.body || html !== m.html || text_body !== m.text_body) {
      await run('UPDATE notifications SET body=?, html=?, text_body=? WHERE id=?', body, html, text_body, m.id);
      n++;
    }
  }
  if (n) console.log(`Passwords masked in ${n} stored email${n === 1 ? '' : 's'} that had already gone out.`);
  await setSetting('migr_mask_pw_v1', '1');
}
// One time (again): a team coded FOOD whose form had no type at all was missed the first time; a form that is not readable is skipped, never fatal
if (getSettings().migr_food_type_v2 !== '1') {
  try {
    const typeOf = x => {
        try {
          return JSON.parse(x.form_schema || '{}')?.form_type || '';
        } catch {
          return null;
        }
      },
      ranBefore = getSettings().migr_food_type_v1 === '1';
    const svcs = await all('SELECT id, tenant_id, code, form_schema FROM services');
    for (const x of svcs.filter(v => String(v.code || '').toUpperCase() === 'FOOD')) {
      const ft = typeOf(x);
      if (ft === null || ft === 'food' || (ranBefore && ft !== '') || svcs.some(o => o.tenant_id === x.tenant_id && typeOf(o) === 'food')) continue; // ranBefore: only what the first run missed
      await run(
        'UPDATE services SET form_schema=? WHERE id=?',
        JSON.stringify({ ...JSON.parse(x.form_schema || '{}'), form_type: 'food', icon: 'utensils' }),
        x.id,
      );
      console.log('Food service switched to the Food form (Share feedback / Report a problem).');
    }
    await setSetting('migr_food_type_v1', '1');
  } catch (e) {
    console.error('Food form check skipped:', e.message);
  }
  await setSetting('migr_food_type_v2', '1');
}
// a reminder: the private note stays out of the subject (subjects show in the Email log), and the "what happens next" words written for requesters are left out
if (getSettings().migr_reminder_v1 !== '1') {
  let saved = {};
  try {
    saved = JSON.parse(getSettings().mail_templates || '{}') || {};
  } catch {
    saved = {};
  }
  const t = saved.reminder;
  let n = 0;
  if (t?.subject === '[{{ticket_no}}] Reminder: {{note}}') {
    t.subject = '[{{ticket_no}}] Reminder: {{subject}}';
    n++;
  }
  if (typeof t?.body === 'string') {
    const b = t.body
      .split('\n')
      .map(l => (l.trim() === '{{progress}}' ? 'Status: {{status}}' : l.trim() === '{{note}}' ? '> {{note}}' : l))
      .join('\n');
    if (b !== t.body) {
      t.body = b;
      n++;
    }
  }
  if (n) {
    await setSetting('mail_templates', JSON.stringify(saved));
    console.log('Wording brought up to date in the saved reminder email.');
  }
  await setSetting('migr_reminder_v1', '1');
}

const server = app.listen(PORT, process.env.HOST, () => console.log(`ONE Desk on http://${process.env.HOST || 'localhost'}:${PORT}`));
// a client that sends its request very slowly (a slow-loris attack, or a phone that lost its signal) is cut off instead of
// holding a connection for ever: headers within 20 s, the whole request (a 40 MB photo upload on a slow phone) within 2 min
server.headersTimeout = 20e3;
server.requestTimeout = 120e3;
server.keepAliveTimeout = 30e3;
// HEIC photos stored before uploads were converted: turn them into JPEG once, in the background
(async () => {
  for (const a of await all(
    "SELECT * FROM attachments WHERE mime_type IN ('image/heic','image/heif') OR lower(file_name) LIKE '%.heic' OR lower(file_name) LIKE '%.heif'",
  )) {
    try {
      const file = path.join(UPLOAD_DIR, a.storage_key);
      if (!fs.existsSync(file)) continue;
      const buf = fs.readFileSync(file),
        kind = kindOf(buf),
        base = a.file_name.replace(/\.[a-z0-9]{2,5}$/i, '');
      if (kind !== 'heic') {
        // named .heic but really another picture: just put the record right
        if (MIME[kind]) await run('UPDATE attachments SET mime_type=?, file_name=? WHERE id=?', MIME[kind], `${base}.${kind === 'jpeg' ? 'jpg' : kind}`, a.id);
        continue;
      }
      const jpg = await heicToJpeg(buf),
        key = crypto.randomBytes(18).toString('hex') + '.jpg';
      fs.writeFileSync(path.join(UPLOAD_DIR, key), jpg);
      await run('UPDATE attachments SET storage_key=?, mime_type=?, file_name=?, size_bytes=? WHERE id=?', key, 'image/jpeg', `${base}.jpg`, jpg.length, a.id);
      fs.rmSync(file);
      console.log(`photo ${a.file_name}: turned from HEIC into JPEG`);
    } catch (e) {
      console.error(`photo ${a.file_name}: ${e.message}`);
    }
  }
})().catch(e => console.error('photo conversion', e.message));
// Crash alert (under pm2 on the server only): a clean stop leaves a mark; starting again without one means the last run
// ended by a crash, running out of memory or the server losing power, and deploy/alert.sh emails it.
const RUN_MARK = path.join(ROOT, 'data', '.running');
if (process.env.pm_id !== undefined) {
  try {
    if (fs.existsSync(RUN_MARK)) {
      const app = process.env.name || 'one-desk';
      execFile(path.join(ROOT, 'deploy', 'alert.sh'), [
        `${app} crashed and was restarted`,
        `${app} stopped without shutting down cleanly (a crash, out of memory, or the server restarting) and pm2 started it again. It is running now. If this repeats, look at: pm2 logs ${app} --err`,
      ]).on('error', () => {});
    }
    fs.mkdirSync(path.dirname(RUN_MARK), { recursive: true });
    fs.writeFileSync(RUN_MARK, String(process.pid));
  } catch (e) {
    console.error('crash mark', e.message);
  }
}
// pm2 stop / restart send SIGTERM: finish in-flight requests, then close the Postgres pool
for (const sig of ['SIGTERM', 'SIGINT'])
  process.on(sig, () => {
    if (closing) return;
    startClosing();
    try {
      fs.rmSync(RUN_MARK, { force: true });
    } catch {
      /* the next start may then send one needless alert */
    }
    console.log(`${sig}: shutting down`);
    const idle = async () => {
      for (let i = 0; i < 60 && jobsRunning > 0; i++) await new Promise(r => setTimeout(r, 100));
    }; // let the running minute job finish (up to 6 s)
    server.close(() =>
      idle()
        .then(() => pool.end())
        .finally(() => process.exit(0)),
    );
    setTimeout(() => process.exit(1), 8000).unref();
  });
// A promise nobody waited for that fails must not take the whole desk down: it is logged, and the server carries on
process.on('unhandledRejection', e => console.error('unhandled rejection:', e?.stack || e));
