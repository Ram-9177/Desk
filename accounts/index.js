// Accounts: the St. Mary's voucher system (vouchers, cash book, vendor ledger, its own users and colleges), served by ONE Desk.
// The screens are the voucher system's own, unchanged, at /accounts/. They call the same addresses as on Cloudflare
// (/api/public/voucher/x, /api/public/colleges/x), answered here by its own server code (voucher.js, colleges.js) on PostgreSQL.
// Nothing of the desk is shared: own tables (schema "accounts"), own sign-in (SMV_SESSION cookie), own users.
// Off until ACCOUNTS_ON=1 is in .env: until then none of this is mounted and the desk works exactly as before.
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DB, createSchema } from './d1.js';
import { onRequest as voucherApi } from './voucher.js';
import { onRequest as collegesApi } from './colleges.js';
import { deskStillActive } from './desk.js';
export { accountsDesk } from './desk.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const accountsOn = () => /^(1|on|true|yes)$/i.test(String(process.env.ACCOUNTS_ON || '').trim());

// The voucher system's own page rules (its _middleware.js): its pages use inline handlers and load SheetJS from cdnjs and
// QZ Tray for printing, so the desk's stricter policy would break them. They may be framed by this site only (print frame).
const CSP = "object-src 'none'; base-uri 'self'; frame-ancestors 'self'; form-action 'self'";
const pageHeaders = (_req, res, next) => {
  res.set({ 'Content-Security-Policy': CSP, 'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()', 'Cross-Origin-Opener-Policy': 'same-origin-allow-popups' });
  next();
};

// Express request → the Fetch API Request a Pages Function is given, and its Response back
const SKIP = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'cf-connecting-ip', 'keep-alive', 'expect']);
const env = () => ({ DB, ADMIN1_INITIAL_PASSWORD: process.env.ACCOUNTS_ADMIN1_PASSWORD || '' });
const asFunction = handler => async (req, res, next) => {
  try {
    // a desk person switched off on the desk: their Accounts session ends here, as Accounts says for an expired one
    let tok = ''; try { tok = JSON.parse(req.body?.toString() || '{}').token || ''; } catch {}
    if (!tok) tok = decodeURIComponent((String(req.headers.cookie || '').match(/(?:^|;\s*)SMV_SESSION=([^;]+)/) || [])[1] || '');
    if (!(await deskStillActive(tok))) return res.status(401).json({ error: 'Session expired. Login again.', status: 401 });
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (v != null && !SKIP.has(k)) headers.set(k, Array.isArray(v) ? v.join(', ') : String(v));
    headers.set('cf-connecting-ip', req.ip || ''); // the client's address as nginx gave it (never a header the client typed)
    const hasBody = !['GET', 'HEAD'].includes(req.method) && Buffer.isBuffer(req.body) && req.body.length;
    const request = new Request(`${req.protocol}://${req.get('host')}${req.originalUrl}`, { method: req.method, headers, body: hasBody ? req.body : undefined });
    const out = await handler({ request, env: env() });
    res.status(out.status);
    out.headers.forEach((v, k) => { if (k !== 'set-cookie') res.set(k, v); });
    const cookies = out.headers.getSetCookie(); if (cookies.length) res.set('set-cookie', cookies);
    res.send(Buffer.from(await out.arrayBuffer()));
  } catch (e) { next(e); }
};

// Mounted before the desk's own body parsers: these requests carry the voucher system's JSON as it is (a vendor with its
// documents can be close to 2 MB, a bulk import up to 500 vendors).
export async function accounts(app) {
  if (!accountsOn()) return false;
  await createSchema();
  const body = express.raw({ type: () => true, limit: '25mb' });
  app.get('/api/accounts/on', (_q, r) => r.set('Cache-Control', 'no-store').json({ on: true })); // the desk shows its Accounts link
  app.all('/api/public/voucher/x', pageHeaders, body, asFunction(voucherApi));
  app.all('/api/public/colleges/x', pageHeaders, body, asFunction(collegesApi));
  app.get('/accounts', (req, res, next) => { // /accounts → /accounts/ (its pages load app.js, style.css… next to them)
    const [p, q] = req.originalUrl.split('?');
    if (p !== '/accounts') return next();
    res.redirect(301, '/accounts/' + (q ? '?' + q : ''));
  });
  app.use('/accounts', pageHeaders, express.static(path.join(HERE, 'public'), { index: 'index.html' }));
  console.log('Accounts (voucher system) is on at /accounts/');
  return true;
}
