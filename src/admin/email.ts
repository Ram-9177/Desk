import express from 'express';
import { now, all, uid, insert, run } from '../db.ts';
import {
  BRAND_DEFAULTS,
  brandOf,
  MAIL_EVENTS,
  mailConfig,
  eventOn,
  VARS,
  templateFor,
  setSetting,
  cleanBase,
  renderEmail,
  postToFlow,
  toText,
  eventByKey,
  unknownVars,
  renderTemplate,
  sampleVars,
} from '../lib/mailer.ts';
import { urlAllowed, allowPrivateUrls } from '../lib/netguard.ts';
import { isEmail } from '../../public/shared.js';
import { auth, may, role } from '../core/auth.ts';
import { BASE, app, base } from '../core/app.ts';
import { auditAll, bad, notFound, wrap } from '../core/http.ts';
import { addH } from '../desk/domain.ts';
import { queue } from '../core/notify.ts';
import { resent } from '../desk/reports.ts';

// group-wide report (super admin; mounted before tenant scope via separate path)
// ---------- Email page: connection, events, test, delivery log ----------
const M = express.Router();
M.use(auth, may('email'));
const superOnly = role('super_admin');
const SAMPLE_CAMPUS = "St. Mary's Rehabilitation University";
const maskKey = k => (k ? '•'.repeat(Math.max(0, Math.min(12, k.length - 4))) + k.slice(-4) : '');
M.get(
  '/config',
  superOnly,
  wrap(async () => {
    const c = mailConfig(BASE);
    const stats = Object.fromEntries(
      (await all('SELECT status, count(*) n FROM notifications WHERE created_at >= ? GROUP BY status', addH(now(), -24 * 7))).map(r => [r.status, r.n]),
    );
    return {
      brand: brandOf(),
      brand_defaults: BRAND_DEFAULTS,
      url: c.url,
      key_masked: maskKey(c.key),
      has_key: !!c.key,
      base: c.base,
      sending: c.sending,
      last_ok_at: c.last_ok_at,
      stats,
      vars: VARS,
      events: MAIL_EVENTS.map(e => ({
        key: e.key,
        label: e.label,
        who: e.who,
        when: e.when,
        on: eventOn(c, e.key),
        vars: e.vars,
        ...templateFor(c, e.key),
        default_subject: e.subject,
        default_body: e.body,
        custom: !!c.templates[e.key],
      })),
    };
  }),
);
M.get(
  '/key',
  superOnly,
  wrap(async () => ({ key: mailConfig(BASE).key })),
); // so the admin can paste it into the flow's Condition
M.put(
  '/config',
  superOnly,
  wrap(async req => {
    const b = req.body,
      c = mailConfig(BASE);
    if (b.url !== undefined) {
      const u = String(b.url).trim();
      if (u && !/^https:\/\/\S+$/.test(u) && !(allowPrivateUrls() && /^http:\/\/\S+$/.test(u))) throw bad('The flow URL must start with https://');
      if (u && !urlAllowed(u)) throw bad('The flow URL must be on the internet, not this server or a private network');
      await setSetting('pa_url', u);
    }
    if (b.key) {
      if (String(b.key).length < 16) throw bad('Use a secret key of at least 16 characters');
      await setSetting('pa_key', String(b.key).trim());
    }
    if (b.base !== undefined) {
      const u = /^https?:\/\//i.test(String(b.base).trim()) ? cleanBase(b.base) : '';
      if (!u) throw bad('The public address must be a plain web address that starts with http:// or https://, like https://desk.example.edu');
      await setSetting('public_base_url', u);
    }
    if (b.sending !== undefined) await setSetting('mail_enabled', b.sending ? '1' : '0');
    if (b.brand)
      for (const k of Object.keys(BRAND_DEFAULTS))
        if (b.brand[k] !== undefined) {
          const v = String(b.brand[k]).replace(/\s+/g, ' ').trim();
          if (v.length > 400) throw bad('Each brand line: at most 400 characters');
          await setSetting(k, v);
        }
    if (b.events) await setSetting('mail_events', JSON.stringify({ ...c.events, ...Object.fromEntries(Object.entries(b.events).map(([k, v]) => [k, !!v])) }));
    // the flow's address and its key open the university's mailbox: the log says that they changed, never what they are
    await auditAll(req, 'mail.config', 'settings', null, { ...b, key: b.key ? '(changed)' : undefined, url: b.url !== undefined ? '(changed)' : undefined });
    return { ok: true };
  }),
);
M.post(
  '/test',
  superOnly,
  wrap(async req => {
    const to = String(req.body.to || '').trim();
    if (!isEmail(to)) throw bad('Enter the email address to send the test to (one address)');
    const c = mailConfig(BASE),
      cfg = { ...c, url: req.body.url?.trim() || c.url, key: req.body.key?.trim() || c.key };
    // the same kind of buttons real emails carry, so they can be tried in Gmail, Outlook and Yahoo
    const subject = '[ONE Desk] Test email',
      body =
        `This is a test from ONE Desk.\nIf you can read this, the Power Automate connection works.\n**Now tap both buttons.** Each should open ONE Desk in your browser.\n` +
        `[[Sign in to ONE Desk|${c.base}/#/login]]\n[[Open the requestor guide|${c.base}/guide/requestor.html]]\nEvery button in ONE Desk emails opens ${c.base}`;
    const html = renderEmail({ subject, body, campus: 'Email setup' }),
      r = await postToFlow(cfg, { to, subject, html, text: toText(body) });
    await insert('notifications', {
      id: uid(),
      tenant_id: null,
      ticket_id: null,
      recipient: to,
      template_key: 'test',
      subject,
      body,
      html,
      status: r.ok ? 'sent' : 'failed',
      attempts: 1,
      last_error: r.ok ? null : `${r.status || 'network'}: ${r.hint}`,
      sent_at: r.ok ? now() : null,
      created_at: now(),
    });
    if (r.ok) await setSetting('mail_last_ok_at', now());
    return r;
  }),
);
// Save (or reset, when both are empty) one step's template.
M.put(
  '/template/:key',
  superOnly,
  wrap(async req => {
    const e = eventByKey(req.params.key);
    if (!e) throw notFound();
    const subject = String(req.body.subject ?? '').trim(),
      body = String(req.body.body ?? '')
        .replace(/\r/g, '')
        .trim();
    const c = mailConfig(BASE),
      all = { ...c.templates };
    if (!subject && !body) delete all[e.key];
    else {
      if (!subject || !body) throw bad('Both the subject and the message are needed');
      if (subject.length > 250 || body.length > 5000) throw bad('That template is too long');
      const bad1 = unknownVars(subject + '\n' + body, e.vars);
      if (bad1.length) throw bad(`Not available in this email: ${bad1.map(n => `{{${n}}}`).join(', ')}`);
      all[e.key] = { subject, body };
    }
    await setSetting('mail_templates', JSON.stringify(all));
    await auditAll(req, 'mail.template', 'template', e.key, { reset: !all[e.key] });
    return { ok: true };
  }),
);
// Preview a template (saved, or the unsaved text from the editor) with sample values.
M.post('/preview', superOnly, (req, res) => {
  const e = eventByKey(req.body.key);
  if (!e) return res.status(404).end();
  const t = {
    ...templateFor(mailConfig(BASE), e.key),
    ...(req.body.subject != null ? { subject: req.body.subject } : {}),
    ...(req.body.body != null ? { body: req.body.body } : {}),
  };
  const sv = sampleVars(base(), e.key),
    r = renderTemplate({ templates: { [e.key]: t } }, e.key, sv);
  res.json({
    data: {
      subject: r.subject,
      html: renderEmail({ subject: r.subject, body: r.body, campus: SAMPLE_CAMPUS, blocks: sv, requester: e.who === 'Requestor' }),
      unknown: unknownVars(t.subject + '\n' + t.body, e.vars),
    },
  });
});
M.get(
  '/log',
  wrap(async req => {
    const w: any[] = [],
      a: any[] = [];
    if (req.user.role !== 'super_admin') {
      w.push('n.tenant_id=?');
      a.push(req.user.tenant_id);
    }
    if (req.query.status && req.query.status !== 'all') {
      w.push('n.status=?');
      a.push(req.query.status);
    }
    if (req.query.q) {
      w.push('(n.recipient ILIKE ? OR n.subject ILIKE ?)');
      a.push(`%${req.query.q}%`, `%${req.query.q}%`);
    }
    return await all(
      `SELECT n.id, n.recipient, n.subject, n.template_key, n.status, n.attempts, n.last_error, n.created_at, n.sent_at, n.ticket_id, tn.code campus
    FROM notifications n LEFT JOIN tenants tn ON tn.id=n.tenant_id ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY n.created_at DESC LIMIT 200`,
      ...a,
    );
  }),
);
M.post(
  '/resend',
  wrap(async req => {
    const ids = (req.body.ids || []).slice(0, 500),
      scope = req.user.role === 'super_admin' ? '' : ' AND tenant_id=?';
    let n = 0;
    for (const id of ids) {
      const r = await run(
        `UPDATE notifications SET status='queued', attempts=0, last_error=NULL WHERE id=? AND status IN ('failed','logged','skipped')${scope}`,
        id,
        ...(scope ? [req.user.tenant_id] : []),
      );
      if (r.changes) {
        queue.push(id);
        n++;
        await resent(id);
      }
    }
    return { queued: n };
  }),
);
app.use('/api/mail', M);
