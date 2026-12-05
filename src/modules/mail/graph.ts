import crypto from 'node:crypto';
import { run } from '../../db.ts';
import * as L from './mail-logic.ts';
import { HttpErr } from './ctx.ts';
import { GRAPH, KEY, LOGIN, env, getSet, json, putSet } from './setup.ts';

/* ================= Microsoft Graph (fetch, app-only token) ================= */
// The Microsoft 365 app: entered on Mail → Settings (sealed in mail.settings), else from .env. Kept in memory (one process).
export let ms = null,
  clientState = '';
export async function loadMs() {
  let saved = null;
  try {
    const v = await getSet('ms365');
    saved = v ? L.unseal(KEY, v) : null;
  } catch (e) {
    console.error('mail: the saved Microsoft 365 details cannot be opened (INTEGRATIONS_KEY changed?)', e.message);
  }
  ms =
    saved?.tenantId && saved?.clientId && saved?.clientSecret
      ? { ...saved, source: 'app' }
      : env.MS_TENANT_ID && env.MS_CLIENT_ID && env.MS_CLIENT_SECRET
        ? { tenantId: env.MS_TENANT_ID, clientId: env.MS_CLIENT_ID, clientSecret: env.MS_CLIENT_SECRET, source: 'env' }
        : null;
  clientState = env.GRAPH_CLIENT_STATE || (await getSet('graph_client_state')) || '';
  if (!clientState) {
    clientState = crypto.randomBytes(24).toString('base64url');
    await putSet('graph_client_state', clientState);
  } // checks that a notice really came from our subscription
  // the check value or the Microsoft 365 app changed: subscriptions made with the old ones are replaced on the next round
  const sig = crypto
    .createHash('sha256')
    .update(`${clientState}|${ms?.tenantId || ''}|${ms?.clientId || ''}`)
    .digest('hex');
  if ((await getSet('subs_made_with')) !== sig) {
    await run('UPDATE mail.channels SET sub_expires_at=NULL');
    await putSet('subs_made_with', sig);
  }
  tok = null;
}
export const graphReady = () => !!ms;
let tok = null;
export const dropToken = () => {
  tok = null; // the next Graph call signs in afresh
};
export async function token() {
  if (tok && tok.exp > Date.now() + 60e3) return tok.v;
  if (!graphReady()) throw new HttpErr(503, 'GRAPH_NOT_SET', 'Microsoft 365 is not connected yet: a super admin connects it on Mail → Settings');
  const r = await fetch(`${LOGIN}/${encodeURIComponent(ms.tenantId)}/oauth2/v2.0/token`, {
    method: 'POST',
    signal: AbortSignal.timeout(20000),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: ms.clientId,
      client_secret: ms.clientSecret,
      scope: 'https://graph.microsoft.com/.default',
      grant_type: 'client_credentials',
    }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(`Microsoft sign-in failed: ${j.error_description || j.error || r.status}`);
  tok = { v: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return tok.v;
}
export async function graph(method, path, body?, headers: Obj = {}) {
  let auth;
  try {
    auth = await token();
  } catch (e) {
    e.notSent = true;
    throw e;
  } // failed before anything went to Microsoft
  const r = await fetch(GRAPH + path, {
    method,
    signal: AbortSignal.timeout(30000),
    headers: { authorization: 'Bearer ' + auth, ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401) tok = null;
  const text = await r.text(),
    j = text ? json(text, {}) : {};
  if (!r.ok) {
    const e: Obj = new Error(`Microsoft 365: ${j.error?.message || r.status}`);
    e.status = r.status;
    throw e;
  }
  return j;
}
export const mbox = addr => `/users/${encodeURIComponent(addr)}`;
