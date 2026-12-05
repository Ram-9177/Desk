import * as L from './mail-logic.ts';
import { all, insert, now, one, run, uid } from '../../db.ts';
import { guardedFetch, urlAllowed } from '../../lib/netguard.ts';
import crypto from 'node:crypto';
import { S, bad, base, notFound, tenantRow, wrap } from './ctx.ts';
import { KEY, audit, env, json, str } from './setup.ts';
import { needAdmin, threadLink } from './access.ts';
import { enqueue, safe, work } from './jobs.ts';

/* ================= Connected apps: any API you buy gets the mail events (Settings, super admin) ================= */
// e.g. a WhatsApp or SMS provider told of escalations, a CRM or lead sheet told of every new admissions mail.
// Each app: an address, its key (sealed), the events, one campus or all, and the body: ONE Desk's standard JSON or the
// app's own format with fill-ins. Every call is signed (X-OneDesk-Signature), sent from the job loop and retried.
const EVENTS = L.PLUGIN_EVENTS;
export async function emit(event, threadId, extra: Obj = {}) {
  try {
    const apps = (await all("SELECT id, config FROM mail.integrations WHERE kind='notify' AND provider='webhook' AND active=1"))
      .map(a => ({ ...a, cfg: json(a.config, {}) }))
      .filter(a => (a.cfg.events || []).includes(event));
    if (!apps.length) return;
    const t = await one(
      `SELECT t.*, c.address, c.display_name, c.tenant_id, n.code campus_code, n.name campus FROM mail.threads t
        JOIN mail.channels c ON c.id=t.channel_id JOIN tenants n ON n.id=c.tenant_id WHERE t.id=?`,
      threadId,
    );
    if (!t) return;
    const vars = L.pluginVars(event, t, extra, threadLink(t));
    for (const a of apps) if (!a.cfg.tenant_id || a.cfg.tenant_id === t.tenant_id) await enqueue('plugin', { integration_id: a.id, vars });
    setImmediate(safe(work));
  } catch (e) {
    console.error('mail app event', event, e.message);
  } // an app problem never stops the mail work
}
const appUrlOk = u => {
  try {
    const x = new URL(u);
    if (env.MAIL_ALLOW_HTTP_APPS === '1') return /^https?:$/.test(x.protocol);
    return x.protocol === 'https:' && urlAllowed(u); // and guardedFetch checks the address the name resolves to
  } catch {
    return false;
  }
};
export async function deliver({ integration_id, vars }, { test = false }: Obj = {}) {
  const a = await one("SELECT * FROM mail.integrations WHERE id=? AND kind='notify'", integration_id);
  if (!a || (!a.active && !test)) return 'skipped';
  const cfg = json(a.config, {}),
    sec = L.unseal(KEY, a.secret_enc),
    { body, type } = L.pluginBody(cfg, vars),
    ts = String(Math.floor(Date.now() / 1000));
  if (!appUrlOk(cfg.url)) throw new Error('The app address must be https:// on the internet');
  const headers = {
    'content-type': type,
    'user-agent': 'ONE-Desk-Mail',
    'x-onedesk-event': vars.event,
    'x-onedesk-timestamp': ts,
    'x-onedesk-signature':
      'sha256=' +
      crypto
        .createHmac('sha256', sec.signing || '')
        .update(`${ts}.${body}`)
        .digest('hex'),
  };
  if (sec.auth_value) headers[(cfg.auth_header || 'Authorization').toLowerCase()] = sec.auth_value;
  let msg,
    okk = false;
  try {
    const r = await guardedFetch(cfg.url, { method: cfg.method === 'PUT' ? 'PUT' : 'POST', headers, body, signal: AbortSignal.timeout(15000) }); // never follows a redirect
    const txt = (await r.text().catch(() => '')).slice(0, 200);
    okk = r.status >= 200 && r.status < 300;
    msg = `${okk ? 'Delivered' : 'Refused'} ${vars.event}${vars.ref ? ' ' + vars.ref : ''}: HTTP ${r.status}${okk ? '' : ` ${txt}`}`;
  } catch (e) {
    msg = `Not delivered ${vars.event}: ${e.name === 'TimeoutError' ? 'no answer in 15 s' : e.message}`;
  }
  await run('UPDATE mail.integrations SET last_test_at=?, last_test_result=? WHERE id=?', now(), msg.slice(0, 255), a.id);
  if (!okk) throw new Error(msg); // the job loop tries again later (5 times in all)
  return msg;
}
const appFields = (b, cur: Obj = {}) => {
  const f = { ...cur };
  if ('name' in b) f.name = str(b.name, 120);
  if ('url' in b) f.url = str(b.url, 1000);
  if ('method' in b) f.method = b.method === 'PUT' ? 'PUT' : 'POST';
  if ('events' in b) f.events = (Array.isArray(b.events) ? b.events : []).filter(x => EVENTS[x]);
  if ('tenant_id' in b) f.tenant_id = b.tenant_id || null;
  if ('format' in b) f.format = b.format === 'template' ? 'template' : 'standard';
  if ('content_type' in b) f.content_type = ['json', 'form', 'text'].includes(b.content_type) ? b.content_type : 'json';
  if ('template' in b) f.template = String(b.template ?? '').slice(0, 8000);
  if ('auth_header' in b) f.auth_header = str(b.auth_header, 60) || 'Authorization';
  if (!f.name) throw bad('Name the app, e.g. "WhatsApp alerts"');
  if (!appUrlOk(f.url)) throw bad('The app address must start with https:// and be on the internet');
  if (!f.events?.length) throw bad('Pick at least one event');
  if (!/^[A-Za-z0-9-]{1,60}$/.test(f.auth_header || 'Authorization')) throw bad('Key header: letters, numbers and - only, e.g. Authorization or X-Api-Key');
  if (f.format === 'template') {
    if (!f.template.trim()) throw bad('Write the body the app expects, with fill-ins like {{ref}}');
    const unknown = [...f.template.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map(m => m[1]).filter(k => !L.PLUGIN_VARS.includes(k));
    if (unknown.length) throw bad(`Unknown fill-in {{${unknown[0]}}}. Use: ${L.PLUGIN_VARS.map(v => `{{${v}}}`).join(' ')}`);
    if (f.content_type === 'json') {
      try {
        JSON.parse(L.pluginBody(f, L.pluginVars('mail.received', L.SAMPLE_THREAD, {}, 'https://x')).body);
      } catch {
        throw bad('The body is not valid JSON once filled in: keep each {{fill-in}} inside quotes');
      }
    }
  }
  return f;
};
const appOut = a => {
  const c = json(a.config, {});
  return {
    id: a.id,
    name: a.name,
    active: !!a.active,
    ...c,
    has_key: !!L.unseal(KEY, a.secret_enc).auth_value,
    last_at: a.last_test_at,
    last_result: a.last_test_result,
  };
};

// Runs once at start, in order with the other mail desk files (see mail.js).
export async function register() {
  S.get(
    '/maildesk/apps',
    wrap(async req => {
      await needAdmin(req);
      return {
        apps: (await all("SELECT * FROM mail.integrations WHERE kind='notify' AND provider='webhook' ORDER BY created_at")).map(appOut),
        events: EVENTS,
        fill_ins: L.PLUGIN_VARS,
        campuses: await all('SELECT id, code, name FROM tenants ORDER BY name'),
        sample: L.pluginBody({ format: 'standard' }, L.pluginVars('mail.received', L.SAMPLE_THREAD, {}, `${base()}/#/c/mail/t/SMRU-0001`)).body,
      };
    }),
  );
  S.post(
    '/maildesk/apps',
    wrap(async req => {
      await needAdmin(req);
      const f = appFields(req.body || {}),
        signing = crypto.randomBytes(32).toString('hex');
      if (f.tenant_id && !(await tenantRow(f.tenant_id))) throw bad('Pick a campus');
      const { name, ...config } = f;
      const a = await insert('mail.integrations', {
        id: uid(),
        kind: 'notify',
        provider: 'webhook',
        name,
        config: JSON.stringify(config),
        secret_enc: L.seal(KEY, { signing, auth_value: str(req.body.auth_value, 2000) || null }),
        priority: 1,
        active: req.body.active === false ? 0 : 1,
        created_at: now(),
        updated_at: now(),
      });
      audit(req, 'key_replace', 'app', a.id, { name, url: f.url, events: f.events });
      return { ...appOut(a), signing_secret: signing };
    }),
  ); // the signing secret is shown once here
  S.patch(
    '/maildesk/apps/:id',
    wrap(async req => {
      await needAdmin(req);
      const a = await one("SELECT * FROM mail.integrations WHERE id=? AND kind='notify'", req.params.id);
      if (!a) throw notFound();
      const f = appFields(req.body || {}, { name: a.name, ...json(a.config, {}) }),
        { name, ...config } = f,
        sec = L.unseal(KEY, a.secret_enc);
      if (f.tenant_id && !(await tenantRow(f.tenant_id))) throw bad('Pick a campus');
      if ('auth_value' in req.body && req.body.auth_value !== undefined) sec.auth_value = str(req.body.auth_value, 2000) || null; // "" removes the key
      let signing = null;
      if (req.body.new_signing_secret === true) {
        sec.signing = signing = crypto.randomBytes(32).toString('hex');
      }
      await run(
        'UPDATE mail.integrations SET name=?, config=?, secret_enc=?, active=?, updated_at=? WHERE id=?',
        name,
        JSON.stringify(config),
        L.seal(KEY, sec),
        'active' in req.body ? (req.body.active ? 1 : 0) : a.active,
        now(),
        a.id,
      );
      audit(req, 'auth_value' in req.body || signing ? 'key_replace' : 'setting_change', 'app', a.id, { name });
      return { ...appOut(await one('SELECT * FROM mail.integrations WHERE id=?', a.id)), ...(signing ? { signing_secret: signing } : {}) };
    }),
  );
  S.delete(
    '/maildesk/apps/:id',
    wrap(async req => {
      await needAdmin(req);
      await run("DELETE FROM mail.integrations WHERE id=? AND kind='notify'", req.params.id);
      await run(
        "UPDATE mail.jobs SET state='failed', last_error='The app was deleted' WHERE kind='plugin' AND state='queued' AND payload LIKE ?",
        `%${req.params.id}%`,
      );
      audit(req, 'setting_change', 'app', req.params.id, { deleted: true });
      return { ok: true };
    }),
  );
  S.post(
    '/maildesk/apps/:id/test',
    wrap(async req => {
      await needAdmin(req);
      const a = await one("SELECT id FROM mail.integrations WHERE id=? AND kind='notify'", req.params.id);
      if (!a) throw notFound();
      try {
        const m = await deliver(
          {
            integration_id: a.id,
            vars: { ...L.pluginVars(req.body?.event || 'mail.received', L.SAMPLE_THREAD, { test: true }, `${base()}/#/c/mail/t/SMRU-0001`) },
          },
          { test: true },
        );
        return { ok: true, message: m + ' (a test with sample values)' };
      } catch (e) {
        return { ok: false, message: e.message };
      }
    }),
  );
}
