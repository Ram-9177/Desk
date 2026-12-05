import { insert, now, one, pool, run, uid } from '../../db.ts';
import { DEFAULT_ACK, SCHEMA } from './core.ts';
import * as L from './mail-logic.ts';
import { HttpErr, SECRET, base } from './ctx.ts';

export let env, FAST; // set in register() below, in the original order

export let KEY; // set in register() below, in the original order

export let GRAPH, LOGIN; // set in register() below, in the original order

export const notifyUrl = () => env.MAIL_NOTIFY_URL || `${base()}/api/inbound/graph`;
export const str = (v, n) =>
  String(v ?? '')
    .trim()
    .slice(0, n);
export const forbid = (m?: string) => new HttpErr(403, 'FORBIDDEN', m || 'Only the mailbox admins can do this');
export const getSet = async k => (await one('SELECT value FROM mail.settings WHERE key=?', k))?.value ?? null;
export const putSet = (k, v) => run('INSERT INTO mail.settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value=excluded.value', k, v);
export const audit = (req, action, entity, entity_id, detail: Obj = {}) =>
  insert('mail.audit_log', {
    tenant_id: req?.tenantId || null,
    user_id: req?.user?.id || null,
    action,
    entity,
    entity_id,
    detail: JSON.stringify(detail),
    at: now(),
  }).catch(e => console.error('mail audit', e.message));
export const json = (s, d_) => {
  try {
    return JSON.parse(s);
  } catch {
    return d_;
  }
};
export const today = tz => new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'Asia/Kolkata' }).format(new Date());

// Runs once at start, in order with the other mail desk files (see mail.js).
export async function register() {
  await pool.query(SCHEMA);
  if (!(await one("SELECT 1 x FROM mail.reply_templates WHERE kind='auto_ack' AND tenant_id IS NULL AND channel_id IS NULL")))
    await insert('mail.reply_templates', {
      id: uid(),
      kind: 'auto_ack',
      name: 'Received (default)',
      subject: null,
      body: DEFAULT_ACK,
      active: 1,
      created_at: now(),
      updated_at: now(),
    });

  env = process.env;
  FAST = env.MAIL_TEST_FAST === '1';
  KEY = L.keyFrom(env.INTEGRATIONS_KEY, SECRET);
  GRAPH = (env.GRAPH_BASE || 'https://graph.microsoft.com/v1.0').replace(/\/$/, '');
  LOGIN = (env.MS_LOGIN_BASE || 'https://login.microsoftonline.com').replace(/\/$/, '');
}
